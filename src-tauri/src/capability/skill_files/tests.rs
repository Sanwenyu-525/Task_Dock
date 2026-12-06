use super::*;
use crate::db::Db;
use rusqlite::params;

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("td-b-files-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn write_skill(dir: &Path, md: &str, extras: &[(String, String)]) -> PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(dir.join("SKILL.md"), md).unwrap();
    for (rel, content) in extras {
        let target = dir.join(rel);
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::write(target, content).unwrap();
    }
    dir.to_path_buf()
}

fn seed_installation(db: &Db, dir: &Path, adapter: &str) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO capability_skills \
             (id,name,description,source_kind,source_path,scope,project_id,enabled,risk_level,\
              risk_notes,version,format_ok,content,content_hash,missing,last_seen_at,created_at,\
              updated_at,adapter_id,source_root_id,source_scope,agent_load_state) \
             VALUES (?1,'t','','discovered',?2,'global',NULL,1,'low','[]','1.0.0',1,'','',0,?3,?3,?3,?4,'r','user','unknown')",
            params![id, dir.to_string_lossy().to_string(), now, adapter],
        )?;
        let outcome = index_installation(conn, &id, dir)?;
        conn.execute(
            "UPDATE capability_skills SET manifest_hash=?2, package_hash=?3, package_id=?3, \
             file_count=?4 WHERE id=?1",
            params![id, outcome.manifest_hash, outcome.package_hash, outcome.file_count],
        )?;
        Ok::<_, AppError>(id)
    })
    .unwrap()
}

#[test]
fn indexes_categories_and_paginates_over_sixty_files_without_truncation() {
    let db = Db::open_in_memory().unwrap();
    let root = temp_dir("root");
    let mut extras: Vec<(String, String)> = vec![
        ("scripts/run.py".into(), "print(1)".into()),
        ("references/ref.md".into(), "# ref".into()),
        ("prompts/p.txt".into(), "prompt".into()),
        ("assets/logo.png".into(), "\u{89}PNG\r\n\u{1a}\n".into()),
    ];
    for i in 0..65 {
        extras.push((format!("extra/f{i}.md"), format!("body {i}")));
    }
    let dir = write_skill(
        &root.join("big"),
        "---\nname: Big\ndescription: 大目录\n---\n\n正文",
        &extras,
    );
    let id = seed_installation(&db, &dir, "claude-code");

    // 分类完整。
    let counts: Vec<(String, i64)> = db
        .with_read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT category, COUNT(*) FROM capability_skill_files WHERE installation_id=?1 AND is_dir=0 GROUP BY category",
            )?;
            let rows = stmt.query_map([&id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
            Ok::<_, AppError>(rows.collect::<Result<Vec<_>, _>>()?)
        })
        .unwrap();
    let count_of = |cat: &str| {
        counts
            .iter()
            .find(|(c, _)| c == cat)
            .map(|(_, n)| *n)
            .unwrap_or(0)
    };
    assert_eq!(count_of("script"), 1);
    assert_eq!(count_of("reference"), 1);
    assert_eq!(count_of("prompt"), 1);
    assert_eq!(count_of("asset"), 1);
    assert_eq!(count_of("other"), 65);

    // extra/ 目录 65 个文件，分页完整覆盖，无 60 文件截断。
    let mut collected = 0usize;
    let mut offset = 0;
    loop {
        let page = list_files(
            &db,
            &SkillFileQuery {
                installation_id: id.clone(),
                relative_dir: Some("extra".into()),
                offset: Some(offset),
                limit: Some(20),
                query: None,
                category: None,
            },
        )
        .unwrap();
        assert_eq!(page.total, 65);
        collected += page.nodes.len();
        if !page.has_more {
            break;
        }
        offset += 20;
        assert!(offset <= 65);
    }
    assert_eq!(collected, 65);

    std::fs::remove_dir_all(root).ok();
}

