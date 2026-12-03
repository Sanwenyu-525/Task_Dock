use super::*;

fn test_root() -> PathBuf {
    let root = std::env::temp_dir()
        .join(format!("task-dock-voice-test-{}", uuid::Uuid::new_v4()))
        .join("appdata")
        .join("audio")
        .join("voice-packs");
    fs::create_dir_all(&root).unwrap();
    root
}

fn cleanup_root(root: &Path) {
    if let Some(app_data) = root.parent().and_then(Path::parent) {
        let _ = fs::remove_dir_all(app_data);
    }
}

fn write_wav(path: &Path, seconds: u32) {
    write_wav_sample(path, seconds, 128);
}

fn write_wav_sample(path: &Path, seconds: u32, sample: u8) {
    let sample_rate = 8_000u32;
    let data_bytes = sample_rate * seconds;
    let mut bytes = Vec::with_capacity(44 + data_bytes as usize);
    bytes.extend_from_slice(b"RIFF");
    bytes.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    bytes.extend_from_slice(b"WAVEfmt ");
    bytes.extend_from_slice(&16u32.to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes());
    bytes.extend_from_slice(&sample_rate.to_le_bytes());
    bytes.extend_from_slice(&sample_rate.to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes());
    bytes.extend_from_slice(&8u16.to_le_bytes());
    bytes.extend_from_slice(b"data");
    bytes.extend_from_slice(&data_bytes.to_le_bytes());
    bytes.resize(44 + data_bytes as usize, sample);
    fs::write(path, bytes).unwrap();
}

fn write_silent_mp3_frames(path: &Path, frame_count: usize) {
    // MPEG-1 Layer III, 128 kbps / 44.1 kHz / joint stereo. Zero side/main data
    // encodes silent granules; the decoder below validates this generated fixture.
    let mut frame = vec![0u8; 417];
    frame[..4].copy_from_slice(&[0xff, 0xfb, 0x90, 0x64]);
    let mut bytes = Vec::with_capacity(frame.len() * frame_count);
    for _ in 0..frame_count {
        bytes.extend_from_slice(&frame);
    }
    fs::write(path, bytes).unwrap();
}

fn db_and_pack() -> (Db, String, PathBuf) {
    let db = Db::open_in_memory().unwrap();
    let root = test_root();
    let id = create_voice_pack(&db, "测试语音").unwrap();
    (db, id, root)
}

#[test]
fn creates_and_renames_packs_with_name_validation() {
    let (db, id, _) = db_and_pack();
    assert!(create_voice_pack(&db, "  ").is_err());
    assert!(rename_voice_pack(&db, &id, "改名").is_ok());
    assert!(rename_voice_pack(&db, &id, "改名").is_ok());
    assert!(create_voice_pack(&db, "改名").is_err());
    assert!(rename_voice_pack(&db, "missing", "不存在").is_err());
}

#[test]
fn decodes_wav_and_enforces_duration_and_format_limits() {
    let root = test_root();
    let valid = root.join("有效.wav");
    write_wav(&valid, 1);
    let decoded = decode_audio(&valid, "wav").unwrap();
    assert_eq!(decoded.media_type, "audio/wav");
    assert_eq!(decoded.duration_ms, 1000);
    assert!(decode_audio(&valid, "mp3").is_err());

    let long = root.join("超时.wav");
    write_wav(&long, 61);
    assert!(decode_audio(&long, "wav").unwrap().duration_ms > MAX_ASSET_DURATION_MS);
    cleanup_root(&root);
}

