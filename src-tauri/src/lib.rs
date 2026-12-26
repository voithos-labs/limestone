use serde::Serialize;
use serde_json::Value;
use sqlx::{AssertSqlSafe, SqlitePool};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};
use tauri::Manager;
use tauri_plugin_fs::FsExt;

mod commands;
#[cfg(target_os = "linux")]
mod linux_frame;
mod services;

const SCHEMA: &str = include_str!("../sql/schema.sql");
const SCHEMA_VERSION: i64 = 8;

pub async fn create_pool(
    path: &std::path::Path,
) -> Result<SqlitePool, Box<dyn std::error::Error + Send + Sync>> {
    let options = sqlx::sqlite::SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
        .synchronous(sqlx::sqlite::SqliteSynchronous::Normal);
    let pool = SqlitePool::connect_with(options).await?;
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&pool)
        .await?;
    if version != SCHEMA_VERSION {
        // rebuild db on schema version change
        sqlx::raw_sql(
            "DROP TABLE IF EXISTS documents_fts;
             DROP TABLE IF EXISTS asset_refs;
             DROP TABLE IF EXISTS document_tags;
             DROP TABLE IF EXISTS document_groups;
             DROP TABLE IF EXISTS documents;
             DROP TABLE IF EXISTS folders;
             DROP TABLE IF EXISTS tags;
             DROP TABLE IF EXISTS groups;
             DROP TABLE IF EXISTS sources;",
        )
        .execute(&pool)
        .await?;
    }
    sqlx::raw_sql(SCHEMA).execute(&pool).await?;
    sqlx::raw_sql(AssertSqlSafe(format!(
        "PRAGMA user_version = {SCHEMA_VERSION}"
    )))
    .execute(&pool)
    .await?;
    Ok(pool)
}

pub struct AppData {
    pub user: services::User,
    pub settings: RwLock<Value>,
    pub db: SqlitePool,
    pub bulk: services::BulkRunner,
    // only one scan at a time per soruce
    pub scans: Mutex<HashMap<String, Arc<tauri::async_runtime::Mutex<()>>>>,
    pub renames: Mutex<HashMap<String, Vec<(String, String)>>>,
}

