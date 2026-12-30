use crate::commands::history_commands::{ensure_writable, move_doc_dir};
use crate::commands::source_commands::{find_source, source_root};
use crate::commands::OpError;
use crate::services::body::{
    asset_rel_path, merge_body_tags, rewrite_asset_refs, rewrite_tags, scan_asset_refs,
    tag_mentions,
};
use crate::services::fs::{
    atomic_write, doc_dir, is_taken, move_file, mtime_ms, outlives_file, read_meta, read_text,
    repath_meta, resolve_in_source, rewrite_meta, touch_meta, validate_file_name, write_text,
};
use crate::services::metadata::{self, Head};
use crate::services::{frontmatter, index_document, index_pages, sync_folders, sync_tags};
use crate::AppData;
use serde::Serialize;
use serde_json::Value;
use sqlx::SqlitePool;
use std::collections::HashMap;
use std::path::Path;
use tauri::{AppHandle, State};

fn mtime(path: &Path) -> i64 {
    mtime_ms(path).unwrap_or(0)
}

async fn sync_file_tags(
    db: &SqlitePool,
    id: &str,
    path: &Path,
    mut tags: Vec<String>,
) -> Result<(), OpError> {
    if metadata::in_file(&path.to_string_lossy()) {
        if let Ok(contents) = std::fs::read_to_string(path) {
            merge_body_tags(&mut tags, frontmatter::split_content(&contents).1);
        }
    }
    let mut tx = db.begin().await.map_err(OpError::from)?;
    sqlx::query("UPDATE documents SET mtime = ?1 WHERE id = ?2")
        .bind(mtime(path))
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(OpError::from)?;
    sync_tags(&mut tx, id, &tags).await.map_err(OpError::from)?;
    tx.commit().await.map_err(OpError::from)
}

fn root_of(app: &AppHandle, source_id: &str) -> Result<std::path::PathBuf, OpError> {
    match source_root(app, source_id) {
        Ok(root) if root.is_dir() => Ok(root),
        _ => Err(OpError::new("source_missing")),
    }
}

fn asset_location_of(app: &AppHandle, source_id: &str) -> String {
    uuid::Uuid::parse_str(source_id)
        .ok()
        .and_then(|id| find_source(app, id).ok())
        .map(|s| s.asset_location)
        .unwrap_or_default()
}

#[derive(Debug, Serialize)]
pub struct ReadError {
    kind: &'static str,
}

fn read_kind(e: &std::io::Error) -> &'static str {
    match crate::services::bulk_ops::classify_io(e).as_str() {
        "not_found" => "not_found",
        "permission" => "permission",
        "locked" => "locked",
        "invalid_data" => "invalid_data",
        _ => "other",
    }
}

fn read_in_source<T>(
    app: &AppHandle,
    source_id: &str,
    rel_path: &str,
    read: impl FnOnce(&std::path::Path) -> std::io::Result<T>,
) -> Result<T, ReadError> {
    let fail = |kind| ReadError { kind };
    let root = source_root(app, source_id).map_err(|_| fail("source_missing"))?;
    if !root.is_dir() {
        return Err(fail("source_missing"));
    }
    let path = resolve_in_source(&root, rel_path).map_err(|_| fail("not_found"))?;
    read(&path).map_err(|e| match read_kind(&e) {
        "permission" if std::fs::read_dir(&root).is_err() => fail("source_permission"),
        kind => fail(kind),
    })
}

#[tauri::command(async)]
pub fn read_document(
    app: AppHandle,
    source_id: String,
    rel_path: String,
) -> Result<String, ReadError> {
    read_in_source(&app, &source_id, &rel_path, |p| std::fs::read_to_string(p))
}

#[tauri::command]
pub async fn read_document_bytes(
    app: AppHandle,
    source_id: String,
    rel_path: String,
) -> Result<tauri::ipc::Response, ReadError> {
    read_in_source(&app, &source_id, &rel_path, |p| std::fs::read(p)).map(tauri::ipc::Response::new)
}

