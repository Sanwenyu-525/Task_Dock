//! 来源冲突生命周期：真实扫描、导入和合成数据库，不依赖用户文件。
use super::*;
use crate::commands::project_workspace::novel_chapter_get_impl;

struct Fixture {
    db: Arc<Db>,
    project: String,
    dir: TempDir,
    root: String,
    file: String,
    chapter: String,
}

impl Fixture {
    fn new() -> Self {
        let db = memdb();
        let project = novel_project(&db);
        let dir = TempDir::new();
        dir.write("chapter.txt", "第一章 夜\n\n原稿。\n".as_bytes());
        let root = add_root(&db, &project, dir.path());
        run_scan(&db, &project, &root, "full");
        let file = first_file_id(&db, &project);
        let plan = preview(&db, &project, vec![(&file, None)]);
        let applied = import::apply_import_impl(&db, &project, &plan.plan_id).unwrap();
        assert_eq!(applied.created, 1);
        let chapter = applied.chapters[0].chapter_id.clone();
        Self { db, project, dir, root, file, chapter }
    }

    fn edit_local(&self, content: &str) {
        novel_chapter_save_content_impl(&self.db, &self.chapter, content.into()).unwrap();
    }

    fn edit_source(&self, content: &str) {
        self.dir.write("chapter.txt", content.as_bytes());
        run_scan(&self.db, &self.project, &self.root, "full");
    }

    fn body(&self) -> String {
        novel_chapter_get_impl(&self.db, &self.chapter).unwrap().content
    }

    fn plan(&self) -> NovelImportPlan {
        preview(&self.db, &self.project, vec![(&self.file, None)])
    }

    fn open(&self) -> Vec<NovelImportConflict> {
        conflict::list_conflicts_impl(&self.db, &self.project, Some("open"), None).unwrap().items
    }

    fn both_changed(&self) -> String {
        self.edit_local("作者修改后的正文。");
        self.edit_source("第一章 夜\n\n修改后的来源正文，长度也变化。\n");
        let plan = self.plan();
        assert_eq!(plan.summary.conflict, 1);
        let result = import::apply_import_impl(&self.db, &self.project, &plan.plan_id).unwrap();
        assert_eq!(result.conflicts, 1);
        let rows = self.open();
        assert_eq!(rows.len(), 1);
        rows[0].id.clone()
    }

    fn baseline(&self) -> (String, String, Option<String>, String) {
        self.db.with_read(|conn| {
            Ok(conn.query_row(
                "SELECT last_imported_source_hash,last_synced_chapter_hash,source_file_id,updated_at
                 FROM novel_chapter_source_provenance WHERE project_id=?1 AND chapter_id=?2",
                params![self.project,self.chapter],
                |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)),
            )?)
        }).unwrap()
    }

    fn resolve(&self, id: &str, resolution: &str) -> crate::error::AppResult<NovelImportConflictResolveResult> {
        conflict::resolve_conflict_impl(&self.db, &self.project, id, resolution)
    }
}

#[test]
fn repeated_preview_reuses_exact_open_conflict_and_legacy_duplicates_are_closed_without_deletion() {
    let f = Fixture::new();
    let id = f.both_changed();
    let body = f.body();
    let retry = f.plan();
    assert_eq!(retry.summary.conflict, 1);
    let result = import::apply_import_impl(&f.db, &f.project, &retry.plan_id).unwrap();
    assert_eq!(result.conflicts, 1);
    assert_eq!(f.open().iter().map(|row| row.id.as_str()).collect::<Vec<_>>(), vec![id.as_str()]);
    // 模拟历史版本已保存的同一快照重复项；不能删历史证据。
    let duplicate = uuid::Uuid::new_v4().to_string();
    f.db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_import_conflicts
             (id,project_id,provenance_id,chapter_id,source_file_id,source_hash,local_hash,
              base_source_hash,base_local_hash,kind,status,resolution,detail,operation_id,detected_at,resolved_at)
             SELECT ?2,project_id,provenance_id,chapter_id,source_file_id,source_hash,local_hash,
                    base_source_hash,base_local_hash,kind,status,resolution,detail,'older-retry',detected_at,resolved_at
             FROM novel_import_conflicts WHERE id=?1", params![id,duplicate])?;
        Ok(())
    }).unwrap();
    assert_eq!(f.open().len(), 2);
    assert_eq!(f.resolve(&id, "keep_local").unwrap().action, "keep_local");
    assert!(f.open().is_empty());
    let rows = conflict::list_conflicts_impl(&f.db, &f.project, Some("resolved"), None).unwrap();
    assert_eq!(rows.total, 2);
    assert!(rows.items.iter().all(|row| row.resolution.as_deref()==Some("keep_local")));
    assert!(rows.items.iter().any(|row| row.id==duplicate));
    assert_eq!(f.body(), body);
    assert_eq!(f.plan().summary.skip, 1);
}

