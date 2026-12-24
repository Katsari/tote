use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use flate2::read::GzDecoder;
use oar_ocr::oarocr::{OAROCR, OAROCRBuilder};
use oar_ocr::utils::load_image;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tar::Archive;
use tracing::{info, warn};

use crate::error::{ToteError, ToteResult};

pub const OCR_MODEL_DIR_ENV: &str = "TOTE_OCR_MODEL_DIR";
pub const OCR_OFFLINE_ENV: &str = "TOTE_OCR_OFFLINE";

const PPOCRV5_RELEASE_BASE: &str = "https://github.com/GreatV/oar-ocr/releases/download/v0.3.0";

// Use Microsoft ONNX Runtime 1.31.0 (glibc 2.28, static libstdc++) instead of
// ort-sys's static archive, which requires glibc 2.38 on Pop!_OS 22.04.
const ORT_VERSION: &str = "1.31.0";
const ORT_RELEASE_BASE: &str = "https://github.com/microsoft/onnxruntime/releases/download/v1.31.0";

pub const PPOCRV5_DET_FILE: &str = "pp-ocrv5_mobile_det.onnx";
pub const PPOCRV5_REC_FILE: &str = "pp-ocrv5_mobile_rec.onnx";
pub const PPOCRV5_DICT_FILE: &str = "ppocrv5_dict.txt";

const PPOCRV5_FILES: &[&str] = &[PPOCRV5_DET_FILE, PPOCRV5_REC_FILE, PPOCRV5_DICT_FILE];

struct CachedPipeline {
    model_dir: PathBuf,
    pipeline: OAROCR,
}

static PIPELINE_CACHE: OnceLock<Mutex<Option<CachedPipeline>>> = OnceLock::new();
static ORT_INITIALIZED: OnceLock<PathBuf> = OnceLock::new();

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrResult {
    pub text: String,
    pub confidence: Option<f32>,
    pub engine: String,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrStatus {
    pub available: bool,
    /// One of: "ready", "model_not_installed", "onnx_runtime_pending"
    pub status: String,
    pub engine: Option<String>,
    pub model_dir: String,
    pub onnx_models_present: bool,
    pub tesseract_available: bool,
    pub hint: Option<String>,
}

pub trait OcrEngine: Send + Sync {
    fn name(&self) -> &'static str;
    fn is_available(&self) -> bool;
    fn recognize(&self, image_path: &Path) -> ToteResult<OcrResult>;
}

pub fn default_ocr_model_dir() -> PathBuf {
    if let Ok(override_dir) = std::env::var(OCR_MODEL_DIR_ENV)
        && !override_dir.trim().is_empty()
    {
        return PathBuf::from(override_dir);
    }
    #[cfg(target_os = "windows")]
    {
        for var in ["LOCALAPPDATA", "APPDATA"] {
            if let Ok(base) = std::env::var(var) {
                if !base.trim().is_empty() {
                    return PathBuf::from(base)
                        .join("tote")
                        .join("models")
                        .join("pp-ocrv5");
                }
            }
        }
    }
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME")
        && !xdg.trim().is_empty()
    {
        return PathBuf::from(xdg)
            .join("tote")
            .join("models")
            .join("pp-ocrv5");
    }
    if let Ok(home) = std::env::var("HOME")
        && !home.trim().is_empty()
    {
        return PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("tote")
            .join("models")
            .join("pp-ocrv5");
    }
    PathBuf::from(".local/share/tote/models/pp-ocrv5")
}

pub fn has_ppocr_models(model_dir: &Path) -> bool {
    PPOCRV5_FILES.iter().all(|name| {
        std::fs::metadata(model_dir.join(name))
            .map(|m| m.is_file() && m.len() > 0)
            .unwrap_or(false)
    })
}

fn is_offline_mode() -> bool {
    std::env::var(OCR_OFFLINE_ENV)
        .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
        .unwrap_or(false)
}

fn download_file(url: &str, dest: &Path, label: &str) -> ToteResult<u64> {
    let tls = ureq::tls::TlsConfig::builder()
        .provider(ureq::tls::TlsProvider::NativeTls)
        .build();
    let config = ureq::Agent::config_builder()
        .tls_config(tls)
        .timeout_connect(Some(Duration::from_secs(20)))
        .timeout_global(Some(Duration::from_secs(300)))
        .build();
    let agent: ureq::Agent = config.into();

    let response = agent
        .get(url)
        .call()
        .map_err(|err| ToteError::InvalidInput(format!("failed to download {label}: {err}")))?;

    let total_bytes = response
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());

    info!(
        file = label,
        url,
        bytes = total_bytes.unwrap_or(0),
        "downloading PP-OCRv5 asset"
    );

    let tmp_path = dest.with_extension(format!(
        "{}.part",
        dest.extension().and_then(|e| e.to_str()).unwrap_or("tmp")
    ));

    let write_res = (|| -> ToteResult<(u64, String)> {
        let mut reader = response.into_body().into_reader();
        let mut file = std::fs::File::create(&tmp_path)?;
        let mut hasher = Sha256::new();
        let mut buf = [0u8; 64 * 1024];
        let mut downloaded: u64 = 0;
        let mut next_pct: u64 = 25;

        loop {
            let n = reader.read(&mut buf)?;
            if n == 0 {
                break;
            }
            file.write_all(&buf[..n])?;
            hasher.update(&buf[..n]);
            downloaded += n as u64;

            if let Some(total) = total_bytes.filter(|&t| t > 0) {
                let pct = downloaded.saturating_mul(100) / total;
                if pct >= next_pct {
                    info!(
                        file = label,
                        progress_pct = pct.min(100),
                        downloaded_bytes = downloaded,
                        total_bytes = total,
                        "PP-OCRv5 download progress"
                    );
                    while next_pct <= pct {
                        next_pct += 25;
                    }
                }
            }
        }

        file.flush()?;
        if downloaded == 0 {
            return Err(ToteError::InvalidInput(format!(
                "downloaded {label} was empty"
            )));
        }
        let digest = hex::encode(hasher.finalize());
        Ok((downloaded, digest))
    })();

    match write_res {
        Ok((bytes, sha256)) => {
            #[cfg(target_os = "windows")]
            let _ = std::fs::remove_file(dest);
            std::fs::rename(&tmp_path, dest)?;
            info!(
                file = label,
                bytes,
                sha256 = %sha256,
                path = %dest.display(),
                "saved PP-OCRv5 asset"
            );
            Ok(bytes)
        }
        Err(err) => {
            let _ = std::fs::remove_file(&tmp_path);
            Err(err)
        }
    }
}

