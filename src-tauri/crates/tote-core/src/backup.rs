use std::collections::{HashMap, HashSet};
use std::fs::{File, OpenOptions};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::Instant;

use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Nonce};
use flate2::Compression;
use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::config::setting_keys;
use crate::db::{
    Clip, CollectionRule, CollectionRuleInput, Db, NewClip, Scratchpad, now_ms,
    restrict_private_dir, restrict_private_file,
};
use crate::error::{ToteError, ToteResult};

const BACKUP_VERSION: u32 = 2;
const BACKUP_MAGIC_V2: [u8; 8] = *b"TOTEBAK\x02";
const BACKUP_HEADER_LEN: usize = 50;
const FLAG_DEFLATE_METADATA: u16 = 1;

const MIN_PASSPHRASE_LEN: usize = 6;
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;
const AEAD_TAG_LEN: usize = 16;
const CHUNK_PLAINTEXT_SIZE: usize = 256 * 1024;
const MAX_CHUNK_FRAME_LEN: usize = CHUNK_PLAINTEXT_SIZE + AEAD_TAG_LEN;

const DEFAULT_KDF_M_COST: u32 = 19_456;
const DEFAULT_KDF_T_COST: u32 = 2;
const DEFAULT_KDF_P_COST: u32 = 1;

const MIN_KDF_M_COST: u32 = 8_192;
const MAX_KDF_M_COST: u32 = 262_144;
const MIN_KDF_T_COST: u32 = 1;
const MAX_KDF_T_COST: u32 = 16;
const MIN_KDF_P_COST: u32 = 1;
const MAX_KDF_P_COST: u32 = 8;

const MAX_COMPRESSED_META_BYTES: usize = 64 * 1024 * 1024;
const MAX_DECOMPRESSED_META_BYTES: u64 = 256 * 1024 * 1024;
const MAX_IMAGE_NAME_BYTES: usize = 512;
const MAX_IMAGE_ENTRY_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSummary {
    pub clip_count: usize,
    pub image_count: usize,
    pub scratchpad_count: usize,
    pub rule_count: usize,
    pub path: String,
    pub archive_bytes: u64,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupMetadata {
    version: u32,
    exported_at: i64,
    clips: Vec<Clip>,
    scratchpads: Vec<Scratchpad>,
    rules: Vec<CollectionRule>,
    settings: HashMap<String, String>,
}

/// Snapshot of database records collected under a brief DB lock prior to
/// running Argon2id, compression, image streaming, and encryption off-lock.
pub struct BackupSnapshot {
    metadata: BackupMetadata,
    image_names: Vec<String>,
    existing_images: HashSet<String>,
    started_at: Instant,
}

struct TempFileGuard {
    path: Option<PathBuf>,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path: Some(path) }
    }

    fn disarm(&mut self) {
        self.path = None;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if let Some(ref path) = self.path {
            let _ = std::fs::remove_file(path);
        }
    }
}

struct TempDirGuard {
    path: Option<PathBuf>,
}

impl TempDirGuard {
    fn new(path: PathBuf) -> Self {
        Self { path: Some(path) }
    }

    fn path(&self) -> &Path {
        self.path.as_deref().unwrap_or_else(|| Path::new(""))
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        if let Some(ref path) = self.path {
            let _ = std::fs::remove_dir_all(path);
        }
    }
}

struct PromotedFilesGuard {
    paths: Vec<PathBuf>,
    armed: bool,
}

impl PromotedFilesGuard {
    fn new() -> Self {
        Self {
            paths: Vec::new(),
            armed: true,
        }
    }

    fn record(&mut self, path: PathBuf) {
        self.paths.push(path);
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for PromotedFilesGuard {
    fn drop(&mut self) {
        if self.armed {
            for path in &self.paths {
                let _ = std::fs::remove_file(path);
            }
        }
    }
}

/// Authenticated and verified backup contents staged on disk prior to
/// acquiring the SQLite lock for an atomic single-transaction restore.
pub struct StagedBackup {
    metadata: BackupMetadata,
    staged_images: Vec<String>,
    staging_dir: TempDirGuard,
    src_path: PathBuf,
    archive_bytes: u64,
    started_at: Instant,
}

fn validate_passphrase(passphrase: &str) -> ToteResult<()> {
    if passphrase.len() < MIN_PASSPHRASE_LEN {
        return Err(ToteError::InvalidInput(format!(
            "Passphrase must be at least {MIN_PASSPHRASE_LEN} characters."
        )));
    }
    Ok(())
}

fn derive_key(
    passphrase: &str,
    salt: &[u8; SALT_LEN],
    m_cost: u32,
    t_cost: u32,
    p_cost: u32,
) -> ToteResult<[u8; 32]> {
    let params = Params::new(m_cost, t_cost, p_cost, Some(32))
        .map_err(|err| ToteError::InvalidInput(format!("Key derivation setup failed: {err}")))?;
    let mut key = [0u8; 32];
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(passphrase.as_bytes(), salt, &mut key)
        .map_err(|err| ToteError::InvalidInput(format!("Key derivation failed: {err}")))?;
    Ok(key)
}

fn random_bytes<const N: usize>() -> ToteResult<[u8; N]> {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf)
        .map_err(|err| ToteError::InvalidInput(format!("Random generator failed: {err}")))?;
    Ok(buf)
}

fn encode_header(
    flags: u16,
    m_cost: u32,
    t_cost: u32,
    p_cost: u32,
    salt: &[u8; SALT_LEN],
    base_nonce: &[u8; NONCE_LEN],
) -> [u8; BACKUP_HEADER_LEN] {
    let mut header = [0u8; BACKUP_HEADER_LEN];
    header[0..8].copy_from_slice(&BACKUP_MAGIC_V2);
    header[8..10].copy_from_slice(&flags.to_le_bytes());
    header[10..14].copy_from_slice(&m_cost.to_le_bytes());
    header[14..18].copy_from_slice(&t_cost.to_le_bytes());
    header[18..22].copy_from_slice(&p_cost.to_le_bytes());
    header[22..38].copy_from_slice(salt);
    header[38..50].copy_from_slice(base_nonce);
    header
}

struct ParsedHeader {
    raw: [u8; BACKUP_HEADER_LEN],
    m_cost: u32,
    t_cost: u32,
    p_cost: u32,
    salt: [u8; SALT_LEN],
    base_nonce: [u8; NONCE_LEN],
}

fn parse_header(raw: [u8; BACKUP_HEADER_LEN]) -> ToteResult<ParsedHeader> {
    if raw[0] == b'{' || raw[0] == b'[' {
        return Err(ToteError::InvalidInput(
            "This backup uses an older unsupported format. Export a new backup with Tote."
                .to_string(),
        ));
    }
    if raw[0..8] != BACKUP_MAGIC_V2 {
        return Err(ToteError::InvalidInput(
            "Selected file is not a valid Tote backup.".to_string(),
        ));
    }
    let flags = u16::from_le_bytes([raw[8], raw[9]]);
    if flags != FLAG_DEFLATE_METADATA {
        return Err(ToteError::InvalidInput(format!(
            "Unsupported backup flags: {flags}."
        )));
    }
    let m_cost = u32::from_le_bytes([raw[10], raw[11], raw[12], raw[13]]);
    let t_cost = u32::from_le_bytes([raw[14], raw[15], raw[16], raw[17]]);
    let p_cost = u32::from_le_bytes([raw[18], raw[19], raw[20], raw[21]]);
    if !(MIN_KDF_M_COST..=MAX_KDF_M_COST).contains(&m_cost)
        || !(MIN_KDF_T_COST..=MAX_KDF_T_COST).contains(&t_cost)
        || !(MIN_KDF_P_COST..=MAX_KDF_P_COST).contains(&p_cost)
    {
        return Err(ToteError::InvalidInput(
            "Backup header contains invalid key derivation parameters.".to_string(),
        ));
    }
    let mut salt = [0u8; SALT_LEN];
    salt.copy_from_slice(&raw[22..38]);
    let mut base_nonce = [0u8; NONCE_LEN];
    base_nonce.copy_from_slice(&raw[38..50]);

    Ok(ParsedHeader {
        raw,
        m_cost,
        t_cost,
        p_cost,
        salt,
        base_nonce,
    })
}

fn derive_chunk_nonce(base_nonce: &[u8; NONCE_LEN], chunk_index: u64) -> [u8; NONCE_LEN] {
    let mut nonce = *base_nonce;
    let idx_bytes = chunk_index.to_le_bytes();
    for (slot, byte) in nonce[4..12].iter_mut().zip(idx_bytes.iter()) {
        *slot ^= *byte;
    }
    nonce
}

fn build_chunk_aad(
    header: &[u8; BACKUP_HEADER_LEN],
    chunk_index: u64,
    is_final: u8,
) -> [u8; BACKUP_HEADER_LEN + 9] {
    let mut aad = [0u8; BACKUP_HEADER_LEN + 9];
    aad[0..BACKUP_HEADER_LEN].copy_from_slice(header);
    aad[BACKUP_HEADER_LEN..BACKUP_HEADER_LEN + 8].copy_from_slice(&chunk_index.to_le_bytes());
    aad[BACKUP_HEADER_LEN + 8] = is_final;
    aad
}

struct ChunkedAeadWriter<W: Write> {
    inner: W,
    cipher: ChaCha20Poly1305,
    header: [u8; BACKUP_HEADER_LEN],
    base_nonce: [u8; NONCE_LEN],
    chunk_index: u64,
    buf: Vec<u8>,
}

impl<W: Write> ChunkedAeadWriter<W> {
    fn new(
        mut inner: W,
        key: [u8; 32],
        header: [u8; BACKUP_HEADER_LEN],
        base_nonce: [u8; NONCE_LEN],
    ) -> ToteResult<Self> {
        inner.write_all(&header)?;
        Ok(Self {
            inner,
            cipher: ChaCha20Poly1305::new(&key.into()),
            header,
            base_nonce,
            chunk_index: 0,
            buf: Vec::with_capacity(CHUNK_PLAINTEXT_SIZE),
        })
    }

