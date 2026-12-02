use super::*;
use crate::agent_access::store::NoGuard;
use crate::agent_access::Source;
use std::sync::atomic::{AtomicUsize, Ordering};

static NEXT_PROJECT: AtomicUsize = AtomicUsize::new(0);

fn local() -> Principal {
    Principal::local(Source::Cli)
}

fn seed_project(db: &Db, kind: &str, status: &str) -> String {
    let id = format!(
        "p-{}-{}-{}",
        kind,
        status,
        NEXT_PROJECT.fetch_add(1, Ordering::Relaxed)
    );
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects
               (id,name,kind,status,root_path,dev_project_id,note,created_at,updated_at)
             VALUES (?1,'测试项目',?2,?3,'',NULL,'','2026-01-01','2026-01-01')",
            rusqlite::params![id, kind, status],
        )?;
        Ok(())
    })
    .unwrap();
    id
}

fn seed_chapter(db: &Db, project_id: &str, id: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_volumes
               (id, project_id, title, sort_order, created_at, updated_at)
             VALUES ('v1', ?1, '第一卷', 0, '2026-01-01', '2026-01-01')",
            rusqlite::params![project_id],
        )
        .ok();
        conn.execute(
            "INSERT INTO novel_chapters
               (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
             VALUES (?2, ?1, 'v1', '第01章', '初始正文', 4, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![project_id, id],
        )?;
        Ok(())
    })
    .unwrap();
}

fn update(
    db: &Db,
    p: &Principal,
    project: &str,
    content: &str,
    expected: i64,
) -> AppResult<(AgentChapterSummary, i64)> {
    update_chapter_content_with_guard(
        db,
        p,
        project,
        "ch1",
        content.to_string(),
        expected,
        &NoGuard,
    )
}

#[test]
fn chapter_list_and_content_read_workflow() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let project = seed_project(&db, "novel", "active");
    seed_chapter(&db, &project, "ch1");

    let (list, page) = list_chapters(&db, &p, &project, None, None).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].chapter.title, "第01章");
    assert_eq!(list[0].revision, 0);
    assert_eq!(page.total, 1);
    assert!(!page.has_more);

    let meta = get_chapter(&db, &p, &project, "ch1").unwrap();
    assert_eq!(meta.chapter.title, "第01章");

    let content = read_chapter_content(&db, &p, &project, "ch1").unwrap();
    assert_eq!(content.content, "初始正文");
    assert_eq!(content.revision, 0);
    assert_eq!(content.updated_at, "2026-01-01T00:00:00Z");
}

#[test]
fn cli_detail_reads_are_project_scoped() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let a = seed_project(&db, "novel", "active");
    let b = seed_project(&db, "novel", "active");
    db.with_conn(|conn| {
        conn.execute("INSERT INTO novel_characters (id,project_id,name,created_at,updated_at) VALUES ('person',?1,'角色','2026-01-01','2026-01-01')", [&a])?;
        conn.execute("INSERT INTO novel_worldview_entries (id,project_id,kind,name,created_at,updated_at) VALUES ('place',?1,'location','地点','2026-01-01','2026-01-01')", [&a])?;
        Ok(())
    }).unwrap();
    for (sub, flag, id) in [
        ("character", "--character-id", "person"),
        ("worldview", "--worldview-id", "place"),
    ] {
        let run = |project: &str, resource: &str| {
            let mut args = vec![
                "get".into(),
                "--project-id".into(),
                project.into(),
                flag.into(),
                resource.into(),
            ];
            crate::agent_access::domain_cli::execute(
                &db,
                &p,
                "novel",
                sub,
                &mut args,
                "detail-read",
                None,
                None,
                &NoGuard,
            )
        };
        assert_eq!(run(&a, id).unwrap().0["id"], id);
        let foreign = run(&b, id).unwrap_err().to_string();
        let missing = run(&b, "missing").unwrap_err().to_string();
        assert_eq!(foreign, missing, "跨项目资源不能通过错误差异被探测");
    }
}

