use std::collections::{HashMap, HashSet};
use std::path::Path;

use argon2::{Algorithm, Argon2, Params, Version};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{ChaCha20Poly1305, Nonce};
use serde::{Deserialize, Serialize};

use crate::config::setting_keys;
use crate::db::{
    Clip, CollectionRule, CollectionRuleInput, Db, NewClip, Scratchpad, now_ms,
    restrict_private_file,
};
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

fn decode_b64_array<const N: usize>(raw: &str, label: &str) -> ToteResult<[u8; N]> {
    B64.decode(raw)
        .map_err(|_| ToteError::InvalidInput(format!("Backup {label} is corrupted.")))?
        .try_into()
        .map_err(|_| ToteError::InvalidInput(format!("Backup {label} has invalid length.")))
}

fn validate_passphrase(passphrase: &str) -> ToteResult<()> {
    if passphrase.len() < MIN_PASSPHRASE_LEN {
        return Err(ToteError::InvalidInput(format!(
            "Passphrase must be at least {MIN_PASSPHRASE_LEN} characters."
        )));
    }
    Ok(())
}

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
    // Never write raw BYOK API keys, transient IPC state, or machine-specific window size into portable backups.
    settings.remove(setting_keys::AI_API_KEY);
    settings.remove(setting_keys::MCP_PENDING_COPY);
    settings.remove(setting_keys::MCP_LAST_UPDATED_MS);
    settings.remove(setting_keys::WINDOW_SIZE);

    let mut images = Vec::new();
    let mut seen_files = HashSet::new();
    let canonical_images_dir = images_dir.canonicalize().ok();
    let mut push_image = |raw_path: &str| {
        let Some(file_name) = raw_path
            .rsplit(['/', '\\'])
            .next()
            .filter(|n| !n.is_empty() && *n != "." && *n != "..")
        else {
            return;
        };
        if !seen_files.insert(file_name.to_string()) {
            return;
        }
        let disk_path = images_dir.join(file_name);
        if let Some(ref canon_dir) = canonical_images_dir
            && let Ok(canon_file) = disk_path.canonicalize()
            && !canon_file.starts_with(canon_dir)
        {
            return;
        }
        if let Ok(bytes) = std::fs::read(&disk_path) {
            images.push(BackupImage {
                file_name: file_name.to_string(),
                data_b64: B64.encode(bytes),
            });
        }
    };
    for clip in &clips {
        if let Some(raw_path) = clip.image_path.as_deref() {
            push_image(raw_path);
        }
        if let Some(orig_path) = clip.original_image_path.as_deref() {
            push_image(orig_path);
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
    let ciphertext = ChaCha20Poly1305::new(&key.into())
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

    if let Some(parent) = dest_path.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(dest_path, encoded)?;
    restrict_private_file(dest_path);
    Ok(summary)
}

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

    let salt = decode_b64_array::<SALT_LEN>(&envelope.salt_b64, "salt")?;
    let nonce_bytes = decode_b64_array::<NONCE_LEN>(&envelope.nonce_b64, "nonce")?;
    let ciphertext = B64
        .decode(&envelope.ciphertext_b64)
        .map_err(|_| ToteError::InvalidInput("Backup data is corrupted.".into()))?;

    let key = derive_key(passphrase, &salt)?;
    let plaintext = ChaCha20Poly1305::new(&key.into())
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
        // Block path traversal and Windows drive-relative paths from tampered backup archives.
        let mut comps = Path::new(&img.file_name).components();
        let single_normal = matches!(
            (comps.next(), comps.next()),
            (Some(std::path::Component::Normal(_)), None)
        );
        if !single_normal
            || img.file_name.contains('/')
            || img.file_name.contains('\\')
            || img.file_name.contains(':')
        {
            continue;
        }
        if let Ok(bytes) = B64.decode(&img.data_b64) {
            let dest = images_dir.join(&img.file_name);
            if !dest.exists() {
                std::fs::write(&dest, bytes)?;
                restrict_private_file(&dest);
            }
            restored_images += 1;
        }
    }

    let mut restored_clips = 0usize;
    let remap_image_path = |raw: Option<&str>| -> Option<String> {
        raw.and_then(|raw_path| {
            let name = raw_path
                .rsplit(['/', '\\'])
                .next()
                .filter(|n| !n.is_empty() && *n != "." && *n != "..")?;
            Some(images_dir.join(name).to_string_lossy().into_owned())
        })
    };
    for clip in &payload.clips {
        let remapped_image = remap_image_path(clip.image_path.as_deref());
        let remapped_original = remap_image_path(clip.original_image_path.as_deref());
        let existing_same_id = db.get_clip(&clip.id)?.is_some();
        let new_clip = NewClip {
            // Avoid PK collisions if a clip with the same ID was edited/annotated locally
            // (giving it a different content_hash) since this backup was exported.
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
    for pad in &payload.scratchpads {
        let matched = existing_pads
            .iter()
            .find(|p| p.id == pad.id && !updated_pad_ids.contains(&p.id))
            .or_else(|| {
                existing_pads.iter().find(|p| {
                    p.title.eq_ignore_ascii_case(&pad.title) && !updated_pad_ids.contains(&p.id)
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
        if key != setting_keys::AI_API_KEY
            && key != setting_keys::MCP_PENDING_COPY
            && key != setting_keys::MCP_LAST_UPDATED_MS
            && key != setting_keys::WINDOW_SIZE
        {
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

        let imported =
            import_encrypted_backup(&db2, &dst_images, &archive, "correct-horse-battery").unwrap();
        assert_eq!(imported.clip_count, 2);
        assert_eq!(imported.image_count, 1);
        assert_eq!(imported.rule_count, 1);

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

        // Tampered archive containing a path-traversal image entry must never write outside dst_images.
        let tampered_archive = base.join("tampered.tote-backup");
        let tampered_payload = BackupPayload {
            version: BACKUP_VERSION,
            exported_at: ts,
            clips: Vec::new(),
            images: vec![BackupImage {
                file_name: "../escape.png".into(),
                data_b64: B64.encode(&png_bytes),
            }],
            scratchpads: Vec::new(),
            rules: Vec::new(),
            settings: HashMap::new(),
        };
        let salt = [7u8; SALT_LEN];
        let nonce_bytes = [9u8; NONCE_LEN];
        let key = derive_key("correct-horse-battery", &salt).unwrap();
        let ct = ChaCha20Poly1305::new(&key.into())
            .encrypt(
                Nonce::from_slice(&nonce_bytes),
                serde_json::to_vec(&tampered_payload).unwrap().as_ref(),
            )
            .unwrap();
        let env = BackupEnvelope {
            version: BACKUP_VERSION,
            kdf: "argon2id".into(),
            salt_b64: B64.encode(salt),
            nonce_b64: B64.encode(nonce_bytes),
            ciphertext_b64: B64.encode(ct),
        };
        std::fs::write(&tampered_archive, serde_json::to_vec(&env).unwrap()).unwrap();
        let tampered_res = import_encrypted_backup(
            &db2,
            &dst_images,
            &tampered_archive,
            "correct-horse-battery",
        )
        .unwrap();
        assert_eq!(tampered_res.image_count, 0);
        assert!(!base.join("escape.png").exists());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn encrypted_backup_preserves_non_destructive_originals_and_annotations() {
        let base = std::env::temp_dir().join(format!("tote-backup-annot-{}", uuid::Uuid::new_v4()));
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
}
