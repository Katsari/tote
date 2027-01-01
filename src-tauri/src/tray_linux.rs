use std::sync::Arc;

use ksni::blocking::TrayMethods;
use ksni::menu::{CheckmarkItem, MenuItem, StandardItem};
use tauri::AppHandle;
use tracing::warn;

use crate::error::{ToteError, ToteResult};
use crate::window::{WindowState, set_docked_with_tray_sync, show_main_window, toggle_main_window};

const TRAY_ICON_PNG: &[u8] = include_bytes!("../icons/tray-icon.png");

pub type LinuxTrayHandle = ksni::blocking::Handle<ToteLinuxTray>;

pub struct ToteLinuxTray {
    app: AppHandle,
    state: Arc<WindowState>,
    icon: Vec<ksni::Icon>,
}

/// Decodes a PNG into a StatusNotifierItem `ksni::Icon` in big-endian ARGB32 network byte order.
pub fn decode_png_to_argb32_icon(png_bytes: &[u8]) -> ToteResult<ksni::Icon> {
    let image = tauri::image::Image::from_bytes(png_bytes)
        .map_err(|err| ToteError::Window(format!("failed to decode tray icon PNG: {err}")))?;
    let width = i32::try_from(image.width())
        .map_err(|_| ToteError::Window("tray icon width exceeds i32".to_string()))?;
    let height = i32::try_from(image.height())
        .map_err(|_| ToteError::Window("tray icon height exceeds i32".to_string()))?;
    let rgba = image.rgba();
    let mut data = Vec::with_capacity(rgba.len());
    for px in rgba.as_chunks::<4>().0 {
        data.push(px[3]); // A
        data.push(px[0]); // R
        data.push(px[1]); // G
        data.push(px[2]); // B
    }
    Ok(ksni::Icon {
        width,
        height,
        data,
    })
}

impl ksni::Tray for ToteLinuxTray {
    fn id(&self) -> String {
        "tote-tray".to_string()
    }

    fn title(&self) -> String {
        "Tote".to_string()
    }

    fn icon_pixmap(&self) -> Vec<ksni::Icon> {
        self.icon.clone()
    }

    fn activate(&mut self, _x: i32, _y: i32, _xdg_token: Option<String>) {
        let _ = toggle_main_window(&self.app, &self.state);
    }

    fn secondary_activate(&mut self, _x: i32, _y: i32, _xdg_token: Option<String>) {
        let _ = toggle_main_window(&self.app, &self.state);
    }

    fn menu(&self) -> Vec<MenuItem<Self>> {
        vec![
            StandardItem {
                label: "Show Tote".to_string(),
                activate: Box::new(|this: &mut Self, _xdg_token| {
                    let _ = show_main_window(&this.app, &this.state);
                }),
                ..Default::default()
            }
            .into(),
            CheckmarkItem {
                label: "Keep Window Open".to_string(),
                checked: self.state.is_docked(),
                activate: Box::new(|this: &mut Self, _xdg_token| {
                    let next = !this.state.is_docked();
                    // ksni refreshes menu properties after activate returns; skip re-entrant handle.update.
                    let _ = set_docked_with_tray_sync(&this.app, &this.state, next, false);
                    if next {
                        let _ = show_main_window(&this.app, &this.state);
                    }
                }),
                ..Default::default()
            }
            .into(),
            MenuItem::Separator,
            StandardItem {
                label: "Quit".to_string(),
                activate: Box::new(|this: &mut Self, _xdg_token| {
                    this.app.exit(0);
                }),
                ..Default::default()
            }
            .into(),
        ]
    }
}

pub fn spawn_linux_tray(app: &AppHandle, state: Arc<WindowState>) -> Option<LinuxTrayHandle> {
    let icon = match decode_png_to_argb32_icon(TRAY_ICON_PNG) {
        Ok(icon) => vec![icon],
        Err(err) => {
            warn!(%err, "failed to decode Linux tray icon; continuing without icon pixmap");
            Vec::new()
        }
    };

    let tray = ToteLinuxTray {
        app: app.clone(),
        state,
        icon,
    };

    // Use assume_sni_available(true) so autostarting before Waybar/StatusNotifierWatcher
    // comes up (e.g. Omarchy/Hyprland login) or restarting Waybar keeps the tray alive
    // instead of failing permanently on startup.
    match tray.assume_sni_available(true).spawn() {
        Ok(handle) => Some(handle),
        Err(err) => {
            warn!(%err, "failed to register Linux StatusNotifierItem tray; continuing without tray");
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_icon_png_decodes_to_valid_argb32_pixmap() {
        let icon = decode_png_to_argb32_icon(TRAY_ICON_PNG).expect("tray icon PNG should decode");
        assert!(icon.width > 0);
        assert!(icon.height > 0);
        assert_eq!(
            icon.data.len(),
            (icon.width as usize) * (icon.height as usize) * 4
        );
    }
}
