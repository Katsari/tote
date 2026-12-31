//! OS-session clipboard integration tests for Linux (X11 and Wayland) and Windows.
//!
//! All tests are `#[ignore]`d because they touch an active display server or desktop clipboard.
//! Always run with `--test-threads=1` so tests do not race on the shared OS clipboard:
//!
//! - X11:     `env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE xvfb-run --auto-servernum dbus-run-session -- cargo test --test platform_integration x11 -- --ignored --nocapture --test-threads=1`
//! - Wayland: `cargo test --test platform_integration wayland -- --ignored --nocapture --test-threads=1`
//! - Windows: `cargo test --test platform_integration windows -- --ignored --nocapture --test-threads=1`

use std::io::Cursor;
use std::sync::Arc;

use image::{ImageFormat, Rgba, RgbaImage};
use tote_lib::clipboard::ClipboardSuppressor;
use tote_lib::paste::SystemPasteBackend;

fn sample_png_bytes() -> Vec<u8> {
    let mut img = RgbaImage::new(4, 4);
    for (x, y, pixel) in img.enumerate_pixels_mut() {
        *pixel = Rgba([
            (x as u8).saturating_mul(60),
            (y as u8).saturating_mul(60),
            200,
            255,
        ]);
    }
    let mut buf = Cursor::new(Vec::new());
    img.write_to(&mut buf, ImageFormat::Png)
        .expect("encode sample 4x4 PNG");
    buf.into_inner()
}

fn new_paste_backend() -> SystemPasteBackend {
    SystemPasteBackend::new(Arc::new(ClipboardSuppressor::default()))
}

#[cfg(target_os = "linux")]
mod linux_sessions {
    use std::io::{Read, Write};
    use std::process::{Command, Stdio};
    use std::thread;
    use std::time::Duration;

    use clipboard_rs::{Clipboard, ClipboardContext};
    use tote_lib::paste::PasteBackend;

    use super::{new_paste_backend, sample_png_bytes};

    fn poll_until<T>(mut probe: impl FnMut() -> Option<T>) -> Option<T> {
        for _ in 0..20 {
            if let Some(value) = probe() {
                return Some(value);
            }
            thread::sleep(Duration::from_millis(50));
        }
        None
    }

    fn pipe_to_cmd(program: &str, args: &[&str], data: &[u8]) {
        // Null stdout/stderr so background clipboard owners (`xclip`/`wl-copy`) do not hold pipes open.
        let mut child = Command::new(program)
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap_or_else(|err| panic!("spawn {program}: {err}"));
        child
            .stdin
            .take()
            .expect("piped stdin")
            .write_all(data)
            .unwrap_or_else(|err| panic!("write to {program}: {err}"));
        let status = child.wait().expect("wait for clipboard writer");
        assert!(status.success(), "{program} exited with {status}");
    }

    fn cmd_stdout(program: &str, args: &[&str]) -> Option<Vec<u8>> {
        let out = Command::new(program).args(args).output().ok()?;
        (out.status.success() && !out.stdout.is_empty()).then_some(out.stdout)
    }

    fn assert_4x4_png(bytes: &[u8]) {
        let decoded = image::load_from_memory(bytes).expect("decode PNG from OS clipboard");
        assert_eq!((decoded.width(), decoded.height()), (4, 4));
    }

