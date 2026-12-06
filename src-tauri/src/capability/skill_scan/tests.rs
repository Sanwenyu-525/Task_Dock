use super::*;
use crate::db::Db;
use rusqlite::params;

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("td-b-scan-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn write_skill(root: &Path, dir: &str, md: &str, extras: &[(&str, &str)]) -> PathBuf {
    let path = root.join(dir);
    std::fs::create_dir_all(&path).unwrap();
    std::fs::write(path.join("SKILL.md"), md).unwrap();
    for (rel, content) in extras {
        let target = path.join(rel);
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::write(target, content).unwrap();
    }
    path
}

fn md(name: &str, body: &str) -> String {
    format!("---\nname: {name}\ndescription: 测试技能\nversion: 1.0.0\n---\n\n{body}")
}

fn seed_project(db: &Db, id: &str, root: &Path) {
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects(id,name,kind,root_path,dev_project_id,note,status,created_at,updated_at) \
             VALUES (?1,?2,'general',?3,NULL,'','active',?4,?4)",
            params![id, id, root.to_string_lossy().to_string(), now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

fn request(
    scan_all: bool,
    include_user: bool,
    projects: Option<Vec<String>>,
) -> SkillScanRequest {
    SkillScanRequest {
        agent_ids: None,
        project_ids: projects,
        scan_all_projects: scan_all,
        include_user_roots: include_user,
        custom_root_ids: None,
    }
}

fn count_rows(db: &Db, sql: &str, params: &[rusqlite::types::Value]) -> i64 {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(sql)?;
        let n: i64 = stmt.query_row(rusqlite::params_from_iter(params.iter()), |r| r.get(0))?;
        Ok(n)
    })
    .unwrap()
}

#[test]
fn claude_and_codex_project_rules_are_discovered_with_scope() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("data");
    let p1 = temp_dir("p1");
    let p2 = temp_dir("p2");
    seed_project(&db, "p1", &p1);
    seed_project(&db, "p2", &p2);

    write_skill(
        &p1,
        ".claude/skills/alpha",
        &md("Alpha", "项目 A 技能"),
        &[],
    );
    write_skill(&p2, ".codex/skills/beta", &md("Beta", "项目 B 技能"), &[]);

    let report = run_scan(&db, &data, &request(true, false, None), None).unwrap();
    assert_eq!(report.status, "complete");

    let rows: Vec<(String, String, Option<String>, String)> = db
        .with_read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT adapter_id, source_scope, project_id, scope FROM capability_skills ORDER BY adapter_id",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, String>(3)?))
            })?;
            Ok::<_, AppError>(rows.collect::<Result<Vec<_>, _>>()?)
        })
        .unwrap();
    // 项目来源：source_scope=project、scope=project、project_id 落库，不默认全局。
    assert!(rows.iter().any(|(a, s, p, sc)| a == "claude-code"
        && s == "project"
        && p == &Some("p1".into())
        && sc == "project"));
    assert!(rows.iter().any(|(a, s, p, sc)| a == "codex"
        && s == "project"
        && p == &Some("p2".into())
        && sc == "project"));
    assert!(rows.iter().all(|(_, _, _, sc)| *sc != "global"));

    // 使用真实列表投影校验扫描来源，避免前端 Mock 补字段掩盖缺失。
    let listed = skills::list_impl(&db, None, None, None, None).unwrap();
    let codex = listed.iter().find(|s| s.name == "Beta").unwrap();
    let codex_json = serde_json::to_value(codex).unwrap();
    assert_eq!(codex_json["adapterId"], "codex");
    assert_eq!(codex_json["sourceScope"], "project");
    assert_eq!(codex_json["lastScanId"], report.scan_id);
    let original_root_id = codex_json["sourceRootId"].clone();
    assert!(report.roots.iter().any(|root| {
        root.agent_id == "codex"
            && root.source_root_id == codex_json["sourceRootId"].as_str().unwrap()
    }));

    // 来源目录仍在 p2，手工授权作用域改成 p1；只重扫 Codex 时保留该目标。
    skills::set_scope_impl(&db, &codex.id, "project", Some("p1"), None, None).unwrap();
    let mut selected = request(false, false, Some(vec!["p2".into()]));
    selected.agent_ids = Some(vec!["codex".into()]);
    let rescan = run_scan(&db, &data, &selected, None).unwrap();
    let listed = skills::list_impl(&db, None, None, None, None).unwrap();
    let codex = listed.iter().find(|s| s.name == "Beta").unwrap();
    let claude = listed.iter().find(|s| s.name == "Alpha").unwrap();
    assert_eq!(codex.project_id.as_deref(), Some("p1"));
    assert_eq!(codex.scope, "project");
    let codex_json = serde_json::to_value(codex).unwrap();
    assert_eq!(codex_json["lastScanId"], rescan.scan_id);
    assert_eq!(codex_json["sourceRootId"], original_root_id);
    assert_eq!(
        serde_json::to_value(claude).unwrap()["lastScanId"],
        report.scan_id
    );
    assert!(rescan
        .roots
        .iter()
        .all(|root| root.agent_id != "claude-code"));

    std::fs::remove_dir_all(data).ok();
    std::fs::remove_dir_all(p1).ok();
    std::fs::remove_dir_all(p2).ok();
}

