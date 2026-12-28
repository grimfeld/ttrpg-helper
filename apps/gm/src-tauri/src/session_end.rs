//! The main window holds what is on air (ADR-0006), so closing it ends the session: the app
//! exits, and the Broadcast window goes with it.

use tauri::{Manager, Window, WindowEvent};

const MAIN_LABEL: &str = "main";

/// Exits the app once the main window is gone. Tauri alone would keep running for as long as
/// the Broadcast window is open.
pub fn exit_with_main_window(window: &Window, event: &WindowEvent) {
    on_session_end(window.label(), event, || window.app_handle().exit(0));
}

fn on_session_end(label: &str, event: &WindowEvent, exit: impl FnOnce()) {
    if label == MAIN_LABEL && matches!(event, WindowEvent::Destroyed) {
        exit();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exits(label: &str, event: &WindowEvent) -> bool {
        let mut exited = false;
        on_session_end(label, event, || exited = true);
        exited
    }

    #[test]
    fn closing_the_main_window_exits() {
        assert!(exits("main", &WindowEvent::Destroyed));
    }

    #[test]
    fn closing_the_broadcast_window_does_not() {
        assert!(!exits("broadcast", &WindowEvent::Destroyed));
    }

    #[test]
    fn other_main_window_events_do_not() {
        assert!(!exits("main", &WindowEvent::Focused(false)));
    }
}
