use super::*;

const MIXED: &str = "# 第一章 雪夜\n\n\
寒风卷着雪粒拍打在窗棂上，沈砚把油灯往桌角挪了挪，低声问：“门外是谁？”\n\n\
“是我。”门外的人咳了一声，声音被风吹得发颤。沈砚握紧刀柄，慢慢走到门边，却没有立刻开门。\n\n\
# 第二章 来客\n\n\
门开了，一个披着旧斗篷的老人站在雪里，肩上落满碎雪。他抬头笑了笑：“小友，借个火。”\n\n\
# 人物设定\n\n\
姓名：沈砚\n年龄：24\n身份：青州捕快\n性格：沉默寡言，重承诺\n外貌：身形清瘦，左眉有旧疤\n能力：听风辨位，擅长短刀\n弱点：不会游泳\n世界观：大胤王朝\n";

const SETTING_ONLY: &str = "人物设定\n\n\
姓名：沈砚\n年龄：24\n身份：青州捕快\n性格：沉默寡言，重承诺\n外貌：身形清瘦，左眉有旧疤\n能力：听风辨位\n弱点：不会游泳\n";

fn list_with_kind(
    db: &Db,
    project_id: &str,
    kind: Option<&str>,
) -> NovelSourceFileList {
    files::list_files_kind_impl(db, project_id, None, None, kind, None, None, None).unwrap()
}

#[test]
fn scan_stores_candidates_and_manual_kind_survives_reclassification() {
    let db = memdb();
    let project = novel_project(&db);
    let dir = TempDir::new();
    // 文件名故意与资料类型无关：候选只看内容。
    dir.write("A笔记.md", MIXED.as_bytes());
    let root = add_root(&db, &project, dir.path());
    run_scan(&db, &project, &root, "full");

    let listed = list_with_kind(&db, &project, None);
    let file = &listed.items[0];
    assert_eq!(file.candidate_kind, "chapter", "{}", file.candidate_reason);
    assert!(!file.candidate_reason.is_empty());
    assert_eq!(file.material_kind, "chapter");
    assert_eq!(file.material_source, "auto");
    assert_eq!(file.manual_kind, None);

    let manual = material_kind::set_file_kind_impl(&db, &project, &file.id, Some("setting")).unwrap();
    assert_eq!(manual.manual_kind.as_deref(), Some("setting"));
    assert_eq!(manual.material_kind, "setting");
    assert_eq!(manual.material_source, "manual");
    assert_eq!(manual.candidate_kind, "chapter");

    // 手动类型生效时按生效类型筛选；恢复自动后回到内容候选。
    let setting = list_with_kind(&db, &project, Some("setting"));
    assert_eq!(setting.total, 1);
    assert_eq!(list_with_kind(&db, &project, Some("chapter")).total, 0);
    assert!(material_kind::set_file_kind_impl(&db, &project, &file.id, Some("unknown")).is_err());
    let restored = material_kind::set_file_kind_impl(&db, &project, &file.id, None).unwrap();
    assert_eq!(restored.material_kind, "chapter");
    assert_eq!(restored.material_source, "auto");

    // 旧行没有候选（NULL）时，增量扫描即使文件未变化也会重读补齐；手动改判保留。
    material_kind::set_file_kind_impl(&db, &project, &file.id, Some("outline")).unwrap();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_source_files SET candidate_kind = NULL, candidate_reason = '' WHERE id = ?1",
            params![file.id],
        )?;
        Ok(())
    })
    .unwrap();
    let scan = run_scan(&db, &project, &root, "incremental");
    assert_eq!(scan.status, "succeeded");
    let after = &list_with_kind(&db, &project, None).items[0];
    assert_eq!(after.candidate_kind, "chapter", "{}", after.candidate_reason);
    assert_eq!(after.manual_kind.as_deref(), Some("outline"));
    assert_eq!(after.material_kind, "outline");
    assert_eq!(after.material_source, "manual");
}

#[test]
fn list_kind_filter_uses_effective_kind_and_unknown_is_visible() {
    let db = memdb();
    let project = novel_project(&db);
    let dir = TempDir::new();
    dir.write("甲.md", MIXED.as_bytes());
    dir.write("乙.md", SETTING_ONLY.as_bytes());
    dir.write("丙.txt", "随笔。".as_bytes());
    let root = add_root(&db, &project, dir.path());
    run_scan(&db, &project, &root, "full");

    let all = list_with_kind(&db, &project, None);
    assert_eq!(all.total, 3);
    let chapter = list_with_kind(&db, &project, Some("chapter"));
    assert_eq!(chapter.total, 1);
    assert_eq!(chapter.items[0].relative_path, "甲.md");
    let setting = list_with_kind(&db, &project, Some("setting"));
    assert_eq!(setting.total, 1);
    assert_eq!(setting.items[0].relative_path, "乙.md");
    let unknown = list_with_kind(&db, &project, Some("unknown"));
    assert_eq!(unknown.total, 1);
    assert_eq!(unknown.items[0].relative_path, "丙.txt");
    assert!(files::list_files_kind_impl(
        &db,
        &project,
        None,
        None,
        Some("bad-kind"),
        None,
        None,
        None
    )
    .is_err());
}