fn extract_ort_library(
    archive_path: &Path,
    archive_name: &str,
    member_suffix: &str,
    dest_tmp: &Path,
) -> ToteResult<u64> {
    #[cfg(target_os = "windows")]
    if archive_name.ends_with(".zip") {
        let file = std::fs::File::open(archive_path)?;
        let mut archive = zip::ZipArchive::new(file).map_err(|err| {
            ToteError::InvalidInput(format!("failed to open {archive_name}: {err}"))
        })?;
        for idx in 0..archive.len() {
            let mut entry = archive.by_index(idx).map_err(|err| {
                ToteError::InvalidInput(format!("failed to read {archive_name}: {err}"))
            })?;
            let normalized = entry
                .name()
                .map_err(|err| {
                    ToteError::InvalidInput(format!("failed to read {archive_name}: {err}"))
                })?
                .replace('\\', "/");
            if !entry.is_dir() && normalized.ends_with(member_suffix) {
                let mut out = std::fs::File::create(dest_tmp)?;
                let bytes = std::io::copy(&mut entry, &mut out)?;
                out.flush()?;
                return Ok(bytes);
            }
        }
        return Err(ToteError::InvalidInput(format!(
            "{member_suffix} not found inside {archive_name}"
        )));
    }

    let file = std::fs::File::open(archive_path)?;
    let mut archive = Archive::new(GzDecoder::new(file));
    for entry in archive.entries()? {
        let mut entry = entry?;
        let path = entry.path()?;
        if entry.header().entry_type().is_file() && path.to_string_lossy().ends_with(member_suffix)
        {
            let mut out = std::fs::File::create(dest_tmp)?;
            let bytes = std::io::copy(&mut entry, &mut out)?;
            out.flush()?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(dest_tmp, std::fs::Permissions::from_mode(0o755));
            }
            return Ok(bytes);
        }
    }
    Err(ToteError::InvalidInput(format!(
        "{member_suffix} not found inside {archive_name}"
    )))
}

pub struct PpOcrV5Engine {
    model_dir: PathBuf,
}

impl PpOcrV5Engine {
    pub fn new(model_dir: PathBuf) -> Self {
        Self { model_dir }
    }