    fn flush_chunk(&mut self, is_final: bool) -> std::io::Result<()> {
        let final_flag = u8::from(is_final);
        let nonce_bytes = derive_chunk_nonce(&self.base_nonce, self.chunk_index);
        let aad = build_chunk_aad(&self.header, self.chunk_index, final_flag);
        let ciphertext = self
            .cipher
            .encrypt(
                Nonce::from_slice(&nonce_bytes),
                Payload {
                    msg: &self.buf,
                    aad: &aad,
                },
            )
            .map_err(|_| std::io::Error::other("Could not encrypt backup chunk."))?;
        let frame_len = u32::try_from(ciphertext.len())
            .map_err(|_| std::io::Error::other("Encrypted chunk exceeds frame size."))?;
        self.inner.write_all(&frame_len.to_le_bytes())?;
        self.inner.write_all(&[final_flag])?;
        self.inner.write_all(&ciphertext)?;
        self.buf.clear();
        self.chunk_index = self
            .chunk_index
            .checked_add(1)
            .ok_or_else(|| std::io::Error::other("Backup archive exceeds maximum chunk count."))?;
        Ok(())
    }

    fn finish(mut self) -> ToteResult<W> {
        self.flush_chunk(true)?;
        self.inner.flush()?;
        Ok(self.inner)
    }
}

impl<W: Write> Write for ChunkedAeadWriter<W> {
    fn write(&mut self, mut src: &[u8]) -> std::io::Result<usize> {
        let total = src.len();
        while !src.is_empty() {
            let space = CHUNK_PLAINTEXT_SIZE - self.buf.len();
            let take = space.min(src.len());
            self.buf.extend_from_slice(&src[..take]);
            src = &src[take..];
            if self.buf.len() == CHUNK_PLAINTEXT_SIZE {
                self.flush_chunk(false)?;
            }
        }
        Ok(total)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

struct ChunkedAeadReader<R: Read> {
    inner: R,
    cipher: ChaCha20Poly1305,
    header: [u8; BACKUP_HEADER_LEN],
    base_nonce: [u8; NONCE_LEN],
    chunk_index: u64,
    plain_buf: Vec<u8>,
    plain_pos: usize,
    reached_final: bool,
}

impl<R: Read> ChunkedAeadReader<R> {
    fn new(mut inner: R, passphrase: &str) -> ToteResult<Self> {
        let mut raw_header = [0u8; BACKUP_HEADER_LEN];
        let mut read_so_far = 0usize;
        while read_so_far < BACKUP_HEADER_LEN {
            let n = inner.read(&mut raw_header[read_so_far..])?;
            if n == 0 {
                if read_so_far > 0 && (raw_header[0] == b'{' || raw_header[0] == b'[') {
                    return Err(ToteError::InvalidInput(
                        "This backup uses an older unsupported format. Export a new backup with Tote."
                            .to_string(),
                    ));
                }
                return Err(ToteError::InvalidInput(
                    "Selected file is not a valid Tote backup.".to_string(),
                ));
            }
            read_so_far += n;
        }
        let parsed = parse_header(raw_header)?;
        let key = derive_key(
            passphrase,
            &parsed.salt,
            parsed.m_cost,
            parsed.t_cost,
            parsed.p_cost,
        )?;
        Ok(Self {
            inner,
            cipher: ChaCha20Poly1305::new(&key.into()),
            header: parsed.raw,
            base_nonce: parsed.base_nonce,
            chunk_index: 0,
            plain_buf: Vec::new(),
            plain_pos: 0,
            reached_final: false,
        })
    }

    fn read_next_chunk(&mut self) -> ToteResult<bool> {
        if self.reached_final {
            return Ok(false);
        }

        let mut frame_head = [0u8; 5];
        self.inner.read_exact(&mut frame_head).map_err(|_| {
            ToteError::InvalidInput("Backup file is corrupted or incomplete.".to_string())
        })?;
        let frame_len =
            u32::from_le_bytes([frame_head[0], frame_head[1], frame_head[2], frame_head[3]])
                as usize;
        let is_final = frame_head[4];
        if !(AEAD_TAG_LEN..=MAX_CHUNK_FRAME_LEN).contains(&frame_len) || is_final > 1 {
            return Err(ToteError::InvalidInput(
                "Backup file is corrupted or invalid.".to_string(),
            ));
        }

        let mut ciphertext = vec![0u8; frame_len];
        self.inner.read_exact(&mut ciphertext).map_err(|_| {
            ToteError::InvalidInput("Backup file is corrupted or incomplete.".to_string())
        })?;

        let nonce_bytes = derive_chunk_nonce(&self.base_nonce, self.chunk_index);
        let aad = build_chunk_aad(&self.header, self.chunk_index, is_final);
        let plaintext = self
            .cipher
            .decrypt(
                Nonce::from_slice(&nonce_bytes),
                Payload {
                    msg: &ciphertext,
                    aad: &aad,
                },
            )
            .map_err(|_| {
                if self.chunk_index == 0 {
                    ToteError::InvalidInput(
                        "Wrong passphrase or corrupted backup file. Check your passphrase and try again."
                            .to_string(),
                    )
                } else {
                    ToteError::InvalidInput("Backup file is corrupted or incomplete.".to_string())
                }
            })?;

        self.chunk_index = self.chunk_index.checked_add(1).ok_or_else(|| {
            ToteError::InvalidInput("Backup archive exceeds maximum chunk count.".to_string())
        })?;
        self.plain_buf = plaintext;
        self.plain_pos = 0;

        if is_final == 1 {
            self.reached_final = true;
            let mut trailing = [0u8; 1];
            if self.inner.read(&mut trailing)? != 0 {
                return Err(ToteError::InvalidInput(
                    "Backup file contains unexpected trailing data.".to_string(),
                ));
            }
        }

        Ok(true)
    }

    fn read_exact_tote(&mut self, mut dst: &mut [u8]) -> ToteResult<()> {
        while !dst.is_empty() {
            if self.plain_pos == self.plain_buf.len() && !self.read_next_chunk()? {
                return Err(ToteError::InvalidInput(
                    "Backup file is corrupted or incomplete.".to_string(),
                ));
            }
            let available = &self.plain_buf[self.plain_pos..];
            let take = available.len().min(dst.len());
            dst[..take].copy_from_slice(&available[..take]);
            self.plain_pos += take;
            dst = &mut dst[take..];
        }
        Ok(())
    }

    fn finish_verify(&mut self) -> ToteResult<()> {
        if self.plain_pos < self.plain_buf.len() {
            return Err(ToteError::InvalidInput(
                "Backup payload contains unexpected trailing data.".to_string(),
            ));
        }
        while !self.reached_final {
            self.read_next_chunk()?;
            if !self.plain_buf.is_empty() {
                return Err(ToteError::InvalidInput(
                    "Backup payload contains unexpected trailing data.".to_string(),
                ));
            }
        }
        Ok(())
    }
}

fn is_safe_single_file_name(name: &str) -> bool {
    if name.is_empty()
        || name.len() > MAX_IMAGE_NAME_BYTES
        || name.contains('/')
        || name.contains('\\')
        || name.contains(':')
    {
        return false;
    }
    let mut comps = Path::new(name).components();
    matches!(
        (comps.next(), comps.next()),
        (Some(Component::Normal(_)), None)
    )
}

fn extract_safe_basename(raw_path: &str) -> Option<String> {
    let candidate = raw_path.rsplit(['/', '\\']).next()?;
    is_safe_single_file_name(candidate).then(|| candidate.to_string())
}

fn create_private_new_file(path: &Path) -> std::io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)
}

fn is_excluded_setting(key: &str) -> bool {
    matches!(
        key,
        setting_keys::AI_API_KEY
            | setting_keys::MCP_PENDING_COPY
            | setting_keys::MCP_LAST_UPDATED_MS
            | setting_keys::WINDOW_SIZE
    )
}

fn collect_snapshot_image_names(clips: &[Clip]) -> Vec<String> {
    let mut names = Vec::new();
    let mut seen = HashSet::new();
    for clip in clips {
        for raw_path in [
            clip.image_path.as_deref(),
            clip.original_image_path.as_deref(),
        ]
        .into_iter()
        .flatten()
        {
            if let Some(name) = extract_safe_basename(raw_path)
                && seen.insert(name.clone())
            {
                names.push(name);
            }
        }
    }
    names
}

/// Captures a consistent snapshot of all backupable database rows and records
/// which referenced image files exist on disk under the brief DB lock.
/// Callers can release the DB lock immediately after this returns.
pub fn snapshot_backup_data(
    db: &Db,
    images_dir: &Path,
    include_unpinned_images: bool,
) -> ToteResult<BackupSnapshot> {
    let started_at = Instant::now();
    let mut clips = db.list_all_clips_for_backup()?;
    if !include_unpinned_images {
        clips.retain(|clip| {
            clip.kind != crate::classifier::ClipKind::Image
                || clip.pinned
                || clip.mcp_shared
                || clip
                    .collection
                    .as_deref()
                    .is_some_and(|c| !c.trim().is_empty())
        });
    }
    let scratchpads = db.list_scratchpads()?;
    let rules = db.list_collection_rules()?;
    let mut settings = db.list_all_settings()?;
    settings.retain(|k, _| !is_excluded_setting(k));

    let image_names = collect_snapshot_image_names(&clips);
    let canonical_images_dir = images_dir.canonicalize().ok();
    let mut existing_images = HashSet::new();
    for file_name in &image_names {
        let disk_path = images_dir.join(file_name);
        if let Some(ref canon_dir) = canonical_images_dir {
            let Ok(canon_file) = disk_path.canonicalize() else {
                continue;
            };
            if !canon_file.starts_with(canon_dir) || !canon_file.is_file() {
                continue;
            }
            existing_images.insert(file_name.clone());
        } else if disk_path.is_file() {
            existing_images.insert(file_name.clone());
        }
    }

    Ok(BackupSnapshot {
        metadata: BackupMetadata {
            version: BACKUP_VERSION,
            exported_at: now_ms(),
            clips,
            scratchpads,
            rules,
            settings,
        },
        image_names,
        existing_images,
        started_at,
    })
}

/// Compresses metadata, streams raw images, encrypts with chunked
/// ChaCha20-Poly1305, and atomically writes the archive to `dest_path`.
pub fn write_encrypted_backup(
    snapshot: BackupSnapshot,
    images_dir: &Path,
    dest_path: &Path,
    passphrase: &str,
) -> ToteResult<BackupSummary> {
    validate_passphrase(passphrase)?;
    if dest_path.is_dir() {
        return Err(ToteError::InvalidInput(
            "Destination path is a folder. Choose a .tote-backup filename instead.".to_string(),
        ));
    }

    if let Some(parent) = dest_path.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)?;
    }

    let clip_count = snapshot.metadata.clips.len();
    let scratchpad_count = snapshot.metadata.scratchpads.len();
    let rule_count = snapshot.metadata.rules.len();

    let mut meta_encoder = DeflateEncoder::new(Vec::new(), Compression::default());
    serde_json::to_writer(&mut meta_encoder, &snapshot.metadata)
        .map_err(|err| ToteError::InvalidInput(format!("Could not serialize backup: {err}")))?;
    if meta_encoder.total_in() > MAX_DECOMPRESSED_META_BYTES {
        return Err(ToteError::InvalidInput(
            "Backup metadata exceeds maximum supported size.".to_string(),
        ));
    }
    let meta_compressed = meta_encoder
        .finish()
        .map_err(|err| ToteError::InvalidInput(format!("Could not compress backup: {err}")))?;
    if meta_compressed.len() > MAX_COMPRESSED_META_BYTES {
        return Err(ToteError::InvalidInput(
            "Compressed backup metadata exceeds maximum supported size.".to_string(),
        ));
    }
    let meta_len = u32::try_from(meta_compressed.len()).map_err(|_| {
        ToteError::InvalidInput("Backup metadata exceeds maximum size.".to_string())
    })?;

    let salt = random_bytes::<SALT_LEN>()?;
    let base_nonce = random_bytes::<NONCE_LEN>()?;
    let key = derive_key(
        passphrase,
        &salt,
        DEFAULT_KDF_M_COST,
        DEFAULT_KDF_T_COST,
        DEFAULT_KDF_P_COST,
    )?;
    let header = encode_header(
        FLAG_DEFLATE_METADATA,
        DEFAULT_KDF_M_COST,
        DEFAULT_KDF_T_COST,
        DEFAULT_KDF_P_COST,
        &salt,
        &base_nonce,
    );

    let temp_name = format!(
        ".{}.tmp.{}",
        dest_path
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|n| !n.is_empty())
            .unwrap_or("tote-backup"),
        Uuid::new_v4()
    );
    let temp_path = dest_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(|p| p.join(&temp_name))
        .unwrap_or_else(|| PathBuf::from(&temp_name));

    let temp_file = create_private_new_file(&temp_path)?;
    let mut temp_guard = TempFileGuard::new(temp_path.clone());
    let mut enc_writer = ChunkedAeadWriter::new(
        BufWriter::with_capacity(64 * 1024, temp_file),
        key,
        header,
        base_nonce,
    )?;

    // Section 1: compressed JSON metadata.
    enc_writer.write_all(&meta_len.to_le_bytes())?;
    enc_writer.write_all(&meta_compressed)?;

    // Section 2: sentinel-terminated raw image stream.
    let canonical_images_dir = images_dir.canonicalize().ok();
    let mut exported_images = 0usize;
    let mut copy_buf = vec![0u8; 64 * 1024];

    for file_name in &snapshot.image_names {
        let existed_at_snapshot = snapshot.existing_images.contains(file_name);
        let disk_path = images_dir.join(file_name);
        if let Some(ref canon_dir) = canonical_images_dir {
            let Ok(canon_file) = disk_path.canonicalize() else {
                if existed_at_snapshot {
                    return Err(ToteError::InvalidInput(format!(
                        "Image {file_name} changed while exporting backup. Try again."
                    )));
                }
                continue;
            };
            if !canon_file.starts_with(canon_dir) {
                continue;
            }
        }
        let mut file = match File::open(&disk_path) {
            Ok(f) => f,
            Err(_) if existed_at_snapshot => {
                return Err(ToteError::InvalidInput(format!(
                    "Image {file_name} changed while exporting backup. Try again."
                )));
            }
            Err(_) => continue,
        };
        let Ok(meta) = file.metadata() else {
            if existed_at_snapshot {
                return Err(ToteError::InvalidInput(format!(
                    "Image {file_name} changed while exporting backup. Try again."
                )));
            }
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let data_len = meta.len();
        if data_len > MAX_IMAGE_ENTRY_BYTES {
            return Err(ToteError::InvalidInput(format!(
                "Image {file_name} exceeds maximum backup entry size."
            )));
        }
        let name_bytes = file_name.as_bytes();
        let Ok(name_len) = u16::try_from(name_bytes.len()) else {
            continue;
        };
        if name_len == 0 {
            continue;
        }

        enc_writer.write_all(&name_len.to_le_bytes())?;
        enc_writer.write_all(name_bytes)?;
        enc_writer.write_all(&data_len.to_le_bytes())?;

        let mut remaining = data_len;
        while remaining > 0 {
            let want = (copy_buf.len() as u64).min(remaining) as usize;
            let n = file.read(&mut copy_buf[..want])?;
            if n == 0 {
                return Err(ToteError::InvalidInput(format!(
                    "Image {file_name} changed while exporting backup. Try again."
                )));
            }
            enc_writer.write_all(&copy_buf[..n])?;
            remaining -= n as u64;
        }
        exported_images += 1;
    }

    // Section 2 sentinel (`name_len == 0`).
    enc_writer.write_all(&0u16.to_le_bytes())?;

    let mut buffered = enc_writer.finish()?;
    buffered.flush()?;
    let file = buffered
        .into_inner()
        .map_err(|err| ToteError::Io(err.into_error()))?;
    file.sync_all()?;
    let archive_bytes = file.metadata()?.len();
    drop(file);

    std::fs::rename(&temp_path, dest_path)?;
    temp_guard.disarm();
    restrict_private_file(dest_path);

    Ok(BackupSummary {
        clip_count,
        image_count: exported_images,
        scratchpad_count,
        rule_count,
        path: dest_path.to_string_lossy().into_owned(),
        archive_bytes,
        duration_ms: snapshot.started_at.elapsed().as_millis() as u64,
    })
}