#[test]
fn preview_classifies_sections_and_keeps_manual_overrides_across_repreview() {
    let db = memdb();
    let project = novel_project(&db);
    let dir = TempDir::new();
    dir.write("正文.md", MIXED.as_bytes());
    let root = add_root(&db, &project, dir.path());
    run_scan(&db, &project, &root, "full");
    let file_id = first_file_id(&db, &project);

    let first = files::preview_file_impl(&db, &project, &file_id).unwrap();
    assert_eq!(first.file.candidate_kind, "chapter", "{}", first.file.candidate_reason);
    assert_eq!(first.sections.len(), 3);
    let kinds: Vec<&str> = first
        .sections
        .iter()
        .map(|section| section.material_kind.as_str())
        .collect();
    assert_eq!(kinds, vec!["chapter", "chapter", "setting"]);
    assert!(first.sections.iter().all(|section| !section.candidate_reason.is_empty()));
    let setting_key = first.sections[2].key.clone();

    let default_before =
        material_kind::default_chapter_sections_impl(&db, &project, &[file_id.clone()]).unwrap();
    assert_eq!(default_before[0].total, 3);
    assert_eq!(
        default_before[0].keys,
        first.sections[..2]
            .iter()
            .map(|section| section.key.clone())
            .collect::<Vec<_>>()
    );

    let changed = material_kind::set_section_kind_impl(
        &db,
        &project,
        &file_id,
        &setting_key,
        Some("chapter"),
    )
    .unwrap();
    assert_eq!(changed.material_kind, "chapter");
    assert_eq!(changed.material_source, "manual");
    let default_after =
        material_kind::default_chapter_sections_impl(&db, &project, &[file_id.clone()]).unwrap();
    assert_eq!(default_after[0].keys.len(), 3);

    // 重新预览会重建分节行，但仍按 section_key 保留手动改判，候选跟随内容更新。
    let second = files::preview_file_impl(&db, &project, &file_id).unwrap();
    let setting = second
        .sections
        .iter()
        .find(|section| section.key == setting_key)
        .unwrap();
    assert_eq!(setting.manual_kind.as_deref(), Some("chapter"));
    assert_eq!(setting.material_kind, "chapter");
    assert_eq!(setting.material_source, "manual");
    assert_eq!(setting.candidate_kind, "setting");

    let restored =
        material_kind::set_section_kind_impl(&db, &project, &file_id, &setting_key, None).unwrap();
    assert_eq!(restored.manual_kind, None);
    assert_eq!(restored.material_kind, "setting");
    assert_eq!(restored.material_source, "auto");
    assert!(material_kind::set_section_kind_impl(
        &db,
        &project,
        &file_id,
        "missing",
        Some("chapter")
    )
    .is_err());
    assert!(material_kind::set_section_kind_impl(
        &db,
        &project,
        &file_id,
        &setting_key,
        Some("unknown")
    )
    .is_err());

    // 手动把整份文件标为正文时，分节跟随文件级手动类型。
    material_kind::set_file_kind_impl(&db, &project, &file_id, Some("chapter")).unwrap();
    let third = files::preview_file_impl(&db, &project, &file_id).unwrap();
    assert!(third
        .sections
        .iter()
        .all(|section| section.material_kind == "chapter" && section.material_source == "manual"));
    let default_manual_file =
        material_kind::default_chapter_sections_impl(&db, &project, &[file_id.clone()]).unwrap();
    assert_eq!(default_manual_file[0].keys.len(), 3);
}

#[test]
fn archived_project_keeps_kind_reads_but_rejects_manual_edits() {
    let db = memdb();
    let project = novel_project(&db);
    let dir = TempDir::new();
    dir.write("正文.md", MIXED.as_bytes());
    let root = add_root(&db, &project, dir.path());
    run_scan(&db, &project, &root, "full");
    let file_id = first_file_id(&db, &project);
    let preview_dto = files::preview_file_impl(&db, &project, &file_id).unwrap();
    let setting_key = preview_dto.sections[2].key.clone();
    material_kind::set_section_kind_impl(&db, &project, &file_id, &setting_key, Some("outline"))
        .unwrap();

    workspace_project_set_status_impl(&db, &project, "archived".into()).unwrap();
    let read = files::preview_file_impl(&db, &project, &file_id).unwrap();
    assert_eq!(read.sections[2].manual_kind.as_deref(), Some("outline"));
    assert_eq!(read.sections[2].material_kind, "outline");
    let error =
        material_kind::set_file_kind_impl(&db, &project, &file_id, Some("chapter")).unwrap_err();
    assert!(error.to_string().contains("归档"));
    let error = material_kind::set_section_kind_impl(
        &db,
        &project,
        &file_id,
        &setting_key,
        Some("chapter"),
    )
    .unwrap_err();
    assert!(error.to_string().contains("归档"));
}

