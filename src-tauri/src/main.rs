#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if tote_lib::ipc::handle_cli_ipc() {
        return;
    }

    #[cfg(target_os = "linux")]
    configure_linux_webkit();

    tote_lib::run();
}

#[cfg(target_os = "linux")]
fn configure_linux_webkit() {
    let already_set = std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_some();
    if already_set {
        return;
    }

    let forced = std::env::var("TOTE_DISABLE_DMABUF").is_ok_and(|v| v == "1" || v == "true");
    let has_nvidia = std::path::Path::new("/dev/nvidiactl").exists();

    if forced || has_nvidia {
        // SAFETY: called at process entry before spawning any worker threads.
        unsafe {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
    }
}
