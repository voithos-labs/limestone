use crate::services::{dot_get, JsonSettingsStore};
use crate::AppData;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, State};

#[derive(Serialize)]
pub struct AppInfo {
    pub device_key: String,
    pub version: String,
}

#[tauri::command]
pub fn get_app_info(app: AppHandle, app_data: State<AppData>) -> AppInfo {
    AppInfo {
        device_key: app_data.user.device_key.to_string(),
        version: app.package_info().version.to_string(),
    }
}

#[tauri::command(async)]
pub fn list_fonts() -> Vec<String> {
    let mut db = fontdb::Database::new();
    db.load_system_fonts();
    let has_letters = |id| {
        db.with_face_data(id, |data, index| {
            ttf_parser::Face::parse(data, index).is_ok_and(|face| face.glyph_index('a').is_some())
        })
        .unwrap_or(false)
    };
    let mut names: Vec<String> = db
        .faces()
        .filter(|face| has_letters(face.id))
        .filter_map(|face| face.families.first().map(|(name, _)| name.clone()))
        .filter(|name| !name.starts_with('.'))
        .collect();
    names.sort_by_key(|name| name.to_lowercase());
    names.dedup();
    names
}

#[tauri::command]
pub fn get_setting(app_data: State<AppData>, key: String) -> Option<Value> {
    dot_get(&app_data.settings.read().unwrap(), &key).cloned()
}

#[tauri::command]
pub fn get_all_settings(app_data: State<AppData>) -> Value {
    app_data.settings.read().unwrap().clone()
}

#[tauri::command]
pub fn get_default_settings(app: AppHandle) -> Value {
    JsonSettingsStore::for_app(&app).load_defaults()
}

#[tauri::command]
pub fn set_setting_global(
    app: AppHandle,
    app_data: State<AppData>,
    key: String,
    value: Value,
) -> Result<(), String> {
    let store = JsonSettingsStore::for_app(&app);
    store.set_global(&key, value).map_err(|e| e.to_string())?;
    *app_data.settings.write().unwrap() = store.load_merged();
    Ok(())
}

#[tauri::command]
pub fn reset_setting_global(
    app: AppHandle,
    app_data: State<AppData>,
    key: String,
) -> Result<(), String> {
    let store = JsonSettingsStore::for_app(&app);
    store.remove_global(&key).map_err(|e| e.to_string())?;
    *app_data.settings.write().unwrap() = store.load_merged();
    Ok(())
}

#[tauri::command]
pub fn reset_all_settings(app: AppHandle, app_data: State<AppData>) -> Result<(), String> {
    let store = JsonSettingsStore::for_app(&app);
    store.clear_global().map_err(|e| e.to_string())?;
    *app_data.settings.write().unwrap() = store.load_merged();
    Ok(())
}

fn secret_entry(app: &AppHandle, name: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(&app.config().identifier, name).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn get_secret(app: AppHandle, name: String) -> Result<Option<String>, String> {
    match secret_entry(&app, &name)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command(async)]
pub fn set_secret(app: AppHandle, name: String, value: String) -> Result<(), String> {
    secret_entry(&app, &name)?
        .set_password(&value)
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn delete_secret(app: AppHandle, name: String) -> Result<(), String> {
    match secret_entry(&app, &name)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}
