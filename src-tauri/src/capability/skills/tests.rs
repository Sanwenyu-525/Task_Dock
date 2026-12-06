use super::*;

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("td-skill-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn write_skill(root: &Path, dir: &str, name: &str, body: &str) -> PathBuf {
    let path = root.join(dir);
    std::fs::create_dir_all(&path).unwrap();
    std::fs::write(
        path.join("SKILL.md"),
        format!("---\nname: {name}\ndescription: 用于测试\nversion: 1.0.0\n---\n\n{body}"),
    )
    .unwrap();
    path
}

#[test]
fn parses_frontmatter_and_fallback() {
    let (name, desc, version, body, ok) =
        parse_skill_md("---\nname: 小说检查\ndescription: 检查连续性\nversion: 2\n---\n正文");
    assert_eq!(name, "小说检查");
    assert_eq!(desc, "检查连续性");
    assert_eq!(version, "2");
    assert!(ok);
    assert_eq!(body, "正文");

    let (name, _, _, body, ok) = parse_skill_md("# 章节检查\n\n用于检查章节");
    assert!(!ok);
    assert_eq!(name, "");
    assert!(body.contains("章节检查"));
}

#[test]
fn legacy_import_and_upsert_reject_oversized_and_invalid_manifests() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("bounded-data");
    let root = temp_dir("bounded-root");
    let dir = write_skill(&root, "large", "Large", "正文");
    std::fs::write(dir.join("SKILL.md"), vec![b'x'; MAX_SKILL_BYTES + 1]).unwrap();
    assert!(upsert_skill(&db, &skills_root(&data), &dir)
        .unwrap_err()
        .to_string()
        .contains("512 KiB"));
    assert!(
        import_impl(&db, &data, &dir.to_string_lossy(), None, None, None, None)
            .unwrap_err()
            .to_string()
            .contains("512 KiB")
    );
    assert!(
        !skills_root(&data).exists(),
        "超限导入应在创建受管目录前失败"
    );
    std::fs::write(dir.join("SKILL.md"), [0xff]).unwrap();
    assert!(matches!(
        upsert_skill(&db, &skills_root(&data), &dir),
        Err(AppError::Validation(_))
    ));
    assert!(
        matches!(import_impl(&db, &data, &dir.to_string_lossy(), None, None, None, None), Err(AppError::Io(error)) if error.kind() == std::io::ErrorKind::InvalidData)
    );
    assert!(list_impl(&db, None, None, None, None).unwrap().is_empty());
    std::fs::remove_dir_all(data).ok();
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn risk_text_scan_obeys_the_file_byte_limit() {
    let root = temp_dir("bounded-risk");
    let dir = write_skill(&root, "bounded", "Bounded", "普通正文");
    let mut text = vec![b' '; MAX_SKILL_BYTES];
    let marker = b"https://example.invalid";
    text[..marker.len()].copy_from_slice(marker);
    std::fs::write(dir.join("reference.txt"), &text).unwrap();
    assert!(scan_risk(&dir, "普通正文")
        .1
        .iter()
        .any(|note| note.kind == "network" && note.file == "reference.txt"));
    text.push(b' ');
    std::fs::write(dir.join("reference.txt"), text).unwrap();
    assert!(
        scan_risk(&dir, "普通正文").1.is_empty(),
        "超限文本仍按原契约跳过风险内容扫描"
    );
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn scan_marks_high_risk_scripts_without_executing() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("data");
    let root = temp_dir("root");
    let skill = write_skill(&root, "risky", "风险技能", "运行脚本");
    std::fs::write(skill.join("run.ps1"), "Remove-Item C:\\tmp\\x").unwrap();
    let report =
        scan_with_roots(&db, &data, &[root.to_string_lossy().to_string()], false).unwrap();
    assert_eq!(report.discovered, 1);
    let skills = list_impl(&db, None, None, None, None).unwrap();
    assert_eq!(skills.len(), 1);
    assert_eq!(skills[0].risk_level, "high");
    assert!(skills[0].risk_notes.iter().any(|n| n.kind == "script"));
    // 文件仍在，说明只扫描未执行/未删除。
    assert!(skill.join("run.ps1").exists());
    std::fs::remove_dir_all(root).ok();
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn scan_marks_missing_when_directory_disappears() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("data2");
    let root = temp_dir("root2");
    write_skill(&root, "a", "A", "内容");
    scan_with_roots(&db, &data, &[root.to_string_lossy().to_string()], false).unwrap();
    std::fs::remove_dir_all(root.join("a")).unwrap();
    let report =
        scan_with_roots(&db, &data, &[root.to_string_lossy().to_string()], false).unwrap();
    assert_eq!(report.missing, 1);
    let skills = list_impl(&db, None, None, None, None).unwrap();
    assert!(skills[0].missing);
    std::fs::remove_dir_all(root).ok();
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn import_copies_folder_and_supports_scope_and_delete() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("data3");
    let root = temp_dir("root3");
    let src = write_skill(&root, "b", "B 技能", "正文");
    std::fs::write(src.join("extra.md"), "资源").unwrap();
    let detail = import_impl(
        &db,
        &data,
        src.to_str().unwrap(),
        Some("global"),
        None,
        None,
        None,
    )
    .unwrap();
    assert_eq!(detail.summary.name, "B 技能");
    assert_eq!(detail.summary.source_kind, "imported");
    assert!(detail.files.iter().any(|f| f.path == "SKILL.md"));
    assert!(detail.files.iter().any(|f| f.path == "extra.md"));
    // 再次导入不产生重复记录
    import_impl(
        &db,
        &data,
        src.to_str().unwrap(),
        Some("global"),
        None,
        None,
        None,
    )
    .unwrap();
    assert_eq!(list_impl(&db, None, None, None, None).unwrap().len(), 1);
    delete_impl(&db, &data, &detail.summary.id).unwrap();
    assert!(list_impl(&db, None, None, None, None).unwrap().is_empty());
    assert!(
        src.join("SKILL.md").exists(),
        "删除受管副本不得删除来源目录"
    );
    std::fs::remove_dir_all(root).ok();
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn discovered_skill_cannot_be_deleted() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("data4");
    let root = temp_dir("root4");
    write_skill(&root, "c", "C", "正文");
    scan_with_roots(&db, &data, &[root.to_string_lossy().to_string()], false).unwrap();
    let skills = list_impl(&db, None, None, None, None).unwrap();
    assert!(delete_impl(&db, &data, &skills[0].id).is_err());
    std::fs::remove_dir_all(root).ok();
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn project_scope_requires_existing_project() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("data5");
    let root = temp_dir("root5");
    write_skill(&root, "d", "D", "正文");
    scan_with_roots(&db, &data, &[root.to_string_lossy().to_string()], false).unwrap();
    let id = list_impl(&db, None, None, None, None).unwrap()[0]
        .id
        .clone();
    assert!(set_scope_impl(&db, &id, "project", None, None, None).is_err());
    assert!(set_scope_impl(&db, &id, "project", Some("missing"), None, None).is_err());
    assert!(set_scope_impl(&db, &id, "workspace", None, None, None).is_err());
    assert!(set_scope_impl(&db, &id, "agent", None, None, None).is_err());
    std::fs::remove_dir_all(root).ok();
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn name_conflict_is_flagged() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("data6");
    let root = temp_dir("root6");
    write_skill(&root, "a", "同名", "A");
    write_skill(&root, "b", "同名", "B");
    scan_with_roots(&db, &data, &[root.to_string_lossy().to_string()], false).unwrap();
    let skills = list_impl(&db, None, None, None, None).unwrap();
    assert_eq!(skills.len(), 2);
    assert!(skills.iter().all(|s| s.name_conflict));
    std::fs::remove_dir_all(root).ok();
    std::fs::remove_dir_all(data).ok();
}