#[tauri::command]
pub async fn write_document(
    app_data: State<'_, AppData>,
    app: AppHandle,
    source_id: String,
    rel_path: String,
    body: String,
    patch: Option<Value>,
    rebuild: Option<bool>,
    updated_at: i64,
    create: Option<bool>,
) -> Result<i64, OpError> {
    let root = root_of(&app, &source_id)?;
    let full_path = resolve_in_source(&root, &rel_path).map_err(OpError::from)?;

    let create = create.unwrap_or(false);
    if create && full_path.exists() {
        return Err(OpError::named("already_exists", &rel_path));
    }
    let existing = if create {
        None
    } else {
        std::fs::read_to_string(&full_path).ok()
    };
    let contents = frontmatter::compose(
        existing.as_deref(),
        &body,
        patch.as_ref().and_then(Value::as_object),
        &[],
        rebuild.unwrap_or(false),
    )
    .map_err(OpError::from)?;
    atomic_write(&full_path, contents.as_bytes()).map_err(OpError::from)?;

    let mtime = mtime(&full_path);
    let (head, body) = frontmatter::head(&contents);

    let mut tx = app_data.db.begin().await.map_err(OpError::from)?;
    sqlx::query(
        "UPDATE documents SET deleted_at = NULL
         WHERE deleted_at IS NOT NULL
           AND id = (SELECT id FROM documents WHERE source_id = ?1 AND rel_path = ?2
                     ORDER BY deleted_at IS NULL DESC, deleted_at DESC LIMIT 1)",
    )
    .bind(&source_id)
    .bind(&rel_path)
    .execute(&mut *tx)
    .await
    .map_err(OpError::from)?;

    if let Some(fm) = head.value() {
        let properties = metadata::properties(fm);
        let created_ms = fm
            .get("created_at")
            .and_then(|v| v.as_str())
            .and_then(metadata::date_ms);

        sqlx::query(
            "UPDATE documents
             SET mtime = ?1, updated_at = ?2, properties = ?3,
                 created_at = COALESCE(?4, created_at)
             WHERE source_id = ?5 AND rel_path = ?6 AND deleted_at IS NULL",
        )
        .bind(mtime)
        .bind(updated_at)
        .bind(&properties)
        .bind(created_ms)
        .bind(&source_id)
        .bind(&rel_path)
        .execute(&mut *tx)
        .await
        .map_err(OpError::from)?;
    } else {
        sqlx::query(
            "UPDATE documents SET mtime = ?1, updated_at = ?2
             WHERE source_id = ?3 AND rel_path = ?4 AND deleted_at IS NULL",
        )
        .bind(mtime)
        .bind(updated_at)
        .bind(&source_id)
        .bind(&rel_path)
        .execute(&mut *tx)
        .await
        .map_err(OpError::from)?;
    }

    let doc_id: Option<String> = sqlx::query_scalar(
        "SELECT id FROM documents WHERE source_id = ?1 AND rel_path = ?2 AND deleted_at IS NULL",
    )
    .bind(&source_id)
    .bind(&rel_path)
    .fetch_optional(&mut *tx)
    .await
    .map_err(OpError::from)?;
    if let Some(doc_id) = doc_id {
        let loc = asset_location_of(&app, &source_id);
        index_body(&mut tx, &source_id, &doc_id, &rel_path, &loc, &head, body).await?;
    }

    tx.commit().await.map_err(OpError::from)?;
    Ok(mtime)
}

#[tauri::command(async)]
pub fn body_files(app: AppHandle, source_id: String, bodies: Vec<String>) -> Vec<Vec<String>> {
    let loc = asset_location_of(&app, &source_id);
    bodies
        .iter()
        .map(|body| {
            scan_asset_refs(body)
                .iter()
                .filter_map(|target| asset_rel_path(target, &loc))
                .collect()
        })
        .collect()
}

#[derive(Serialize)]
pub struct CopiedBody {
    body: String,
    skipped: Vec<String>,
}