    pub fn models_present(&self) -> bool {
        has_ppocr_models(&self.model_dir)
    }

    /// Ensures the PP-OCRv5 Mobile ONNX models and dictionary exist locally,
    /// downloading missing files from the official release over HTTPS.
    pub fn ensure_models(&self) -> ToteResult<()> {
        if self.models_present() {
            return Ok(());
        }
        if is_offline_mode() {
            return Err(ToteError::InvalidInput(format!(
                "PP-OCRv5 models are not installed in {} (offline mode enabled)",
                self.model_dir.display()
            )));
        }

        std::fs::create_dir_all(&self.model_dir)?;
        for name in PPOCRV5_FILES {
            let dest = self.model_dir.join(name);
            let exists = std::fs::metadata(&dest)
                .map(|m| m.is_file() && m.len() > 0)
                .unwrap_or(false);
            if !exists {
                let url = format!("{PPOCRV5_RELEASE_BASE}/{name}");
                download_file(&url, &dest, name)?;
            }
        }
        Ok(())
    }

    fn ort_dylib_path(&self) -> PathBuf {
        let filename = if cfg!(target_os = "macos") {
            format!("libonnxruntime-{ORT_VERSION}.dylib")
        } else if cfg!(target_os = "windows") {
            format!("onnxruntime-{ORT_VERSION}.dll")
        } else {
            format!("libonnxruntime-{ORT_VERSION}.so")
        };
        self.model_dir.join(filename)
    }

    /// Resolves a local ONNX Runtime shared library, downloading the official Microsoft
    /// 1.31.0 CPU build on first run when `ORT_DYLIB_PATH` is not set.
    fn ensure_ort_dylib(&self, allow_download: bool) -> ToteResult<PathBuf> {
        if let Ok(custom) = std::env::var("ORT_DYLIB_PATH") {
            let trimmed = custom.trim();
            if !trimmed.is_empty() {
                let path = PathBuf::from(trimmed);
                if path.is_file() {
                    return Ok(path);
                }
            }
        }

        let dest = self.ort_dylib_path();
        if std::fs::metadata(&dest)
            .map(|m| m.is_file() && m.len() > 0)
            .unwrap_or(false)
        {
            return Ok(dest);
        }

        if !allow_download || is_offline_mode() {
            return Err(ToteError::InvalidInput(format!(
                "ONNX Runtime library not found at {} (set ORT_DYLIB_PATH or allow download)",
                dest.display()
            )));
        }

        let (archive_name, member_suffix) = match (std::env::consts::OS, std::env::consts::ARCH) {
            ("linux", "x86_64") => (
                format!("onnxruntime-linux-x64-{ORT_VERSION}.tgz"),
                format!("lib/libonnxruntime.so.{ORT_VERSION}"),
            ),
            ("linux", "aarch64") => (
                format!("onnxruntime-linux-aarch64-{ORT_VERSION}.tgz"),
                format!("lib/libonnxruntime.so.{ORT_VERSION}"),
            ),
            ("macos", "aarch64") => (
                format!("onnxruntime-osx-arm64-{ORT_VERSION}.tgz"),
                format!("lib/libonnxruntime.{ORT_VERSION}.dylib"),
            ),
            ("macos", "x86_64") => (
                format!("onnxruntime-osx-x86_64-{ORT_VERSION}.tgz"),
                format!("lib/libonnxruntime.{ORT_VERSION}.dylib"),
            ),
            ("windows", "x86_64") => (
                format!("onnxruntime-win-x64-{ORT_VERSION}.zip"),
                "lib/onnxruntime.dll".to_string(),
            ),
            ("windows", "aarch64") => (
                format!("onnxruntime-win-arm64-{ORT_VERSION}.zip"),
                "lib/onnxruntime.dll".to_string(),
            ),
            (os, arch) => {
                return Err(ToteError::InvalidInput(format!(
                    "unsupported platform {os}/{arch} for automatic ONNX Runtime download; set ORT_DYLIB_PATH"
                )));
            }
        };

        std::fs::create_dir_all(&self.model_dir)?;
        let archive_path = self.model_dir.join(format!("{archive_name}.tmp"));
        let url = format!("{ORT_RELEASE_BASE}/{archive_name}");
        download_file(&url, &archive_path, &archive_name)?;

        let tmp_lib = dest.with_extension("lib.part");
        let extract_res =
            extract_ort_library(&archive_path, &archive_name, &member_suffix, &tmp_lib);

        let _ = std::fs::remove_file(&archive_path);
        match extract_res {
            Ok(bytes) => {
                #[cfg(target_os = "windows")]
                let _ = std::fs::remove_file(&dest);
                std::fs::rename(&tmp_lib, &dest)?;
                info!(
                    version = ORT_VERSION,
                    bytes,
                    path = %dest.display(),
                    "extracted ONNX Runtime library"
                );
                Ok(dest)
            }
            Err(err) => {
                let _ = std::fs::remove_file(&tmp_lib);
                Err(err)
            }
        }
    }

