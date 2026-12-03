#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use industriova_engine::{
    catalog, Action, Catalog, ContractTerms, InvitationPreview, LocalPlayerProfile, Session,
    Snapshot,
};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{Manager, State};

struct Desktop {
    session: Mutex<Session>,
}

#[tauri::command]
fn game_catalog() -> &'static Catalog {
    catalog()
}

#[tauri::command]
fn game_snapshot(desktop: State<'_, Desktop>) -> Result<Snapshot, String> {
    let session = desktop.session.lock().map_err(|error| error.to_string())?;
    Ok(session.snapshot())
}

#[tauri::command]
fn game_action(desktop: State<'_, Desktop>, action: Action) -> Result<Snapshot, String> {
    desktop
        .session
        .lock()
        .map_err(|error| error.to_string())?
        .apply(action)
}

#[tauri::command]
fn player_profile(desktop: State<'_, Desktop>) -> Result<LocalPlayerProfile, String> {
    Ok(desktop
        .session
        .lock()
        .map_err(|error| error.to_string())?
        .player_profile())
}

#[tauri::command]
fn contract_quote(
    desktop: State<'_, Desktop>,
    kind: String,
    products: Vec<String>,
    group: bool,
) -> Result<ContractTerms, String> {
    desktop
        .session
        .lock()
        .map_err(|error| error.to_string())?
        .contract_quote(&kind, &products, group)
}

#[tauri::command]
fn invitation_preview(
    desktop: State<'_, Desktop>,
    group: String,
    query: String,
) -> Result<InvitationPreview, String> {
    desktop
        .session
        .lock()
        .map_err(|error| error.to_string())?
        .invitation_preview(&group, &query)
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let path = match std::env::var_os("INDUSTRIOVA_NEXT_SAVE_PATH") {
                Some(path) => path.into(),
                None => app.path().app_local_data_dir()?.join("company.sqlite"),
            };
            if let Some(parent) = path
                .parent()
                .filter(|parent| !parent.as_os_str().is_empty())
            {
                std::fs::create_dir_all(parent)?;
            }
            let session = Session::open(path).map_err(std::io::Error::other)?;
            app.manage(Desktop {
                session: Mutex::new(session),
            });
            let hidden_test = std::env::var_os("INDUSTRIOVA_NEXT_HIDDEN_TEST").as_deref()
                == Some(std::ffi::OsStr::new("1"));
            tauri::WebviewWindowBuilder::from_config(app.handle(), &app.config().app.windows[0])?
                .visible(!hidden_test)
                .build()?;
            let app = app.handle().clone();
            std::thread::spawn(move || {
                let mut previous = Instant::now();
                loop {
                    std::thread::sleep(Duration::from_millis(250));
                    let now = Instant::now();
                    let state = app.state::<Desktop>();
                    if let Ok(mut session) = state.session.lock() {
                        session.advance((now - previous).as_secs_f64());
                    }
                    previous = now;
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<Desktop>();
                let Ok(mut session) = state.session.lock() else {
                    return;
                };
                if let Err(error) = session.save() {
                    api.prevent_close();
                    session.report_save_error(error);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            game_catalog,
            game_snapshot,
            player_profile,
            game_action,
            contract_quote,
            invitation_preview
        ])
        .run(tauri::generate_context!())
        .expect("Industriova desktop runtime failed");
}