#[tauri::command(async)]
pub fn copy_body_files(
    app: AppHandle,
    source_id: String,
    new_source_id: String,
    body: String,
    skip: Vec<String>,
    suffix: Option<String>,
) -> Result<CopiedBody, OpError> {
    let root = root_of(&app, &source_id)?;
    let dest_root = root_of(&app, &new_source_id)?;
    let loc = asset_location_of(&app, &source_id);
    let dest_loc = asset_location_of(&app, &new_source_id);
    let dest_loc = dest_loc.trim_matches('/');
    let mut skipped = Vec::new();
    let mut renamed: HashMap<String, String> = HashMap::new();
    for target in scan_asset_refs(&body) {
        let Some(rel) = asset_rel_path(&target, &loc) else {
            continue;
        };
        if skip.contains(&rel.to_lowercase()) {
            skipped.extend(asset_rel_path(&target, dest_loc).map(|p| p.to_lowercase()));
            continue;
        }
        let Ok(src) = resolve_in_source(&root, &rel) else {
            continue;
        };
        if !src.is_file() {
            continue;
        }
        let bytes = std::fs::read(&src).map_err(OpError::from)?;
        let name = rel.rsplit('/').next().unwrap_or(&rel);
        let (stem, ext) = name.rsplit_once('.').unwrap_or((name, ""));
        let stem = match &suffix {
            Some(s) => format!("{stem} {s}"),
            None => stem.to_string(),
        };
        let mut n = 1;
        let placed = loop {
            let leaf = if n == 1 {
                format!("{stem}.{ext}")
            } else {
                format!("{stem} {n}.{ext}")
            };
            let to = if dest_loc.is_empty() {
                leaf
            } else {
                format!("{dest_loc}/{leaf}")
            };
            let dest = resolve_in_source(&dest_root, &to).map_err(OpError::from)?;
            if !dest.exists() {
                if let Some(dir) = dest.parent() {
                    std::fs::create_dir_all(dir).map_err(OpError::from)?;
                }
                atomic_write(&dest, &bytes).map_err(OpError::from)?;
                break to;
            }
            if std::fs::read(&dest).is_ok_and(|held| held == bytes) {
                break to;
            }
            n += 1;
        };
        renamed.insert(target, placed);
    }
    let out = rewrite_asset_refs(&body, |target| {
        let to = renamed.get(target)?;
        (asset_rel_path(target, dest_loc).as_ref() != Some(to)).then(|| to.clone())
    });
    Ok(CopiedBody {
        body: out.unwrap_or(body),
        skipped,
    })
}

async fn index_body(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    source_id: &str,
    doc_id: &str,
    rel_path: &str,
    asset_location: &str,
    head: &Head,
    body: &str,
) -> Result<(), OpError> {
    sqlx::query("DELETE FROM asset_refs WHERE document_id = ?1")
        .bind(doc_id)
        .execute(&mut **tx)
        .await
        .map_err(OpError::from)?;
    for target in scan_asset_refs(body) {
        let Some(asset) = asset_rel_path(&target, asset_location) else {
            continue;
        };
        sqlx::query("INSERT OR IGNORE INTO asset_refs (document_id, rel_path) VALUES (?1, ?2)")
            .bind(doc_id)
            .bind(asset)
            .execute(&mut **tx)
            .await
            .map_err(OpError::from)?;
    }
    if !head.broken() {
        let mut tags = metadata::tags(head.value());
        merge_body_tags(&mut tags, body);
        sync_tags(tx, doc_id, &tags).await.map_err(OpError::from)?;
    }
    sync_folders(tx, source_id, doc_id, rel_path)
        .await
        .map_err(OpError::from)?;
    sqlx::query(
        "DELETE FROM documents_fts WHERE rowid = (SELECT rowid FROM documents WHERE id = ?1)",
    )
    .bind(doc_id)
    .execute(&mut **tx)
    .await
    .map_err(OpError::from)?;
    sqlx::query(
        "INSERT INTO documents_fts (rowid, doc_id, body)
         SELECT rowid, id, ?2 FROM documents WHERE id = ?1",
    )
    .bind(doc_id)
    .bind(body)
    .execute(&mut **tx)
    .await
    .map_err(OpError::from)?;
    Ok(())
}