    fn init_ort(&self, dylib_path: &Path) -> ToteResult<()> {
        if ORT_INITIALIZED.get().is_some() {
            return Ok(());
        }
        // Load the shared library now and drop the builder so oar-ocr can create its own Environment.
        let _builder = ort::init_from(dylib_path).map_err(|err| {
            ToteError::InvalidInput(format!(
                "failed to load ONNX Runtime from {}: {err}",
                dylib_path.display()
            ))
        })?;
        let _ = ORT_INITIALIZED.set(dylib_path.to_path_buf());
        Ok(())
    }

    fn run_inference(&self, image_path: &Path) -> ToteResult<OcrResult> {
        let start = Instant::now();
        let det_path = self.model_dir.join(PPOCRV5_DET_FILE);
        let rec_path = self.model_dir.join(PPOCRV5_REC_FILE);
        let dict_path = self.model_dir.join(PPOCRV5_DICT_FILE);

        let cache = PIPELINE_CACHE.get_or_init(|| Mutex::new(None));
        let mut guard = cache.lock().map_err(|_| ToteError::LockPoisoned)?;
        let needs_load = guard
            .as_ref()
            .is_none_or(|cached| cached.model_dir != self.model_dir);

        if needs_load {
            let dylib_path = self.ensure_ort_dylib(false)?;
            self.init_ort(&dylib_path)?;
            let load_start = Instant::now();
            info!(model_dir = %self.model_dir.display(), "loading PP-OCRv5 Mobile pipeline");
            let pipeline = OAROCRBuilder::new(det_path, rec_path, dict_path)
                .build()
                .map_err(|err| {
                    ToteError::InvalidInput(format!(
                        "failed to initialize PP-OCRv5 pipeline: {err}"
                    ))
                })?;
            info!(
                load_ms = load_start.elapsed().as_millis() as u64,
                "PP-OCRv5 Mobile pipeline ready"
            );
            *guard = Some(CachedPipeline {
                model_dir: self.model_dir.clone(),
                pipeline,
            });
        }

        let pipeline = &guard
            .as_ref()
            .ok_or_else(|| ToteError::InvalidInput("PP-OCRv5 pipeline unavailable".to_string()))?
            .pipeline;

        let img = load_image(image_path).map_err(|err| {
            ToteError::InvalidInput(format!(
                "failed to load image {}: {err}",
                image_path.display()
            ))
        })?;
        let pages = pipeline
            .predict(&[img])
            .map_err(|err| ToteError::InvalidInput(format!("PP-OCRv5 inference failed: {err}")))?;

        let (text, confidence) = pages
            .first()
            .map(|page| {
                let raw = page.concatenated_text("\n");
                let cleaned = raw.trim().to_string();
                let conf = page.average_confidence();
                (cleaned, conf)
            })
            .unwrap_or_default();

        let duration_ms = start.elapsed().as_millis() as u64;
        info!(
            engine = self.name(),
            duration_ms,
            chars = text.len(),
            confidence = confidence
                .map(|c| format!("{c:.3}"))
                .unwrap_or_else(|| "n/a".to_string()),
            "OCR completed"
        );

        Ok(OcrResult {
            text,
            confidence,
            engine: self.name().to_string(),
            duration_ms,
        })
    }

    pub fn recognize_with_download(&self, image_path: &Path) -> ToteResult<OcrResult> {
        if !image_path.exists() {
            return Err(ToteError::NotFound(format!(
                "image file {}",
                image_path.display()
            )));
        }
        self.ensure_models()?;
        let dylib_path = self.ensure_ort_dylib(true)?;
        self.init_ort(&dylib_path)?;
        self.run_inference(image_path)
    }
}

