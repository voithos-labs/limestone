use std::collections::HashMap;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_fs::FsExt;
use uuid::Uuid;

use crate::commands::history_commands::forget_sync;
use crate::services::fs::{clean_location, merge_source, repath_meta, resolve_in_source};
use crate::services::{self, dot_get, JsonSettingsStore, Source, SourceRecord, Sources};
use crate::AppData;

fn sources_store(app: &AppHandle) -> JsonSettingsStore {
    JsonSettingsStore {
        path: app.path().app_data_dir().unwrap().join("sources.json"),
        default_json: None,
    }
}

fn load_sources_file(app: &AppHandle) -> Sources {
    let mut data = sources_store(app).load::<Sources>().unwrap_or_default();
    data.sources
        .sort_by_key(|v| std::cmp::Reverse(v.accessed_at));
    data
}

pub(crate) fn load_sources(app: &AppHandle) -> Vec<Source> {
    load_sources_file(app)
        .sources
        .into_iter()
        .map(|record| {
            let config = services::load_source_config(&record.path).unwrap_or_default();
            Source::from_parts(record, config)
        })
        .collect()
}

fn save_source_config(source: &Source) -> Result<(), String> {
    if !source.path.is_dir() {
        return Err("source unavailable".to_string());
    }
    services::save_source_config(&source.path, &source.config()).map_err(|e| e.to_string())
}

// todo: could probably cache sources to avoid reading the sources.json file on every save
pub(crate) fn source_root(app: &AppHandle, source_id: &str) -> Result<PathBuf, String> {
    load_sources(app)
        .into_iter()
        .find(|s| s.id.to_string() == source_id)
        .map(|s| s.path)
        .ok_or_else(|| "source not found".to_string())
}

pub(crate) fn find_source(app: &AppHandle, id: Uuid) -> Result<Source, String> {
    load_sources(app)
        .into_iter()
        .find(|s| s.id == id)
        .ok_or_else(|| "source not found".to_string())
}

fn frontmatter_buffer_size(app_data: &AppData) -> usize {
    let settings = app_data.settings.read().unwrap();
    dot_get(&settings, "indexing.frontmatter_read_buffer_size")
        .and_then(|v| v.as_u64())
        .unwrap_or(512) as usize
}

pub(crate) async fn run_reconcile(
    app_handle: AppHandle,
    source: Source,
    pool: sqlx::SqlitePool,
    fm_buf_size: usize,
) {
    let source_id = source.id.to_string();
    let scan = app_handle
        .state::<AppData>()
        .scans
        .lock()
        .unwrap()
        .entry(source_id.clone())
        .or_default()
        .clone();
    let _running = scan.lock().await;
    if find_source(&app_handle, source.id).is_err() {
        return;
    }
    let renames = app_handle
        .state::<AppData>()
        .renames
        .lock()
        .unwrap()
        .remove(&source_id)
        .unwrap_or_default();
    let (changed, skipped) =
        services::reconcile_source(&source, &pool, &["md", "pdf"], fm_buf_size, &renames)
            .await
            .unwrap_or_else(|e| {
                eprintln!("reconcile failed: {e}");
                Default::default()
            });
    let _ = app_handle.emit(
        "source-reconciled",
        crate::Reconciled {
            source_id: &source_id,
            skipped,
            unreachable: !source.path.is_dir(),
        },
    );
    crate::commands::history_commands::sweep_expired(&app_handle, &pool, &source).await;
    crate::commands::history_commands::sweep_orphans(&app_handle, &pool, &source).await;
    if let Err(e) = services::index_fts(&pool, &source, changed).await {
        eprintln!("FTS indexing failed: {e}");
    }
    let _ = app_handle.emit("source-indexed", &source_id);
}

fn spawn_reconcile(app: &AppHandle, source: &Source, app_data: &AppData) {
    tauri::async_runtime::spawn(run_reconcile(
        app.clone(),
        source.clone(),
        app_data.db.clone(),
        frontmatter_buffer_size(app_data),
    ));
}

#[tauri::command]
pub fn reconcile_source(
    app: AppHandle,
    app_data: State<'_, AppData>,
    id: Uuid,
) -> Result<(), String> {
    let source = find_source(&app, id)?;
    spawn_reconcile(&app, &source, &app_data);
    Ok(())
}

fn save_sources_file(app: &AppHandle, data: &Sources) -> Result<(), String> {
    sources_store(app).save(data).map_err(|e| e.to_string())
}