#[tauri::command]
pub async fn restore_document(
    app_data: State<'_, AppData>,
    app: AppHandle,
    source_id: String,
    id: String,
    rel_path: String,
    body: String,
    patch: Option<Value>,
    updated_at: i64,
) -> Result<(), OpError> {
    let root = root_of(&app, &source_id)?;
    let full_path = resolve_in_source(&root, &rel_path).map_err(OpError::from)?;
    if full_path.exists() {
        return Err(OpError::named("already_exists", &rel_path));
    }
    let contents = frontmatter::compose(
        None,
        &body,
        patch.as_ref().and_then(Value::as_object),
        &[],
        false,
    )
    .map_err(OpError::from)?;
    atomic_write(&full_path, contents.as_bytes()).map_err(OpError::from)?;

    let mtime = mtime(&full_path);
    let (head, body) = frontmatter::head(&contents);
    let properties = head
        .value()
        .map(metadata::properties)
        .unwrap_or_else(|| "{}".to_string());
    let title = Path::new(&rel_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled");

    let mut tx = app_data.db.begin().await.map_err(OpError::from)?;
    let revived = sqlx::query(
        "UPDATE documents
         SET rel_path = ?1, title = ?2, mtime = ?3, updated_at = ?4, properties = ?5,
             folder_id = NULL, deleted_at = NULL
         WHERE id = ?6 AND source_id = ?7 AND deleted_at IS NOT NULL",
    )
    .bind(&rel_path)
    .bind(title)
    .bind(mtime)
    .bind(updated_at)
    .bind(&properties)
    .bind(&id)
    .bind(&source_id)
    .execute(&mut *tx)
    .await
    .map_err(OpError::from)?
    .rows_affected();
    if revived == 0 {
        return Err(OpError::new("not_found"));
    }
    let loc = asset_location_of(&app, &source_id);
    index_body(&mut tx, &source_id, &id, &rel_path, &loc, &head, body).await?;
    tx.commit().await.map_err(OpError::from)?;
    repath_meta(&root, &id, &rel_path).map_err(OpError::from)
}

#[tauri::command]
pub async fn purge_document(
    app_data: State<'_, AppData>,
    app: AppHandle,
    id: String,
) -> Result<(), OpError> {
    let source_id: Option<String> = sqlx::query_scalar(
        "SELECT source_id FROM documents WHERE id = ?1 AND deleted_at IS NOT NULL",
    )
    .bind(&id)
    .fetch_optional(&app_data.db)
    .await
    .map_err(OpError::from)?;
    let Some(source_id) = source_id else {
        return Err(OpError::new("not_found"));
    };
    let root = root_of(&app, &source_id)?;
    crate::commands::history_commands::purge_row(&app_data.db, &root, &id)
        .await
        .map_err(OpError::from)
}

#[tauri::command]
pub fn strip_body_tag(body: String, slug: String) -> Option<String> {
    rewrite_tags(&body, &slug, None)
}

#[tauri::command]
pub async fn set_document_tags(
    app_data: State<'_, AppData>,
    app: AppHandle,
    id: String,
    source_id: String,
    rel_path: String,
    tags: Vec<String>,
) -> Result<i64, OpError> {
    let root = root_of(&app, &source_id)?;
    let full_path = resolve_in_source(&root, &rel_path).map_err(OpError::from)?;
    metadata::rewrite(&root, &id, &rel_path, |meta| {
        metadata::set_tags(meta, &tags)
    })
    .map_err(OpError::from)?;

    sync_file_tags(&app_data.db, &id, &full_path, tags).await?;
    Ok(mtime(&full_path))
}

#[derive(Serialize)]
pub struct PropertyWrite {
    mtime: i64,
    current: Option<Value>,
}

#[tauri::command]
pub async fn set_document_properties(
    app_data: State<'_, AppData>,
    app: AppHandle,
    id: String,
    source_id: String,
    rel_path: String,
    properties: serde_json::Map<String, Value>,
    expected: serde_json::Map<String, Value>,
) -> Result<PropertyWrite, OpError> {
    let root = root_of(&app, &source_id)?;
    let full_path = resolve_in_source(&root, &rel_path).map_err(OpError::from)?;
    let found = std::cell::RefCell::new(None);
    metadata::rewrite(&root, &id, &rel_path, |meta| {
        *found.borrow_mut() = metadata::replace_properties(meta, &expected, &properties);
    })
    .map_err(OpError::from)?;

    let mtime = mtime(&full_path);
    let current = found.into_inner();
    if current.is_some() {
        return Ok(PropertyWrite { mtime, current });
    }
    let stored = metadata::properties(&Value::Object(properties));
    sqlx::query("UPDATE documents SET properties = ?1, mtime = ?2 WHERE id = ?3")
        .bind(stored)
        .bind(mtime)
        .bind(&id)
        .execute(&app_data.db)
        .await
        .map_err(OpError::from)?;
    Ok(PropertyWrite { mtime, current })
}

#[derive(Serialize)]
pub struct DocumentTags {
    metadata: Vec<String>,
    body: Vec<String>,
}

#[tauri::command(async)]
pub fn read_document_tags(
    app: AppHandle,
    source_id: String,
    rel_path: String,
    id: Option<String>,
) -> Result<DocumentTags, OpError> {
    let root = root_of(&app, &source_id)?;
    if !metadata::in_file(&rel_path) {
        let head = metadata::read(&root, &id.unwrap_or_default(), &rel_path, 0);
        return Ok(DocumentTags {
            metadata: metadata::tags(head.value()),
            body: Vec::new(),
        });
    }
    let full_path = resolve_in_source(&root, &rel_path).map_err(OpError::from)?;
    let contents = std::fs::read_to_string(&full_path).map_err(OpError::from)?;
    let (meta, body) = frontmatter::split_content(&contents);
    Ok(DocumentTags {
        metadata: metadata::tags(meta.as_ref()),
        body: tag_mentions(body),
    })
}

/// hashes a file with blake3 and returns the hash as hex.
/// the pdf viewer uses this to tell a pdf's editions apart
#[tauri::command]
pub async fn file_digest(
    app: AppHandle,
    source_id: String,
    rel_path: String,
) -> Result<String, ReadError> {
    read_in_source(&app, &source_id, &rel_path, |p| {
        let mut hasher = blake3::Hasher::new();
        std::io::copy(&mut std::fs::File::open(p)?, &mut hasher)?;
        Ok(hasher.finalize().to_hex().to_string())
    })
}

/// returns a pdf's loose ink: the strokes drawn on it that aren't part of an annotation yet.
/// kept in the pdf's meta.json under "ink"
#[tauri::command]
pub fn read_pdf_ink(app: AppHandle, source_id: String, id: String) -> Result<Value, OpError> {
    read_pdf_list(&app, &source_id, &id, "ink")
}

#[tauri::command]
pub fn read_pdf_marks(app: AppHandle, source_id: String, id: String) -> Result<Value, OpError> {
    read_pdf_list(&app, &source_id, &id, "marks")
}

#[tauri::command]
pub fn save_pdf_marks(
    app: AppHandle,
    id: String,
    source_id: String,
    rel_path: String,
    marks: Value,
) -> Result<(), OpError> {
    save_pdf_list(&app, &id, &source_id, &rel_path, "marks", marks)
}

fn read_pdf_list(app: &AppHandle, source_id: &str, id: &str, key: &str) -> Result<Value, OpError> {
    let root = root_of(app, source_id)?;
    Ok(read_meta(&doc_dir(&root, id))
        .and_then(|m| m.fields.get(key).cloned())
        .unwrap_or_else(|| Value::Array(Vec::new())))
}

fn save_pdf_list(
    app: &AppHandle,
    id: &str,
    source_id: &str,
    rel_path: &str,
    key: &str,
    list: Value,
) -> Result<(), OpError> {
    let root = root_of(app, source_id)?;
    rewrite_meta(&root, id, rel_path, move |meta| {
        if let Some(obj) = meta.as_object_mut() {
            if list.as_array().is_some_and(|items| items.is_empty()) {
                obj.shift_remove(key);
            } else {
                obj.insert(key.to_string(), list);
            }
        }
    })
    .map_err(OpError::from)
}

/// saves a pdf's loose ink into its meta.json, making the doc folder if the pdf has none yet
#[tauri::command]
pub fn save_pdf_ink(
    app: AppHandle,
    id: String,
    source_id: String,
    rel_path: String,
    ink: Value,
) -> Result<(), OpError> {
    save_pdf_list(&app, &id, &source_id, &rel_path, "ink", ink)
}

#[tauri::command]
pub async fn read_pdf_text(
    app: AppHandle,
    source_id: String,
    id: String,
    rel_path: String,
) -> Result<Option<Vec<String>>, OpError> {
    let root = root_of(&app, &source_id)?;
    Ok(read_text(&root, &id, &rel_path))
}

#[tauri::command]
pub async fn save_pdf_text(
    app_data: State<'_, AppData>,
    app: AppHandle,
    id: String,
    source_id: String,
    rel_path: String,
    pages: Vec<String>,
) -> Result<(), OpError> {
    let root = root_of(&app, &source_id)?;
    index_pages(&app_data.db, &id, &pages)
        .await
        .map_err(OpError::from)?;
    write_text(&root, &id, &rel_path, pages).map_err(OpError::from)
}

#[tauri::command]
pub fn body_tags(body: String) -> Vec<String> {
    tag_mentions(&body)
}

#[tauri::command]
pub async fn strip_document_tag(
    app_data: State<'_, AppData>,
    app: AppHandle,
    id: String,
    source_id: String,
    rel_path: String,
    slug: String,
) -> Result<(), OpError> {
    let root = root_of(&app, &source_id)?;
    let full_path = resolve_in_source(&root, &rel_path).map_err(OpError::from)?;
    frontmatter::rewrite_document(&full_path, None, &|body| rewrite_tags(body, &slug, None))
        .map_err(OpError::from)?;
    let contents = std::fs::read_to_string(&full_path).map_err(OpError::from)?;
    let tags = metadata::tags(frontmatter::split_content(&contents).0.as_ref());
    sync_file_tags(&app_data.db, &id, &full_path, tags).await
}

#[tauri::command]
pub async fn rename_document(
    app_data: State<'_, AppData>,
    app: AppHandle,
    source_id: String,
    rel_path: String,
    new_name: String,
) -> Result<String, OpError> {
    validate_file_name(&new_name).map_err(|_| OpError::named("invalid_name", &new_name))?;

    let root = root_of(&app, &source_id)?;
    let old_full = resolve_in_source(&root, &rel_path).map_err(OpError::from)?;
    let new_rel = std::path::Path::new(&rel_path)
        .parent()
        .unwrap_or(std::path::Path::new(""))
        .join(&new_name)
        .to_string_lossy()
        .replace('\\', "/");
    let new_full = resolve_in_source(&root, &new_rel).map_err(OpError::from)?;

    if is_taken(&old_full, &new_full) {
        return Err(OpError::named("already_exists", &new_name));
    }
    std::fs::rename(&old_full, &new_full).map_err(OpError::from)?;

    let title = std::path::Path::new(&new_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(&new_name);

    let doc_id: Option<String> = sqlx::query_scalar(
        "UPDATE documents SET rel_path = ?1, title = ?2, mtime = ?3
         WHERE source_id = ?4 AND rel_path = ?5 AND deleted_at IS NULL
         RETURNING id",
    )
    .bind(&new_rel)
    .bind(title)
    .bind(mtime(&new_full))
    .bind(&source_id)
    .bind(&rel_path)
    .fetch_optional(&app_data.db)
    .await
    .map_err(OpError::from)?;
    if let Some(doc_id) = doc_id {
        repath_meta(&root, &doc_id, &new_rel).map_err(OpError::from)?;
    }

    Ok(new_rel)
}

#[tauri::command]
pub async fn save_document_meta(
    app_data: State<'_, AppData>,
    app: AppHandle,
    id: String,
    source_id: String,
    rel_path: String,
    created_at: Option<String>,
    updated_at: Option<String>,
) -> Result<i64, OpError> {
    let root = root_of(&app, &source_id)?;
    let full_path = resolve_in_source(&root, &rel_path).map_err(OpError::from)?;

    let c = created_at.clone();
    let u = updated_at.clone();
    metadata::rewrite(&root, &id, &rel_path, |meta| {
        if let Some(obj) = meta.as_object_mut() {
            if let Some(c) = &c {
                obj.insert(
                    "created_at".to_string(),
                    serde_json::Value::String(c.clone()),
                );
            }
            if let Some(u) = &u {
                obj.insert(
                    "updated_at".to_string(),
                    serde_json::Value::String(u.clone()),
                );
            }
        }
    })
    .map_err(OpError::from)?;

    let created_ms = created_at.as_deref().and_then(metadata::date_ms);
    let updated_ms = updated_at.as_deref().and_then(metadata::date_ms);
    let mtime = mtime(&full_path);

    sqlx::query(
        "UPDATE documents
         SET created_at = COALESCE(?1, created_at),
             updated_at = COALESCE(?2, updated_at),
             mtime = ?3
         WHERE id = ?4",
    )
    .bind(created_ms)
    .bind(updated_ms)
    .bind(mtime)
    .bind(&id)
    .execute(&app_data.db)
    .await
    .map_err(OpError::from)?;

    Ok(mtime)
}

/// moves a doc within or between sources
///
/// if the move occurs between sources, it rounds ups its refs
/// and moves/copies them over:
/// `if dest_source_id != source_id`
///
#[tauri::command]
pub async fn move_document(
    app_data: State<'_, AppData>,
    app: AppHandle,
    source_id: String,
    rel_path: String,
    new_rel_path: String,
    new_source_id: Option<String>,
) -> Result<(), OpError> {
    let dest_source_id = new_source_id.unwrap_or_else(|| source_id.clone());

    let root = root_of(&app, &source_id)?;
    let dest_source = root_of(&app, &dest_source_id)?;
    let old_full = resolve_in_source(&root, &rel_path).map_err(OpError::from)?;
    let new_full = resolve_in_source(&dest_source, &new_rel_path).map_err(OpError::from)?;

    move_file(&old_full, &new_full).map_err(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => {
            let leaf = new_rel_path.rsplit('/').next().unwrap_or(&new_rel_path);
            OpError::named("already_exists", leaf)
        }
        _ => OpError::from(e),
    })?;

    let doc_id: Option<String> = sqlx::query_scalar(
        "SELECT id FROM documents WHERE source_id = ?1 AND rel_path = ?2 AND deleted_at IS NULL",
    )
    .bind(&source_id)
    .bind(&rel_path)
    .fetch_optional(&app_data.db)
    .await
    .map_err(OpError::from)?;

    if let Some(doc_id) = doc_id {
        if dest_source_id != source_id {
            let _ = ensure_writable(&dest_source);
        }
        if let Err(e) = move_doc_dir(&root, &dest_source, &doc_id)
            .and_then(|_| repath_meta(&dest_source, &doc_id, &new_rel_path))
        {
            eprintln!("history move failed: {e}");
        }
        let mut assets: Vec<(String, bool)> = Vec::new();
        if dest_source_id != source_id {
            assets = sqlx::query_as(
                "SELECT a.rel_path, EXISTS(
                    SELECT 1 FROM asset_refs o JOIN documents d ON d.id = o.document_id
                    WHERE o.rel_path = a.rel_path AND d.source_id = ?1 AND o.document_id != ?2
                 ) FROM asset_refs a WHERE a.document_id = ?2",
            )
            .bind(&source_id)
            .bind(&doc_id)
            .fetch_all(&app_data.db)
            .await
            .map_err(OpError::from)?;
            sqlx::query("UPDATE documents SET source_id = ?1 WHERE id = ?2")
                .bind(&dest_source_id)
                .bind(&doc_id)
                .execute(&app_data.db)
                .await
                .map_err(OpError::from)?;
        }
        index_document(
            &app_data.db,
            &dest_source_id,
            &dest_source,
            &doc_id,
            &new_rel_path,
            1024,
        )
        .await
        .map_err(OpError::from)?;
        carry_assets(&root, &dest_source, &assets).map_err(OpError::from)?;
    }

    Ok(())
}