impl OcrEngine for PpOcrV5Engine {
    fn name(&self) -> &'static str {
        "pp-ocrv5-onnx"
    }

    fn is_available(&self) -> bool {
        self.models_present()
    }

    fn recognize(&self, image_path: &Path) -> ToteResult<OcrResult> {
        if !self.models_present() {
            return Err(ToteError::InvalidInput(format!(
                "PP-OCRv5 ONNX models not installed in {}",
                self.model_dir.display()
            )));
        }
        if !image_path.exists() {
            return Err(ToteError::NotFound(format!(
                "image file {}",
                image_path.display()
            )));
        }
        self.run_inference(image_path)
    }
}

pub struct TesseractEngine {
    binary: String,
}

impl Default for TesseractEngine {
    fn default() -> Self {
        Self {
            binary: "tesseract".to_string(),
        }
    }
}

impl TesseractEngine {
    pub fn with_binary(binary: impl Into<String>) -> Self {
        Self {
            binary: binary.into(),
        }
    }

    fn run_with_lang(
        &self,
        image_path: &Path,
        lang: &str,
    ) -> std::io::Result<std::process::Output> {
        Command::new(&self.binary)
            .arg(image_path)
            .arg("stdout")
            .args(["--psm", "6", "-l", lang])
            .output()
    }
}

impl OcrEngine for TesseractEngine {
    fn name(&self) -> &'static str {
        "tesseract"
    }

    fn is_available(&self) -> bool {
        Command::new(&self.binary)
            .arg("--version")
            .output()
            .is_ok_and(|out| out.status.success())
    }

    fn recognize(&self, image_path: &Path) -> ToteResult<OcrResult> {
        if !image_path.exists() {
            return Err(ToteError::NotFound(format!(
                "image file {}",
                image_path.display()
            )));
        }
        let start = Instant::now();
        // Try English + Spanish, then fall back to English.
        let output = match self.run_with_lang(image_path, "eng+spa") {
            Ok(out) if out.status.success() => out,
            _ => self.run_with_lang(image_path, "eng").map_err(|err| {
                ToteError::InvalidInput(format!("failed to invoke tesseract: {err}"))
            })?,
        };

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(ToteError::InvalidInput(format!(
                "tesseract failed: {}",
                if stderr.is_empty() {
                    "unknown error"
                } else {
                    &stderr
                }
            )));
        }

        let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
        Ok(OcrResult {
            text,
            confidence: None,
            engine: self.name().to_string(),
            duration_ms: start.elapsed().as_millis() as u64,
        })
    }
}

pub fn ocr_status_for(model_dir: &Path, tesseract_binary: &str) -> OcrStatus {
    let ppocr = PpOcrV5Engine::new(model_dir.to_path_buf());
    let onnx_models_present = ppocr.models_present();
    let tesseract = TesseractEngine::with_binary(tesseract_binary);
    let tesseract_available = tesseract.is_available();
    let dir_str = model_dir.display().to_string();

    if onnx_models_present {
        return OcrStatus {
            available: true,
            status: "ready".to_string(),
            engine: Some(ppocr.name().to_string()),
            model_dir: dir_str,
            onnx_models_present,
            tesseract_available,
            hint: None,
        };
    }

    let hint = if tesseract_available {
        format!(
            "The text recognition model and runtime (~32 MB download) save to {dir_str} the first time you run OCR. Tesseract is ready as offline fallback."
        )
    } else {
        format!(
            "The text recognition model and runtime (~32 MB download) save to {dir_str} the first time you run OCR."
        )
    };

    OcrStatus {
        available: true,
        status: "model_not_installed".to_string(),
        engine: Some(ppocr.name().to_string()),
        model_dir: dir_str,
        onnx_models_present,
        tesseract_available,
        hint: Some(hint),
    }
}

pub fn get_ocr_status() -> OcrStatus {
    ocr_status_for(&default_ocr_model_dir(), "tesseract")
}

