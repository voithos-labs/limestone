use std::sync::Mutex;
use tauri::{App, AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_deep_link::DeepLinkExt;

#[derive(Default)]
pub struct OpenedLink(Mutex<Option<String>>);

pub fn receive_links(app: &App) {
    let first = app.deep_link().get_current().ok().flatten();
    let first = first.and_then(|urls| urls.last().map(|url| url.to_string()));
    app.manage(OpenedLink(Mutex::new(first)));
    let handle = app.handle().clone();
    app.deep_link().on_open_url(move |event| {
        if let Some(url) = event.urls().last() {
            *handle.state::<OpenedLink>().0.lock().unwrap() = Some(url.to_string());
            let _ = handle.emit("link-opened", ());
            focus_main(&handle);
        }
    });
}

pub fn focus_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[tauri::command]
pub fn take_opened_link(link: State<OpenedLink>) -> Option<String> {
    link.0.lock().unwrap().take()
}

#[tauri::command]
pub fn set_mica(window: WebviewWindow, enabled: bool, dark: bool, alt: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let result = if !enabled {
            window_vibrancy::clear_mica(&window)
        } else if alt {
            window_vibrancy::apply_tabbed(&window, Some(dark))
        } else {
            window_vibrancy::apply_mica(&window, Some(dark))
        };
        result.map_err(|e| e.to_string())
    }
    #[cfg(target_os = "macos")]
    {
        use tauri::Theme;
        use window_vibrancy::{NSVisualEffectMaterial, NSVisualEffectState};
        if !enabled {
            return window_vibrancy::clear_vibrancy(&window)
                .map(|_| ())
                .map_err(|e| e.to_string());
        }
        let theme = if dark { Theme::Dark } else { Theme::Light };
        window.set_theme(Some(theme)).map_err(|e| e.to_string())?;
        let material = if alt {
            NSVisualEffectMaterial::Sidebar
        } else {
            NSVisualEffectMaterial::UnderWindowBackground
        };
        window_vibrancy::apply_vibrancy(
            &window,
            material,
            Some(NSVisualEffectState::FollowsWindowActiveState),
            None,
        )
        .map_err(|e| e.to_string())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (window, dark, alt);
        if enabled {
            Err("translucency is only available on Windows and macOS".to_string())
        } else {
            Ok(())
        }
    }
}