#[test]
fn same_name_different_content_coexist_and_package_groups_identical() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("data");
    let root_a = temp_dir("ra");
    let root_b = temp_dir("rb");
    let root_c = temp_dir("rc");
    skill_files::add_custom_root(&db, &root_a.to_string_lossy()).unwrap();
    skill_files::add_custom_root(&db, &root_b.to_string_lossy()).unwrap();
    skill_files::add_custom_root(&db, &root_c.to_string_lossy()).unwrap();

    write_skill(&root_a, "same-name", &md("same-name", "AAA"), &[]);
    write_skill(&root_b, "same-name", &md("same-name", "BBB"), &[]);
    write_skill(&root_c, "copy", &md("same-name", "AAA"), &[]);

    run_scan(&db, &data, &request(false, false, None), None).unwrap();

    let rows: Vec<(String, String, String)> = db
        .with_read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT name, package_id, source_path FROM capability_skills ORDER BY source_path",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
            })?;
            Ok::<_, AppError>(rows.collect::<Result<Vec<_>, _>>()?)
        })
        .unwrap();
    assert_eq!(rows.len(), 3, "同名不同内容必须并存，不得覆盖");
    let a = rows.iter().find(|(_, _, p)| p.contains("ra")).unwrap();
    let b = rows.iter().find(|(_, _, p)| p.contains("rb")).unwrap();
    let c = rows.iter().find(|(_, _, p)| p.contains("rc")).unwrap();
    assert_ne!(a.1, b.1, "同名不同内容 package_id 必须不同");
    assert_eq!(a.1, c.1, "相同内容两处安装共享 package_id");

    std::fs::remove_dir_all(data).ok();
    std::fs::remove_dir_all(root_a).ok();
    std::fs::remove_dir_all(root_b).ok();
    std::fs::remove_dir_all(root_c).ok();
}