/// Canonicalize if possible, otherwise fall back to the cleaned path.
fn normalize_path(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// Check that `candidate` is neither equal to, nor an ancestor of, nor a
/// descendant of any existing source path.
fn check_source_conflict(candidate: &Path, existing: &[SourceRecord]) -> Result<(), String> {
    let candidate_norm = normalize_path(candidate);
    for source in existing {
        let existing_norm = normalize_path(&source.path);
        if candidate_norm == existing_norm {
            return Err(format!("\"{}\" is already a source", source.title));
        }
        if candidate_norm.starts_with(&existing_norm) {
            return Err(format!(
                "Folder is nested inside existing source \"{}\"",
                source.title
            ));
        }
        if existing_norm.starts_with(&candidate_norm) {
            return Err(format!(
                "Folder contains existing source \"{}\"",
                source.title
            ));
        }
    }
    Ok(())
}

#[tauri::command]
pub fn create_source(
    app: AppHandle,
    app_data: State<AppData>,
    path: String,
    title: String,
    note_location: Option<String>,
    asset_location: Option<String>,
    id: Option<Uuid>,
) -> Result<Source, String> {
    let candidate = PathBuf::from(&path);
    let mut data = load_sources_file(&app);
    check_source_conflict(&candidate, &data.sources)?;
    if let Some(existing) = data.sources.iter().find(|s| Some(s.id) == id) {
        return Err(format!("\"{}\" is already this source", existing.title));
    }

    let mut source = services::create_source(Some(title), candidate, note_location, asset_location)
        .map_err(|e| e.to_string())?;
    if let Some(id) = id {
        source.id = id;
    }

    // add fs access to new source dir
    let _ = app.fs_scope().allow_directory(&source.path, true);
    let _ = app
        .asset_protocol_scope()
        .allow_directory(&source.path, true);

    save_source_config(&source)?;
    data.sources.push(source.record());
    save_sources_file(&app, &data)?;

    spawn_reconcile(&app, &source, &app_data);

    Ok(source)
}

#[tauri::command]
pub fn get_sources(app: AppHandle) -> Vec<Source> {
    load_sources(&app)
}

#[tauri::command]
pub fn check_sources(app: AppHandle) -> Vec<(String, bool)> {
    load_sources(&app)
        .into_iter()
        .map(|s| (s.id.to_string(), s.path.is_dir()))
        .collect()
}

fn folded(path: &Path) -> String {
    path.to_string_lossy()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_lowercase()
}

fn dropbox_roots(home: &Path) -> Vec<PathBuf> {
    let mut roots = vec![home.join("Dropbox")];
    let files = ["APPDATA", "LOCALAPPDATA"]
        .iter()
        .filter_map(|v| std::env::var_os(v))
        .map(|dir| PathBuf::from(dir).join("Dropbox").join("info.json"))
        .chain([home.join(".dropbox").join("info.json")]);
    for file in files {
        let Ok(text) = std::fs::read_to_string(file) else {
            continue;
        };
        let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) else {
            continue;
        };
        for account in json.as_object().into_iter().flat_map(|o| o.values()) {
            if let Some(path) = account.get("path").and_then(|p| p.as_str()) {
                roots.push(PathBuf::from(path));
            }
        }
    }
    roots
}

#[tauri::command(async)]
pub fn external_sync(path: String) -> Option<&'static str> {
    let dir = Path::new(&path);
    if [".tmp.driveupload", ".tmp.drivedownload"]
        .iter()
        .any(|m| dir.join(m).is_dir())
    {
        return Some("Google Drive");
    }
    let here = folded(dir);
    let under = |root: &Path| {
        let root = folded(root);
        !root.is_empty() && (here == root || here.starts_with(&format!("{root}/")))
    };
    if ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"]
        .iter()
        .filter_map(|v| std::env::var_os(v))
        .any(|root| under(Path::new(&root)))
    {
        return Some("OneDrive");
    }
    let mut parts = here.split('/');
    if parts.next().is_some_and(|d| d.ends_with(':'))
        && parts
            .next()
            .is_some_and(|d| d == "my drive" || d == "shared drives")
    {
        return Some("Google Drive");
    }
    let home = PathBuf::from(std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?);
    if under(&home.join("iCloudDrive")) || under(&home.join("Library").join("Mobile Documents")) {
        return Some("iCloud Drive");
    }
    if dropbox_roots(&home).iter().any(|root| under(root)) {
        return Some("Dropbox");
    }
    let mounts = folded(&home.join("Library").join("CloudStorage"));
    let mount = here.strip_prefix(&format!("{mounts}/"))?;
    [
        ("onedrive", "OneDrive"),
        ("googledrive", "Google Drive"),
        ("dropbox", "Dropbox"),
        ("box", "Box"),
    ]
    .iter()
    .find(|(prefix, _)| mount.starts_with(prefix))
    .map(|(_, name)| *name)
}

