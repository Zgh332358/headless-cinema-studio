mod host;
mod keychain;

use host::{HostConnectionInfo, HostHealthPayload, ManagedHost};
use std::sync::Mutex;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};

struct AppState {
    host: Mutex<Option<ManagedHost>>,
}

#[tauri::command]
fn get_host_connection(state: State<'_, AppState>) -> Result<HostConnectionInfo, String> {
    let mut guard = state.host.lock().map_err(|_| "Host state lock poisoned")?;
    // Always reconcile with live host.json in case hc-host restarted with a new Bearer token
    if let Some(rec) = host::read_host_record() {
        if let Some(health) = host::probe_health(&rec.host, rec.port) {
            if health.pid.is_none() || health.pid == Some(rec.pid) {
                let fresh = HostConnectionInfo {
                    base_url: format!("http://{}:{}", rec.host, rec.port),
                    token: rec.token,
                    pid: rec.pid,
                    port: rec.port,
                    version: rec.version,
                    managed: guard.as_ref().map(|h| h.info.managed && h.info.pid == rec.pid).unwrap_or(false),
                };
                if let Some(ref mut managed) = *guard {
                    managed.info = fresh.clone();
                }
                return Ok(fresh);
            }
        }
    }
    guard
        .as_ref()
        .map(|h| h.info.clone())
        .ok_or_else(|| "hc-host 尚未就绪".to_string())
}

#[tauri::command]
fn get_host_health(state: State<'_, AppState>) -> Result<Option<HostHealthPayload>, String> {
    let guard = state.host.lock().map_err(|_| "Host state lock poisoned")?;
    let Some(ref h) = *guard else {
        return Ok(None);
    };
    Ok(host::probe_health("127.0.0.1", h.info.port))
}

#[tauri::command]
fn pick_directory(title: Option<String>) -> Option<String> {
    let mut dlg = rfd::FileDialog::new();
    if let Some(t) = title {
        dlg = dlg.set_title(&t);
    }
    dlg.pick_folder()
        .map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
fn save_api_key(service_key: String, secret: String) -> Result<(), String> {
    keychain::save_secret(&service_key, &secret)
}

#[tauri::command]
fn load_api_key(service_key: String) -> Result<Option<String>, String> {
    keychain::load_secret(&service_key)
}

#[tauri::command]
fn delete_api_key(service_key: String) -> Result<(), String> {
    keychain::delete_secret(&service_key)
}

fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

pub fn run() {
    tauri::Builder::default()
        .manage(AppState {
            host: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            get_host_connection,
            get_host_health,
            pick_directory,
            save_api_key,
            load_api_key,
            delete_api_key,
        ])
        .setup(|app| {
            let handle = app.handle().clone();

            // 1. Discover existing hc-host or spawn bundled/system Node hc-host
            let mut init_script = String::new();
            let mut tray_tooltip = "无头影棚 · Headless Cinema Studio".to_string();

            match host::ensure_host_running(&handle) {
                Ok(managed) => {
                    let base_json = serde_json::to_string(&managed.info.base_url)
                        .unwrap_or_else(|_| "\"http://127.0.0.1:3777\"".to_string());
                    let token_json = serde_json::to_string(&managed.info.token)
                        .unwrap_or_else(|_| "\"\"".to_string());
                    init_script = format!(
                        "window.__HC_HOST__ = {{ baseUrl: {base_json}, token: {token_json} }};"
                    );
                    tray_tooltip = format!(
                        "无头影棚 · hc-host :{} (PID {})",
                        managed.info.port, managed.info.pid
                    );
                    if let Ok(mut guard) = handle.state::<AppState>().host.lock() {
                        *guard = Some(managed);
                    }
                }
                Err(err) => {
                    eprintln!("[desktop] Failed to start hc-host: {err}");
                }
            }

            // 2. Build main window with injected host credentials & close-to-tray behavior
            let mut builder = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::App("index.html".into()),
            )
            .title("无头影棚 · Headless Cinema Studio")
            .inner_size(1440.0, 900.0)
            .min_inner_size(1080.0, 680.0);

            if !init_script.is_empty() {
                builder = builder.initialization_script(&init_script);
            }

            let window = builder.build()?;
            let win_clone = window.clone();
            window.on_window_event(move |event| {
                // Closing the window minimizes to system tray; NEVER kills running hc-host renders!
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = win_clone.hide();
                }
            });

            // 3. System Tray (Left-click restore, Right-click menu)
            let item_open = MenuItemBuilder::with_id("open", "打开影棚").build(app)?;
            let item_status = MenuItemBuilder::with_id("status", "查看 Host 状态").build(app)?;
            let item_hide =
                MenuItemBuilder::with_id("hide", "仅关窗口（后台继续渲染）").build(app)?;
            let item_quit =
                MenuItemBuilder::with_id("quit", "完全退出并停止 Host").build(app)?;

            let tray_menu = MenuBuilder::new(app)
                .items(&[&item_open, &item_status, &item_hide, &item_quit])
                .build()?;

            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .menu(&tray_menu)
                .tooltip(&tray_tooltip)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                })
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => show_main_window(app),
                    "status" => {
                        let status_line = if let Ok(guard) = app.state::<AppState>().host.lock() {
                            if let Some(ref h) = *guard {
                                let ok = host::probe_health("127.0.0.1", h.info.port).is_some();
                                format!(
                                    "无头影棚 · hc-host :{} (PID {}) · {}",
                                    h.info.port,
                                    h.info.pid,
                                    if ok { "运行正常" } else { "离线" }
                                )
                            } else {
                                "无头影棚 · hc-host 未连接".to_string()
                            }
                        } else {
                            "无头影棚 · 状态不可用".to_string()
                        };
                        if let Some(tray) = app.tray_by_id("main-tray") {
                            let _ = tray.set_tooltip(Some(&status_line));
                        }
                        show_main_window(app);
                    }
                    "hide" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.hide();
                        }
                    }
                    "quit" => {
                        if let Ok(mut guard) = app.state::<AppState>().host.lock() {
                            host::stop_managed_host(&mut guard);
                        }
                        app.exit(0);
                    }
                    _ => {}
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            tray_builder.build(app)?;

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Headless Cinema Studio desktop application")
        .run(|_app_handle, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen {
                has_visible_windows,
                ..
            } = _event
            {
                if !has_visible_windows {
                    show_main_window(_app_handle);
                }
            }
        });
}