#[test]
fn stale_decision_cannot_mark_new_local_edit_or_source_as_sync_baseline() {
    let f = Fixture::new();
    let old = f.both_changed();
    let before = f.baseline();
    assert!(f.resolve(&old, "dismiss_stale").unwrap_err().to_string().contains("仍然有效"));
    assert_eq!(f.open().len(), 1);
    f.edit_local("作者在冲突产生后再次修改，必须保留。");
    let current = f.body();
    for resolution in ["keep_local", "use_source", "unlink"] {
        assert!(f.resolve(&old, resolution).unwrap_err().to_string().contains("import_conflict_stale"));
        assert_eq!(f.baseline(), before);
        assert_eq!(f.body(), current);
    }
    f.edit_source("第一章 夜\n\n来源也再次修改，不得自动覆盖作者最新正文。\n");
    let current_plan = f.plan();
    assert_eq!(current_plan.summary.update, 0);
    assert_eq!(current_plan.summary.conflict, 1);
    import::apply_import_impl(&f.db, &f.project, &current_plan.plan_id).unwrap();
    let newer = f.open().into_iter().find(|row| row.id!=old).unwrap();
    let dismissed = f.resolve(&old, "dismiss_stale").unwrap();
    assert_eq!(dismissed.action, "dismiss_stale");
    assert_eq!(dismissed.conflict.status, "dismissed");
    assert!(dismissed.conflict.resolution.is_none());
    let closed = conflict::list_conflicts_impl(&f.db, &f.project, Some("closed"), None).unwrap();
    assert_eq!(closed.total, 1);
    assert_eq!(closed.items[0].id, old);
    assert_eq!(f.open().iter().map(|row| row.id.as_str()).collect::<Vec<_>>(), vec![newer.id.as_str()]);
    assert!(f.resolve(&newer.id, "dismiss_stale").is_err(), "最新冲突仍然有效");
    assert_eq!(f.baseline(), before);
    assert_eq!(f.body(), current);
    // 来源在产生新冲突后变动但未扫描，同样不能确认 old source hash。
    f.dir.write("chapter.txt", "第一章 夜\n\n冲突后未扫描的另一份来源。\n".as_bytes());
    assert!(f.resolve(&newer.id, "keep_local").unwrap_err().to_string().contains("import_conflict_stale"));
    assert_eq!(f.baseline(), before);
    assert_eq!(f.body(), current);
    assert_eq!(f.open().len(), 1);
    assert_eq!(f.resolve(&newer.id, "dismiss_stale").unwrap().conflict.status, "dismissed");
    assert!(f.open().is_empty());
    assert_eq!(f.baseline(), before);
    assert_eq!(f.body(), current);
}

#[test]
fn missing_source_keep_local_is_history_only_and_unlink_updates_imported_count() {
    let f = Fixture::new();
    f.edit_local("来源缺失前，作者的独立修改。");
    let body = f.body();
    let before = f.baseline();
    fs::remove_file(f.dir.path().join("chapter.txt")).unwrap();
    run_scan(&f.db, &f.project, &f.root, "full");
    let missing = f.open().into_iter().find(|row| row.kind=="source_missing").unwrap();
    assert!(f.resolve(&missing.id, "use_source").is_err());
    assert_eq!(f.resolve(&missing.id, "keep_local").unwrap().action, "keep_local");
    assert_eq!(f.baseline(), before, "缺失提醒不可把作者独立修改标为已同步");
    f.edit_source("第一章 夜\n\n恢复后已修改的来源。\n");
    let plan = f.plan();
    assert_eq!(plan.summary.conflict, 1);
    assert_eq!(plan.summary.update, 0);
    import::apply_import_impl(&f.db, &f.project, &plan.plan_id).unwrap();
    let pending = f.open().into_iter().find(|row| row.kind=="source_changed_local_changed").unwrap();
    assert_eq!(f.resolve(&pending.id, "unlink").unwrap().action, "unlink");
    let (refs, imported): (i64, i64) = f.db.with_read(|conn| Ok(conn.query_row(
        "SELECT (SELECT COUNT(*) FROM novel_chapter_source_provenance WHERE project_id=?1),
                imported_chapter_count FROM novel_source_files WHERE id=?2 AND project_id=?1",
        params![f.project,f.file], |row| Ok((row.get(0)?,row.get(1)?)),
    )?)).unwrap();
    assert_eq!((refs,imported), (0,0));
    assert_eq!(f.body(), body);
    let history = conflict::list_conflicts_impl(&f.db, &f.project, Some("resolved"), None).unwrap();
    assert!(history.items.iter().any(|row| row.id==missing.id));
    assert!(history.items.iter().any(|row| row.id==pending.id));
}