#[test]
fn scans_more_than_four_projects_without_cap() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("data");
    let mut roots = Vec::new();
    for i in 0..6 {
        let root = temp_dir(&format!("proj{i}"));
        seed_project(&db, &format!("p{i}"), &root);
        write_skill(
            &root,
            &format!(".codex/skills/p{i}"),
            &md(&format!("P{i}"), &format!("body {i}")),
            &[],
        );
        roots.push(root);
    }
    let report = run_scan(&db, &data, &request(true, false, None), None).unwrap();
    let codex_rows = count_rows(
        &db,
        "SELECT COUNT(*) FROM capability_skills WHERE adapter_id='codex'",
        &[],
    );
    assert_eq!(codex_rows, 6, "不得限制只扫描 4 个项目");
    assert!(report.stats.discovered >= 6);

    for root in roots {
        std::fs::remove_dir_all(root).ok();
    }
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn parse_failed_keeps_row_without_pseudo_valid() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("data");
    let root = temp_dir("root");
    skill_files::add_custom_root(&db, &root.to_string_lossy()).unwrap();
    // Frontmatter 缺少闭合 ---：解析失败，但目录索引保留、不生成伪有效 Skill。
    std::fs::create_dir_all(root.join("broken")).unwrap();
    std::fs::write(
        root.join("broken/SKILL.md"),
        "---\nname: broken\n没有闭合围栏",
    )
    .unwrap();

    let report = run_scan(&db, &data, &request(false, false, None), None).unwrap();
    assert_eq!(report.stats.parse_failed, 1);

    let row: (String, i64, String, String) = db
        .with_read(|conn| {
            conn.query_row(
                "SELECT parse_error, format_ok, access_status, name FROM capability_skills WHERE adapter_id='custom'",
                [],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)),
            ).map_err(Into::into)
        })
        .unwrap();
    assert!(!row.0.is_empty(), "必须记录解析错误");
    assert_eq!(row.1, 0, "format_ok=0，不得标记为有效 Skill");
    assert_eq!(row.2, "unreadable");

    std::fs::remove_dir_all(data).ok();
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn manifest_limit_reports_parse_failure_and_preserves_lossy_scan_decoding() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("bounded-data");
    let root = temp_dir("bounded-root");
    skill_files::add_custom_root(&db, &root.to_string_lossy()).unwrap();
    let large = write_skill(&root, "large", &md("Large", "正文"), &[]);
    std::fs::write(
        large.join("SKILL.md"),
        vec![b'x'; skill_files::MAX_TEXT_BYTES + 1],
    )
    .unwrap();
    let lossy = write_skill(&root, "lossy", &md("Lossy", "正文"), &[]);
    let mut bytes = md("Lossy", "正文").into_bytes();
    bytes.push(0xff);
    std::fs::write(lossy.join("SKILL.md"), bytes).unwrap();
    let report = run_scan(&db, &data, &request(false, false, None), None).unwrap();
    assert_eq!(report.stats.parse_failed, 1);
    let rows: Vec<(String, i64, String, String)> = db.with_read(|conn| {
        let mut stmt = conn.prepare("SELECT name, format_ok, parse_error, content FROM capability_skills WHERE adapter_id='custom' ORDER BY name")?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }).unwrap();
    let large_row = rows.iter().find(|row| row.0 == "large").unwrap();
    assert_eq!(large_row.1, 0);
    assert!(large_row.2.contains("512 KiB"));
    assert!(large_row.3.is_empty());
    let lossy_row = rows.iter().find(|row| row.0 == "Lossy").unwrap();
    assert_eq!(lossy_row.1, 1);
    assert!(lossy_row.2.is_empty());
    assert!(
        lossy_row.3.contains('\u{fffd}'),
        "新扫描入口维持既有lossy解码口径"
    );
    std::fs::remove_dir_all(data).ok();
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn cancelled_scan_does_not_mark_existing_missing() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("data");
    let root = temp_dir("root");
    skill_files::add_custom_root(&db, &root.to_string_lossy()).unwrap();
    write_skill(&root, "keep", &md("Keep", "保留"), &[]);
    run_scan(&db, &data, &request(false, false, None), None).unwrap();

    let cancel = ScanCancel::new();
    cancel.cancel();
    let report = run_scan(&db, &data, &request(false, false, None), Some(&cancel)).unwrap();
    assert_eq!(report.status, "cancelled");
    assert_eq!(report.stats.cancelled, 1);

    let missing = count_rows(
        &db,
        "SELECT COUNT(*) FROM capability_skills WHERE missing=1",
        &[],
    );
    assert_eq!(missing, 0, "取消的扫描不得把既有安装标丢失");

    std::fs::remove_dir_all(data).ok();
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn complete_root_marks_missing_only_after_disappearance() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("data");
    let root = temp_dir("root");
    skill_files::add_custom_root(&db, &root.to_string_lossy()).unwrap();
    write_skill(&root, "gone", &md("Gone", "将被删除"), &[]);
    run_scan(&db, &data, &request(false, false, None), None).unwrap();

    std::fs::remove_dir_all(root.join("gone")).unwrap();
    let report = run_scan(&db, &data, &request(false, false, None), None).unwrap();
    assert_eq!(report.stats.marked_missing, 1);
    let missing = count_rows(
        &db,
        "SELECT COUNT(*) FROM capability_skills WHERE missing=1",
        &[],
    );
    assert_eq!(missing, 1);

    std::fs::remove_dir_all(data).ok();
    std::fs::remove_dir_all(root).ok();
}