// ── Agent 可见性（需求 7）────────────────────────────────────
fn seed_project_and_agents(db: &Db) -> (String, String, String) {
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects(id,name,kind,root_path,dev_project_id,note,status,created_at,updated_at) \
             VALUES('p-a','项目 A','general','',NULL,'','active',?1,?1)",
            [&now],
        )?;
        conn.execute(
            "INSERT INTO workspace_projects(id,name,kind,root_path,dev_project_id,note,status,created_at,updated_at) \
             VALUES('p-b','项目 B','general','',NULL,'','active',?1,?1)",
            [&now],
        )?;
        for (id, agent) in [("row-a", "agent-a"), ("row-b", "agent-b")] {
            conn.execute(
                "INSERT INTO mcp_agents(id,agent_id,display_name,token_hash,scope,created_at,updated_at) \
                 VALUES(?1,?2,?2,'hash','readonly',?3,?3)",
                params![id, agent, now],
            )?;
        }
        Ok::<_, AppError>(())
    })
    .unwrap();
    ("p-a".into(), "p-b".into(), "row-a".into())
}

fn seed_skill(
    db: &Db,
    root: &Path,
    dir: &str,
    name: &str,
    scope: &str,
    target: Option<&str>,
) -> String {
    let path = write_skill(root, dir, name, "正文");
    scan_with_roots(
        db,
        &temp_dir("data-scope"),
        &[root.to_string_lossy().to_string()],
        false,
    )
    .unwrap();
    let id: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT id FROM capability_skills WHERE source_path=?1",
                [path.to_string_lossy().to_string()],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    match scope {
        "project" => set_scope_impl(db, &id, scope, target, None, None).unwrap(),
        "workspace" => set_scope_impl(db, &id, scope, None, target, None).unwrap(),
        "agent" => set_scope_impl(db, &id, scope, None, None, target).unwrap(),
        _ => set_scope_impl(db, &id, "global", None, None, None).unwrap(),
    };
    id
}