    #[test]
    #[ignore = "requires an active X11 display (run via xvfb-run with --test-threads=1)"]
    fn x11_clipboard_text_and_png_round_trip() {
        assert!(std::env::var_os("DISPLAY").is_some(), "DISPLAY must be set");
        assert!(
            !tote_lib::clipboard::is_wayland_session(),
            "WAYLAND_DISPLAY and XDG_SESSION_TYPE=wayland must be unset during X11 test"
        );

        let backend = new_paste_backend();
        let expected = "Tote X11 clipboard round-trip — café 123";
        backend.copy_text(expected).expect("copy_text on X11");
        let got = poll_until(|| {
            let text =
                String::from_utf8_lossy(&cmd_stdout("xclip", &["-o", "-selection", "clipboard"])?)
                    .into_owned();
            (text == expected).then_some(text)
        });
        assert_eq!(got.as_deref(), Some(expected));

        let external = "External X11 payload from xclip";
        pipe_to_cmd(
            "xclip",
            &["-i", "-selection", "clipboard"],
            external.as_bytes(),
        );
        let ctx = ClipboardContext::new().expect("X11 ClipboardContext");
        let read_back = poll_until(|| ctx.get_text().ok().filter(|t| t == external));
        assert_eq!(read_back.as_deref(), Some(external));

        backend
            .copy_image_bytes(&sample_png_bytes())
            .expect("copy_image_bytes on X11");
        let got_png = poll_until(|| {
            cmd_stdout(
                "xclip",
                &["-o", "-selection", "clipboard", "-t", "image/png"],
            )
        })
        .expect("read PNG from X11 clipboard");
        assert_4x4_png(&got_png);
    }

    #[test]
    #[ignore = "requires a headless wlroots Wayland compositor with wlr-data-control (run under headless sway with --test-threads=1)"]
    fn wayland_data_control_text_and_png_round_trip() {
        assert!(
            std::env::var_os("WAYLAND_DISPLAY").is_some(),
            "WAYLAND_DISPLAY must be set"
        );

        let external = "Tote Wayland data-control text — café 456";
        pipe_to_cmd(
            "wl-copy",
            &["--type", "text/plain;charset=utf-8"],
            external.as_bytes(),
        );
        let read_text = poll_until(|| {
            let (mut pipe, _) = wl_clipboard_rs::paste::get_contents(
                wl_clipboard_rs::paste::ClipboardType::Regular,
                wl_clipboard_rs::paste::Seat::Unspecified,
                wl_clipboard_rs::paste::MimeType::Text,
            )
            .ok()?;
            let mut buf = Vec::new();
            pipe.read_to_end(&mut buf).ok()?;
            let text = String::from_utf8_lossy(&buf).into_owned();
            (text == external).then_some(text)
        });
        assert_eq!(read_text.as_deref(), Some(external));

        let backend = new_paste_backend();
        let tote_text = "Written by Tote SystemPasteBackend on Wayland";
        backend.copy_text(tote_text).expect("copy_text on Wayland");
        let pasted = poll_until(|| {
            let text =
                String::from_utf8_lossy(&cmd_stdout("wl-paste", &["--no-newline"])?).into_owned();
            (text == tote_text).then_some(text)
        });
        assert_eq!(pasted.as_deref(), Some(tote_text));

        backend
            .copy_image_bytes(&sample_png_bytes())
            .expect("copy_image_bytes on Wayland");
        let pasted_png = poll_until(|| cmd_stdout("wl-paste", &["--type", "image/png"]))
            .expect("read PNG from Wayland clipboard");
        assert_4x4_png(&pasted_png);
    }
}

#[cfg(target_os = "windows")]
mod windows_sessions {
    use clipboard_rs::common::RustImage;
    use clipboard_rs::{Clipboard, ClipboardContext};
    use tote_lib::paste::PasteBackend;

    use super::{new_paste_backend, sample_png_bytes};

    #[test]
    #[ignore = "mutates the Windows desktop clipboard (run on windows-latest with --test-threads=1)"]
    fn windows_clipboard_text_and_png_round_trip() {
        let backend = new_paste_backend();
        let expected = "Tote Windows clipboard round-trip — café 789";
        backend.copy_text(expected).expect("copy_text on Windows");

        let ctx = ClipboardContext::new().expect("Windows ClipboardContext");
        assert_eq!(ctx.get_text().expect("read text on Windows"), expected);

        backend
            .copy_image_bytes(&sample_png_bytes())
            .expect("copy_image_bytes on Windows");
        let img = ctx.get_image().expect("read image on Windows");
        assert_eq!(img.get_size(), (4, 4));
    }
}
