use std::collections::HashMap;
use std::path::Path;

use argon2::{Algorithm, Argon2, Params, Version};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{ChaCha20Poly1305, Nonce};
use serde::{Deserialize, Serialize};

use crate::config::setting_keys;
use crate::db::{Clip, CollectionRule, CollectionRuleInput, Db, NewClip, Scratchpad, now_ms};
use crate::error::{ToteError, ToteResult};

const BACKUP_VERSION: u32 = 1;
const MIN_PASSPHRASE_LEN: usize = 6;
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSummary {
    pub clip_count: usize,
    pub image_count: usize,
    pub scratchpad_count: usize,
    pub rule_count: usize,
    pub path: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupEnvelope {
    version: u32,
    kdf: String,
    salt_b64: String,
    nonce_b64: String,
    ciphertext_b64: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupImage {
    file_name: String,
    data_b64: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupPayload {
    version: u32,
    exported_at: i64,
    clips: Vec<Clip>,
    images: Vec<BackupImage>,
    scratchpads: Vec<Scratchpad>,
    rules: Vec<CollectionRule>,
    settings: HashMap<String, String>,
}

fn derive_key(passphrase: &str, salt: &[u8; SALT_LEN]) -> ToteResult<[u8; 32]> {
    let params = Params::new(19_456, 2, 1, Some(32))
        .map_err(|err| ToteError::InvalidInput(format!("Key derivation setup failed: {err}")))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = [0u8; 32];
    argon2
        .hash_password_into(passphrase.as_bytes(), salt, &mut key)
        .map_err(|err| ToteError::InvalidInput(format!("Key derivation failed: {err}")))?;
    Ok(key)
}

fn random_bytes<const N: usize>() -> ToteResult<[u8; N]> {
    let mut buf = [0u8; N];
    getrandom::getrandom(&mut buf)
        .map_err(|err| ToteError::InvalidInput(format!("Random generator failed: {err}")))?;
    Ok(buf)
}

fn validate_passphrase(passphrase: &str) -> ToteResult<()> {
    if passphrase.len() < MIN_PASSPHRASE_LEN {
        return Err(ToteError::InvalidInput(format!(
            "Passphrase must be at least {MIN_PASSPHRASE_LEN} characters."
        )));
    }
    Ok(())
}

/// Exports clips, managed images, scratchpads, auto-rules, and non-secret settings
/// into a single passphrase-encrypted `.tote-backup` archive.
pub fn export_encrypted_backup(
    db: &Db,
    images_dir: &Path,
    dest_path: &Path,
    passphrase: &str,
) -> ToteResult<BackupSummary> {
    validate_passphrase(passphrase)?;

    let clips = db.list_all_clips_for_backup()?;
    let scratchpads = db.list_scratchpads()?;
    let rules = db.list_collection_rules()?;
    let mut settings = db.list_all_settings()?;
    // Never export raw BYOK API keys into portable backup files.
    settings.remove(setting_keys::AI_API_KEY);

    let mut images = Vec::new();
    let mut seen_files = std::collections::HashSet::new();
    for clip in &clips {
        let Some(ref raw_path) = clip.image_path else {
            continue;
        };
        let path = Path::new(raw_path);
        let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !seen_files.insert(file_name.to_string()) {
            continue;
        }
        let disk_path = if path.is_file() {
            path.to_path_buf()
        } else {
            images_dir.join(file_name)
        };
        if let Ok(bytes) = std::fs::read(&disk_path) {
            images.push(BackupImage {
                file_name: file_name.to_string(),
                data_b64: B64.encode(bytes),
            });
        }
    }

    let summary = BackupSummary {
        clip_count: clips.len(),
        image_count: images.len(),
        scratchpad_count: scratchpads.len(),
        rule_count: rules.len(),
        path: dest_path.to_string_lossy().into_owned(),
    };

    let payload = BackupPayload {
        version: BACKUP_VERSION,
        exported_at: now_ms(),
        clips,
        images,
        scratchpads,
        rules,
        settings,
    };

    let plaintext = serde_json::to_vec(&payload)
        .map_err(|err| ToteError::InvalidInput(format!("Could not serialize backup: {err}")))?;
    let salt = random_bytes::<SALT_LEN>()?;
    let nonce_bytes = random_bytes::<NONCE_LEN>()?;
    let key = derive_key(passphrase, &salt)?;
    let cipher = ChaCha20Poly1305::new(&key.into());
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plaintext.as_ref())
        .map_err(|_| ToteError::InvalidInput("Could not encrypt backup payload.".to_string()))?;

    let envelope = BackupEnvelope {
        version: BACKUP_VERSION,
        kdf: "argon2id".to_string(),
        salt_b64: B64.encode(salt),
        nonce_b64: B64.encode(nonce_bytes),
        ciphertext_b64: B64.encode(ciphertext),
    };
    let encoded = serde_json::to_vec_pretty(&envelope)
        .map_err(|err| ToteError::InvalidInput(format!("Could not encode backup file: {err}")))?;

    if let Some(parent) = dest_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(dest_path, encoded)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(dest_path, std::fs::Permissions::from_mode(0o600));
    }

    Ok(summary)
}

/// Decrypts a `.tote-backup` archive and merges its contents into `db` and `images_dir`.
pub fn import_encrypted_backup(
    db: &Db,
    images_dir: &Path,
    src_path: &Path,
    passphrase: &str,
) -> ToteResult<BackupSummary> {
    validate_passphrase(passphrase)?;

    let raw = std::fs::read(src_path)?;
    let envelope: BackupEnvelope = serde_json::from_slice(&raw)
        .map_err(|_| ToteError::InvalidInput("Selected file is not a valid Tote backup.".into()))?;
    if envelope.version != BACKUP_VERSION {
        return Err(ToteError::InvalidInput(format!(
            "Unsupported backup version: {}",
            envelope.version
        )));
    }

    let salt_vec = B64
        .decode(&envelope.salt_b64)
        .map_err(|_| ToteError::InvalidInput("Backup salt is corrupted.".into()))?;
    let nonce_vec = B64
        .decode(&envelope.nonce_b64)
        .map_err(|_| ToteError::InvalidInput("Backup nonce is corrupted.".into()))?;
    let ciphertext = B64
        .decode(&envelope.ciphertext_b64)
        .map_err(|_| ToteError::InvalidInput("Backup data is corrupted.".into()))?;

    let salt: [u8; SALT_LEN] = salt_vec
        .try_into()
        .map_err(|_| ToteError::InvalidInput("Backup salt has invalid length.".into()))?;
    let nonce_bytes: [u8; NONCE_LEN] = nonce_vec
        .try_into()
        .map_err(|_| ToteError::InvalidInput("Backup nonce has invalid length.".into()))?;

    let key = derive_key(passphrase, &salt)?;
    let cipher = ChaCha20Poly1305::new(&key.into());
    let plaintext = cipher
        .decrypt(Nonce::from_slice(&nonce_bytes), ciphertext.as_ref())
        .map_err(|_| {
            ToteError::InvalidInput(
                "Wrong passphrase or corrupted backup file. Check your passphrase and try again."
                    .into(),
            )
        })?;

    let payload: BackupPayload = serde_json::from_slice(&plaintext)
        .map_err(|_| ToteError::InvalidInput("Decrypted backup payload is invalid.".into()))?;

    std::fs::create_dir_all(images_dir)?;
    let mut restored_images = 0usize;
    for img in &payload.images {
        // Reject path separators to prevent directory traversal from tampered backups.
        if img.file_name.contains('/')
            || img.file_name.contains('\\')
            || img.file_name.contains("..")
        {
            continue;
        }
        if let Ok(bytes) = B64.decode(&img.data_b64) {
            let dest = images_dir.join(&img.file_name);
            if !dest.exists() {
                std::fs::write(&dest, bytes)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o600));
                }
            }
            restored_images += 1;
        }
    }

    let mut restored_clips = 0usize;
    for clip in &payload.clips {
        let remapped_image = clip.image_path.as_deref().and_then(|raw_path| {
            let name = Path::new(raw_path).file_name()?.to_str()?;
            Some(images_dir.join(name).to_string_lossy().into_owned())
        });
        let new_clip = NewClip {
            id: Some(clip.id.clone()),
            kind: clip.kind,
            content: clip.content.clone(),
            preview: clip.preview.clone(),
            language: clip.language.clone(),
            image_path: remapped_image,
            width: clip.width,
            height: clip.height,
            byte_size: clip.byte_size,
            ocr_text: clip.ocr_text.clone(),
            source_app: clip.source_app.clone(),
            content_hash: clip.content_hash.clone(),
            pinned: clip.pinned,
            collection: clip.collection.clone(),
            mcp_shared: clip.mcp_shared,
            expires_at: clip.expires_at,
        };
        if db.upsert_clip_at(new_clip, clip.updated_at).is_ok() {
            restored_clips += 1;
        }
    }

    let mut restored_pads = 0usize;
    for pad in &payload.scratchpads {
        if let Some(existing) = db.get_scratchpad_by_title(&pad.title)? {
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
    for rule in &payload.rules {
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
        if db.upsert_collection_rule(&input).is_ok() {
            restored_rules += 1;
        }
    }

    for (key, value) in &payload.settings {
        if key != setting_keys::AI_API_KEY {
            let _ = db.set_setting(key, value);
        }
    }

    Ok(BackupSummary {
        clip_count: restored_clips,
        image_count: restored_images,
        scratchpad_count: restored_pads,
        rule_count: restored_rules,
        path: src_path.to_string_lossy().into_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypted_backup_round_trip_and_wrong_passphrase_rejection() {
        let base = std::env::temp_dir().join(format!("tote-backup-test-{}", uuid::Uuid::new_v4()));
        let src_images = base.join("src-images");
        let dst_images = base.join("dst-images");
        std::fs::create_dir_all(&src_images).unwrap();

        let db1 = Db::open_in_memory().unwrap();
        let ts = now_ms();
        let mut clip =
            NewClip::from_text("SELECT * FROM users;".into(), Some("DataGrip".into()), ts);
        clip.pinned = true;
        clip.collection = Some("SQL".into());
        db1.upsert_clip_at(clip, ts).unwrap();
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
        assert_eq!(exported.clip_count, 1);
        assert_eq!(exported.rule_count, 1);

        let db2 = Db::open_in_memory().unwrap();
        let wrong = import_encrypted_backup(&db2, &dst_images, &archive, "wrong-passphrase");
        assert!(wrong.is_err());

        let imported =
            import_encrypted_backup(&db2, &dst_images, &archive, "correct-horse-battery").unwrap();
        assert_eq!(imported.clip_count, 1);
        assert_eq!(imported.rule_count, 1);
        assert_eq!(
            db2.get_setting(setting_keys::AI_TRANSLATE_TARGET)
                .unwrap()
                .as_deref(),
            Some("French")
        );
        assert_eq!(db2.get_setting(setting_keys::AI_API_KEY).unwrap(), None);

        let _ = std::fs::remove_dir_all(&base);
    }
}
