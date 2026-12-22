//! The windows of the rig's panels: the UI can move its library, its inspector, its tuner and
//! its metronome into windows of their own, for users with several displays. It opens them with `window.open` and fills them
//! itself; what is here gives them a window, and nothing else one.

use std::sync::atomic::{AtomicUsize, Ordering};

use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{AppHandle, Manager, Theme, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};
use tauri::{LogicalPosition, LogicalSize, Monitor, PhysicalPosition, window::Color};

use crate::{MAIN, log};

/// The labels of the windows begin with this.
const LABEL: &str = "panel-";
/// The title the UI gives a window that is to close. Its own `close` would only take the page out of
/// the window, and leave that open and empty.
const CLOSED: &str = "Klirr: closed";
/// The title it gives one, for a moment, that is to come to the front. Its own `focus` does not
/// bring back a minimized window.
const WANTED: &str = "Klirr: wanted";
/// The smallest a panel works in, in logical pixels.
const MIN_SIZE: (f64, f64) = (240.0, 200.0);
/// `backgroundColor` in `tauri.conf.json`.
const BACKGROUND: Color = Color(0x16, 0x16, 0x1a, 0xff);
/// How much of a window's upper edge has to be on a display, to take hold of it there.
const GRIP: f64 = 60.0;

/// The title of the window that the UI asks for with this address; None if it is not a panel's.
/// They are all empty pages, with the panel's name behind the `#` (see `popout.ts`).
fn title_of(url: &Url) -> Option<&'static str> {
    match url.as_str() {
        "about:blank#klirr-library" => Some("Klirr: Library"),
        "about:blank#klirr-inspector" => Some("Klirr: Inspector"),
        "about:blank#klirr-tuner" => Some("Klirr: Tuner"),
        "about:blank#klirr-metronome" => Some("Klirr: Metronome"),
        _ => None,
    }
}

/// Answers the UI's `window.open`: a window for a panel, and none for anything else.
pub fn answer(app: &AppHandle, url: &Url, features: NewWindowFeatures) -> NewWindowResponse<Wry> {
    let Some(title) = title_of(url) else {
        log::error("a window that is not a panel's was refused");
        return NewWindowResponse::Deny;
    };
    match open(app, title, features) {
        Ok(window) => NewWindowResponse::Create { window },
        Err(e) => {
            log::error(format!("opening the window {title:?}: {e}"));
            NewWindowResponse::Deny
        }
    }
}

fn open(app: &AppHandle, title: &str, features: NewWindowFeatures) -> tauri::Result<WebviewWindow> {
    /// Labels are not used twice: the window before may not be quite gone.
    static OPENED: AtomicUsize = AtomicUsize::new(0);
    let label = format!("{LABEL}{}", OPENED.fetch_add(1, Ordering::Relaxed));
    let at = features.position().map(signed).zip(features.size());
    let monitors = app.available_monitors()?;
    let page = WebviewUrl::External("about:blank".parse().expect("a valid address"));
    let builder = WebviewWindowBuilder::new(app, label, page)
        .window_features(features)
        .title(title)
        .theme(Some(Theme::Dark))
        .background_color(BACKGROUND)
        .min_inner_size(MIN_SIZE.0, MIN_SIZE.1)
        // As in the main window: the UI takes the files that are dropped.
        .disable_drag_drop_handler()
        .on_document_title_changed(|window, title| match title.as_str() {
            CLOSED => {
                let _ = window.destroy();
            }
            WANTED => {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            _ => {}
        });
    // Always one of the two, in place of the position in `features`.
    match at {
        Some((position, size))
            if monitors
                .iter()
                .any(|m| is_in_reach(position, size, &area(m))) =>
        {
            let frame = frame_of(app);
            builder.position(position.x - frame.x, position.y - frame.y)
        }
        // There is none, or the display it was on is not there any more.
        _ => builder.position(0.0, 0.0).center(),
    }
    .build()
}

/// How far the contents of a window are from its upper left corner. In WebView2 a page only knows
/// where its contents are, and asks for its place that way: without this, a window would open a
/// little lower every time. The panels' windows have the same frame as the main one.
fn frame_of(app: &AppHandle) -> LogicalPosition<f64> {
    let measure = || {
        let main = app.get_webview_window(MAIN)?;
        let (inner, outer) = (main.inner_position().ok()?, main.outer_position().ok()?);
        let frame = PhysicalPosition::new(inner.x - outer.x, inner.y - outer.y);
        Some(frame.to_logical(main.scale_factor().ok()?))
    };
    let known = if cfg!(windows) { measure() } else { None };
    known.unwrap_or_default()
}

/// WebView2 counts positions without a sign: to the left of the first display they are huge, and
/// more than the window library can take.
fn signed(position: LogicalPosition<f64>) -> LogicalPosition<f64> {
    let fix = |v: f64| {
        if v > f64::from(i32::MAX) {
            v - (f64::from(u32::MAX) + 1.0)
        } else {
            v
        }
    };
    LogicalPosition::new(fix(position.x), fix(position.y))
}

/// The panel's window that the user is in, if it is one.
pub fn focused(app: &AppHandle) -> Option<WebviewWindow> {
    let mut windows = app.webview_windows().into_values();
    windows.find(|w| w.label().starts_with(LABEL) && w.is_focused().unwrap_or(false))
}

/// Closes the panels' windows: the main window is gone.
pub fn close_all(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(LABEL) {
            let _ = window.destroy();
        }
    }
}