fn preview_cache_state(db: &Db, project: &str, file: &str) -> serde_json::Value {
    db.with_read(|conn| {
        let metadata: (Option<String>, String, String, i64, Option<String>, Option<String>, String) = conn.query_row(
            "SELECT candidate_kind,candidate_reason,parse_status,section_count,content_hash,manual_kind,updated_at
             FROM novel_source_files WHERE project_id=?1 AND id=?2",
            params![project,file], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?)),
        )?;
        let mut stmt = conn.prepare("SELECT id,section_key,content_hash,manual_kind,updated_at
            FROM novel_source_file_sections WHERE project_id=?1 AND file_id=?2 ORDER BY section_index,id")?;
        let rows = stmt.query_map(params![project,file], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,
            r.get::<_,String>(2)?,r.get::<_,Option<String>>(3)?,r.get::<_,String>(4)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(serde_json::json!([metadata,rows]))
    }).unwrap()
}

#[test]
fn stale_preview_cannot_replace_sections_of_a_new_scan_or_write_after_archive() {
    let db = memdb();
    let project = novel_project(&db);
    let dir = TempDir::new();
    dir.write("source.md", MIXED.as_bytes());
    let root = add_root(&db, &project, dir.path());
    run_scan(&db, &project, &root, "full");
    let file = first_file_id(&db, &project);
    let old = db.with_read(|conn| files::read_file_record(conn, &project, &file)).unwrap();
    let parsed = splitter::parse_source(MIXED).unwrap();
    let candidate = classify::classify_text(MIXED);
    let sections = parsed.sections.iter().map(|s| classify::classify_section(&s.title,&s.content)).collect::<Vec<_>>();
    dir.write("source.md", SETTING_ONLY.as_bytes());
    run_scan(&db, &project, &root, "full");
    let current = db.with_read(|conn| files::read_file_record(conn, &project, &file)).unwrap();
    assert_ne!(old.file.content_hash,current.file.content_hash);
    let before = preview_cache_state(&db,&project,&file);
    let result = db.with_transaction(|conn| files::finalize_preview_in_conn(conn,&project,&old,&candidate,&parsed.sections,&sections,true));
    assert!(result.unwrap_err().to_string().contains("source_file_stale"));
    assert_eq!(preview_cache_state(&db,&project,&file),before);
    let current_parsed = splitter::parse_source(SETTING_ONLY).unwrap();
    let current_candidate = classify::classify_text(SETTING_ONLY);
    let current_sections = current_parsed.sections.iter().map(|s| classify::classify_section(&s.title,&s.content)).collect::<Vec<_>>();
    workspace_project_set_status_impl(&db, &project, "archived".into()).unwrap();
    let before = preview_cache_state(&db,&project,&file);
    let (projected, _) = db.with_transaction(|conn| files::finalize_preview_in_conn(conn,&project,&current,&current_candidate,&current_parsed.sections,&current_sections,true)).unwrap();
    assert_eq!(projected.candidate_kind,current_candidate.kind);
    assert_eq!(preview_cache_state(&db,&project,&file),before,"归档仅投影，不写分类或分节缓存");
}

