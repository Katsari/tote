# Tote Launch Film

40-second, `60 fps` launch film showcasing Tote v0.4.0 using real captures of the built Tote Nuxt SPA (Carbon Graphite dark mode and Archival Paper light mode with Catppuccin Mauve accents) populated with realistic everyday notes, software-engineering, and design clips from a canvas tote-bag storefront (`Loom & Carry`, `loomcarry.shop`). Includes both a `16:9` widescreen master and a dedicated `9:16` vertical social cut.

## Deliverables
- **16:9 Widescreen master:** [`tote-launch-film.mp4`](tote-launch-film.mp4) (`1920x1080`, `60 fps` progressive, H.264 `yuv420p` limited Rec.709, `48 kHz` stereo AAC, `-14.5 LUFS`, `-1.2 dBTP`).
- **9:16 Vertical social cut:** [`tote-launch-film-vertical.mp4`](tote-launch-film-vertical.mp4) (`1080x1920`, `60 fps` progressive, H.264 `yuv420p` limited Rec.709, `48 kHz` stereo AAC, composed specifically for portrait viewing).
- **README Hero Image:** [`../docs/assets/tote-readme-hero.png`](../docs/assets/tote-readme-hero.png) (`1600x900` dark-mode Carbon Graphite hero banner showing a clean rendered Markdown checklist).
- **Verification plates:** [`proof/`](proof/) (contact sheets and decoded key frames).
- **Audio stems:** [`audio/master.wav`](audio/master.wav), [`audio/effects_stem.wav`](audio/effects_stem.wav), [`audio/cues.json`](audio/cues.json).

## Scenes and Storyboard (`edit.json`)
| Time | Feature | Visible Line |
| --- | --- | --- |
| `0.0 - 3.4 s` | Three copied artifacts snap into a Mauve vertical seam that splits open into Tote Compact View | Carry everything you copy. |
| `3.4 - 10.2 s` | Row-locked bands cycle TypeScript `calculateShipping()`, PDF file clip (`canvas-tote-spec.pdf`), rendered Markdown preview, and WCAG color picker | Files, code, colors, notes. |
| `10.2 - 16.4 s` | Transform Palette (`Ctrl+K`, `Unwrap lines`) into raw webhook JSON and Catppuccin Mauve advancing matte secret redaction (`Ctrl+R`) | Clean and redact before you paste. |
| `16.4 - 23.8 s` | Borderless Images gallery resolution-cuts into the edge-to-edge Checkout Annotator (rect promo bug, pixelate customer address, arrow shipping total) and offline OCR search (`LC-TOTE-14`) | Mark up screenshots. Search inside them. |
| `23.8 - 30.2 s` | Context Bundle multi-select (`Ctrl+B`, 3 clips) clicking real **Create bundle** to compile a redacted `# Context Bundle` clip with `- Image path:` and `### OCR text` | Bundle clips into one prompt. |
| `30.2 - 34.4 s` | Local MCP tab (`From agent`, `Shared with agents`, `Clients`, `Setup`, `Audit log`, `Log verified`) | Share only what you pick. |
| `34.4 - 37.4 s` | Live diagonal `Ctrl+Shift+T` wipe from Carbon Graphite dark mode to Archival Paper light mode and back | Dark graphite. Archival paper. |
| `37.4 - 40.0 s` | Mauve 4th pill glides home into Tote's 4-pill `T` mark (`1.6 s` stationary hold) | Tote: Local-first clipboard, annotator, and MCP bridge / Linux and macOS, zero cloud |

## Rebuild from Source
1. **Generate the 4 `Loom & Carry` screenshots** (`launch-film/assets/shots/*.png`):
   ```bash
   node launch-film/generate_shots.mjs
   ```
2. **Capture real `2x` HiDPI Tote v0.4.0 UI plates** (serves `.output/public` locally with an in-page Tauri IPC mock and 94 official Lucide icons):
   ```bash
   node launch-film/capture_tote.mjs
   ```
3. **Generate the README dark-mode hero image**:
   ```bash
   python3 launch-film/build_readme_hero.py
   ```
4. **Synthesize and master the 40s `48 kHz` stereo score and tactile foley**:
   ```bash
   python3 launch-film/build_audio.py
   ```
5. **Render the 16:9 widescreen master and 9:16 vertical social cut**:
   ```bash
   python3 launch-film/render_film.py
   python3 launch-film/render_vertical.py
   ```