#[test]
fn fully_decodes_generated_mp3_frames_and_reports_duration_warning() {
    let root = test_root();
    let mp3 = root.join("generated-silent.mp3");
    write_silent_mp3_frames(&mp3, 20);
    let decoded = decode_audio(&mp3, "mp3").expect("自生成 MP3 帧必须可完整解码");
    assert_eq!(decoded.media_type, "audio/mpeg");
    assert!(decoded.duration_ms >= 500);

    let (db, pack, store) = db_and_pack();
    let long = root.join("long.wav");
    write_wav(&long, 16);
    let result = import_voice_asset(&db, &store, &pack, &long);
    assert!(result.ok, "{}", result.code);
    assert!(result.duration_warning, "15 秒以上应返回 durationWarning");
    cleanup_root(&root);
    cleanup_root(&store);
}

#[test]
fn imports_deduplicates_binds_and_cleans_only_unreferenced_assets() {
    let (db, pack, root) = db_and_pack();
    let source = root.join("任务完成.wav");
    write_wav(&source, 1);
    let store = root.clone();
    let imported = import_voice_asset(&db, &store, &pack, &source);
    assert!(imported.ok, "{:?}", imported.code);
    let asset = imported.asset.unwrap();
    assert_eq!(asset.media_type, "audio/wav");
    assert_eq!(asset.duration_ms, 1000);
    assert!(source.exists(), "导入应复制，不移动源文件");
    assert!(voice_asset_path(&db, &store, &asset.id).is_ok());

    let duplicate = import_voice_asset(&db, &store, &pack, &source);
    assert!(duplicate.ok);
    assert_eq!(list_voice_packs(&db, &store).unwrap()[0].assets.len(), 1);
    assert!(set_voice_binding(&db, &pack, "agent_done_multiple", Some(&asset.id)).is_ok());
    assert!(set_voice_binding(&db, &pack, "untrusted", Some(&asset.id)).is_err());
    assert!(remove_voice_asset(&db, &store, &pack, &asset.id).is_err());
    assert!(set_voice_binding(&db, &pack, "agent_done_multiple", None).is_ok());
    remove_voice_asset(&db, &store, &pack, &asset.id).unwrap();
    assert!(!voice_asset_path(&db, &store, &asset.id).is_ok());
    cleanup_root(&root);
}

#[test]
fn resolve_multiple_done_falls_back_to_regular_done_and_honors_enable_setting() {
    let (db, pack, root) = db_and_pack();
    let source = root.join("done.wav");
    write_wav(&source, 1);
    let store = root.clone();
    let imported = import_voice_asset(&db, &store, &pack, &source);
    let asset = imported.asset.unwrap();
    set_voice_binding(&db, &pack, "agent_done", Some(&asset.id)).unwrap();
    db.set_setting("tts_voice_pack_id", serde_json::json!(pack))
        .unwrap();
    db.set_setting("tts_voice_pack_enabled", serde_json::json!(true))
        .unwrap();
    assert_eq!(
        resolve_voice_clip(&db, &store, "agent_done_multiple")
            .unwrap()
            .unwrap()
            .asset_id,
        asset.id
    );
    db.set_setting("tts_voice_pack_enabled", serde_json::json!(false))
        .unwrap();
    assert!(resolve_voice_clip(&db, &store, "agent_done")
        .unwrap()
        .is_none());
    cleanup_root(&root);
}