#[test]
fn skill_visibility_respects_scope_and_state() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("data-scope-shared");
    let root = temp_dir("root-scope");
    let (project_a, project_b, agent_a) = seed_project_and_agents(&db);

    let global = seed_skill(&db, &root, "g", "全局", "global", None);
    let project_skill = seed_skill(&db, &root, "p", "项目 A", "project", Some(&project_a));
    let project_b_skill = seed_skill(&db, &root, "pb", "项目 B", "project", Some(&project_b));
    let agent_skill = seed_skill(&db, &root, "a", "Agent A", "agent", Some(&agent_a));
    let disabled = seed_skill(&db, &root, "d", "禁用", "global", None);
    set_enabled_impl(&db, &disabled, false).unwrap();
    let missing = seed_skill(&db, &root, "m", "丢失", "global", None);
    std::fs::remove_dir_all(root.join("m")).unwrap();
    scan_with_roots(&db, &data, &[root.to_string_lossy().to_string()], false).unwrap();

    let access = SkillAccessContext {
        project_id: Some(&project_a),
        workspace_id: Some(&project_a),
        agent_row_id: Some(&agent_a),
    };
    let ids: Vec<String> = db
        .with_read(|conn| list_applicable_conn(conn, &access))
        .unwrap()
        .into_iter()
        .map(|s| s.id)
        .collect();
    assert!(ids.contains(&global), "global_skill_visible");
    assert!(
        ids.contains(&project_skill),
        "project_skill_visible_in_own_project"
    );
    assert!(
        ids.contains(&agent_skill),
        "agent_skill_visible_to_own_agent"
    );
    assert!(
        !ids.contains(&project_b_skill),
        "project_skill_only_visible_in_project"
    );
    assert!(!ids.contains(&disabled), "disabled_skill_not_loaded");
    assert!(!ids.contains(&missing), "missing_skill_not_loaded");

    // 换到项目 B / 另一个 Agent：不得看到项目 A 与 Agent A 的 Skill。
    let other = SkillAccessContext {
        project_id: Some(&project_b),
        workspace_id: Some(&project_b),
        agent_row_id: Some("row-b"),
    };
    let other_ids: Vec<String> = db
        .with_read(|conn| list_applicable_conn(conn, &other))
        .unwrap()
        .into_iter()
        .map(|s| s.id)
        .collect();
    assert!(other_ids.contains(&global));
    assert!(!other_ids.contains(&project_skill));
    assert!(!other_ids.contains(&agent_skill));
    assert!(other_ids.contains(&project_b_skill));

    std::fs::remove_dir_all(data).ok();
    std::fs::remove_dir_all(root).ok();
}