pub fn export_encrypted_backup(
    db: &Db,
    images_dir: &Path,
    dest_path: &Path,
    passphrase: &str,
) -> ToteResult<BackupSummary> {
    export_encrypted_backup_with_options(db, images_dir, dest_path, passphrase, true)
}

pub fn export_encrypted_backup_with_options(
    db: &Db,
    images_dir: &Path,
    dest_path: &Path,
    passphrase: &str,
    include_unpinned_images: bool,
) -> ToteResult<BackupSummary> {
    validate_passphrase(passphrase)?;
    let snapshot = snapshot_backup_data(db, images_dir, include_unpinned_images)?;
    write_encrypted_backup(snapshot, images_dir, dest_path, passphrase)
}

/// Reads, decrypts, and authenticates an entire v2 backup archive into a private
/// staging directory under `images_dir` without acquiring the SQLite lock.
pub fn read_and_stage_encrypted_backup(
    images_dir: &Path,
    src_path: &Path,
    passphrase: &str,
) -> ToteResult<StagedBackup> {
    validate_passphrase(passphrase)?;
    let started_at = Instant::now();

    let file = File::open(src_path)?;
    let archive_bytes = file.metadata()?.len();
    let mut reader = ChunkedAeadReader::new(BufReader::with_capacity(64 * 1024, file), passphrase)?;

    // Section 1: compressed JSON metadata.
    let mut meta_len_bytes = [0u8; 4];
    reader.read_exact_tote(&mut meta_len_bytes)?;
    let meta_len = u32::from_le_bytes(meta_len_bytes) as usize;
    if meta_len == 0 || meta_len > MAX_COMPRESSED_META_BYTES {
        return Err(ToteError::InvalidInput(
            "Decrypted backup metadata size is invalid.".to_string(),
        ));
    }
    let mut meta_compressed = vec![0u8; meta_len];
    reader.read_exact_tote(&mut meta_compressed)?;

    let mut meta_plain = Vec::new();
    let mut limited =
        DeflateDecoder::new(&meta_compressed[..]).take(MAX_DECOMPRESSED_META_BYTES + 1);
    limited.read_to_end(&mut meta_plain).map_err(|_| {
        ToteError::InvalidInput("Decrypted backup metadata is corrupted.".to_string())
    })?;
    if meta_plain.len() as u64 > MAX_DECOMPRESSED_META_BYTES {
        return Err(ToteError::InvalidInput(
            "Decrypted backup metadata exceeds safety limit.".to_string(),
        ));
    }

    let metadata: BackupMetadata = serde_json::from_slice(&meta_plain)
        .map_err(|_| ToteError::InvalidInput("Decrypted backup payload is invalid.".to_string()))?;
    if metadata.version != BACKUP_VERSION {
        return Err(ToteError::InvalidInput(format!(
            "Unsupported backup payload version: {}.",
            metadata.version
        )));
    }

    std::fs::create_dir_all(images_dir)?;
    let staging_path = images_dir.join(format!(".restore-tmp-{}", Uuid::new_v4()));
    std::fs::create_dir(&staging_path)?;
    restrict_private_dir(&staging_path);
    let staging_guard = TempDirGuard::new(staging_path);

    // Section 2: sentinel-terminated raw image stream.
    let mut staged_images = Vec::new();
    let mut seen_names = HashSet::new();
    let mut buf = vec![0u8; 64 * 1024];

    loop {
        let mut name_len_bytes = [0u8; 2];
        reader.read_exact_tote(&mut name_len_bytes)?;
        let name_len = u16::from_le_bytes(name_len_bytes) as usize;
        if name_len == 0 {
            break;
        }
        if name_len > MAX_IMAGE_NAME_BYTES {
            return Err(ToteError::InvalidInput(
                "Backup image filename exceeds safety limit.".to_string(),
            ));
        }

        let mut name_raw = vec![0u8; name_len];
        reader.read_exact_tote(&mut name_raw)?;
        let file_name = String::from_utf8(name_raw).map_err(|_| {
            ToteError::InvalidInput("Backup image filename is not valid UTF-8.".to_string())
        })?;

        let mut data_len_bytes = [0u8; 8];
        reader.read_exact_tote(&mut data_len_bytes)?;
        let data_len = u64::from_le_bytes(data_len_bytes);
        if data_len > MAX_IMAGE_ENTRY_BYTES {
            return Err(ToteError::InvalidInput(
                "Backup image entry exceeds safety limit.".to_string(),
            ));
        }

        let should_stage =
            is_safe_single_file_name(&file_name) && seen_names.insert(file_name.clone());
        let mut out_file = if should_stage {
            let dest = staging_guard.path().join(&file_name);
            Some(BufWriter::with_capacity(
                64 * 1024,
                create_private_new_file(&dest)?,
            ))
        } else {
            None
        };

        let mut remaining = data_len;
        while remaining > 0 {
            let chunk_len = (buf.len() as u64).min(remaining) as usize;
            reader.read_exact_tote(&mut buf[..chunk_len])?;
            if let Some(ref mut writer) = out_file {
                writer.write_all(&buf[..chunk_len])?;
            }
            remaining -= chunk_len as u64;
        }

        if let Some(mut writer) = out_file {
            writer.flush()?;
            staged_images.push(file_name);
        }
    }

    reader.finish_verify()?;

    Ok(StagedBackup {
        metadata,
        staged_images,
        staging_dir: staging_guard,
        src_path: src_path.to_path_buf(),
        archive_bytes,
        started_at,
    })
}