#[test]
fn update_content_advances_revision_and_rejects_stale() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let project = seed_project(&db, "novel", "active");
    seed_chapter(&db, &project, "ch1");

    let (summary, revision) = update(&db, &p, &project, "新正文内容", 0).unwrap();
    assert_eq!(summary.chapter.word_count, 5);
    assert_eq!(revision, 1);

    // 旧版本再提交必须冲突
    let err = update(&db, &p, &project, "再次修改", 0).unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)));

    // 用最新版本可以继续写
    let (_, next) = update(&db, &p, &project, "第三次", 1).unwrap();
    assert_eq!(next, 2);

    // 冲突后重新读取，版本必须是当前值且能继续写
    let meta = get_chapter(&db, &p, &project, "ch1").unwrap();
    assert_eq!(meta.revision, 2);
    let (_, next2) = update(&db, &p, &project, "第四次", meta.revision).unwrap();
    assert_eq!(next2, 3);
}

#[test]
fn cross_project_chapter_is_rejected_without_leaking() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let a = seed_project(&db, "novel", "active");
    let b = seed_project(&db, "novel", "active");
    seed_chapter(&db, &a, "ch-a");

    let err = read_chapter_content(&db, &p, &b, "ch-a").unwrap_err();
    assert!(matches!(err, AppError::Forbidden(_)));
    assert!(!err.to_string().contains("存在"));
}

#[test]
fn wrong_kind_and_archived_write_are_rejected() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let general = seed_project(&db, "general", "active");
    assert!(list_chapters(&db, &p, &general, None, None).is_err());

    let archived = seed_project(&db, "novel", "archived");
    seed_chapter(&db, &archived, "ch-arch");
    // 归档可读
    assert!(list_chapters(&db, &p, &archived, None, None).is_ok());
    // 归档不可写
    let err =
        update_chapter_content_with_guard(&db, &p, &archived, "ch-arch", "x".into(), 0, &NoGuard)
            .unwrap_err();
    assert!(matches!(err, AppError::Forbidden(_)));
}

#[test]
fn pagination_reports_total_and_next_offset() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let project = seed_project(&db, "novel", "active");
    db.with_conn(|conn| {
        for i in 0..60 {
            conn.execute(
                "INSERT INTO novel_chapters
                   (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, NULL, ?3, '', 0, ?4, '2026-01-01', '2026-01-01')",
                rusqlite::params![format!("ch-{i:02}"), project, format!("第{i:02}章"), i],
            )?;
        }
        Ok(())
    })
    .unwrap();
    let (first, page) = list_chapters(&db, &p, &project, Some(50), Some(0)).unwrap();
    assert_eq!(first.len(), 50);
    assert_eq!(page.total, 60);
    assert!(page.has_more);
    assert_eq!(page.next_offset, Some(50));
    let (second, page2) = list_chapters(&db, &p, &project, Some(50), Some(50)).unwrap();
    assert_eq!(second.len(), 10);
    assert!(!page2.has_more);
    assert_eq!(page2.next_offset, None);

    // 超过 200 被收敛到上限
    let (capped, cap_page) = list_chapters(&db, &p, &project, Some(500), Some(0)).unwrap();
    assert_eq!(capped.len(), 60);
    assert_eq!(cap_page.limit, 200);
}

#[test]
fn content_read_returns_only_target_chapter_and_revision() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let project = seed_project(&db, "novel", "active");
    seed_chapter(&db, &project, "ch1");
    seed_chapter(&db, &project, "ch2");
    update_chapter_content_with_guard(&db, &p, &project, "ch2", "第二章正文".into(), 0, &NoGuard)
        .unwrap();
    let a = read_chapter_content(&db, &p, &project, "ch1").unwrap();
    let b = read_chapter_content(&db, &p, &project, "ch2").unwrap();
    assert_eq!(a.content, "初始正文");
    assert_eq!(a.revision, 0);
    assert_eq!(b.content, "第二章正文");
    assert_eq!(b.revision, 1);
}

#[test]
fn ui_edit_is_visible_to_agent_revision() {
    let db = Db::open_in_memory().unwrap();
    let p = local();
    let project = seed_project(&db, "novel", "active");
    seed_chapter(&db, &project, "ch1");
    // 先由 Agent 写一次建立版本基线；UI 直接改业务行（无版本计数器）后，
    // effective revision 才能对比 counter_at 与业务 updated_at。
    update_chapter_content_with_guard(&db, &p, &project, "ch1", "Agent 基线".into(), 0, &NoGuard)
        .unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET content='UI 修改', updated_at='2026-02-01T00:00:00Z'
             WHERE id='ch1'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let meta = get_chapter(&db, &p, &project, "ch1").unwrap();
    assert_eq!(meta.revision, 2, "UI 外部修改必须体现为有效版本 +1");
    assert_eq!(meta.chapter.updated_at, "2026-02-01T00:00:00Z");
}
