//! Only one copy of the GM app works on a data folder at a time (ADR-0007). Each copy keeps the
//! whole Campaign in memory and writes whole documents, so a second one would erase the first
//! one's work.

use std::error::Error;
use std::fs::{File, TryLockError};
use std::path::Path;
use std::thread::sleep;
use std::time::{Duration, Instant};

use tauri::{App, AppHandle, Manager, Runtime, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

/// Locked while a copy is open. It stays on disk, empty, and only its lock counts: the system
/// releases that when the copy ends, even by a crash or a kill.
const LOCK_FILE: &str = "gm-app.lock";

/// How long to wait for the lock: a copy being closed can outlive its window for a moment, and a
/// quick reopen shouldn't be refused for it.
const PATIENCE: Duration = Duration::from_secs(1);

/// Why this copy may not work on the data folder.
#[derive(Debug, PartialEq)]
enum Refusal {
    AlreadyOpen,
    Failed(String),
}

impl Refusal {
    fn message(&self) -> String {
        match self {
            Self::AlreadyOpen => "The GM app is already open. Use the window that is open, \
                or close it before opening the app again."
                .into(),
            Self::Failed(reason) => format!(
                "The GM app can't open, because it couldn't check that no other copy is using \
                 your Campaigns: {reason}"
            ),
        }
    }
}

/// Holds the lock for as long as the app runs.
struct Claim {
    _lock: File,
}

/// The app's setup: opens the main window if this copy has the data folder to itself. If not,
/// says why and exits.
pub fn open_main_window(app: &mut App) -> Result<(), Box<dyn Error>> {
    let data_folder = app.path().app_data_dir()?;
    if let Err(refusal) = open_if_alone(app.handle(), &data_folder, PATIENCE)? {
        let handle = app.handle().clone();
        app.dialog()
            .message(refusal.message())
            .title(app.package_info().name.clone())
            .kind(MessageDialogKind::Warning)
            .show(move |_| handle.exit(0));
    }
    Ok(())
}

/// Opens the configured windows once the data folder is claimed for the app's lifetime. A
/// refused copy gets no window, so nothing in it can write.
fn open_if_alone<R: Runtime>(
    app: &AppHandle<R>,
    data_folder: &Path,
    patience: Duration,
) -> tauri::Result<Result<(), Refusal>> {
    let lock = match claim(data_folder, patience) {
        Ok(lock) => lock,
        Err(refusal) => return Ok(Err(refusal)),
    };
    app.manage(Claim { _lock: lock });
    for window in &app.config().app.windows {
        WebviewWindowBuilder::from_config(app, window)?.build()?;
    }
    Ok(Ok(()))
}

/// Locks the data folder, waiting up to `patience` for another copy to end.
fn claim(data_folder: &Path, patience: Duration) -> Result<File, Refusal> {
    let failed = |error: std::io::Error| Refusal::Failed(error.to_string());
    std::fs::create_dir_all(data_folder).map_err(failed)?;
    let file = File::create(data_folder.join(LOCK_FILE)).map_err(failed)?;
    let deadline = Instant::now() + patience;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(file),
            Err(TryLockError::Error(error)) => return Err(failed(error)),
            Err(TryLockError::WouldBlock) if Instant::now() >= deadline => {
                return Err(Refusal::AlreadyOpen);
            }
            Err(TryLockError::WouldBlock) => sleep(Duration::from_millis(50)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use tauri::test::{MockRuntime, mock_builder, mock_context, noop_assets};
    use tauri::utils::config::WindowConfig;

    const NOW: Duration = Duration::ZERO;

    /// A temporary folder, removed at the end of the test. Declare it before any claim on it,
    /// so the lock is released first.
    struct TempFolder(PathBuf);

    impl TempFolder {
        fn new(name: &str) -> Self {
            let folder = format!("ttrpg-helper-lock-{}-{name}", std::process::id());
            let path = std::env::temp_dir().join(folder);
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        /// A data folder that doesn't exist yet, as on the first start.
        fn data(&self) -> PathBuf {
            self.0.join("data")
        }
    }

    impl Drop for TempFolder {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).unwrap();
        }
    }

    /// The windows of `tauri.conf.json`.
    fn configured_windows() -> Vec<WindowConfig> {
        let json = include_str!("../tauri.conf.json");
        let path = Path::new("tauri.conf.json");
        let config = tauri::utils::config::parse::parse_json(json, path).unwrap();
        config.app.windows
    }

    /// The GM app without a real window system.
    fn mock_app() -> tauri::App<MockRuntime> {
        let mut context = mock_context(noop_assets());
        context.config_mut().app.windows = configured_windows();
        mock_builder().build(context).unwrap()
    }

    #[test]
    fn an_open_app_keeps_the_data_folder_to_itself() {
        let temp = TempFolder::new("open-app");
        let first = mock_app();
        open_if_alone(first.handle(), &temp.data(), NOW)
            .unwrap()
            .unwrap();
        assert!(first.get_webview_window("main").is_some());

        let second = mock_app();
        let refusal = open_if_alone(second.handle(), &temp.data(), NOW).unwrap();
        assert_eq!(refusal, Err(Refusal::AlreadyOpen));
        assert!(second.webview_windows().is_empty());
    }

    #[test]
    fn a_second_copy_is_refused_while_the_first_is_open() {
        let temp = TempFolder::new("second");
        let _first = claim(&temp.data(), NOW).unwrap();
        assert_eq!(claim(&temp.data(), NOW).unwrap_err(), Refusal::AlreadyOpen);
    }

    #[test]
    fn a_lock_file_left_behind_does_not_shut_the_gm_out() {
        let temp = TempFolder::new("left-behind");
        drop(claim(&temp.data(), NOW).unwrap());
        assert!(temp.data().join(LOCK_FILE).exists());
        assert!(claim(&temp.data(), NOW).is_ok());
    }

    #[test]
    fn a_quick_reopen_waits_for_the_closing_copy_to_end() {
        let temp = TempFolder::new("reopen");
        let closing = claim(&temp.data(), NOW).unwrap();
        let end = std::thread::spawn(move || {
            sleep(Duration::from_millis(200));
            drop(closing);
        });
        assert!(claim(&temp.data(), Duration::from_secs(30)).is_ok());
        end.join().unwrap();
    }

    #[test]
    fn copies_with_different_data_folders_do_not_block_each_other() {
        let (one, two) = (TempFolder::new("one"), TempFolder::new("two"));
        let _first = claim(&one.data(), NOW).unwrap();
        assert!(claim(&two.data(), NOW).is_ok());
    }

    #[test]
    fn a_data_folder_that_cannot_be_locked_is_refused() {
        let temp = TempFolder::new("not-a-folder");
        std::fs::write(temp.data(), "a file, not a folder").unwrap();
        assert!(matches!(claim(&temp.data(), NOW), Err(Refusal::Failed(_))));
    }

    #[test]
    fn the_message_says_why_the_app_did_not_open() {
        let already_open = Refusal::AlreadyOpen.message();
        assert!(already_open.starts_with("The GM app is already open."));
        let failed = Refusal::Failed("disk full".into()).message();
        assert!(failed.ends_with("disk full"));
    }

    #[test]
    fn no_window_opens_before_the_data_folder_is_claimed() {
        // Tauri opens every window marked `create` before our setup runs.
        let windows = configured_windows();
        assert_eq!(windows.len(), 1);
        assert!(windows.iter().all(|window| !window.create));
    }
}
