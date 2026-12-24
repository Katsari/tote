## Summary
<!-- What changed and why? Link issues (e.g. Fixes #12). -->

## Tested on
- [ ] Linux (Wayland)
- [ ] Linux (X11)
- [ ] Windows

## Checks
- [ ] `pnpm lint` and `pnpm typecheck`
- [ ] `pnpm test`
- [ ] `cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check`
- [ ] `cargo clippy --manifest-path src-tauri/Cargo.toml --workspace --all-targets -- -D warnings`
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml --workspace --lib --bins`

## Notes
<!-- Screenshots, edge cases, or anything reviewers should check. -->
