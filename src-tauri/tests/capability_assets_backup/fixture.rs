use super::*;

pub(super) const MANAGED_BODY: &str = "受管资料 portable-managed-marker 正文";
pub(super) const TEXT_BODY: &str = "数据库资料 portable-text-marker 正文";
pub(super) const REFERENCE_BODY: &str = "外部引用 portable-reference-cache 正文";
pub(super) const SKILL_RAW: &str = "---\r\n# 原始格式必须保留\r\nname: portable-imported\r\ndescription: 隔离迁移验收\r\n---\r\n\r\nportable-skill-marker 正文\r\n";
pub(super) const EXTERNAL_RAW: &str =
    "---\nname: portable-external\ndescription: 外部安装\n---\nexternal-skill-cache-marker\n";
pub(super) const GUIDE: &[u8] = b"portable-guide-marker";
pub(super) const BINARY: &[u8] = &[0, 1, 2, 255, 17];

pub(super) struct Scratch(pub(super) PathBuf);
impl Scratch {
    pub(super) fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("td-capability-bundle-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        Self(root)
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        if std::thread::panicking() {
            eprintln!("capability backup fixture retained: {}", self.0.display());
            return;
        }
        // 删除前核对最终绝对路径：只清理本次创建的temp直接子目录。
        let root = self.0.canonicalize().unwrap();
        let temp = std::env::temp_dir().canonicalize().unwrap();
        if root.parent() == Some(temp.as_path())
            && root
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("td-capability-bundle-")
        {
            let _ = fs::remove_dir_all(root);
        }
    }
}

pub(super) struct Fixture {
    pub(super) scratch: Scratch,
    pub(super) source_dir: PathBuf,
    pub(super) db: Db,
    pub(super) managed_id: String,
    pub(super) text_id: String,
    pub(super) reference_id: String,
    pub(super) skill_id: String,
    pub(super) external_skill_id: String,
    pub(super) managed_raw: Vec<u8>,
    pub(super) managed_file: PathBuf,
    pub(super) skill_dir: PathBuf,
    pub(super) reference_file: PathBuf,
    pub(super) external_skill_dir: PathBuf,
}