/// Where a display is, and how large, in logical pixels.
fn area(monitor: &Monitor) -> (LogicalPosition<f64>, LogicalSize<f64>) {
    let scale = monitor.scale_factor();
    (
        monitor.position().to_logical(scale),
        monitor.size().to_logical(scale),
    )
}

/// Whether the user can take hold of a window's upper edge on a display.
fn is_in_reach(
    window: LogicalPosition<f64>,
    size: LogicalSize<f64>,
    (display, room): &(LogicalPosition<f64>, LogicalSize<f64>),
) -> bool {
    let left = window.x.max(display.x);
    let right = (window.x + size.width).min(display.x + room.width);
    // A window's shadow may reach a little over the edge.
    let is_below = window.y >= display.y - 10.0;
    right - left >= GRIP && is_below && window.y + GRIP <= display.y + room.height
}

#[cfg(test)]
mod tests {
    use super::{is_in_reach, signed, title_of};
    use tauri::{LogicalPosition, LogicalSize, Url};

    #[test]
    fn only_panels_get_a_window() {
        let title = |url: &str| title_of(&url.parse::<Url>().expect("a valid address"));
        assert_eq!(title("about:blank#klirr-library"), Some("Klirr: Library"));
        assert_eq!(
            title("about:blank#klirr-inspector"),
            Some("Klirr: Inspector")
        );
        assert_eq!(title("about:blank#klirr-tuner"), Some("Klirr: Tuner"));
        assert_eq!(
            title("about:blank#klirr-metronome"),
            Some("Klirr: Metronome")
        );
        assert_eq!(title("about:blank"), None);
        assert_eq!(title("about:blank#klirr-other"), None);
        assert_eq!(title("https://example.org/#klirr-library"), None);
    }

    #[test]
    fn positions_get_their_sign_back() {
        let of = |x, y| signed(LogicalPosition::new(x, y));
        assert_eq!(
            of(4_294_965_596.0, 120.0),
            LogicalPosition::new(-1700.0, 120.0)
        );
        assert_eq!(of(-1700.0, 0.0), LogicalPosition::new(-1700.0, 0.0));
        assert_eq!(of(3000.0, 40.0), LogicalPosition::new(3000.0, 40.0));
    }

    #[test]
    fn a_window_has_to_be_in_reach() {
        let size = LogicalSize::new(320.0, 600.0);
        // The display to the left of the first one.
        let left = (
            LogicalPosition::new(-1920.0, 0.0),
            LogicalSize::new(1920.0, 1080.0),
        );
        let is_there = |x, y| is_in_reach(LogicalPosition::new(x, y), size, &left);
        assert!(is_there(-1900.0, 100.0));
        assert!(is_there(-2100.0, 0.0));
        assert!(!is_there(-2220.0, 0.0));
        assert!(!is_there(100.0, 100.0));
        assert!(!is_there(-1900.0, 1070.0));
        assert!(!is_there(-1900.0, -300.0));
    }
}