pub fn run_ocr(image_path: &Path) -> ToteResult<OcrResult> {
    if !image_path.exists() {
        return Err(ToteError::NotFound(format!(
            "image file {}",
            image_path.display()
        )));
    }
    let model_dir = default_ocr_model_dir();
    let ppocr = PpOcrV5Engine::new(model_dir);

    match ppocr.recognize_with_download(image_path) {
        Ok(result) => Ok(result),
        Err(ppocr_err) => {
            if !ppocr.models_present() {
                let tesseract = TesseractEngine::default();
                if tesseract.is_available() {
                    warn!(
                        error = %ppocr_err,
                        "PP-OCRv5 models unavailable; falling back to tesseract CLI"
                    );
                    return tesseract.recognize(image_path);
                }
            }
            Err(ppocr_err)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::classifier::ClipKind;
    use crate::db::{ClipFilter, Db, NewClip};

    struct MockOcrEngine;

    impl OcrEngine for MockOcrEngine {
        fn name(&self) -> &'static str {
            "mock-ocr"
        }

        fn is_available(&self) -> bool {
            true
        }

        fn recognize(&self, _image_path: &Path) -> ToteResult<OcrResult> {
            Ok(OcrResult {
                text: "ERROR: connection refused on port 5432".to_string(),
                confidence: Some(0.97),
                engine: self.name().to_string(),
                duration_ms: 12,
            })
        }
    }

    #[test]
    fn reports_model_not_installed_when_empty_and_no_tesseract() {
        let dir = std::env::temp_dir().join(format!("tote-ocr-empty-{}", uuid::Uuid::new_v4()));
        let status = ocr_status_for(&dir, "nonexistent-tesseract-binary-xyz");
        assert!(status.available);
        assert_eq!(status.status, "model_not_installed");
        assert_eq!(status.engine.as_deref(), Some("pp-ocrv5-onnx"));
        assert!(!status.onnx_models_present);
        assert!(!status.tesseract_available);
        assert!(
            status
                .hint
                .as_deref()
                .is_some_and(|h| h.contains("first time you run OCR"))
        );
    }

    #[test]
    fn detects_complete_ppocrv5_model_set() {
        let dir = std::env::temp_dir().join(format!("tote-ocr-onnx-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(PPOCRV5_DET_FILE), b"stub").unwrap();
        assert!(!has_ppocr_models(&dir));

        std::fs::write(dir.join(PPOCRV5_REC_FILE), b"stub").unwrap();
        std::fs::write(dir.join(PPOCRV5_DICT_FILE), b"a\nb\n").unwrap();

        let status = ocr_status_for(&dir, "nonexistent-tesseract-binary-xyz");
        assert!(status.available);
        assert!(status.onnx_models_present);
        assert_eq!(status.status, "ready");
        assert_eq!(status.engine.as_deref(), Some("pp-ocrv5-onnx"));
        assert!(status.hint.is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn updates_clip_ocr_and_indexes_into_fts5() {
        let db = Db::open_in_memory().unwrap();
        let mut img = NewClip::from_text("Image 800x600".into(), Some("Firefox".into()), 1000);
        img.kind = ClipKind::Image;
        img.image_path = Some("/tmp/fake.png".into());
        let saved = db.upsert_clip_at(img, 1000).unwrap();

        let engine = MockOcrEngine;
        let ocr = engine.recognize(Path::new("/tmp/fake.png")).unwrap();
        let updated = db.update_clip_ocr(&saved.id, &ocr.text).unwrap();
        assert_eq!(updated.ocr_text.as_deref(), Some(ocr.text.as_str()));

        let hits = db
            .search_clips_at("connection refused 5432", &ClipFilter::default(), 2000)
            .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, saved.id);
    }

    #[test]
    #[ignore = "downloads/runs PP-OCRv5 Mobile ONNX against a real sample image"]
    fn ppocrv5_real_sample() {
        let sample = std::env::var("TOTE_OCR_TEST_IMAGE")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("/tmp/tote-ocr-sample.png"));
        assert!(
            sample.exists(),
            "sample image missing at {}",
            sample.display()
        );

        let model_dir = default_ocr_model_dir();
        let engine = PpOcrV5Engine::new(model_dir.clone());
        let cold = engine.recognize_with_download(&sample).unwrap();
        let warm = engine.recognize(&sample).unwrap();

        println!("MODEL_DIR: {}", model_dir.display());
        println!("ENGINE: {}", cold.engine);
        println!("COLD_MS: {}", cold.duration_ms);
        println!("WARM_MS: {}", warm.duration_ms);
        println!("CONFIDENCE: {:?}", warm.confidence);
        println!("TEXT_START\n{}\nTEXT_END", warm.text);

        assert_eq!(cold.engine, "pp-ocrv5-onnx");
        assert!(
            warm.text.contains("Show Tote"),
            "missing 'Show Tote' in: {}",
            warm.text
        );
        assert!(
            warm.text.contains("Toggle Docked"),
            "missing 'Toggle Docked' in: {}",
            warm.text
        );
        assert!(
            warm.text.contains("Quit"),
            "missing 'Quit' in: {}",
            warm.text
        );
    }
}