impl Fixture {
    pub(super) fn new() -> Self {
        let scratch = Scratch::new();
        let source_dir = scratch.0.join("source");
        let inputs = scratch.0.join("inputs");
        fs::create_dir_all(&source_dir).unwrap();
        fs::create_dir_all(&inputs).unwrap();
        let db = Db::open_in_memory().unwrap();
        let base = knowledge::create_base_impl(
            &db,
            knowledge::KnowledgeBaseInput {
                name: "隔离备份知识库".into(),
                description: String::new(),
                kind: "personal".into(),
                project_id: None,
                workspace_id: None,
            },
        )
        .unwrap();
        // UTF-16原件与数据库解码正文不同，防止用缓存正文伪造“原件恢复”。
        let managed_raw: Vec<u8> = [0xff, 0xfe]
            .into_iter()
            .chain(MANAGED_BODY.encode_utf16().flat_map(u16::to_le_bytes))
            .collect();
        let input = inputs.join("managed.md");
        fs::write(&input, &managed_raw).unwrap();
        let (report, managed_id) = knowledge::import_file_impl(
            &db,
            &source_dir,
            &base.id,
            &input.to_string_lossy(),
            "imported",
            Some("受管原件"),
        )
        .unwrap();
        assert_eq!(report.imported, 1);
        let managed_id = managed_id.unwrap();
        let rel = managed_rel(&db, &managed_id).unwrap();
        let managed_file = source_dir.join("knowledge").join(rel);
        let (_, text_id) =
            knowledge::create_text_impl(&db, &base.id, "纯数据库正文", TEXT_BODY).unwrap();
        let reference_file = inputs.join("external.md");
        fs::write(&reference_file, REFERENCE_BODY).unwrap();
        let (_, reference_id) = knowledge::import_file_impl(
            &db,
            &source_dir,
            &base.id,
            &reference_file.to_string_lossy(),
            "reference",
            Some("外部引用"),
        )
        .unwrap();

        let imported = inputs.join("skill-package");
        for dir in ["references/nested", "scripts", "assets"] {
            fs::create_dir_all(imported.join(dir)).unwrap();
        }
        fs::write(imported.join("SKILL.md"), SKILL_RAW).unwrap();
        fs::write(imported.join("references/nested/guide.md"), GUIDE).unwrap();
        fs::write(
            imported.join("scripts/task.py"),
            b"print('fixture only; never execute')\n",
        )
        .unwrap();
        fs::write(imported.join("assets/payload.bin"), BINARY).unwrap();
        fs::write(imported.join("empty.txt"), []).unwrap();
        let installed = skills::import_impl(
            &db,
            &source_dir,
            &imported.to_string_lossy(),
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(installed.summary.source_kind, "imported");
        assert!(!installed.summary.missing);
        let skill_id = installed.summary.id;
        skill_files::save_document(&db, &skill_id, SKILL_RAW).unwrap();
        let skill_dir = PathBuf::from(skills::summary_by_id(&db, &skill_id).unwrap().source_path);
        assert!(managed_file.is_file());
        assert!(skill_dir.join("SKILL.md").is_file());
        assert!(skill_dir.starts_with(source_dir.join("skills")));

        let external_root = inputs.join("external-skills");
        let external_skill_dir = external_root.join("external-package");
        fs::create_dir_all(&external_skill_dir).unwrap();
        fs::write(external_skill_dir.join("SKILL.md"), EXTERNAL_RAW).unwrap();
        fs::write(external_skill_dir.join("guide.md"), b"external-only-marker").unwrap();
        skills::scan_with_roots(
            &db,
            &source_dir,
            &[external_root.to_string_lossy().into_owned()],
            false,
        )
        .unwrap();
        let external_skill_id = skills::list_impl(&db, None, None, None, None)
            .unwrap()
            .into_iter()
            .find(|skill| Path::new(&skill.source_path) == external_skill_dir)
            .unwrap()
            .id;
        skill_files::add_custom_root(&db, &external_root.to_string_lossy()).unwrap();
        Self {
            scratch,
            source_dir,
            db,
            managed_id,
            text_id: text_id.unwrap(),
            reference_id: reference_id.unwrap(),
            skill_id,
            external_skill_id,
            managed_raw,
            managed_file,
            skill_dir,
            reference_file,
            external_skill_dir,
        }
    }

    pub(super) fn write(&self, kind: BackupKind, name: &str) -> PathBuf {
        let path = self.scratch.0.join(format!("{name}.jsonl"));
        let result =
            backup::write_bundle(&self.db, sources(&self.source_dir), &path, kind).unwrap();
        if kind == BackupKind::Quick {
            assert!(
                result
                    .warnings
                    .iter()
                    .any(|warning| warning.contains("Quick") && warning.contains("不含原件")),
                "Quick must explicitly warn that originals are omitted: {:?}",
                result.warnings
            );
        }
        assert_eq!(records(&path)[0]["capability_assets_version"], 1);
        path
    }

    pub(super) fn restore(&self, bundle: &Path, name: &str, partial: bool) -> (PathBuf, Db, Vec<String>) {
        let dir = self.scratch.0.join(name);
        fs::create_dir(&dir).unwrap();
        let db_path = dir.join("restore.db");
        let db = Db::open(&db_path).unwrap();
        let outcome = restore_bundle(
            &dir,
            &db,
            bundle,
            &RestoreOptions {
                allow_partial: partial,
                ..RestoreOptions::default()
            },
        )
        .unwrap();
        assert_eq!(outcome.state, RestoreState::Completed);
        drop(db);
        (dir, Db::open(&db_path).unwrap(), outcome.warnings)
    }
}

pub(super) fn sources(dir: &Path) -> BackupSources<'_> {
    BackupSources {
        data_dir: Some(dir),
        ..BackupSources::default()
    }
}
pub(super) fn managed_rel(db: &Db, id: &str) -> Option<String> {
    db.with_read(|conn| {
        conn.query_row(
            "SELECT managed_rel_path FROM knowledge_documents WHERE id=?1",
            [id],
            |row| row.get(0),
        )
        .map_err(AppError::from)
    })
    .unwrap()
}
pub(super) fn skill_index_rows(db: &Db) -> Vec<Value> {
    db.with_read(|conn| {
        let mut statement = conn.prepare("SELECT installation_id, relative_path, is_dir, size_bytes, modified_at, category, file_hash FROM capability_skill_files ORDER BY installation_id, relative_path")?;
        let rows = statement.query_map([], |row| {
            Ok(serde_json::json!([
                row.get::<_, String>(0)?, row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?, row.get::<_, i64>(3)?,
                row.get::<_, Option<String>>(4)?, row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
            ]))
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
    .unwrap()
}
pub(super) fn records(path: &Path) -> Vec<Value> {
    fs::read_to_string(path)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}
pub(super) fn write_records(path: &Path, mut rows: Vec<Value>) {
    let mut footer = rows.pop().unwrap();
    assert_eq!(footer["record"], "integrity");
    let mut content = String::new();
    for row in rows {
        content.push_str(&row.to_string());
        content.push('\n');
    }
    footer["sha256"] = Value::String(format!("{:x}", Sha256::digest(content.as_bytes())));
    content.push_str(&footer.to_string());
    content.push('\n');
    fs::write(path, content).unwrap();
}