/// Applies a verified `StagedBackup` inside one immediate SQLite transaction
/// and promotes staged images under an RAII rollback guard.
pub fn apply_staged_backup(
    db: &Db,
    images_dir: &Path,
    staged: StagedBackup,
) -> ToteResult<BackupSummary> {
    std::fs::create_dir_all(images_dir)?;
    let mut promoted_guard = PromotedFilesGuard::new();

    let (restored_clips, restored_images, restored_pads, restored_rules) =
        db.with_transaction(|db| {
            let mut existing_clip_ids = db.list_clip_ids()?;
            let mut restored_clips = 0usize;

            let remap_image_path = |raw: Option<&str>| -> Option<String> {
                raw.and_then(extract_safe_basename)
                    .map(|name| images_dir.join(name).to_string_lossy().into_owned())
            };

            for clip in &staged.metadata.clips {
                let remapped_image = remap_image_path(clip.image_path.as_deref());
                let remapped_original = remap_image_path(clip.original_image_path.as_deref());
                let existing_same_id = existing_clip_ids.contains(&clip.id);
                let new_clip = NewClip {
                    id: (!existing_same_id).then(|| clip.id.clone()),
                    kind: clip.kind,
                    content: clip.content.clone(),
                    preview: clip.preview.clone(),
                    language: clip.language.clone(),
                    image_path: remapped_image,
                    width: clip.width,
                    height: clip.height,
                    byte_size: clip.byte_size,
                    ocr_text: clip.ocr_text.clone(),
                    html_content: clip.html_content.clone(),
                    source_app: clip.source_app.clone(),
                    content_hash: clip.content_hash.clone(),
                    pinned: clip.pinned,
                    collection: clip.collection.clone(),
                    mcp_shared: clip.mcp_shared,
                    expires_at: clip.expires_at,
                };
                let stored = db.upsert_clip_at(new_clip, clip.updated_at)?;
                existing_clip_ids.insert(stored.id.clone());
                if remapped_original.is_some() || clip.annotations_json.is_some() {
                    db.set_clip_annotation_state(
                        &stored.id,
                        remapped_original.as_deref(),
                        clip.annotations_json.as_deref(),
                    )?;
                }
                restored_clips += 1;
            }

            let mut restored_pads = 0usize;
            let existing_pads = db.list_scratchpads()?;
            let mut updated_pad_ids = HashSet::new();
            for pad in &staged.metadata.scratchpads {
                let matched = existing_pads
                    .iter()
                    .find(|p| p.id == pad.id && !updated_pad_ids.contains(&p.id))
                    .or_else(|| {
                        existing_pads.iter().find(|p| {
                            p.title.eq_ignore_ascii_case(&pad.title)
                                && !updated_pad_ids.contains(&p.id)
                        })
                    });
                if let Some(existing) = matched {
                    updated_pad_ids.insert(existing.id.clone());
                    if !pad.content.trim().is_empty() {
                        db.save_scratchpad(
                            &existing.id,
                            Some(&pad.title),
                            &pad.content,
                            Some(pad.pinned),
                        )?;
                    }
                } else {
                    let created = db.create_scratchpad(&pad.title)?;
                    updated_pad_ids.insert(created.id.clone());
                    db.save_scratchpad(
                        &created.id,
                        Some(&pad.title),
                        &pad.content,
                        Some(pad.pinned),
                    )?;
                }
                restored_pads += 1;
            }

            let mut restored_rules = 0usize;
            for rule in &staged.metadata.rules {
                let input = CollectionRuleInput {
                    id: Some(rule.id.clone()),
                    name: rule.name.clone(),
                    enabled: rule.enabled,
                    match_source_app: rule.match_source_app.clone(),
                    match_url_domain: rule.match_url_domain.clone(),
                    match_regex: rule.match_regex.clone(),
                    target_collection: rule.target_collection.clone(),
                    expire_after_minutes: rule.expire_after_minutes,
                };
                match db.upsert_collection_rule(&input) {
                    Ok(_) => restored_rules += 1,
                    Err(ToteError::InvalidInput(_)) => {}
                    Err(err) => return Err(err),
                }
            }

            for (key, value) in &staged.metadata.settings {
                if !is_excluded_setting(key) {
                    db.set_setting(key, value)?;
                }
            }

            let mut restored_images = 0usize;
            for file_name in &staged.staged_images {
                let src = staged.staging_dir.path().join(file_name);
                let dest = images_dir.join(file_name);
                if !dest.exists() {
                    std::fs::rename(&src, &dest)?;
                    restrict_private_file(&dest);
                    promoted_guard.record(dest);
                }
                restored_images += 1;
            }

            Ok((
                restored_clips,
                restored_images,
                restored_pads,
                restored_rules,
            ))
        })?;

    promoted_guard.disarm();

    Ok(BackupSummary {
        clip_count: restored_clips,
        image_count: restored_images,
        scratchpad_count: restored_pads,
        rule_count: restored_rules,
        path: staged.src_path.to_string_lossy().into_owned(),
        archive_bytes: staged.archive_bytes,
        duration_ms: staged.started_at.elapsed().as_millis() as u64,
    })
}

