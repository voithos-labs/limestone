//! Shadow and rounded corners for the main window on Wayland.
//!
//! The page draws its own title bar, so the window is undecorated and GNOME gives it no frame. tao
//! already puts an empty GTK title bar on undecorated Wayland windows, so turning decorations on
//! there gets GTK's shadow and resize edges without a visible bar. X11 has no such title bar and
//! would get the window manager's instead, so it is left alone.

use gtk::gdk::WindowState;
use gtk::prelude::*;
use std::cell::Cell;
use std::rc::Rc;
use tauri::WebviewWindow;

// Copied from libadwaita's `window.csd`, so the window matches GNOME's own apps rather than the GTK3
// theme. Its inner highlight line can't be drawn here, under the page, so app.css has that half, and
// --window-radius there matches this one.
const CSS: &[u8] = b"
#limestone-main { background: transparent; }
#limestone-main decoration {
    border: none;
    border-radius: 15px;
    box-shadow: 0 0 14px 5px rgba(0, 0, 0, 0.15),
                0 0 5px 2px rgba(0, 0, 0, 0.10),
                0 0 0 1px rgba(0, 0, 0, 0.05);
}
#limestone-main decoration:backdrop {
    box-shadow: 0 0 14px 5px transparent,
                0 0 10px 5px rgba(0, 0, 0, 0.08),
                0 0 0 1px rgba(0, 0, 0, 0.05);
}
#limestone-main.tiled decoration,
#limestone-main.tiled-top decoration,
#limestone-main.tiled-right decoration,
#limestone-main.tiled-bottom decoration,
#limestone-main.tiled-left decoration {
    border-radius: 0;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.05), 0 0 0 20px transparent;
}
#limestone-main.maximized decoration,
#limestone-main.fullscreen decoration {
    border-radius: 0;
    box-shadow: none;
}
";

pub fn supported() -> bool {
    gtk::gdk::Display::default().is_some_and(|d| d.backend().is_wayland())
}

/// Tells the page whether to round its corners. Also run on page load, since a reload drops it.
pub fn sync_page(window: &WebviewWindow) {
    if let Some(state) = window
        .gtk_window()
        .ok()
        .and_then(|w| w.window())
        .map(|w| w.state())
    {
        set_page_corners(window, is_square(state));
    }
}

/// Call before the window is shown. Needs a window built with `transparent(true)`.
pub fn apply(window: &WebviewWindow) -> tauri::Result<()> {
    let gtk_window = window.gtk_window()?;

    let provider = gtk::CssProvider::new();
    if let Err(e) = provider.load_from_data(CSS) {
        eprintln!("window frame css failed to load: {e}");
    }
    if let Some(screen) = gtk::gdk::Screen::default() {
        gtk::StyleContext::add_provider_for_screen(
            &screen,
            &provider,
            gtk::STYLE_PROVIDER_PRIORITY_APPLICATION,
        );
    }
    gtk_window.set_widget_name("limestone-main");

    // transparent(true) sets this, and GTK skips drawing the shadow while it is on
    gtk_window.set_app_paintable(false);
    gtk_window.set_decorated(true);

    let window = window.clone();
    let last = Rc::new(Cell::new(None));
    gtk_window.connect_window_state_event(move |_, event| {
        let square = is_square(event.new_window_state());
        if last.replace(Some(square)) != Some(square) {
            set_page_corners(&window, square);
        }
        gtk::glib::Propagation::Proceed
    });
    Ok(())
}

fn is_square(state: WindowState) -> bool {
    state.intersects(
        WindowState::MAXIMIZED
            | WindowState::FULLSCREEN
            | WindowState::TILED
            | WindowState::TOP_TILED
            | WindowState::RIGHT_TILED
            | WindowState::BOTTOM_TILED
            | WindowState::LEFT_TILED,
    )
}

fn set_page_corners(window: &WebviewWindow, square: bool) {
    let corners = if square { "square" } else { "rounded" };
    let _ = window.eval(format!(
        "document.documentElement.dataset.windowCorners = '{corners}'"
    ));
}
