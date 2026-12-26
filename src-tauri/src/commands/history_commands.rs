use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

use crate::commands::source_commands::find_source;
use crate::services::fs::{
    atomic_write, doc_dir, docs_root, has_history, move_dir, newest_change_ms, read_meta,
    rewrite_meta, set_meta_sync, set_meta_theirs, write_meta, DocMeta, META_FILE,
};
use crate::services::Source;
use crate::AppData;

pub(crate) const DELETED_RETENTION_DAYS: &str = "sources.deleted_retention_days";

fn component_ok(c: &str) -> bool {
    !c.is_empty()
        && c.len() <= 128
        && c != "."
        && c != ".."
        && c.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b'_')
}

fn is_chunk(name: &str) -> bool {
    name.len() == 64 && name.bytes().all(|b| b.is_ascii_hexdigit())
}

fn source_root(app: &AppHandle, source_id: &str) -> Result<PathBuf, String> {
    let id = Uuid::parse_str(source_id).map_err(|e| e.to_string())?;
    let source = find_source(app, id)?;
    if !source.path.is_dir() {
        return Err("source unavailable".to_string());
    }
    Ok(source.path)
}

fn dir_of(root: &Path, doc_id: &str) -> Result<PathBuf, String> {
    if !component_ok(doc_id) {
        return Err(format!("invalid history doc id: {doc_id:?}"));
    }
    Ok(doc_dir(root, doc_id))
}

pub(crate) fn ensure_writable(source_path: &Path) -> Result<(), String> {
    crate::services::fs::ensure_writable(source_path).map_err(|e| e.to_string())
}

pub(crate) fn move_doc_dir(old_root: &Path, new_root: &Path, doc_id: &str) -> std::io::Result<()> {
    let from = doc_dir(old_root, doc_id);
    if old_root == new_root || !from.is_dir() {
        return Ok(());
    }
    move_dir(&from, &doc_dir(new_root, doc_id))
}

#[tauri::command(async)]
pub fn history_load(
    app: AppHandle,
    source_id: String,
    doc_id: String,
) -> Result<Vec<(String, String)>, String> {
    let dir = dir_of(&source_root(&app, &source_id)?, &doc_id)?;
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };
    let mut out = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !is_chunk(&name) {
            continue;
        }
        let bytes = fs::read(entry.path()).map_err(|e| e.to_string())?;
        out.push((name, B64.encode(bytes)));
    }
    Ok(out)
}

#[tauri::command]
pub async fn history_append(
    app_data: State<'_, AppData>,
    app: AppHandle,
    source_id: String,
    doc_id: String,
    hash: String,
    data: String,
) -> Result<(), String> {
    if !is_chunk(&hash) {
        return Err(format!("invalid history change hash: {hash:?}"));
    }
    let root = source_root(&app, &source_id)?;
    ensure_writable(&root)?;
    let dir = dir_of(&root, &doc_id)?;
    let bytes = B64.decode(data.as_bytes()).map_err(|e| e.to_string())?;
    atomic_write(&dir.join(hash), &bytes).map_err(|e| e.to_string())?;
    ensure_meta(&app_data.db, &dir, &doc_id).await
}

