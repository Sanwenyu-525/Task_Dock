use super::*;

pub(crate) fn decode_audio(path: &Path, extension: &str) -> Result<DecodedAudio, ()> {
    if !has_expected_magic(path, extension) {
        return Err(());
    }
    let file = File::open(path).map_err(|_| ())?;
    let source = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    hint.with_extension(&extension.to_ascii_lowercase());
    let mut format = symphonia::default::get_probe()
        .probe(
            &hint,
            source,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .map_err(|_| ())?;
    let (track_id, codec_params) = {
        let track = format.default_track(TrackType::Audio).ok_or(())?;
        let codec_params = track
            .codec_params
            .as_ref()
            .and_then(|params| params.audio())
            .ok_or(())?;
        (track.id, codec_params.clone())
    };
    let sample_rate = codec_params.sample_rate.ok_or(())? as u64;
    if sample_rate == 0 {
        return Err(());
    }
    let mut decoder = symphonia::default::get_codecs()
        .make_audio_decoder(&codec_params, &AudioDecoderOptions::default())
        .map_err(|_| ())?;
    let mut frames = 0u64;
    loop {
        let packet = match format.next_packet() {
            Ok(Some(packet)) => packet,
            Ok(None) => break,
            Err(SymphoniaError::IoError(error))
                if error.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break
            }
            Err(_) => return Err(()),
        };
        if packet.track_id != track_id {
            continue;
        }
        let decoded = decoder.decode(&packet).map_err(|_| ())?;
        frames = frames.saturating_add(decoded.frames() as u64);
        let duration_ms = frames.saturating_mul(1000) / sample_rate;
        if duration_ms > MAX_ASSET_DURATION_MS {
            return Ok(DecodedAudio {
                media_type: media_type_for_extension(extension).ok_or(())?,
                duration_ms,
            });
        }
    }
    let duration_ms = frames.saturating_mul(1000) / sample_rate;
    if duration_ms == 0 {
        return Err(());
    }
    Ok(DecodedAudio {
        media_type: media_type_for_extension(extension).ok_or(())?,
        duration_ms,
    })
}

pub(crate) fn setting_string(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row(
        "SELECT value FROM application_settings WHERE key = ?1",
        [key],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .ok()
    .flatten()
    .and_then(|raw| serde_json::from_str(&raw).ok())
}

pub(crate) fn setting_bool(conn: &Connection, key: &str) -> Option<bool> {
    conn.query_row(
        "SELECT value FROM application_settings WHERE key = ?1",
        [key],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .ok()
    .flatten()
    .and_then(|raw| serde_json::from_str(&raw).ok())
}

pub(crate) fn set_setting_tx(
    conn: &Connection,
    key: &str,
    value: &serde_json::Value,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![
            key,
            serde_json::to_string(value)?,
            chrono::Utc::now().to_rfc3339()
        ],
    )?;
    Ok(())
}

pub(crate) fn cleanup_orphaned_files_report(db: &Db, root: &Path) -> CleanupReport {
    if ensure_root(root).is_err() {
        return CleanupReport {
            removed_files: 0,
            freed_bytes: 0,
            pending: true,
        };
    }
    let referenced = match db.with_read(|conn| {
        let mut stmt = conn.prepare("SELECT sha256, media_type FROM voice_assets")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut names = HashSet::new();
        for row in rows {
            let (sha256, media_type) = row?;
            if is_sha256(&sha256) {
                if let Some(extension) = extension_for_media_type(&media_type) {
                    names.insert(format!("{sha256}.{extension}"));
                }
            }
        }
        Ok::<HashSet<String>, AppError>(names)
    }) {
        Ok(names) => names,
        Err(_) => {
            return CleanupReport {
                removed_files: 0,
                freed_bytes: 0,
                pending: true,
            };
        }
    };
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(_) => {
            return CleanupReport {
                removed_files: 0,
                freed_bytes: 0,
                pending: true,
            };
        }
    };
    let mut removed_files: u64 = 0;
    let mut freed_bytes: u64 = 0;
    let mut pending = false;
    for entry in entries {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => {
                pending = true;
                continue;
            }
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = entry.path();
        let metadata = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(_) => {
                pending = true;
                continue;
            }
        };
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            continue;
        }
        let should_remove = (name.starts_with(".import-") && name.ends_with(".tmp"))
            || (is_managed_filename(&name) && !referenced.contains(&name));
        if !should_remove {
            continue;
        }
        let size = metadata.len();
        match fs::remove_file(&path) {
            Ok(()) => {
                removed_files = removed_files.saturating_add(1);
                freed_bytes = freed_bytes.saturating_add(size);
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                removed_files = removed_files.saturating_add(1);
            }
            Err(_) => {
                pending = true;
            }
        }
    }
    CleanupReport {
        removed_files,
        freed_bytes,
        pending,
    }
}

pub(crate) fn cleanup_orphaned_files(db: &Db, root: &Path) -> AppResult<()> {
    let report = cleanup_orphaned_files_report(db, root);
    if report.pending {
        return Err(AppError::Unavailable("cleanup_pending".into()));
    }
    Ok(())
}

pub(crate) fn is_managed_filename(name: &str) -> bool {
    let Some((sha, extension)) = name.rsplit_once('.') else {
        return false;
    };
    is_sha256(sha) && matches!(extension, "mp3" | "wav")
}
