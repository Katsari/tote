fn main() {
    if let Err(err) = tote_lib::mcp::run_stdio_from_args() {
        eprintln!("tote-mcp error: {err}");
        std::process::exit(1);
    }
}