fn carry_assets(root: &Path, dest_root: &Path, assets: &[(String, bool)]) -> std::io::Result<()> {
    for (rel_path, shared) in assets {
        let Ok(src) = resolve_in_source(root, rel_path) else {
            continue;
        };
        if !src.is_file() {
            continue;
        }
        let dest = resolve_in_source(dest_root, rel_path)?;
        if dest.exists() {
            continue;
        }
        if *shared {
            if let Some(parent) = dest.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::copy(&src, &dest)?;
        } else {
            move_file(&src, &dest)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn delete_document(
    app_data: State<'_, AppData>,
    app: AppHandle,
    id: Option<String>,
    source_id: String,
    rel_path: String,
) -> Result<bool, OpError> {
    let root = root_of(&app, &source_id)?;
    let full_path = resolve_in_source(&root, &rel_path).map_err(OpError::from)?;

    if full_path.exists() {
        super::to_trash(&full_path)?;
    }
    let Some(id) = id else {
        return Ok(false);
    };

    if outlives_file(&doc_dir(&root, &id)) {
        sqlx::query("UPDATE documents SET deleted_at = ?1 WHERE id = ?2 AND source_id = ?3")
            .bind(chrono::Utc::now().timestamp_millis())
            .bind(&id)
            .bind(&source_id)
            .execute(&app_data.db)
            .await
            .map_err(OpError::from)?;
        return Ok(true);
    }
    touch_meta(&root, &id).map_err(OpError::from)?;

    let tag_ids: Vec<String> =
        sqlx::query_scalar("SELECT tag_id FROM document_tags WHERE document_id = ?1")
            .bind(&id)
            .fetch_all(&app_data.db)
            .await
            .map_err(OpError::from)?;

    // Drop the row + its tag links + FTS index
    sqlx::query("DELETE FROM document_tags WHERE document_id = ?1")
        .bind(&id)
        .execute(&app_data.db)
        .await
        .map_err(OpError::from)?;
    sqlx::query(
        "DELETE FROM documents_fts WHERE rowid = (SELECT rowid FROM documents WHERE id = ?1)",
    )
    .bind(&id)
    .execute(&app_data.db)
    .await
    .map_err(OpError::from)?;
    sqlx::query("DELETE FROM documents WHERE id = ?1")
        .bind(&id)
        .execute(&app_data.db)
        .await
        .map_err(OpError::from)?;

    for tag_id in &tag_ids {
        sqlx::query(
            "DELETE FROM tags WHERE id = ?1
             AND id NOT IN (SELECT tag_id FROM document_tags)",
        )
        .bind(tag_id)
        .execute(&app_data.db)
        .await
        .map_err(OpError::from)?;
    }

    Ok(false)
}

#[cfg(test)]
mod carry_assets_tests {
    use super::carry_assets;
    use std::fs;

    #[test]
    fn moves_sole_refs_and_copies_shared_ones() {
        let tmp = std::env::temp_dir().join(format!("ls-carry-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let a = tmp.join("a");
        let b = tmp.join("b");
        fs::create_dir_all(a.join("assets")).unwrap();
        fs::create_dir_all(b.join("assets")).unwrap();
        fs::write(a.join("assets/sole.png"), b"sole").unwrap();
        fs::write(a.join("assets/shared.png"), b"shared").unwrap();
        fs::write(a.join("assets/taken.png"), b"mine").unwrap();
        fs::write(b.join("assets/taken.png"), b"theirs").unwrap();

        carry_assets(
            &a,
            &b,
            &[
                ("assets/sole.png".into(), false),
                ("assets/shared.png".into(), true),
                ("assets/taken.png".into(), false),
                ("assets/missing.png".into(), false),
            ],
        )
        .unwrap();

        assert!(!a.join("assets/sole.png").exists());
        assert_eq!(fs::read(b.join("assets/sole.png")).unwrap(), b"sole");
        assert_eq!(fs::read(a.join("assets/shared.png")).unwrap(), b"shared");
        assert_eq!(fs::read(b.join("assets/shared.png")).unwrap(), b"shared");
        assert_eq!(fs::read(a.join("assets/taken.png")).unwrap(), b"mine");
        assert_eq!(fs::read(b.join("assets/taken.png")).unwrap(), b"theirs");
        let _ = fs::remove_dir_all(&tmp);
    }
}