#[test]
fn stale_conflict_cannot_unlink_a_moved_authoritative_source_or_cross_project_or_archive() {
    let f = Fixture::new();
    let old = f.both_changed();
    let old_body = f.body();
    let original = f.baseline();
    fs::rename(f.dir.path().join("chapter.txt"), f.dir.path().join("moved.txt")).unwrap();
    run_scan(&f.db, &f.project, &f.root, "full");
    let moved = f.baseline();
    assert_ne!(moved.2, original.2, "actual scan must rebind the source identity");
    for resolution in ["keep_local", "use_source", "unlink"] {
        assert!(f.resolve(&old, resolution).unwrap_err().to_string().contains("import_conflict_stale"));
        assert_eq!(f.baseline(), moved);
        assert_eq!(f.body(), old_body);
    }
    let other = novel_project(&f.db);
    assert!(conflict::resolve_conflict_impl(&f.db, &other, &old, "unlink").is_err());
    assert!(conflict::resolve_conflict_impl(&f.db, &other, &old, "dismiss_stale").is_err());
    workspace_project_set_status_impl(&f.db, &f.project, "archived".into()).unwrap();
    assert!(!f.open().is_empty());
    assert!(f.resolve(&old, "keep_local").unwrap_err().to_string().contains("归档"));
    assert!(f.resolve(&old, "dismiss_stale").unwrap_err().to_string().contains("归档"));
    workspace_project_set_status_impl(&f.db, &f.project, "active".into()).unwrap();
    assert_eq!(f.resolve(&old, "dismiss_stale").unwrap().conflict.status, "dismissed");
    assert_eq!(f.baseline(), moved);
    assert_eq!(f.body(), old_body);
}

#[test]
fn later_imported_section_gets_its_own_missing_reminder_even_with_older_open_reminder() {
    let db = memdb();
    let project = novel_project(&db);
    let dir = TempDir::new();
    let source = "# 第一章 雪夜\n\n第一章有独立正文。\n\n# 第二章 来客\n\n第二章有另一段独立正文。\n";
    dir.write("book.md", source.as_bytes());
    let root = add_root(&db, &project, dir.path());
    run_scan(&db, &project, &root, "full");
    let file = first_file_id(&db, &project);
    let sections = files::preview_file_impl(&db, &project, &file).unwrap().sections;
    assert_eq!(sections.len(), 2);
    let first = preview(&db, &project, vec![(&file, Some(vec![sections[0].key.as_str()]))]);
    assert_eq!(first.summary.create, 1);
    let first = import::apply_import_impl(&db, &project, &first.plan_id).unwrap().chapters[0].chapter_id.clone();
    fs::remove_file(dir.path().join("book.md")).unwrap();
    run_scan(&db, &project, &root, "full");
    let open = || conflict::list_conflicts_impl(&db, &project, Some("open"), None).unwrap();
    let previous = open();
    assert_eq!(previous.total, 1);
    assert_eq!(previous.items[0].chapter_id.as_deref(), Some(first.as_str()));
    let original_conflict = previous.items[0].id.clone();

    dir.write("book.md", source.as_bytes());
    run_scan(&db, &project, &root, "full");
    let second = preview(&db, &project, vec![(&file, Some(vec![sections[1].key.as_str()]))]);
    assert_eq!(second.summary.create, 1);
    let second = import::apply_import_impl(&db, &project, &second.plan_id).unwrap().chapters[0].chapter_id.clone();
    assert_ne!(first, second);
    fs::remove_file(dir.path().join("book.md")).unwrap();
    run_scan(&db, &project, &root, "full");
    let pending = open();
    assert_eq!(pending.total, 2);
    assert!(pending.items.iter().any(|row| row.id==original_conflict && row.chapter_id.as_deref()==Some(first.as_str())));
    assert!(pending.items.iter().any(|row| row.chapter_id.as_deref()==Some(second.as_str()) && row.kind=="source_missing"));
    run_scan(&db, &project, &root, "full");
    assert_eq!(open().total, 2);
    assert_eq!(novel_chapter_list_impl(&db, &project).unwrap().len(), 2);
}