#[tauri::command]
pub fn is_empty_dir(path: String) -> bool {
    match std::fs::read_dir(&path) {
        Ok(mut entries) => entries.next().is_none(),
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

#[tauri::command]
pub fn get_source_by_id(app: AppHandle, id: Uuid) -> Option<Source> {
    load_sources(&app).into_iter().find(|v| v.id == id)
}

#[tauri::command]
pub fn update_source(
    app: AppHandle,
    id: Uuid,
    note_location: String,
    asset_location: String,
) -> Result<(), String> {
    let note_location = clean_location(&note_location).map_err(|e| e.to_string())?;
    let asset_location = clean_location(&asset_location).map_err(|e| e.to_string())?;

    let mut source = find_source(&app, id)?;
    source.note_location = note_location;
    source.asset_location = asset_location;
    save_source_config(&source)
}

#[tauri::command]
pub fn update_source_path(app: AppHandle, id: Uuid, path: String) -> Result<(), String> {
    let candidate = PathBuf::from(&path);
    if !candidate.is_dir() {
        return Err("folder not found".to_string());
    }
    let mut data = load_sources_file(&app);
    let others: Vec<SourceRecord> = data
        .sources
        .iter()
        .filter(|s| s.id != id)
        .cloned()
        .collect();
    check_source_conflict(&candidate, &others)?;
    let source = data
        .sources
        .iter_mut()
        .find(|s| s.id == id)
        .ok_or_else(|| "source not found".to_string())?;
    source.path = candidate;
    let _ = app.fs_scope().allow_directory(&source.path, true);
    let _ = app
        .asset_protocol_scope()
        .allow_directory(&source.path, true);
    save_sources_file(&app, &data)
}

#[tauri::command(async)]
pub fn move_source(
    app: AppHandle,
    id: Uuid,
    path: PathBuf,
    joining: Option<Uuid>,
    guest: bool,
) -> Result<(), super::OpError> {
    let mut data = load_sources_file(&app);
    let others: Vec<SourceRecord> = data
        .sources
        .iter()
        .filter(|s| s.id != id && Some(s.id) != joining)
        .cloned()
        .collect();
    check_source_conflict(&path, &others).map_err(|_| super::OpError::new("other"))?;
    let source = data
        .sources
        .iter_mut()
        .find(|s| s.id == id)
        .ok_or_else(|| super::OpError::new("source_missing"))?;
    let (from, to) = (normalize_path(&source.path), normalize_path(&path));
    if !from.is_dir() {
        return Err(super::OpError::new("source_missing"));
    }
    if to.starts_with(&from) || from.starts_with(&to) {
        return Err(super::OpError::new("other"));
    }
    merge_source(&source.path, &path, &id.to_string(), guest)?;
    source.path = path;
    let _ = app.fs_scope().allow_directory(&source.path, true);
    let _ = app
        .asset_protocol_scope()
        .allow_directory(&source.path, true);
    save_sources_file(&app, &data).map_err(|_| super::OpError::new("other"))
}

#[tauri::command]
pub fn set_source_synced(
    app: AppHandle,
    id: Uuid,
    synced: bool,
    account: Option<String>,
) -> Result<(), String> {
    let mut data = load_sources_file(&app);
    let source = data
        .sources
        .iter_mut()
        .find(|s| s.id == id)
        .ok_or_else(|| "source not found".to_string())?;
    source.synced = synced;
    source.account = account;
    if synced && source.path.is_dir() {
        let dir = source.path.join(".limestone");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        std::fs::write(dir.join(SYNCED_FILE), id.to_string()).map_err(|e| e.to_string())?;
    }
    save_sources_file(&app, &data)
}

#[tauri::command]
pub async fn reroll_source(
    app: AppHandle,
    app_data: State<'_, AppData>,
    id: Uuid,
) -> Result<HashMap<String, String>, String> {
    let scan = app_data
        .scans
        .lock()
        .unwrap()
        .entry(id.to_string())
        .or_default()
        .clone();
    let _running = scan.lock().await;
    let root = find_source(&app, id)?.path;
    if !root.is_dir() {
        return Err("source unavailable".to_string());
    }
    forget_sync(&root).map_err(|e| e.to_string())?;
    let new = Uuid::new_v4();
    let ids = services::reroll_ids(&app_data.db, &root, &id.to_string(), &new.to_string())
        .await
        .map_err(|e| e.to_string())?;

    let mut data = load_sources_file(&app);
    if let Some(source) = data.sources.iter_mut().find(|s| s.id == id) {
        source.id = new;
        source.synced = false;
    }
    if data.default_source_id == Some(id) {
        data.default_source_id = Some(new);
    }
    save_sources_file(&app, &data)?;
    Ok(ids)
}

const SYNCED_FILE: &str = "synced";

#[tauri::command]
pub fn is_source_folder(path: String, id: Uuid) -> bool {
    let marker = Path::new(&path).join(".limestone").join(SYNCED_FILE);
    std::fs::read_to_string(marker).is_ok_and(|text| text.trim() == id.to_string())
}

#[tauri::command]
pub async fn touch_source(
    app: AppHandle,
    app_data: State<'_, AppData>,
    id: Uuid,
) -> Result<(), String> {
    let mut data = load_sources_file(&app);
    let now = chrono::Utc::now();
    if let Some(s) = data.sources.iter_mut().find(|s| s.id == id) {
        s.accessed_at = now;
    }
    save_sources_file(&app, &data)?;

    sqlx::query("UPDATE sources SET accessed_at = ?1 WHERE id = ?2")
        .bind(now.timestamp_millis())
        .bind(id.to_string())
        .execute(&app_data.db)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn delete_source(
    app: AppHandle,
    app_data: State<'_, AppData>,
    id: Uuid,
) -> Result<(), String> {
    sqlx::query(
        "DELETE FROM documents_fts WHERE rowid IN (SELECT rowid FROM documents WHERE source_id = ?1)",
    )
    .bind(id.to_string())
    .execute(&app_data.db)
    .await
    .map_err(|e| e.to_string())?;

    sqlx::query("DELETE FROM sources WHERE id = ?1")
        .bind(id.to_string())
        .execute(&app_data.db)
        .await
        .map_err(|e| e.to_string())?;

    services::cleanup_orphan_tags(&app_data.db)
        .await
        .map_err(|e| e.to_string())?;

    let mut data = load_sources_file(&app);
    data.sources.retain(|s| s.id != id);
    if data.default_source_id == Some(id) {
        data.default_source_id = None;
    }
    save_sources_file(&app, &data)?;

    Ok(())
}

#[tauri::command(async)]
pub fn trash_folder(path: PathBuf) -> Result<(), super::OpError> {
    if !path.is_dir() {
        return Ok(());
    }
    super::to_trash(&path)
}

#[tauri::command]
pub fn list_dirs(path: String) -> Vec<String> {
    let root = PathBuf::from(&path);
    let mut out = Vec::new();
    collect_dirs(&root, &root, 0, &mut out);
    out.sort();
    out
}

fn collect_dirs(root: &Path, dir: &Path, depth: usize, out: &mut Vec<String>) {
    if depth >= 6 || out.len() >= 500 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        if let Ok(rel) = p.strip_prefix(root) {
            out.push(rel.to_string_lossy().replace('\\', "/"));
        }
        collect_dirs(root, &p, depth + 1, out);
    }
}

pub(crate) use super::OpError as FolderOpError;

fn folder_leaf(rel_dir: &str) -> &str {
    rel_dir.rsplit('/').next().unwrap_or(rel_dir)
}

fn validate_folder_path(rel_dir: &str) -> Result<(), FolderOpError> {
    match rel_dir
        .split('/')
        .find(|s| s.is_empty() || s.starts_with('.'))
    {
        Some(seg) => Err(FolderOpError::named("invalid_name", seg)),
        None => Ok(()),
    }
}

#[tauri::command]
pub async fn create_folder(
    app: AppHandle,
    app_data: State<'_, AppData>,
    source_id: String,
    rel_dir: String,
) -> Result<String, FolderOpError> {
    validate_folder_path(&rel_dir)?;
    let root = source_root(&app, &source_id).map_err(|_| FolderOpError::new("source_missing"))?;
    let full = resolve_in_source(&root, &rel_dir)
        .map_err(|_| FolderOpError::named("invalid_name", folder_leaf(&rel_dir)))?;
    std::fs::create_dir_all(&full).map_err(|e| FolderOpError::io(&e))?;

    let mut tx = app_data
        .db
        .begin()
        .await
        .map_err(|_| FolderOpError::new("other"))?;
    let mut id = String::new();
    let mut path_acc = String::new();
    for seg in rel_dir.split('/') {
        if !path_acc.is_empty() {
            path_acc.push('/');
        }
        path_acc.push_str(seg);
        id = services::upsert_folder(&mut tx, &source_id, &path_acc)
            .await
            .map_err(|_| FolderOpError::new("other"))?;
    }
    tx.commit().await.map_err(|_| FolderOpError::new("other"))?;
    Ok(id)
}

#[tauri::command]
pub async fn move_folder(
    app: AppHandle,
    app_data: State<'_, AppData>,
    source_id: String,
    old_rel_dir: String,
    new_rel_dir: String,
) -> Result<(), FolderOpError> {
    validate_folder_path(&new_rel_dir)?;
    if new_rel_dir == old_rel_dir || new_rel_dir.starts_with(&format!("{old_rel_dir}/")) {
        return Err(FolderOpError::new("into_itself"));
    }
    let root = source_root(&app, &source_id).map_err(|_| FolderOpError::new("source_missing"))?;
    let old_full = resolve_in_source(&root, &old_rel_dir)
        .map_err(|_| FolderOpError::named("not_found", folder_leaf(&old_rel_dir)))?;
    let new_full = resolve_in_source(&root, &new_rel_dir)
        .map_err(|_| FolderOpError::named("invalid_name", folder_leaf(&new_rel_dir)))?;
    if !old_full.is_dir() {
        return Err(FolderOpError::named("not_found", folder_leaf(&old_rel_dir)));
    }
    let same_entry = new_full.exists() // check different against actual fs
        && std::fs::canonicalize(&old_full).ok() == std::fs::canonicalize(&new_full).ok();
    if new_full.exists() && !same_entry {
        return Err(FolderOpError::named(
            "already_exists",
            folder_leaf(&new_rel_dir),
        ));
    }
    if !new_full.parent().is_some_and(|p| p.is_dir()) {
        return Err(FolderOpError::new("not_found"));
    }
    let old_prefix = format!("{old_rel_dir}/");
    let under: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, rel_path FROM documents
         WHERE source_id = ?1 AND deleted_at IS NULL AND substr(rel_path, 1, length(?2)) = ?2",
    )
    .bind(&source_id)
    .bind(&old_prefix)
    .fetch_all(&app_data.db)
    .await
    .unwrap_or_default();
    std::fs::rename(&old_full, &new_full).map_err(|e| FolderOpError::io(&e))?;
    let moved: Vec<(String, String, String)> = under
        .into_iter()
        .map(|(id, rel)| {
            let new_rel = format!("{new_rel_dir}/{}", &rel[old_prefix.len()..]);
            (id, rel, new_rel)
        })
        .collect();
    if let Err(e) = repath_rows(&app_data.db, &source_id, &moved).await {
        eprintln!("folder move repath failed: {e}");
    }
    for (id, _, new_rel) in &moved {
        if let Err(e) = repath_meta(&root, id, new_rel) {
            eprintln!("meta repath failed: {e}");
        }
    }

    let uuid = Uuid::parse_str(&source_id).map_err(|_| FolderOpError::new("source_missing"))?;
    let source = find_source(&app, uuid).map_err(|_| FolderOpError::new("source_missing"))?;
    run_reconcile(
        app.clone(),
        source,
        app_data.db.clone(),
        frontmatter_buffer_size(&app_data),
    )
    .await;
    Ok(())
}

async fn repath_rows(
    db: &sqlx::SqlitePool,
    source_id: &str,
    moved: &[(String, String, String)],
) -> sqlx::Result<()> {
    let mut tx = db.begin().await?;
    for (id, _, new_rel) in moved {
        sqlx::query("UPDATE documents SET rel_path = ?1 WHERE id = ?2")
            .bind(new_rel)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        services::sync_folders(&mut tx, source_id, id, new_rel).await?;
    }
    tx.commit().await
}

/// The folder goes to the OS trash, never straight to nothing: a folder holds work the reader
/// can't easily rebuild, and the trash is the undo. The reconcile afterwards drops its rows.
#[tauri::command]
pub async fn delete_folder(
    app: AppHandle,
    app_data: State<'_, AppData>,
    source_id: String,
    rel_dir: String,
) -> Result<(), FolderOpError> {
    if rel_dir.is_empty() {
        return Err(FolderOpError::new("invalid_name"));
    }
    validate_folder_path(&rel_dir)?;
    let root = source_root(&app, &source_id).map_err(|_| FolderOpError::new("source_missing"))?;
    let full = resolve_in_source(&root, &rel_dir)
        .map_err(|_| FolderOpError::named("not_found", folder_leaf(&rel_dir)))?;
    if !full.is_dir() {
        return Err(FolderOpError::named("not_found", folder_leaf(&rel_dir)));
    }
    super::to_trash(&full)?;

    let uuid = Uuid::parse_str(&source_id).map_err(|_| FolderOpError::new("source_missing"))?;
    let source = find_source(&app, uuid).map_err(|_| FolderOpError::new("source_missing"))?;
    run_reconcile(
        app.clone(),
        source,
        app_data.db.clone(),
        frontmatter_buffer_size(&app_data),
    )
    .await;
    Ok(())
}

#[tauri::command]
pub async fn restore_folder(
    app: AppHandle,
    app_data: State<'_, AppData>,
    source_id: String,
    rel_dir: String,
) -> Result<(), FolderOpError> {
    if rel_dir.is_empty() {
        return Err(FolderOpError::new("invalid_name"));
    }
    validate_folder_path(&rel_dir)?;
    let root = source_root(&app, &source_id).map_err(|_| FolderOpError::new("source_missing"))?;
    let full = resolve_in_source(&root, &rel_dir)
        .map_err(|_| FolderOpError::named("not_found", folder_leaf(&rel_dir)))?;
    if full.exists() {
        return Err(FolderOpError::named(
            "already_exists",
            folder_leaf(&rel_dir),
        ));
    }
    restore_from_trash(&full)?;

    let uuid = Uuid::parse_str(&source_id).map_err(|_| FolderOpError::new("source_missing"))?;
    let source = find_source(&app, uuid).map_err(|_| FolderOpError::new("source_missing"))?;
    run_reconcile(
        app.clone(),
        source,
        app_data.db.clone(),
        frontmatter_buffer_size(&app_data),
    )
    .await;
    Ok(())
}

#[cfg(any(windows, target_os = "linux"))]
fn restore_from_trash(full: &Path) -> Result<(), FolderOpError> {
    let leaf = full
        .file_name()
        .ok_or_else(|| FolderOpError::new("not_found"))?;
    let parent = full
        .parent()
        .and_then(|p| p.canonicalize().ok())
        .ok_or_else(|| FolderOpError::new("not_found"))?;
    let item = trash::os_limited::list()
        .map_err(|_| FolderOpError::new("other"))?
        .into_iter()
        .filter(|i| i.name.as_os_str() == leaf)
        .filter(|i| i.original_parent.canonicalize().ok().as_deref() == Some(parent.as_path()))
        .max_by_key(|i| i.time_deleted)
        .ok_or_else(|| FolderOpError::new("not_found"))?;
    trash::os_limited::restore_all([item]).map_err(|e| match e {
        trash::Error::RestoreCollision { .. } => FolderOpError::new("already_exists"),
        trash::Error::CouldNotAccess { .. } => FolderOpError::new("permission"),
        _ => FolderOpError::new("other"),
    })
}

#[cfg(not(any(windows, target_os = "linux")))]
fn restore_from_trash(_full: &Path) -> Result<(), FolderOpError> {
    Err(FolderOpError::new("unsupported"))
}

#[tauri::command]
pub fn make_dir(path: String, rel: String) -> Result<(), String> {
    let dir = resolve_in_source(Path::new(&path), &rel).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn remove_empty_dirs(path: String, rel: String) -> Result<(), String> {
    let root = Path::new(&path);
    let mut dir = resolve_in_source(root, &rel).map_err(|e| e.to_string())?;
    while dir != root && dir.starts_with(root) && std::fs::remove_dir(&dir).is_ok() {
        if !dir.pop() {
            break;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn get_default_source_id(app: AppHandle) -> Option<Uuid> {
    let data = load_sources_file(&app);
    data.default_source_id
        .filter(|id| data.sources.iter().any(|s| s.id == *id))
}

#[tauri::command]
pub fn set_default_source(app: AppHandle, id: Option<Uuid>) -> Result<(), String> {
    let mut data = load_sources_file(&app);
    if let Some(id) = id {
        if !data.sources.iter().any(|s| s.id == id) {
            return Err("source not found".to_string());
        }
    }
    data.default_source_id = id;
    save_sources_file(&app, &data)
}