pub fn import_encrypted_backup(
    db: &Db,
    images_dir: &Path,
    src_path: &Path,
    passphrase: &str,
) -> ToteResult<BackupSummary> {
    let staged = read_and_stage_encrypted_backup(images_dir, src_path, passphrase)?;
    apply_staged_backup(db, images_dir, staged)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_custom_v2_archive(
        dest: &Path,
        passphrase: &str,
        metadata: &BackupMetadata,
        images: &[(&str, &[u8])],
    ) {
        let mut meta_enc = DeflateEncoder::new(Vec::new(), Compression::default());
        serde_json::to_writer(&mut meta_enc, metadata).unwrap();
        let meta_comp = meta_enc.finish().unwrap();

        let salt = [7u8; SALT_LEN];
        let base_nonce = [9u8; NONCE_LEN];
        let key = derive_key(
            passphrase,
            &salt,
            DEFAULT_KDF_M_COST,
            DEFAULT_KDF_T_COST,
            DEFAULT_KDF_P_COST,
        )
        .unwrap();
        let header = encode_header(
            FLAG_DEFLATE_METADATA,
            DEFAULT_KDF_M_COST,
            DEFAULT_KDF_T_COST,
            DEFAULT_KDF_P_COST,
            &salt,
            &base_nonce,
        );

        let file = File::create(dest).unwrap();
        let mut writer = ChunkedAeadWriter::new(file, key, header, base_nonce).unwrap();
        writer
            .write_all(&(meta_comp.len() as u32).to_le_bytes())
            .unwrap();
        writer.write_all(&meta_comp).unwrap();
        for (name, bytes) in images {
            let name_bytes = name.as_bytes();
            writer
                .write_all(&(name_bytes.len() as u16).to_le_bytes())
                .unwrap();
            writer.write_all(name_bytes).unwrap();
            writer
                .write_all(&(bytes.len() as u64).to_le_bytes())
                .unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.write_all(&0u16.to_le_bytes()).unwrap();
        writer.finish().unwrap();
    }

    fn has_restore_tmp_dirs(dir: &Path) -> bool {
        std::fs::read_dir(dir)
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().starts_with(".restore-tmp-"))
    }

    #[test]
    fn encrypted_backup_round_trip_and_wrong_passphrase_rejection() {
        let base = std::env::temp_dir().join(format!("tote-backup-test-{}", Uuid::new_v4()));
        let src_images = base.join("src-images");
        let dst_images = base.join("dst-images");
        std::fs::create_dir_all(&src_images).unwrap();

        let png_bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4];
        std::fs::write(src_images.join("win-shot.png"), &png_bytes).unwrap();

        let db1 = Db::open_in_memory().unwrap();
        let ts = now_ms();
        let mut clip =
            NewClip::from_text("SELECT * FROM users;".into(), Some("DataGrip".into()), ts);
        clip.id = Some("clip-edited-id".into());
        clip.pinned = true;
        clip.mcp_shared = true;
        clip.collection = Some("SQL".into());
        db1.upsert_clip_at(clip, ts).unwrap();

        // Image clip with a Windows-style path to verify cross-platform basename export + remap.
        db1.upsert_clip_at(
            NewClip {
                id: Some("img-win-1".into()),
                kind: crate::classifier::ClipKind::Image,
                content: "Image 2×2".into(),
                preview: "Image 2×2".into(),
                language: Some("IMG".into()),
                image_path: Some(r"C:\Users\alice\AppData\Local\tote\images\win-shot.png".into()),
                width: Some(2),
                height: Some(2),
                byte_size: png_bytes.len() as i64,
                ocr_text: None,
                html_content: None,
                source_app: Some("Snipping Tool".into()),
                content_hash: "hash-win-shot".into(),
                pinned: false,
                collection: None,
                mcp_shared: true,
                expires_at: None,
            },
            ts + 1,
        )
        .unwrap();

        // Two distinct scratchpads sharing the same title must both survive round-trip.
        let pad1 = db1.create_scratchpad("Notes").unwrap();
        db1.save_scratchpad(&pad1.id, Some("Notes"), "First pad body", Some(true))
            .unwrap();
        let pad2 = db1.create_scratchpad("Notes").unwrap();
        db1.save_scratchpad(&pad2.id, Some("Notes"), "Second pad body", Some(false))
            .unwrap();

        db1.set_setting(setting_keys::AI_API_KEY, "sk-secret-do-not-export")
            .unwrap();
        db1.set_setting(setting_keys::AI_TRANSLATE_TARGET, "French")
            .unwrap();
        db1.upsert_collection_rule(&CollectionRuleInput {
            id: None,
            name: "SQL rule".into(),
            enabled: true,
            match_source_app: Some("DataGrip".into()),
            match_url_domain: None,
            match_regex: None,
            target_collection: Some("SQL".into()),
            expire_after_minutes: None,
        })
        .unwrap();

        let archive = base.join("export.tote-backup");
        let exported =
            export_encrypted_backup(&db1, &src_images, &archive, "correct-horse-battery").unwrap();
        assert_eq!(exported.clip_count, 2);
        assert_eq!(exported.image_count, 1);
        assert_eq!(exported.rule_count, 1);
        assert!(exported.archive_bytes > BACKUP_HEADER_LEN as u64);

        // Pre-seed db2 with a locally edited clip sharing the same ID (`clip-edited-id`)
        // but a different content_hash, plus a matching-title scratchpad, to verify zero PK collisions.
        let db2 = Db::open_in_memory().unwrap();
        let mut local_edit = NewClip::from_text(
            "SELECT id FROM users WHERE active = 1;".into(),
            Some("DataGrip".into()),
            ts + 100,
        );
        local_edit.id = Some("clip-edited-id".into());
        db2.upsert_clip_at(local_edit, ts + 100).unwrap();

        assert!(import_encrypted_backup(&db2, &dst_images, &archive, "wrong-passphrase").is_err());
        assert!(!has_restore_tmp_dirs(&dst_images));

        let imported =
            import_encrypted_backup(&db2, &dst_images, &archive, "correct-horse-battery").unwrap();
        assert_eq!(imported.clip_count, 2);
        assert_eq!(imported.image_count, 1);
        assert_eq!(imported.rule_count, 1);
        assert_eq!(imported.archive_bytes, exported.archive_bytes);
        assert!(!has_restore_tmp_dirs(&dst_images));

        // Cross-platform image file restored and path remapped into dst_images.
        let restored_img_path = dst_images.join("win-shot.png");
        assert_eq!(std::fs::read(&restored_img_path).unwrap(), png_bytes);
        let restored_img_clip = db2.get_clip("img-win-1").unwrap().unwrap();
        assert_eq!(
            restored_img_clip.image_path.as_deref(),
            Some(restored_img_path.to_string_lossy().as_ref())
        );
        assert!(restored_img_clip.mcp_shared);

        // Both the locally edited clip and the backed-up version exist (no PK collision), with mcp_shared preserved.
        let all_clips = db2.list_all_clips_for_backup().unwrap();
        let sql_clip = all_clips
            .iter()
            .find(|c| c.content == "SELECT * FROM users;")
            .expect("backed-up SQL clip should be imported");
        assert!(sql_clip.mcp_shared);
        assert!(sql_clip.pinned);
        assert_ne!(sql_clip.id, "clip-edited-id");

        // Both duplicate-titled scratchpads preserved without overwriting each other.
        let pads = db2.list_scratchpads().unwrap();
        let note_bodies: Vec<&str> = pads
            .iter()
            .filter(|p| p.title == "Notes")
            .map(|p| p.content.as_str())
            .collect();
        assert!(note_bodies.contains(&"First pad body"));
        assert!(note_bodies.contains(&"Second pad body"));

        // Settings restored except sensitive AI_API_KEY.
        assert_eq!(
            db2.get_setting(setting_keys::AI_TRANSLATE_TARGET)
                .unwrap()
                .as_deref(),
            Some("French")
        );
        assert_eq!(db2.get_setting(setting_keys::AI_API_KEY).unwrap(), None);

        // Tampered archive containing path-traversal image entries must never write outside dst_images.
        let tampered_archive = base.join("tampered.tote-backup");
        let tampered_meta = BackupMetadata {
            version: BACKUP_VERSION,
            exported_at: ts,
            clips: Vec::new(),
            scratchpads: Vec::new(),
            rules: Vec::new(),
            settings: HashMap::new(),
        };
        write_custom_v2_archive(
            &tampered_archive,
            "correct-horse-battery",
            &tampered_meta,
            &[
                ("../escape.png", &png_bytes),
                (r"C:\evil.png", &png_bytes),
                ("nested/sub.png", &png_bytes),
            ],
        );
        let tampered_res = import_encrypted_backup(
            &db2,
            &dst_images,
            &tampered_archive,
            "correct-horse-battery",
        )
        .unwrap();
        assert_eq!(tampered_res.image_count, 0);
        assert!(!base.join("escape.png").exists());
        assert!(!dst_images.join("nested").exists());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn encrypted_backup_preserves_non_destructive_originals_and_annotations() {
        let base = std::env::temp_dir().join(format!("tote-backup-annot-{}", Uuid::new_v4()));
        let src_images = base.join("src-images");
        let dst_images = base.join("dst-images");
        std::fs::create_dir_all(&src_images).unwrap();

        let orig_path = src_images.join("orig.png");
        let annot_path = src_images.join("annot.png");
        std::fs::write(&orig_path, b"orig-png-bytes").unwrap();
        std::fs::write(&annot_path, b"annot-png-bytes").unwrap();

        let db1 = Db::open_in_memory().unwrap();
        let saved = db1
            .upsert_clip_at(
                NewClip {
                    id: None,
                    kind: crate::classifier::ClipKind::Image,
                    content: "Image 10×10".into(),
                    preview: "Image 10×10".into(),
                    language: Some("IMG".into()),
                    image_path: Some(orig_path.to_string_lossy().into_owned()),
                    width: Some(10),
                    height: Some(10),
                    byte_size: 14,
                    ocr_text: None,
                    html_content: None,
                    source_app: None,
                    content_hash: "orig-hash".into(),
                    pinned: false,
                    collection: None,
                    mcp_shared: false,
                    expires_at: None,
                },
                1000,
            )
            .unwrap();
        let payload_json = r#"{"version":1,"annotations":[{"id":"s1","kind":"step"}]}"#;
        db1.update_clip_annotated_image(
            &saved.id,
            &annot_path.to_string_lossy(),
            10,
            10,
            15,
            "annot-hash",
            Some(payload_json),
            false,
        )
        .unwrap();

        let archive = base.join("annot.tote-backup");
        let exp =
            export_encrypted_backup(&db1, &src_images, &archive, "strong-passphrase").unwrap();
        assert_eq!(exp.image_count, 2);

        let db2 = Db::open_in_memory().unwrap();
        let imp =
            import_encrypted_backup(&db2, &dst_images, &archive, "strong-passphrase").unwrap();
        assert_eq!(imp.image_count, 2);
        let restored = db2.get_clip(&saved.id).unwrap().unwrap();
        assert_eq!(
            restored.image_path.as_deref(),
            Some(dst_images.join("annot.png").to_string_lossy().as_ref())
        );
        assert_eq!(
            restored.original_image_path.as_deref(),
            Some(dst_images.join("orig.png").to_string_lossy().as_ref())
        );
        assert_eq!(restored.annotations_json.as_deref(), Some(payload_json));
        assert!(dst_images.join("orig.png").is_file());
        assert!(dst_images.join("annot.png").is_file());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn v2_archive_avoids_base64_bloat_and_rejects_v1_or_corrupted_archives() {
        let base = std::env::temp_dir().join(format!("tote-backup-corrupt-{}", Uuid::new_v4()));
        let src_images = base.join("src-images");
        let dst_images = base.join("dst-images");
        std::fs::create_dir_all(&src_images).unwrap();
        std::fs::create_dir_all(&dst_images).unwrap();

        // 400 KiB pseudo-random incompressible image spanning multiple 256 KiB AEAD chunks.
        let mut big_img = vec![0u8; 400 * 1024];
        let mut state = 0x1234_5678_9abc_def0u64;
        for b in &mut big_img {
            state = state.wrapping_mul(6364136223846793005).wrapping_add(1);
            *b = (state >> 56) as u8;
        }
        std::fs::write(src_images.join("large.png"), &big_img).unwrap();

        let db1 = Db::open_in_memory().unwrap();
        let ts = now_ms();
        db1.upsert_clip_at(
            NewClip {
                id: Some("big-img-1".into()),
                kind: crate::classifier::ClipKind::Image,
                content: "Image 1000×1000".into(),
                preview: "Image 1000×1000".into(),
                language: Some("IMG".into()),
                image_path: Some(src_images.join("large.png").to_string_lossy().into_owned()),
                width: Some(1000),
                height: Some(1000),
                byte_size: big_img.len() as i64,
                ocr_text: None,
                html_content: None,
                source_app: None,
                content_hash: "big-img-hash".into(),
                pinned: false,
                collection: None,
                mcp_shared: false,
                expires_at: None,
            },
            ts,
        )
        .unwrap();

        let archive = base.join("multi-chunk.tote-backup");
        let exported =
            export_encrypted_backup(&db1, &src_images, &archive, "multi-chunk-pass").unwrap();
        assert_eq!(exported.image_count, 1);
        // Zero Base64 expansion: archive stays well under 1.05x raw image size (+ small metadata).
        assert!(
            exported.archive_bytes < (big_img.len() as u64) + 16 * 1024,
            "expected compact binary archive, got {} bytes for {} byte image",
            exported.archive_bytes,
            big_img.len()
        );

        let valid_bytes = std::fs::read(&archive).unwrap();

        // 1. Legacy v1 JSON archive is rejected with a clear message before KDF.
        let v1_path = base.join("legacy-v1.tote-backup");
        std::fs::write(&v1_path, r#"{"version":1,"kdf":"argon2id","saltB64":""}"#).unwrap();
        let db_check = Db::open_in_memory().unwrap();
        let v1_err = import_encrypted_backup(&db_check, &dst_images, &v1_path, "multi-chunk-pass")
            .unwrap_err()
            .to_string();
        assert!(
            v1_err.contains("older unsupported format"),
            "unexpected v1 error: {v1_err}"
        );

        // 2. Oversized KDF header parameter rejected immediately before Argon2id.
        let mut bad_kdf = valid_bytes.clone();
        bad_kdf[10..14].copy_from_slice(&u32::MAX.to_le_bytes());
        let bad_kdf_path = base.join("bad-kdf.tote-backup");
        std::fs::write(&bad_kdf_path, &bad_kdf).unwrap();
        assert!(
            import_encrypted_backup(&db_check, &dst_images, &bad_kdf_path, "multi-chunk-pass")
                .is_err()
        );

        // 3. Invalid flags rejected before Argon2id.
        let mut bad_flags = valid_bytes.clone();
        bad_flags[8..10].copy_from_slice(&99u16.to_le_bytes());
        let bad_flags_path = base.join("bad-flags.tote-backup");
        std::fs::write(&bad_flags_path, &bad_flags).unwrap();
        assert!(
            import_encrypted_backup(&db_check, &dst_images, &bad_flags_path, "multi-chunk-pass")
                .is_err()
        );

        // 4. Oversized chunk frame_len rejected before allocation.
        let mut bad_frame_len = valid_bytes.clone();
        bad_frame_len[BACKUP_HEADER_LEN..BACKUP_HEADER_LEN + 4]
            .copy_from_slice(&u32::MAX.to_le_bytes());
        let bad_frame_path = base.join("bad-frame.tote-backup");
        std::fs::write(&bad_frame_path, &bad_frame_len).unwrap();
        assert!(
            import_encrypted_backup(&db_check, &dst_images, &bad_frame_path, "multi-chunk-pass")
                .is_err()
        );

        // 5. Truncation mid-image fails authentication and leaves DB and images_dir clean.
        let trunc_path = base.join("truncated.tote-backup");
        std::fs::write(&trunc_path, &valid_bytes[..valid_bytes.len() - 64]).unwrap();
        assert!(
            import_encrypted_backup(&db_check, &dst_images, &trunc_path, "multi-chunk-pass")
                .is_err()
        );
        assert!(db_check.list_all_clips_for_backup().unwrap().is_empty());
        assert!(!dst_images.join("large.png").exists());
        assert!(!has_restore_tmp_dirs(&dst_images));

        // 6. Bit flip in second chunk fails authentication cleanly.
        let mut flipped = valid_bytes.clone();
        let flip_idx = valid_bytes.len() - 32;
        flipped[flip_idx] ^= 0x01;
        let flip_path = base.join("flipped.tote-backup");
        std::fs::write(&flip_path, &flipped).unwrap();
        assert!(
            import_encrypted_backup(&db_check, &dst_images, &flip_path, "multi-chunk-pass")
                .is_err()
        );
        assert!(db_check.list_all_clips_for_backup().unwrap().is_empty());
        assert!(!dst_images.join("large.png").exists());
        assert!(!has_restore_tmp_dirs(&dst_images));

        // 7. Trailing bytes appended after final chunk fail verification cleanly.
        let mut trailing = valid_bytes.clone();
        trailing.extend_from_slice(b"junk");
        let trailing_path = base.join("trailing.tote-backup");
        std::fs::write(&trailing_path, &trailing).unwrap();
        assert!(
            import_encrypted_backup(&db_check, &dst_images, &trailing_path, "multi-chunk-pass")
                .is_err()
        );
        assert!(db_check.list_all_clips_for_backup().unwrap().is_empty());
        assert!(!has_restore_tmp_dirs(&dst_images));

        // 8. Header AAD tampering (flipping a valid-range byte in base_nonce) fails auth.
        let mut bad_header = valid_bytes.clone();
        bad_header[40] ^= 0x80;
        let bad_header_path = base.join("bad-header.tote-backup");
        std::fs::write(&bad_header_path, &bad_header).unwrap();
        assert!(
            import_encrypted_backup(&db_check, &dst_images, &bad_header_path, "multi-chunk-pass")
                .is_err()
        );

        // 9. Chunk reordering (swapping chunk 0 and chunk 1) fails AAD index binding.
        let c0_len = u32::from_le_bytes(
            valid_bytes[BACKUP_HEADER_LEN..BACKUP_HEADER_LEN + 4]
                .try_into()
                .unwrap(),
        ) as usize;
        let c0_start = BACKUP_HEADER_LEN;
        let c0_end = c0_start + 5 + c0_len;
        let c1_len =
            u32::from_le_bytes(valid_bytes[c0_end..c0_end + 4].try_into().unwrap()) as usize;
        let c1_end = c0_end + 5 + c1_len;
        assert_eq!(c1_end, valid_bytes.len());
        let mut swapped = Vec::with_capacity(valid_bytes.len());
        swapped.extend_from_slice(&valid_bytes[..BACKUP_HEADER_LEN]);
        swapped.extend_from_slice(&valid_bytes[c0_end..c1_end]);
        swapped.extend_from_slice(&valid_bytes[c0_start..c0_end]);
        let swapped_path = base.join("swapped.tote-backup");
        std::fs::write(&swapped_path, &swapped).unwrap();
        assert!(
            import_encrypted_backup(&db_check, &dst_images, &swapped_path, "multi-chunk-pass")
                .is_err()
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn exact_chunk_boundary_and_concurrent_vanished_image_are_handled_safely() {
        let base = std::env::temp_dir().join(format!("tote-backup-edge-{}", Uuid::new_v4()));
        let src_images = base.join("src-images");
        let dst_images = base.join("dst-images");
        std::fs::create_dir_all(&src_images).unwrap();
        std::fs::create_dir_all(&dst_images).unwrap();

        // Exact 256 KiB plaintext boundary: ChunkedAeadWriter::finish emits an empty final chunk.
        let exact_meta = BackupMetadata {
            version: BACKUP_VERSION,
            exported_at: now_ms(),
            clips: Vec::new(),
            scratchpads: Vec::new(),
            rules: Vec::new(),
            settings: HashMap::new(),
        };
        let mut meta_enc = DeflateEncoder::new(Vec::new(), Compression::default());
        serde_json::to_writer(&mut meta_enc, &exact_meta).unwrap();
        let meta_comp = meta_enc.finish().unwrap();
        let name = "boundary.png";
        let overhead = 4 + meta_comp.len() + 2 + name.len() + 8 + 2;
        let payload = vec![0xABu8; CHUNK_PLAINTEXT_SIZE - overhead];
        let exact_archive = base.join("exact-chunk.tote-backup");
        write_custom_v2_archive(
            &exact_archive,
            "boundary-pass",
            &exact_meta,
            &[(name, &payload)],
        );
        let db = Db::open_in_memory().unwrap();
        let imp =
            import_encrypted_backup(&db, &dst_images, &exact_archive, "boundary-pass").unwrap();
        assert_eq!(imp.image_count, 1);
        assert_eq!(std::fs::read(dst_images.join(name)).unwrap(), payload);

        // Image deleted between snapshot_backup_data and write_encrypted_backup must fail loudly.
        let gone_path = src_images.join("vanished.png");
        std::fs::write(&gone_path, b"present-at-snapshot").unwrap();
        let db_src = Db::open_in_memory().unwrap();
        db_src
            .upsert_clip_at(
                NewClip {
                    id: Some("gone-1".into()),
                    kind: crate::classifier::ClipKind::Image,
                    content: "Image 1×1".into(),
                    preview: "Image 1×1".into(),
                    language: Some("IMG".into()),
                    image_path: Some(gone_path.to_string_lossy().into_owned()),
                    width: Some(1),
                    height: Some(1),
                    byte_size: 19,
                    ocr_text: None,
                    html_content: None,
                    source_app: None,
                    content_hash: "gone-hash".into(),
                    pinned: false,
                    collection: None,
                    mcp_shared: false,
                    expires_at: None,
                },
                1000,
            )
            .unwrap();
        let snap = snapshot_backup_data(&db_src, &src_images, true).unwrap();
        std::fs::remove_file(&gone_path).unwrap();
        let err = write_encrypted_backup(
            snap,
            &src_images,
            &base.join("fail.tote-backup"),
            "valid-pass",
        )
        .unwrap_err()
        .to_string();
        assert!(
            err.contains("changed while exporting"),
            "unexpected err: {err}"
        );
        assert!(!base.join("fail.tote-backup").exists());

        // Destination directory fails upfront before key derivation.
        let snap2 = snapshot_backup_data(&db_src, &src_images, true).unwrap();
        assert!(write_encrypted_backup(snap2, &src_images, &base, "valid-pass").is_err());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn export_without_unpinned_images_keeps_protected_images_and_text() {
        let base = std::env::temp_dir().join(format!("tote-backup-filter-{}", Uuid::new_v4()));
        let src_images = base.join("src-images");
        let dst_images = base.join("dst-images");
        std::fs::create_dir_all(&src_images).unwrap();

        let temp_img = src_images.join("temp.png");
        let pinned_img = src_images.join("pinned.png");
        let collected_img = src_images.join("collected.png");
        let shared_img = src_images.join("shared.png");
        std::fs::write(&temp_img, vec![1u8; 64 * 1024]).unwrap();
        std::fs::write(&pinned_img, b"pinned-png").unwrap();
        std::fs::write(&collected_img, b"collected-png").unwrap();
        std::fs::write(&shared_img, b"shared-png").unwrap();

        let db1 = Db::open_in_memory().unwrap();
        let ts = now_ms();
        db1.upsert_clip_at(NewClip::from_text("plain note".into(), None, ts), ts)
            .unwrap();

        let make_img_clip =
            |id: &str, path: &Path, hash: &str, pinned: bool, col: Option<&str>, shared: bool| {
                NewClip {
                    id: Some(id.into()),
                    kind: crate::classifier::ClipKind::Image,
                    content: "Image 10×10".into(),
                    preview: "Image 10×10".into(),
                    language: Some("IMG".into()),
                    image_path: Some(path.to_string_lossy().into_owned()),
                    width: Some(10),
                    height: Some(10),
                    byte_size: 10,
                    ocr_text: None,
                    html_content: None,
                    source_app: None,
                    content_hash: hash.into(),
                    pinned,
                    collection: col.map(str::to_string),
                    mcp_shared: shared,
                    expires_at: None,
                }
            };
        db1.upsert_clip_at(
            make_img_clip("img-temp", &temp_img, "h-temp", false, None, false),
            ts + 1,
        )
        .unwrap();
        db1.upsert_clip_at(
            make_img_clip("img-pin", &pinned_img, "h-pin", true, None, false),
            ts + 2,
        )
        .unwrap();
        db1.upsert_clip_at(
            make_img_clip(
                "img-col",
                &collected_img,
                "h-col",
                false,
                Some("Work"),
                false,
            ),
            ts + 3,
        )
        .unwrap();
        db1.upsert_clip_at(
            make_img_clip("img-mcp", &shared_img, "h-mcp", false, None, true),
            ts + 4,
        )
        .unwrap();

        let archive = base.join("filtered.tote-backup");
        let exp =
            export_encrypted_backup_with_options(&db1, &src_images, &archive, "filter-pass", false)
                .unwrap();
        assert_eq!(exp.clip_count, 4);
        assert_eq!(exp.image_count, 3);
        assert!(exp.archive_bytes < 16 * 1024);

        let db2 = Db::open_in_memory().unwrap();
        let imp = import_encrypted_backup(&db2, &dst_images, &archive, "filter-pass").unwrap();
        assert_eq!(imp.clip_count, 4);
        assert_eq!(imp.image_count, 3);
        assert!(db2.get_clip("img-temp").unwrap().is_none());
        assert!(db2.get_clip("img-pin").unwrap().is_some());
        assert!(db2.get_clip("img-col").unwrap().is_some());
        assert!(db2.get_clip("img-mcp").unwrap().is_some());
        assert!(!dst_images.join("temp.png").exists());
        assert!(dst_images.join("pinned.png").is_file());
        assert!(dst_images.join("collected.png").is_file());
        assert!(dst_images.join("shared.png").is_file());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn atomic_restore_rolls_back_db_and_promoted_files_on_mid_restore_error() {
        let base = std::env::temp_dir().join(format!("tote-backup-atomic-{}", Uuid::new_v4()));
        let src_images = base.join("src-images");
        let dst_images = base.join("dst-images");
        std::fs::create_dir_all(&src_images).unwrap();
        std::fs::create_dir_all(&dst_images).unwrap();

        let img_a = b"image-a-bytes";
        let img_b = b"image-b-bytes";
        let existing_bytes = b"pre-existing-live-image";
        std::fs::write(src_images.join("a.png"), img_a).unwrap();
        std::fs::write(src_images.join("b.png"), img_b).unwrap();
        std::fs::write(dst_images.join("keep.png"), existing_bytes).unwrap();

        let db1 = Db::open_in_memory().unwrap();
        let ts = now_ms();
        db1.upsert_clip_at(
            NewClip::from_text("rollback test clip".into(), None, ts),
            ts,
        )
        .unwrap();
        let archive = base.join("atomic.tote-backup");
        let meta = BackupMetadata {
            version: BACKUP_VERSION,
            exported_at: ts,
            clips: db1.list_all_clips_for_backup().unwrap(),
            scratchpads: Vec::new(),
            rules: Vec::new(),
            settings: HashMap::new(),
        };
        write_custom_v2_archive(
            &archive,
            "atomic-passphrase",
            &meta,
            &[
                ("keep.png", b"archive-copy"),
                ("a.png", img_a),
                ("b.png", img_b),
            ],
        );

        let mut staged =
            read_and_stage_encrypted_backup(&dst_images, &archive, "atomic-passphrase").unwrap();
        // Remove the last staged image so promoting `b.png` fails after `a.png` was promoted
        // and `keep.png` was skipped because it already existed.
        std::fs::remove_file(staged.staging_dir.path().join("b.png")).unwrap();
        staged.staged_images = vec![
            "keep.png".to_string(),
            "a.png".to_string(),
            "b.png".to_string(),
        ];

        let db2 = Db::open_in_memory().unwrap();
        assert!(apply_staged_backup(&db2, &dst_images, staged).is_err());

        // SQLite clip and newly promoted `a.png` must roll back, while pre-existing `keep.png` stays intact.
        assert!(db2.list_all_clips_for_backup().unwrap().is_empty());
        assert_eq!(
            std::fs::read(dst_images.join("keep.png")).unwrap(),
            existing_bytes
        );
        assert!(!dst_images.join("a.png").exists());
        assert!(!dst_images.join("b.png").exists());
        assert!(!has_restore_tmp_dirs(&dst_images));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn batched_restore_handles_1000_clips_quickly_and_preserves_fts_search() {
        let base = std::env::temp_dir().join(format!("tote-backup-batch-{}", Uuid::new_v4()));
        let src_images = base.join("src-images");
        let dst_images = base.join("dst-images");
        std::fs::create_dir_all(&src_images).unwrap();

        let db1 = Db::open_in_memory().unwrap();
        let ts = now_ms();
        db1.with_transaction(|db| {
            for i in 0..1_000 {
                let text = format!("batched clip entry #{i:04} unique-needle-{i}");
                db.upsert_clip_at(
                    NewClip::from_text(text, Some("Terminal".into()), ts + i),
                    ts + i,
                )?;
            }
            Ok(())
        })
        .unwrap();

        let archive = base.join("batch-1000.tote-backup");
        let exported =
            export_encrypted_backup(&db1, &src_images, &archive, "batch-passphrase").unwrap();
        assert_eq!(exported.clip_count, 1_000);

        let staged =
            read_and_stage_encrypted_backup(&dst_images, &archive, "batch-passphrase").unwrap();
        let db2 = Db::open_in_memory().unwrap();
        let apply_start = Instant::now();
        let imported = apply_staged_backup(&db2, &dst_images, staged).unwrap();
        let apply_ms = apply_start.elapsed().as_millis();

        assert_eq!(imported.clip_count, 1_000);
        assert_eq!(db2.list_all_clips_for_backup().unwrap().len(), 1_000);
        let hits = db2
            .search_clips("unique-needle-742", &Default::default())
            .unwrap();
        assert_eq!(hits.len(), 1);
        assert!(
            apply_ms < 2_000,
            "single-transaction restore of 1,000 clips took unexpectedly long: {apply_ms}ms"
        );

        let _ = std::fs::remove_dir_all(&base);
    }
}