#[test]
fn rejects_traversal_absolute_unc_and_symlink_escape() {
    let db = Db::open_in_memory().unwrap();
    let root = temp_dir("root");
    let dir = write_skill(&root.join("s"), "---\nname: S\n---\n\n正文", &[]);
    let id = seed_installation(&db, &dir, "claude-code");

    assert!(read_file_content(&db, &id, "../outside.txt").is_err());
    assert!(read_file_content(&db, &id, "sub/../../escape").is_err());
    assert!(read_file_content(&db, &id, "C:\\Windows\\win.ini").is_err());
    assert!(read_file_content(&db, &id, "\\\\server\\share\\x.txt").is_err());

    // 符号链接逃逸：尽力创建；环境不允许创建链接时跳过该断言。
    let outside = temp_dir("outside");
    std::fs::write(outside.join("secret.txt"), "secret").unwrap();
    let link = dir.join("link");
    #[cfg(windows)]
    {
        use std::os::windows::fs::symlink_dir;
        if symlink_dir(&outside, &link).is_ok() {
            assert!(read_file_content(&db, &id, "link/secret.txt").is_err());
        }
    }

    std::fs::remove_dir_all(root).ok();
    std::fs::remove_dir_all(outside).ok();
}

#[test]
fn document_preserves_frontmatter_and_rejects_destroying_it() {
    let db = Db::open_in_memory().unwrap();
    let root = temp_dir("root");
    let original = "---\nname: Keep\ndescription: 原始\nversion: 1.0.0\n---\n\n原始正文";
    let dir = write_skill(&root.join("d"), original, &[]);
    let id = seed_installation(&db, &dir, "claude-code");

    let doc = read_document(&db, &id).unwrap();
    assert!(doc.frontmatter.contains("name: Keep"));
    assert!(doc
        .frontmatter_fields
        .iter()
        .any(|f| f.key == "name" && f.value == "Keep"));

    // 保留 Frontmatter 的完整 raw 保存：成功，正文更新、Frontmatter 仍在。
    let updated = "---\nname: Keep\ndescription: 原始\nversion: 1.0.0\n---\n\n更新后的正文";
    save_document(&db, &id, updated).unwrap();
    let doc2 = read_document(&db, &id).unwrap();
    assert!(doc2.body.contains("更新后的正文"));
    assert!(doc2.frontmatter.contains("name: Keep"));

    // 破坏/删除 Frontmatter：拒绝，磁盘原文不变。
    let broken = "# 没有 Frontmatter 的正文";
    assert!(save_document(&db, &id, broken).is_err());
    let on_disk = std::fs::read_to_string(dir.join("SKILL.md")).unwrap();
    assert!(on_disk.contains("---"), "拒绝保存后磁盘原文不得被覆盖");

    std::fs::remove_dir_all(root).ok();
}