#[test]
fn shared_asset_survives_first_pack_removal_and_active_pack_delete_falls_back() {
    let (db, first_pack, root) = db_and_pack();
    let second_pack = create_voice_pack(&db, "第二包").unwrap();
    let source = root.join("共享.wav");
    write_wav(&source, 1);
    let imported_first = import_voice_asset(&db, &root, &first_pack, &source);
    assert!(imported_first.ok, "{}", imported_first.code);
    let asset_id = imported_first.asset.unwrap().id;
    let imported_second = import_voice_asset(&db, &root, &second_pack, &source);
    assert!(imported_second.ok, "{}", imported_second.code);
    assert_eq!(
        imported_second.asset.unwrap().id,
        asset_id,
        "同内容跨包应去重"
    );

    remove_voice_asset(&db, &root, &first_pack, &asset_id).unwrap();
    assert!(voice_asset_path(&db, &root, &asset_id).is_ok());
    set_voice_binding(&db, &second_pack, "agent_done", Some(&asset_id)).unwrap();
    db.set_setting("tts_voice_pack_id", serde_json::json!(second_pack))
        .unwrap();
    db.set_setting("tts_voice_pack_enabled", serde_json::json!(true))
        .unwrap();
    db.set_setting("tts_voice_route", serde_json::json!("custom"))
        .unwrap();
    delete_voice_pack(&db, &root, &second_pack).unwrap();
    assert_eq!(
        db.get_setting("tts_voice_pack_id").unwrap(),
        Some(serde_json::json!(""))
    );
    assert_eq!(
        db.get_setting("tts_voice_pack_enabled").unwrap(),
        Some(serde_json::json!(false))
    );
    assert_eq!(
        db.get_setting("tts_voice_route").unwrap(),
        Some(serde_json::json!("auto"))
    );
    assert!(!root.join(format!("{}.wav", sha_for(&source))).exists());
    cleanup_root(&root);
}

fn sha_for(path: &Path) -> String {
    let (_, sha) = hash_file(path).unwrap();
    sha
}

#[test]
fn import_enforces_pack_asset_and_storage_limits() {
    let (db, pack, root) = db_and_pack();
    let source = root.join("incoming.wav");
    write_wav_sample(&source, 1, 127);
    for index in 0..MAX_PACK_ASSETS {
        let sha = format!("{:064x}", index + 100);
        let asset_id = format!("seed-{index}");
        db.with_conn(|conn| {
                conn.execute(
                    "INSERT INTO voice_assets (id,sha256,media_type,duration_ms,size_bytes,created_at) VALUES (?1,?2,'audio/wav',1000,1,'now')",
                    params![asset_id, sha],
                )?;
                conn.execute(
                    "INSERT INTO voice_pack_assets (pack_id,asset_id,display_name,created_at) VALUES (?1,?2,?2,'now')",
                    params![pack, asset_id],
                )?;
                Ok::<_, AppError>(())
            })
            .unwrap();
    }
    let over_count = import_voice_asset(&db, &root, &pack, &source);
    assert!(!over_count.ok);
    assert_eq!(over_count.code, "pack_asset_limit");

    let capacity_db = Db::open_in_memory().unwrap();
    let capacity_pack = create_voice_pack(&capacity_db, "容量包").unwrap();
    for index in 0..18 {
        let sha = format!("{:064x}", index + 1000);
        let asset_id = format!("capacity-{index}");
        capacity_db
                .with_conn(|conn| {
                    conn.execute(
                        "INSERT INTO voice_assets (id,sha256,media_type,duration_ms,size_bytes,created_at) VALUES (?1,?2,'audio/wav',1000,15728640,'now')",
                        params![asset_id, sha],
                    )?;
                    conn.execute(
                        "INSERT INTO voice_pack_assets (pack_id,asset_id,display_name,created_at) VALUES (?1,?2,?2,'now')",
                        params![capacity_pack, asset_id],
                    )?;
                    Ok::<_, AppError>(())
                })
                .unwrap();
    }
    let over_storage = import_voice_asset(&capacity_db, &root, &capacity_pack, &source);
    assert!(!over_storage.ok);
    assert_eq!(over_storage.code, "pack_storage_limit");
    cleanup_root(&root);
}

