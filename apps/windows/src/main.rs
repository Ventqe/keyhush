//! keyhush for Windows: native desktop entry point.
//!
//! In release builds on Windows this uses the GUI subsystem, so no console
//! window opens behind the app. Debug builds keep the console for errors.

#![cfg_attr(all(not(debug_assertions), windows), windows_subsystem = "windows")]

use eframe::egui;

fn main() -> eframe::Result<()> {
    let mut viewport = egui::ViewportBuilder::default()
        .with_title("keyhush")
        .with_app_id("keyhush")
        .with_inner_size([1120.0, 800.0])
        .with_min_inner_size([900.0, 620.0]);

    if let Some(icon) = keyhush::app::window_icon() {
        viewport = viewport.with_icon(icon);
    }

    let options = eframe::NativeOptions {
        viewport,
        ..Default::default()
    };

    eframe::run_native(
        "keyhush",
        options,
        Box::new(|cc| Ok(Box::new(keyhush::app::KeyhushApp::new(cc)))),
    )
}