#[derive(Serialize, Clone)]
pub(crate) struct Reconciled<'a> {
    pub source_id: &'a str,
    pub skipped: usize,
    pub unreachable: bool,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(all(desktop, not(debug_assertions)))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        commands::window_commands::focus_main(app)
    }));
    builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .register_uri_scheme_protocol("appasset", |ctx, request| {
            let not_found = || {
                tauri::http::Response::builder()
                    .status(404)
                    .body(Vec::new())
                    .unwrap()
            };
            let name = request.uri().path().trim_start_matches('/');
            if name.is_empty() || name.contains(['/', '\\', '%']) || name.contains("..") {
                return not_found();
            }
            let Ok(dir) = ctx.app_handle().path().app_data_dir() else {
                return not_found();
            };
            let file = dir.join("assets").join(name);
            let Ok(bytes) = std::fs::read(&file) else {
                return not_found();
            };
            let mime = match file
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .as_deref()
            {
                Some("png") => "image/png",
                Some("jpg") | Some("jpeg") => "image/jpeg",
                Some("webp") => "image/webp",
                Some("gif") => "image/gif",
                Some("avif") => "image/avif",
                Some("svg") => "image/svg+xml",
                _ => "application/octet-stream",
            };
            tauri::http::Response::builder()
                .status(200)
                .header("Content-Type", mime)
                .header("Cache-Control", "public, max-age=31536000, immutable")
                .header("Access-Control-Allow-Origin", "*")
                .body(bytes)
                .unwrap()
        })
        .setup(move |app| {
            commands::window_commands::receive_links(app);

            #[cfg(desktop)]
            {
                use tauri_plugin_window_state::StateFlags;
                app.handle().plugin(
                    tauri_plugin_window_state::Builder::default()
                        .with_state_flags(
                            StateFlags::all() - StateFlags::VISIBLE - StateFlags::DECORATIONS,
                        )
                        .build(),
                )?;
            }

            // Built here rather than from the config so the page can read the clipboard (menu
            // Paste): the config has no switch for it, and Windows prompts and Linux refuses without it.
            let main_config = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == "main")
                .ok_or("tauri.conf.json has no main window")?
                .clone();
            let main_builder =
                tauri::WebviewWindowBuilder::from_config(app.handle(), &main_config)?
                    .enable_clipboard_access();
            #[cfg(any(windows, target_os = "macos"))]
            let main_builder = main_builder.transparent(true);
            #[cfg(target_os = "linux")]
            let framed = linux_frame::supported();
            #[cfg(target_os = "linux")]
            let main_builder = if framed {
                main_builder
                    .transparent(true)
                    .on_page_load(|window, _| linux_frame::sync_page(&window))
            } else {
                main_builder
            };
            let main_window = main_builder.build()?;
            #[cfg(target_os = "linux")]
            if framed {
                linux_frame::apply(&main_window)?;
            }
            main_window.show()?;

            #[cfg(desktop)]
            {
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
                app.handle().plugin(tauri_plugin_process::init())?;
            }

            // ── Blocking Shi ─────────────────────────────────────────────────────────

            let global_data_path = app.path().app_data_dir()?;

            let cache_path = app.path().app_cache_dir()?;
            std::fs::create_dir_all(&cache_path)?;
            let db_path = cache_path.join("index.db");
            // start db load earlyl in bg, check back in a bit
            let db_handle = tauri::async_runtime::spawn(async move { create_pool(&db_path).await });

            let user_store = services::JsonSettingsStore {
                path: global_data_path.join("user.json"),
                default_json: None,
            };

            let user = user_store.load::<services::User>().unwrap_or_else(|| {
                let new_user = services::User::initialize();
                let _ = user_store.save(&new_user);
                new_user
            });

            // Load sources
            let sources = commands::source_commands::load_sources(app.handle());

            let assets_path = global_data_path.join("assets");
            std::fs::create_dir_all(&assets_path)?;
            let _ = app
                .asset_protocol_scope()
                .allow_directory(&assets_path, true);

            // Allow fs and asset access to all source dirs
            for source in &sources {
                let _ = app.fs_scope().allow_directory(&source.path, true);
                let _ = app
                    .asset_protocol_scope()
                    .allow_directory(&source.path, true);
            }

            let initial_settings = services::JsonSettingsStore::for_app(app.handle()).load_merged();

            let fm_buf_size =
                services::dot_get(&initial_settings, "indexing.frontmatter_read_buffer_size")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(512) as usize;

            // wait for db ready (probably done)
            let pool = tauri::async_runtime::block_on(db_handle)
                .unwrap_or_else(|e| panic!("db task panicked (bad): {e}"))
                .map_err(|e| {
                    Box::<dyn std::error::Error>::from(format!("failed to create db pool: {e}"))
                })?;

            let bulk = services::BulkRunner::new(global_data_path.join("bulk_ops.json"));

            app.manage(AppData {
                user,
                settings: RwLock::new(initial_settings),
                db: pool.clone(),
                bulk: bulk.clone(),
                scans: Mutex::default(),
                renames: Mutex::default(),
            });
            app.manage(commands::watch_commands::Watchers::default());

            #[cfg(all(windows, not(debug_assertions)))]
            if let Some(main) = app.get_webview_window("main") {
                main.with_webview(|webview| {
                    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
                    use windows_core::Interface;
                    let settings = unsafe {
                        webview
                            .controller()
                            .CoreWebView2()
                            .and_then(|core| core.Settings())
                    }
                    .and_then(|s| s.cast::<ICoreWebView2Settings3>());
                    if let Ok(settings) = settings {
                        let _ = unsafe { settings.SetAreBrowserAcceleratorKeysEnabled(false) };
                    }
                })?;
            }

            // ── Not Blocking!1 ───────────────────────────────────────────────────────

            let source_paths: std::collections::HashMap<String, std::path::PathBuf> = sources
                .iter()
                .map(|s| (s.id.to_string(), s.path.clone()))
                .collect();

            {
                let app_handle = app.handle().clone();
                let pool = pool.clone();
                let bulk = bulk.clone();
                let source_paths = source_paths.clone();
                tauri::async_runtime::spawn(async move {
                    bulk.resume(&pool, &app_handle, &source_paths).await;
                });
            }

            {
                let app_handle = app.handle().clone();
                let pool = pool.clone();
                tauri::async_runtime::spawn(async move {
                    let mut tasks = Vec::new();
                    for source in sources {
                        let app_handle = app_handle.clone();
                        let pool = pool.clone();
                        tasks.push(tauri::async_runtime::spawn(
                            commands::source_commands::run_reconcile(
                                app_handle,
                                source,
                                pool,
                                fm_buf_size,
                            ),
                        ));
                    }
                    for task in tasks {
                        let _ = task.await;
                    }
                    if let Err(e) = services::cleanup_orphan_tags(&pool).await {
                        eprintln!("tag cleanup failed: {e}");
                    }
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::source_commands::get_sources,
            commands::source_commands::is_empty_dir,
            commands::source_commands::external_sync,
            commands::source_commands::is_source_folder,
            commands::source_commands::get_source_by_id,
            commands::source_commands::update_source,
            commands::source_commands::create_source,
            commands::source_commands::delete_source,
            commands::source_commands::trash_folder,
            commands::source_commands::move_source,
            commands::source_commands::touch_source,
            commands::source_commands::set_source_synced,
            commands::source_commands::reroll_source,
            commands::source_commands::get_default_source_id,
            commands::source_commands::set_default_source,
            commands::source_commands::list_dirs,
            commands::source_commands::make_dir,
            commands::source_commands::remove_empty_dirs,
            commands::source_commands::create_folder,
            commands::source_commands::move_folder,
            commands::source_commands::delete_folder,
            commands::source_commands::restore_folder,
            commands::source_commands::reconcile_source,
            commands::source_commands::check_sources,
            commands::source_commands::update_source_path,
            commands::watch_commands::set_watched_paths,
            commands::settings_commands::get_app_info,
            commands::settings_commands::list_fonts,
            commands::settings_commands::get_setting,
            commands::settings_commands::get_all_settings,
            commands::settings_commands::get_default_settings,
            commands::settings_commands::set_setting_global,
            commands::settings_commands::reset_setting_global,
            commands::settings_commands::reset_all_settings,
            commands::settings_commands::get_secret,
            commands::settings_commands::set_secret,
            commands::settings_commands::delete_secret,
            commands::spelling_commands::read_spelling_words,
            commands::spelling_commands::add_spelling_word,
            commands::window_commands::set_mica,
            commands::window_commands::take_opened_link,
            commands::document_commands::read_document,
            commands::document_commands::read_document_bytes,
            commands::document_commands::write_document,
            commands::document_commands::body_files,
            commands::document_commands::copy_body_files,
            commands::document_commands::rename_document,
            commands::document_commands::move_document,
            commands::document_commands::save_document_meta,
            commands::document_commands::set_document_tags,
            commands::document_commands::set_document_properties,
            commands::document_commands::strip_body_tag,
            commands::document_commands::read_document_tags,
            commands::document_commands::file_digest,
            commands::document_commands::read_pdf_ink,
            commands::document_commands::save_pdf_ink,
            commands::document_commands::read_pdf_marks,
            commands::document_commands::save_pdf_marks,
            commands::document_commands::read_pdf_text,
            commands::document_commands::save_pdf_text,
            commands::document_commands::body_tags,
            commands::document_commands::strip_document_tag,
            commands::document_commands::delete_document,
            commands::document_commands::restore_document,
            commands::document_commands::purge_document,
            commands::bulk_ops_commands::bulk_set_view_field,
            commands::bulk_ops_commands::bulk_rename_view_field,
            commands::bulk_ops_commands::bulk_rename_view_option,
            commands::bulk_ops_commands::bulk_remove_view_field,
            commands::bulk_ops_commands::bulk_rename_view_key,
            commands::bulk_ops_commands::bulk_remove_view_key,
            commands::bulk_ops_commands::bulk_rename_tag,
            commands::bulk_ops_commands::bulk_remove_tag,
            commands::bulk_ops_commands::bulk_rewrite_links,
            commands::db_commands::sql_select,
            commands::db_commands::sql_execute,
            commands::asset_commands::import_global_asset,
            commands::asset_commands::import_global_asset_bytes,
            commands::asset_commands::import_source_asset,
            commands::asset_commands::import_source_asset_bytes,
            commands::asset_commands::delete_source_asset,
            commands::asset_commands::asset_stat,
            commands::asset_commands::asset_times,
            commands::asset_commands::asset_upload,
            commands::asset_commands::asset_download,
            commands::asset_commands::asset_set_aside,
            commands::history_commands::history_load,
            commands::history_commands::history_append,
            commands::history_commands::history_copy,
            commands::history_commands::history_pack,
            commands::history_commands::history_remove,
            commands::history_commands::history_move,
            commands::history_commands::sync_load,
            commands::history_commands::sync_save,
            commands::history_commands::sync_folders_load,
            commands::history_commands::sync_folders_save,
            commands::history_commands::share_load,
            commands::history_commands::share_save,
            commands::history_commands::sync_assets,
            commands::history_commands::sync_assets_save,
            commands::history_commands::sync_theirs_save,
            commands::history_commands::page_style_load,
            commands::history_commands::page_style_save,
            commands::history_commands::sync_epoch,
            commands::history_commands::sync_reset,
            commands::history_commands::sync_purged_load,
            commands::history_commands::sync_purged_set,
            commands::view_commands::view_file_read,
            commands::view_commands::view_file_write,
            commands::view_commands::view_file_remove,
            commands::view_commands::app_views_read,
            commands::view_commands::app_view_write,
            commands::view_commands::app_view_remove,
            commands::view_commands::account_sync_read,
            commands::view_commands::account_sync_write,
            commands::asset_commands::asset_move,
            commands::asset_commands::global_asset_size,
            commands::asset_commands::global_asset_upload,
            commands::asset_commands::global_asset_download,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