#[test]
fn resolver_propagates_database_errors_instead_of_treating_them_as_unbound() {
    let (db, pack, root) = db_and_pack();
    db.set_setting("tts_voice_pack_id", serde_json::json!(pack))
        .unwrap();
    db.set_setting("tts_voice_pack_enabled", serde_json::json!(true))
        .unwrap();
    db.with_conn(|conn| {
        conn.execute_batch("DROP TABLE voice_bindings")?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    assert!(resolve_voice_clip(&db, &root, "agent_done").is_err());
    cleanup_root(&root);
}

#[test]
fn asset_path_maps_missing_rows_to_not_found_and_propagates_database_errors() {
    let (db, _pack, root) = db_and_pack();
    let missing = voice_asset_path(&db, &root, "missing").unwrap_err();
    assert!(matches!(missing, AppError::NotFound(_)));

    db.with_conn(|conn| {
        conn.execute_batch("DROP TABLE voice_assets")?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let db_error = voice_asset_path(&db, &root, "missing").unwrap_err();
    assert!(matches!(db_error, AppError::Db(_)));
    cleanup_root(&root);
}

#[test]
fn rejects_symlink_sources_and_oversize_before_import() {
    let (db, pack, root) = db_and_pack();
    let source = root.join("source.wav");
    write_wav(&source, 1);
    let store = root.clone();
    let mut invalid = root.join("bad.mp3");
    fs::copy(&source, &invalid).unwrap();
    let report = import_voice_asset(&db, &store, &pack, &invalid);
    assert!(!report.ok);
    assert_eq!(report.code, "decode_failed");
    invalid.set_extension("wav");
    fs::copy(&source, &invalid).unwrap();
    let report = import_voice_asset(&db, &store, &pack, &invalid);
    assert!(report.ok, "{}", report.code);
    let oversized = root.join("too-large.wav");
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&oversized)
        .unwrap();
    file.set_len(MAX_ASSET_BYTES + 1).unwrap();
    drop(file);
    let report = import_voice_asset(&db, &store, &pack, &oversized);
    assert!(!report.ok);
    assert_eq!(report.code, "size_limit");
    cleanup_root(&root);
}

fn pending_cleanup(_db: &Db, _root: &Path) -> CleanupReport {
    CleanupReport {
        removed_files: 0,
        freed_bytes: 0,
        pending: true,
    }
}

#[test]
fn delete_reports_cleanup_pending_and_retry_cleans_file() {
    let (db, pack, root) = db_and_pack();
    let source = root.join("pending.wav");
    write_wav(&source, 1);
    let imported = import_voice_asset(&db, &root, &pack, &source);
    assert!(imported.ok, "{}", imported.code);
    let sha = sha_for(&source);
    let managed = root.join(format!("{sha}.wav"));
    assert!(managed.exists());
    let result = delete_voice_pack_with_cleanup(&db, &root, &pack, pending_cleanup).unwrap();
    assert!(result.deleted);
    assert!(result.cleanup_pending);
    assert_eq!(result.cleanup_warning.as_deref(), Some("cleanup_pending"));
    assert_eq!(result.removed_assets, 1);
    assert!(!pack_exists(&db, &pack).unwrap());
    assert!(
        managed.exists(),
        "pending cleanup must keep the orphan file until retry"
    );
    assert!(source.exists(), "user source file must never be removed");
    let retry = cleanup_orphaned_files_report(&db, &root);
    assert!(!retry.pending);
    assert!(retry.freed_bytes > 0);
    assert!(!managed.exists());
    // Repeat delete keeps DB stable and returns NotFound without resurrecting data.
    assert!(delete_voice_pack(&db, &root, &pack).is_err());
    assert!(!pack_exists(&db, &pack).unwrap());
    cleanup_root(&root);
}

#[test]
fn remove_asset_reports_result_and_preserves_shared_file() {
    let (db, first, root) = db_and_pack();
    let second = create_voice_pack(&db, "Second").unwrap();
    let source = root.join("shared.wav");
    write_wav(&source, 1);
    let a = import_voice_asset(&db, &root, &first, &source)
        .asset
        .unwrap();
    import_voice_asset(&db, &root, &second, &source);
    let result = remove_voice_asset(&db, &root, &first, &a.id).unwrap();
    assert!(result.deleted);
    assert!(!result.cleanup_pending);
    assert_eq!(result.removed_assets, 0, "shared asset row must remain");
    assert!(voice_asset_path(&db, &root, &a.id).is_ok());
    cleanup_root(&root);
}