#[test]
fn preview_cache_is_atomic_and_uses_latest_manual_override_not_old_parse_snapshot() {
    let db = memdb();
    let project = novel_project(&db);
    let dir = TempDir::new();
    dir.write("source.md", MIXED.as_bytes());
    let root = add_root(&db, &project, dir.path());
    run_scan(&db, &project, &root, "full");
    let file = first_file_id(&db, &project);
    let first = files::preview_file_impl(&db,&project,&file).unwrap();
    let original = db.with_read(|conn| files::read_file_record(conn,&project,&file)).unwrap();
    let key = first.sections[2].key.clone();
    material_kind::set_section_kind_impl(&db,&project,&file,&key,Some("outline")).unwrap();
    material_kind::set_file_kind_impl(&db,&project,&file,Some("chapter")).unwrap();
    // 逼真旧候选状态：更新文件候选后，分节缓存写入失败必须一起回滚。
    db.with_transaction(|conn| {
        conn.execute("UPDATE novel_source_files SET candidate_kind=NULL,candidate_reason='旧候选' WHERE id=?1",[&file])?;
        conn.execute_batch("CREATE TRIGGER synthetic_preview_cache_failure BEFORE INSERT ON novel_source_file_sections
            BEGIN SELECT RAISE(ABORT,'synthetic_preview_cache_failure'); END;")?;
        Ok(())
    }).unwrap();
    let parsed = splitter::parse_source(MIXED).unwrap();
    let file_candidate = classify::classify_text(MIXED);
    let candidates = parsed.sections.iter().map(|s| classify::classify_section(&s.title,&s.content)).collect::<Vec<_>>();
    let before = preview_cache_state(&db,&project,&file);
    let error = db.with_transaction(|conn| files::finalize_preview_in_conn(conn,&project,&original,&file_candidate,&parsed.sections,&candidates,true)).unwrap_err();
    assert!(error.to_string().contains("synthetic_preview_cache_failure"));
    assert_eq!(preview_cache_state(&db,&project,&file),before);
    db.with_transaction(|conn| {conn.execute_batch("DROP TRIGGER synthetic_preview_cache_failure;")?;Ok(())}).unwrap();
    let (row,manual)=db.with_transaction(|conn| files::finalize_preview_in_conn(conn,&project,&original,&file_candidate,&parsed.sections,&candidates,true)).unwrap();
    assert_eq!(row.manual_kind.as_deref(),Some("chapter"));
    assert_eq!(manual.get(&key).map(String::as_str),Some("outline"));
    assert_eq!(row.candidate_kind,file_candidate.kind);
    assert_ne!(preview_cache_state(&db,&project,&file),before);
}


#[test]
fn source_lists_have_stable_ties_and_one_snapshot_during_concurrent_scan_commit() {
    let dir = TempDir::new();
    let path = dir.path().join("isolated.db");
    let db = Arc::new(Db::open(&path).unwrap());
    let project = novel_project(&db);
    dir.write("first/book.md", MIXED.as_bytes());
    dir.write("second/book.md", SETTING_ONLY.as_bytes());
    let root1 = add_root(&db,&project,&dir.path().join("first"));
    let root2 = add_root(&db,&project,&dir.path().join("second"));
    run_scan(&db,&project,&root1,"full");
    run_scan(&db,&project,&root2,"full");
    let first = files::list_files_impl(&db,&project,None,None,None,Some(1),Some(0)).unwrap();
    let second = files::list_files_impl(&db,&project,None,None,None,Some(1),Some(1)).unwrap();
    assert_eq!(first.total,2); assert_eq!(second.total,2);
    let mut roots=vec![root1,root2]; roots.sort();
    assert_eq!(first.items[0].root_id,roots[0]);
    assert_eq!(second.items[0].root_id,roots[1]);
    assert!(first.truncated); assert!(!second.truncated);
    let file=first.items[0].id.clone();
    let writer=rusqlite::Connection::open(&path).unwrap();
    let journal:String=writer.query_row("PRAGMA journal_mode",[],|r|r.get(0)).unwrap();
    assert_eq!(journal.to_lowercase(),"wal");
    // 生产 list 及预览共用的读快照，在第一条 SELECT 后允许另一连接提交而不混合结果。
    gate::read_source_snapshot(&db, |conn| {
        let before:i64=conn.query_row("SELECT COUNT(*) FROM novel_source_files WHERE project_id=?1 AND parse_status<>'missing'",[&project],|r|r.get(0))?;
        assert_eq!(before,2);
        writer.execute("UPDATE novel_source_files SET parse_status='missing' WHERE id=?1 AND project_id=?2",params![file,project])?;
        let mut stmt=conn.prepare("SELECT id FROM novel_source_files WHERE project_id=?1 AND parse_status<>'missing'")?;
        let ids=stmt.query_map([&project],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(ids.len(),before as usize); assert!(ids.contains(&file));
        Ok(())
    }).unwrap();
    let missing=files::list_files_impl(&db,&project,None,Some("missing"),None,None,None).unwrap();
    assert_eq!(missing.total,1); assert_eq!(missing.items[0].id,file);
    //同秒冲突的排序使用 ID 兜底，而不是依赖数据库插入顺序。
    db.with_transaction(|conn| {
        for id in ["synthetic-b","synthetic-a"] {
            conn.execute("INSERT INTO novel_import_conflicts(id,project_id,kind,status,detected_at)
              VALUES(?1,?2,'source_missing','open','2026-12-28T12:00:00Z')",params![id,project])?;
        }
        Ok(())
    }).unwrap();
    let conflicts=conflict::list_conflicts_impl(&db,&project,Some("open"),Some(1)).unwrap();
    assert_eq!(conflicts.total,2); assert_eq!(conflicts.items[0].id,"synthetic-b");
}
