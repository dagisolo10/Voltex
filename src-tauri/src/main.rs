// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let trigger_capture = args.iter().any(|a| a == "--trigger-capture");
    let mini = args.iter().any(|a| a == "--mini");
    let background = args.iter().any(|a| a == "--background");

    #[cfg(any(unix, windows))]
    {
        let message = if trigger_capture {
            "capture\n"
        } else if mini {
            "mini\n"
        } else if background {
            // Do not surface a window if a background instance is already running.
            "noop\n"
        } else {
            "focus\n"
        };
        if reading_assistant_lib::forward_to_running(message) {
            return;
        }
    }

    reading_assistant_lib::run();
}