async fn ensure_meta(pool: &sqlx::SqlitePool, dir: &Path, doc_id: &str) -> Result<(), String> {
    if !dir.join(META_FILE).exists() {
        if let Some(meta) = seed_meta(pool, doc_id).await? {
            write_meta(dir, &meta).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command(async)]
pub fn history_copy(
    app: AppHandle,
    source_id: String,
    doc_id: String,
    new_source_id: String,
    new_doc_id: String,
) -> Result<(), String> {
    let from = dir_of(&source_root(&app, &source_id)?, &doc_id)?;
    let root = source_root(&app, &new_source_id)?;
    ensure_writable(&root)?;
    let to = dir_of(&root, &new_doc_id)?;
    fs::create_dir_all(&to).map_err(|e| e.to_string())?;
    for entry in fs::read_dir(&from).into_iter().flatten().flatten() {
        if is_chunk(&entry.file_name().to_string_lossy()) {
            fs::copy(entry.path(), to.join(entry.file_name())).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command(async)]
pub fn history_pack(
    app: AppHandle,
    source_id: String,
    doc_id: String,
    hash: String,
    data: String,
    replaces: Vec<String>,
) -> Result<(), String> {
    let root = source_root(&app, &source_id)?;
    ensure_writable(&root)?;
    let dir = dir_of(&root, &doc_id)?;
    let bytes = B64.decode(data.as_bytes()).map_err(|e| e.to_string())?;
    replace_chunks(&dir, &hash, &bytes, &replaces)
}

fn replace_chunks(dir: &Path, hash: &str, bytes: &[u8], replaces: &[String]) -> Result<(), String> {
    if !is_chunk(hash) || !replaces.iter().all(|name| is_chunk(name)) {
        return Err("invalid history change hash".to_string());
    }
    atomic_write(&dir.join(hash), bytes).map_err(|e| e.to_string())?;
    for name in replaces.iter().filter(|name| *name != hash) {
        match fs::remove_file(dir.join(name)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
            _ => {}
        }
    }
    Ok(())
}

async fn seed_meta(pool: &sqlx::SqlitePool, doc_id: &str) -> Result<Option<DocMeta>, String> {
    let row: Option<(String, i64)> =
        sqlx::query_as("SELECT rel_path, created_at FROM documents WHERE id = ?1")
            .bind(doc_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?;
    Ok(row.map(|(rel_path, created_at)| DocMeta {
        rel_path,
        created_at,
        ..Default::default()
    }))
}

#[derive(serde::Serialize)]
pub struct DocSync {
    sync: Value,
    theirs: Vec<String>,
    page: Value,
}

fn page_of(meta: &DocMeta) -> Value {
    meta.fields.get("page").cloned().unwrap_or_default()
}

#[tauri::command(async)]
pub fn page_style_load(app: AppHandle, source_id: String, doc_id: String) -> Result<Value, String> {
    let dir = dir_of(&source_root(&app, &source_id)?, &doc_id)?;
    Ok(read_meta(&dir)
        .map(|meta| page_of(&meta))
        .unwrap_or_default())
}

#[tauri::command]
pub async fn page_style_save(
    app_data: State<'_, AppData>,
    app: AppHandle,
    source_id: String,
    doc_id: String,
    rel_path: String,
    style: Value,
) -> Result<(), String> {
    let root = source_root(&app, &source_id)?;
    ensure_writable(&root)?;
    let dir = dir_of(&root, &doc_id)?;
    ensure_meta(&app_data.db, &dir, &doc_id).await?;
    rewrite_meta(&root, &doc_id, &rel_path, |fields| {
        if let Some(obj) = fields.as_object_mut() {
            if style.as_object().is_none_or(|s| s.is_empty()) {
                obj.shift_remove("page");
            } else {
                obj.insert("page".to_string(), style);
            }
        }
    })
    .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn sync_load(app: AppHandle, source_id: String) -> Result<HashMap<String, DocSync>, String> {
    let root = source_root(&app, &source_id)?;
    let mut out = HashMap::new();
    for entry in fs::read_dir(docs_root(&root))
        .into_iter()
        .flatten()
        .flatten()
    {
        let Some(meta) = read_meta(&entry.path()) else {
            continue;
        };
        let page = page_of(&meta);
        if !meta.sync.is_null() || !meta.theirs.is_empty() || !page.is_null() {
            let id = entry.file_name().to_string_lossy().into_owned();
            let DocMeta { sync, theirs, .. } = meta;
            out.insert(id, DocSync { sync, theirs, page });
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn sync_save(
    app_data: State<'_, AppData>,
    app: AppHandle,
    source_id: String,
    doc_id: String,
    sync: Value,
) -> Result<(), String> {
    let root = source_root(&app, &source_id)?;
    ensure_writable(&root)?;
    let dir = dir_of(&root, &doc_id)?;
    let seed = if dir.join(META_FILE).exists() {
        None
    } else {
        seed_meta(&app_data.db, &doc_id).await?
    };
    set_meta_sync(&dir, seed, sync).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn sync_theirs_save(
    app: AppHandle,
    source_id: String,
    doc_id: String,
    rel_path: String,
    created_at: i64,
    theirs: Vec<String>,
) -> Result<(), String> {
    let root = source_root(&app, &source_id)?;
    ensure_writable(&root)?;
    let seed = DocMeta {
        rel_path,
        created_at,
        ..Default::default()
    };
    set_meta_theirs(&dir_of(&root, &doc_id)?, seed, theirs).map_err(|e| e.to_string())
}

fn epoch_file(root: &Path) -> PathBuf {
    root.join(".limestone").join("epoch")
}

#[tauri::command(async)]
pub fn sync_epoch(app: AppHandle, source_id: String) -> Result<i64, String> {
    let path = epoch_file(&source_root(&app, &source_id)?);
    Ok(fs::read_to_string(path)
        .ok()
        .and_then(|text| text.trim().parse().ok())
        .unwrap_or(0))
}

#[tauri::command]
pub fn sync_reset(app: AppHandle, source_id: String, epoch: i64) -> Result<(), String> {
    let root = source_root(&app, &source_id)?;
    ensure_writable(&root)?;
    for entry in fs::read_dir(docs_root(&root))
        .into_iter()
        .flatten()
        .flatten()
    {
        if read_meta(&entry.path()).is_some_and(|meta| !meta.sync.is_null()) {
            set_meta_sync(&entry.path(), None, Value::Null).map_err(|e| e.to_string())?;
        }
    }
    let _ = fs::remove_file(folders_file(&root));
    let _ = fs::remove_file(purged_file(&root));
    let _ = fs::remove_file(assets_file(&root));
    atomic_write(&epoch_file(&root), epoch.to_string().as_bytes()).map_err(|e| e.to_string())
}

pub(crate) fn forget_sync(root: &Path) -> std::io::Result<()> {
    for entry in fs::read_dir(docs_root(root))
        .into_iter()
        .flatten()
        .flatten()
    {
        if let Some(meta) = read_meta(&entry.path()) {
            let sync = Value::Null;
            let theirs = Vec::new();
            write_meta(
                &entry.path(),
                &DocMeta {
                    sync,
                    theirs,
                    ..meta
                },
            )?;
        }
    }
    for file in [
        folders_file,
        purged_file,
        assets_file,
        share_file,
        epoch_file,
    ] {
        let _ = fs::remove_file(file(root));
    }
    Ok(())
}

fn folders_file(root: &Path) -> PathBuf {
    root.join(".limestone").join("folders.json")
}

#[tauri::command]
pub fn sync_folders_load(app: AppHandle, source_id: String) -> Result<Value, String> {
    let path = folders_file(&source_root(&app, &source_id)?);
    Ok(fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(Value::Null))
}

#[tauri::command]
pub fn sync_folders_save(app: AppHandle, source_id: String, state: Value) -> Result<(), String> {
    let root = source_root(&app, &source_id)?;
    ensure_writable(&root)?;
    let path = folders_file(&root);
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec(&state).map_err(|e| e.to_string())?;
    atomic_write(&path, &bytes).map_err(|e| e.to_string())
}

fn share_file(root: &Path) -> PathBuf {
    root.join(".limestone").join("share.json")
}

#[tauri::command(async)]
pub fn share_load(app: AppHandle, source_id: String) -> Result<Value, String> {
    let path = share_file(&source_root(&app, &source_id)?);
    Ok(fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(Value::Null))
}

#[tauri::command]
pub fn share_save(app: AppHandle, source_id: String, state: Value) -> Result<(), String> {
    let root = source_root(&app, &source_id)?;
    ensure_writable(&root)?;
    let path = share_file(&root);
    if state.is_null() {
        return match fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        };
    }
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec(&state).map_err(|e| e.to_string())?;
    atomic_write(&path, &bytes).map_err(|e| e.to_string())
}

fn assets_file(root: &Path) -> PathBuf {
    root.join(".limestone").join("assets.json")
}

#[tauri::command]
pub fn sync_assets(app: AppHandle, source_id: String) -> Result<Value, String> {
    let path = assets_file(&source_root(&app, &source_id)?);
    Ok(fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_else(|| Value::Object(Default::default())))
}

#[tauri::command]
pub fn sync_assets_save(app: AppHandle, source_id: String, state: Value) -> Result<(), String> {
    let root = source_root(&app, &source_id)?;
    ensure_writable(&root)?;
    let path = assets_file(&root);
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec(&state).map_err(|e| e.to_string())?;
    atomic_write(&path, &bytes).map_err(|e| e.to_string())
}

static PURGED_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn purged_file(root: &Path) -> PathBuf {
    root.join(".limestone").join("purged.json")
}

fn read_purged(root: &Path) -> serde_json::Map<String, Value> {
    fs::read(purged_file(root))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn set_purged(root: &Path, doc_id: &str, sync: Option<Value>) -> Result<(), String> {
    let _guard = PURGED_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut purged = read_purged(root);
    match sync {
        Some(sync) => purged.insert(doc_id.to_string(), sync),
        None => purged.remove(doc_id),
    };
    let path = purged_file(root);
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec(&purged).map_err(|e| e.to_string())?;
    atomic_write(&path, &bytes).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn sync_purged_load(app: AppHandle, source_id: String) -> Result<Value, String> {
    Ok(Value::Object(read_purged(&source_root(&app, &source_id)?)))
}

#[tauri::command]
pub fn sync_purged_set(
    app: AppHandle,
    source_id: String,
    doc_id: String,
    sync: Option<Value>,
) -> Result<(), String> {
    set_purged(&source_root(&app, &source_id)?, &doc_id, sync)
}

#[tauri::command]
pub fn history_remove(app: AppHandle, source_id: String, doc_id: String) -> Result<(), String> {
    let dir = dir_of(&source_root(&app, &source_id)?, &doc_id)?;
    match fs::remove_dir_all(&dir) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn history_move(
    app: AppHandle,
    source_id: String,
    new_source_id: String,
    doc_id: String,
) -> Result<(), String> {
    if !component_ok(&doc_id) {
        return Err(format!("invalid history doc id: {doc_id:?}"));
    }
    let new_root = source_root(&app, &new_source_id)?;
    ensure_writable(&new_root)?;
    move_doc_dir(&source_root(&app, &source_id)?, &new_root, &doc_id).map_err(|e| e.to_string())
}

#[derive(serde::Serialize, Clone)]
pub(crate) struct HistoryOrphan {
    pub doc_id: String,
    pub source_id: String,
    pub holder_source_id: String,
}

fn retention_days(app: &AppHandle) -> i64 {
    let app_data = app.state::<crate::AppData>();
    let settings = app_data.settings.read().unwrap();
    crate::services::dot_get(&settings, DELETED_RETENTION_DAYS)
        .and_then(|v| v.as_i64())
        .unwrap_or(30)
}

pub(crate) async fn sweep_expired(app: &AppHandle, pool: &sqlx::SqlitePool, source: &Source) {
    let days = retention_days(app);
    if days <= 0 {
        return;
    }
    let cutoff = chrono::Utc::now().timestamp_millis() - days * 24 * 60 * 60 * 1000;
    let expired: Vec<String> = match sqlx::query_scalar(
        "SELECT id FROM documents WHERE source_id = ?1 AND deleted_at < ?2",
    )
    .bind(source.id.to_string())
    .bind(cutoff)
    .fetch_all(pool)
    .await
    {
        Ok(ids) => ids,
        Err(e) => {
            eprintln!("deleted sweep failed: {e}");
            return;
        }
    };
    for id in expired {
        if let Err(e) = purge_row(pool, &source.path, &id).await {
            eprintln!("purge failed for {id}: {e}");
        }
    }
}

pub(crate) async fn purge_row(
    pool: &sqlx::SqlitePool,
    source_path: &Path,
    doc_id: &str,
) -> Result<(), String> {
    let dir = dir_of(source_path, doc_id)?;
    if let Some(sync) = read_meta(&dir).map(|m| m.sync).filter(|s| !s.is_null()) {
        set_purged(source_path, doc_id, Some(sync))?;
    }
    match fs::remove_dir_all(dir) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    sqlx::query(
        "DELETE FROM documents_fts WHERE rowid = (SELECT rowid FROM documents WHERE id = ?1)",
    )
    .bind(doc_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    sqlx::query("DELETE FROM documents WHERE id = ?1 AND deleted_at IS NOT NULL")
        .bind(doc_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    tx.commit().await.map_err(|e| e.to_string())
}

const LEGACY_PATH_KEY_NAMESPACE: Uuid = Uuid::from_u128(0x6c696d6573746f6e652d686973746f72);

fn legacy_path_key(rel_path: &str) -> String {
    Uuid::new_v5(
        &LEGACY_PATH_KEY_NAMESPACE,
        rel_path.to_lowercase().as_bytes(),
    )
    .to_string()
}

fn migrate_layout(root: &Path, rows: &[(String, String, i64)]) {
    let docs = docs_root(root);
    let legacy = root.join(".limestone").join("history");
    if legacy.is_dir() && fs::rename(&legacy, &docs).is_err() {
        for entry in fs::read_dir(&legacy).into_iter().flatten().flatten() {
            let _ = move_dir(&entry.path(), &docs.join(entry.file_name()));
        }
        let _ = fs::remove_dir_all(&legacy);
    }
    let by_path = docs.join("by-path");
    if !by_path.is_dir() {
        return;
    }
    for (id, rel_path, _) in rows {
        let keyed = by_path.join(legacy_path_key(rel_path));
        if keyed.is_dir() {
            let _ = move_dir(&keyed, &doc_dir(root, id));
        }
    }
    let _ = fs::remove_dir_all(&by_path);
}

pub(crate) async fn sweep_orphans(app: &AppHandle, pool: &sqlx::SqlitePool, source: &Source) {
    let source_id = source.id.to_string();
    let rows: Vec<(String, String, i64)> =
        match sqlx::query_as("SELECT id, rel_path, created_at FROM documents WHERE source_id = ?1")
            .bind(&source_id)
            .fetch_all(pool)
            .await
        {
            Ok(rows) => rows,
            Err(e) => {
                eprintln!("history sweep failed: {e}");
                return;
            }
        };
    migrate_layout(&source.path, &rows);
    let days = retention_days(app);
    let cutoff = chrono::Utc::now().timestamp_millis() - days * 24 * 60 * 60 * 1000;
    let live_by_path: HashMap<String, String> = sqlx::query_as(
        "SELECT rel_path, id FROM documents WHERE source_id = ?1 AND deleted_at IS NULL",
    )
    .bind(&source_id)
    .fetch_all(pool)
    .await
    .unwrap_or_default()
    .into_iter()
    .collect();
    let Ok(entries) = fs::read_dir(docs_root(&source.path)) else {
        return;
    };
    let own: HashMap<&str, (&str, i64)> = rows
        .iter()
        .map(|(id, rel, created)| (id.as_str(), (rel.as_str(), *created)))
        .collect();
    for entry in entries.flatten() {
        let doc_id = entry.file_name().to_string_lossy().into_owned();
        if Uuid::parse_str(&doc_id).is_err() || !entry.path().is_dir() {
            continue;
        }
        if let Some((rel_path, created_at)) = own.get(doc_id.as_str()) {
            // todo: switch to lazy-write (meta.json) for 1.0
            if !entry.path().join(META_FILE).exists() && has_history(&entry.path()) {
                let meta = DocMeta {
                    rel_path: rel_path.to_string(),
                    created_at: *created_at,
                    ..Default::default()
                };
                let _ = write_meta(&entry.path(), &meta);
            }
            continue;
        }
        let holder: Option<String> =
            sqlx::query_scalar("SELECT source_id FROM documents WHERE id = ?1")
                .bind(&doc_id)
                .fetch_optional(pool)
                .await
                .ok()
                .flatten();
        match holder {
            Some(holder_source_id) if holder_source_id == source_id => {}
            Some(holder_source_id) => {
                let _ = app.emit(
                    "history-orphan",
                    HistoryOrphan {
                        doc_id,
                        source_id: source_id.clone(),
                        holder_source_id,
                    },
                );
            }
            None => {
                let Some(meta) = read_meta(&entry.path()) else {
                    if !has_history(&entry.path()) {
                        let _ = fs::remove_dir_all(entry.path());
                    }
                    continue;
                };
                let occupant = live_by_path
                    .get(&meta.rel_path)
                    .map(|id| doc_dir(&source.path, id))
                    .filter(|dir| !dir.exists());
                if let Some(dir) = occupant {
                    let _ = move_dir(&entry.path(), &dir);
                    continue;
                }
                if !has_history(&entry.path()) {
                    if days > 0 && newest_change_ms(&entry.path()) < cutoff {
                        let _ = fs::remove_dir_all(entry.path());
                    }
                    continue;
                }
                let title = Path::new(&meta.rel_path)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("Untitled");
                let _ = sqlx::query(
                    "INSERT OR IGNORE INTO documents (id, source_id, rel_path, title, created_at, deleted_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                )
                .bind(&doc_id)
                .bind(&source_id)
                .bind(&meta.rel_path)
                .bind(title)
                .bind(meta.created_at)
                .bind(newest_change_ms(&entry.path()))
                .execute(pool)
                .await;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{legacy_path_key, migrate_layout, replace_chunks};
    use crate::services::fs::doc_dir;
    use std::fs;
    use std::path::PathBuf;

    fn sandbox(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("ls-history-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn packing_writes_the_pack_and_removes_only_what_it_replaces() {
        let dir = sandbox("pack");
        let name = |c: &str| c.repeat(64);
        for c in ["a", "b", "c"] {
            fs::write(dir.join(name(c)), c).unwrap();
        }
        fs::write(dir.join("meta.json"), "{}").unwrap();

        assert!(replace_chunks(&dir, &name("d"), b"p", &["meta.json".to_string()]).is_err());
        assert!(!dir.join(name("d")).exists());

        let replaces = [name("a"), name("b"), name("d"), name("e")];
        replace_chunks(&dir, &name("d"), b"pack", &replaces).unwrap();
        assert_eq!(fs::read(dir.join(name("d"))).unwrap(), b"pack");
        assert_eq!(fs::read(dir.join(name("c"))).unwrap(), b"c");
        assert!(dir.join("meta.json").exists());
        assert!(!dir.join(name("a")).exists() && !dir.join(name("b")).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_history_folds_into_docs_and_by_path_joins_its_row() {
        let root = sandbox("migrate");
        let legacy = root.join(".limestone").join("history");
        fs::create_dir_all(legacy.join("doc-1")).unwrap();
        fs::write(legacy.join("doc-1").join("h1"), b"one").unwrap();
        let keyed = legacy.join("by-path").join(legacy_path_key("Sub/N.md"));
        fs::create_dir_all(&keyed).unwrap();
        fs::write(keyed.join("h2"), b"two").unwrap();
        let stale = legacy.join("by-path").join(legacy_path_key("gone.md"));
        fs::create_dir_all(&stale).unwrap();

        let rows = vec![
            ("doc-1".to_string(), "a.md".to_string(), 1),
            ("doc-2".to_string(), "sub/n.md".to_string(), 2),
        ];
        migrate_layout(&root, &rows);

        assert!(!legacy.exists());
        assert_eq!(
            fs::read(doc_dir(&root, "doc-1").join("h1")).unwrap(),
            b"one"
        );
        assert_eq!(
            fs::read(doc_dir(&root, "doc-2").join("h2")).unwrap(),
            b"two"
        );
        assert!(!root.join(".limestone/docs/by-path").exists());

        migrate_layout(&root, &rows);
        assert_eq!(
            fs::read(doc_dir(&root, "doc-1").join("h1")).unwrap(),
            b"one"
        );
        let _ = fs::remove_dir_all(&root);
    }
}