#[test]
fn preview_reads_are_bounded_and_preserve_truncation() {
    let mut reader = std::io::Cursor::new(vec![b'x'; MAX_TEXT_BYTES + 100]);
    assert_eq!(
        read_prefix(&mut reader, MAX_TEXT_BYTES + 1).unwrap().len(),
        MAX_TEXT_BYTES + 1
    );
    assert_eq!(reader.position(), MAX_TEXT_BYTES as u64 + 1);

    let db = Db::open_in_memory().unwrap();
    let root = temp_dir("bounded-preview");
    let dir = write_skill(&root.join("s"), "---\nname: Bounded\n---\n\n正文", &[]);
    std::fs::write(dir.join("large.txt"), vec![b'x'; MAX_TEXT_BYTES + 100]).unwrap();
    let mut image = b"\x89PNG\r\n\x1a\n".to_vec();
    image.resize(MAX_IMAGE_BYTES as usize + 1, 0);
    std::fs::write(dir.join("large.png"), image).unwrap();
    std::fs::write(dir.join("unsafe.svg"), "<svg />").unwrap();
    let id = seed_installation(&db, &dir, "claude-code");

    let text = read_file_content(&db, &id, "large.txt").unwrap();
    assert_eq!(text.content.len(), MAX_TEXT_BYTES);
    assert!(text.truncated);
    let image = read_file_content(&db, &id, "large.png").unwrap();
    assert_eq!(image.kind, "unsupported");
    assert!(image.content.is_empty());
    assert!(image.reason.contains("2 MiB"));
    assert_eq!(
        read_file_content(&db, &id, "unsafe.svg").unwrap().kind,
        "unsupported"
    );
    assert_eq!(
        hash_file(&dir.join("large.txt")).unwrap(),
        content_hash(&vec![b'x'; MAX_TEXT_BYTES + 100])
    );
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn oversized_document_cannot_be_loaded_or_overwritten_by_editor() {
    let db = Db::open_in_memory().unwrap();
    let root = temp_dir("bounded-document");
    let dir = write_skill(&root.join("s"), "---\nname: Bounded\n---\n\n正文", &[]);
    let id = seed_installation(&db, &dir, "claude-code");
    std::fs::write(dir.join("SKILL.md"), vec![b'x'; MAX_TEXT_BYTES + 1]).unwrap();
    let document = read_document(&db, &id).unwrap();
    assert!(document.raw_content.is_empty());
    assert!(document.parse_error.contains("512 KiB"));
    assert!(save_document(&db, &id, "---\nname: Replacement\n---\n\n正文").is_err());
    assert_eq!(
        std::fs::metadata(dir.join("SKILL.md")).unwrap().len(),
        MAX_TEXT_BYTES as u64 + 1
    );
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn manifest_validation_reads_only_the_limit_and_rejects_invalid_utf8() {
    let root = temp_dir("bounded-manifest");
    let dir = write_skill(&root.join("s"), "---\nname: Bounded\n---\n\n正文", &[]);
    let manifest = dir.join("SKILL.md");
    std::fs::File::create(&manifest)
        .unwrap()
        .set_len(MAX_TEXT_BYTES as u64 + 17)
        .unwrap();
    assert_eq!(
        read_limited_file(&manifest, MAX_TEXT_BYTES).unwrap().len(),
        MAX_TEXT_BYTES + 1
    );
    assert!(
        matches!(validate_import_source(&dir), Err(AppError::Validation(message)) if message.contains("512 KiB"))
    );
    std::fs::write(&manifest, [0xff]).unwrap();
    assert!(
        matches!(validate_import_source(&dir), Err(AppError::Io(error)) if error.kind() == std::io::ErrorKind::InvalidData)
    );
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn concurrent_manifest_write_conflicts_and_rolls_back_index_and_summary() {
    use std::sync::Arc;
    use std::time::{Duration, Instant};
    let root = temp_dir("save-conflict");
    let db = Arc::new(Db::open(&root.join("test.db")).unwrap());
    assert!(
        db.read_stats()["pool_size"].as_u64().unwrap() > 0,
        "并发夹具需要独立只读连接"
    );
    let dir = write_skill(&root.join("s"), "---\nname: Original\n---\n\n原始正文", &[]);
    let id = seed_installation(&db, &dir, "claude-code");
    let snapshot = || {
        db.with_read(|conn| {
        conn.query_row("SELECT content, manifest_hash, package_hash, (SELECT file_hash FROM capability_skill_files WHERE installation_id=?1 AND relative_path='SKILL.md') FROM capability_skills WHERE id=?1", [&id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, String>(3)?))).map_err(AppError::from)
    }).unwrap()
    };
    let before = snapshot();
    let saving = "---\nname: Saving\n---\n\n本次保存正文";
    let other = "---\nname: Concurrent\n---\n\n其他写入正文";
    // 持有writer门禁，让保存完成原子文件替换后停在索引事务之前。
    // 根据真实文件状态放行，不用固定延时假定竞态已发生。
    let (worker, observed_write) = db
        .with_conn(|_| {
            let worker_db = db.clone();
            let worker_id = id.clone();
            let worker =
                std::thread::spawn(move || save_document(&worker_db, &worker_id, saving));
            let deadline = Instant::now() + Duration::from_secs(5);
            let observed = loop {
                if std::fs::read_to_string(dir.join("SKILL.md"))
                    .ok()
                    .as_deref()
                    == Some(saving)
                {
                    break true;
                }
                if Instant::now() >= deadline {
                    break false;
                }
                std::thread::yield_now();
            };
            if observed {
                std::fs::write(dir.join("SKILL.md"), other)?;
            }
            Ok::<_, AppError>((worker, observed))
        })
        .unwrap();
    let result = worker.join().unwrap();
    assert!(observed_write, "保存未到达文件已写入/索引事务在等锁的阶段");
    assert!(
        matches!(result, Err(AppError::Conflict(message)) if message.starts_with("skill_content_conflict:"))
    );
    assert_eq!(
        snapshot(),
        before,
        "冲突不得提交旧摘要与新文件索引/哈希的混合结果"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("SKILL.md")).unwrap(),
        other
    );
    drop(db);
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn document_save_refreshes_summary_risk_and_hashes_without_changing_installation() {
    let db = Db::open_in_memory().unwrap();
    let root = temp_dir("document-summary");
    for (source_kind, source_scope, adapter_id) in [
        ("discovered", "user", "claude-code"),
        ("imported", "managed", ""),
    ] {
        let dir = write_skill(
            &root.join(source_kind),
            "---\nname: Original\n---\n\n正文",
            &[],
        );
        let id = seed_installation(&db, &dir, adapter_id);
        db.with_conn(|conn| {
        conn.execute("UPDATE capability_skills SET enabled=0, source_kind=?2, source_scope=?3 WHERE id=?1", params![id, source_kind, source_scope])?;
        Ok::<_, AppError>(())
    })
    .unwrap();
        let before = super::super::skills::summary_by_id(&db, &id).unwrap();
        let updated = "---\nname: Updated\ndescription: 新描述\nversion: 2.0\n---\n\n参考 https://example.invalid";
        let saved = save_document(&db, &id, updated).unwrap();
        assert_eq!(saved.name, "Updated");
        assert_eq!(saved.description, "新描述");
        assert_eq!(saved.version, "2.0");
        assert!(saved.format_ok);
        assert!(saved.risk_notes.iter().any(|note| note.kind == "network"));
        assert_eq!(saved.risk_level, "medium");
        assert_eq!(
            (
                &saved.id,
                &saved.source_path,
                &saved.source_kind,
                &saved.adapter_id,
                &saved.source_root_id,
                &saved.source_scope,
                &saved.scope,
                saved.enabled
            ),
            (
                &before.id,
                &before.source_path,
                &before.source_kind,
                &before.adapter_id,
                &before.source_root_id,
                &before.source_scope,
                &before.scope,
                before.enabled
            )
        );
        let (manifest, content, package, package_id): (String, String, String, String) = db.with_read(|conn| {
        conn.query_row("SELECT manifest_hash, content_hash, package_hash, package_id FROM capability_skills WHERE id=?1", [&id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))).map_err(AppError::from)
    }).unwrap();
        assert_eq!(manifest, content_hash(updated.as_bytes()));
        assert_eq!(manifest, content);
        assert_eq!(package, package_id);
        let clean = save_document(&db, &id, "---\nname: Clean\n---\n\n普通正文").unwrap();
        assert_eq!(clean.risk_level, "low");
        assert!(clean.risk_notes.is_empty());
    }
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn invalid_import_source_is_rejected_and_staging_is_cleaned_up() {
    let root = temp_dir("import");
    // 缺少 SKILL.md：校验拒绝。
    std::fs::create_dir_all(root.join("broken")).unwrap();
    assert!(validate_import_source(&root.join("broken")).is_err());

    // 暂存目录失败补偿：cleanup_staging 必须移除残留。
    let staging = root.join("staging");
    std::fs::create_dir_all(staging.join("nested")).unwrap();
    std::fs::write(staging.join("nested/x.txt"), "x").unwrap();
    cleanup_staging(&staging);
    assert!(!staging.exists());

    // 合法源通过校验（Frontmatter 可解析、无符号链接）。
    let good = root.join("good");
    write_skill(&good, "---\nname: Good\n---\n\n正文", &[]);
    validate_import_source(&good).unwrap();

    std::fs::remove_dir_all(root).ok();
}
