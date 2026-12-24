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
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_some() {
        return;
    }

    let opt_in = std::env::var("TOTE_ENABLE_DMABUF")
        .is_ok_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"));
    if opt_in {
        return;
    }

    // WebKitGTK 4.1's DMA-BUF renderer drops its EGL surface after suspend/resume
    // or screen lock on Linux (Intel, AMD, and NVIDIA), leaving hidden resident
    // windows blank gray on reveal.
    // SAFETY: called at process entry before spawning any worker threads.
    unsafe {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}
