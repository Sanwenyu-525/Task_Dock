use super::*;
use crate::commands::project_workspace as manuscript;

fn project(db: &Db, kind: &str) -> String {
    manuscript::workspace_project_save_impl(
        db,
        None,
        "大纲进度测试".into(),
        kind.into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id
}

fn volume(conn: &Connection, project: &str, id: &str, sort: i64, created: &str) {
    conn.execute(
        "INSERT INTO novel_volumes(id,project_id,title,sort_order,created_at,updated_at)
         VALUES(?1,?2,?1,?3,?4,?4)",
        params![id, project, sort, created],
    )
    .unwrap();
}

fn chapter(
    conn: &Connection,
    project: &str,
    id: &str,
    volume: Option<&str>,
    sort: i64,
    created: &str,
    content: &str,
) {
    conn.execute(
        "INSERT INTO novel_chapters(id,project_id,volume_id,title,content,word_count,sort_order,created_at,updated_at)
         VALUES(?1,?2,?3,?1,?4,?5,?6,?7,?7)",
        params![id, project, volume, content, manuscript::count_chapter_words(content), sort, created],
    )
    .unwrap();
}

fn node(
    conn: &Connection,
    project: &str,
    id: &str,
    parent: Option<&str>,
    kind: &str,
    status: &str,
    chapter: Option<&str>,
) {
    conn.execute(
        "INSERT INTO novel_outline_nodes(id,project_id,parent_id,node_kind,title,summary,status,target_chapter_id,sort_order,created_at,updated_at)
         VALUES(?1,?2,?3,?4,?1,'大纲摘要保留原样',?5,?6,0,'2026-12-01','2026-12-01')",
        params![id, project, parent, kind, status, chapter],
    )
    .unwrap();
}

#[test]
fn outline_progress_read_validates_project_and_allows_archived_read_only() {
    let db = Db::open_in_memory().unwrap();
    let own = project(&db, "novel");
    let other = project(&db, "general");
    assert!(matches!(
        outline_progress_read_impl(&db, "  "),
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        outline_progress_read_impl(&db, "missing"),
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        outline_progress_read_impl(&db, &other),
        Err(AppError::Validation(_))
    ));
    manuscript::workspace_project_set_status_impl(&db, &own, "archived".into()).unwrap();
    db.with_read(|conn| {
        conn.pragma_update(None, "query_only", "ON")?;
        Ok(())
    })
    .unwrap();
    let snapshot = outline_progress_read_impl(&db, &format!("  {own}  ")).unwrap();
    assert_eq!(snapshot.project_id, own);
    assert!(snapshot.volumes.is_empty());
    assert!(snapshot.chapters.is_empty());
    assert!(snapshot.nodes.is_empty());
}

#[test]
fn outline_progress_uses_stable_volume_then_chapter_order_and_unfiled_last() {
    let db = Db::open_in_memory().unwrap();
    let own = project(&db, "novel");
    db.with_transaction(|conn| {
        volume(conn, &own, "empty-volume", -1, "2026-12-01");
        volume(conn, &own, "first-volume", 0, "2026-12-01");
        // 卷顺序同时覆盖 created_at 与 id 的稳定回退。
        volume(conn, &own, "b-volume", 5, "2026-12-01");
        volume(conn, &own, "a-volume", 5, "2026-12-01");
        volume(conn, &own, "last-volume", 5, "2026-12-02");
        chapter(
            conn,
            &own,
            "first-chapter",
            Some("first-volume"),
            500,
            "2026-12-01",
            "正文",
        );
        chapter(conn, &own, "c-b", Some("a-volume"), 0, "2026-12-02", "正文");
        chapter(conn, &own, "c-a", Some("a-volume"), 0, "2026-12-02", "正文");
        chapter(
            conn,
            &own,
            "c-early",
            Some("a-volume"),
            0,
            "2026-12-01",
            "正文",
        );
        chapter(
            conn,
            &own,
            "c-low-sort",
            Some("a-volume"),
            -1,
            "2026-12-03",
            "正文",
        );
        chapter(
            conn,
            &own,
            "last-chapter",
            Some("last-volume"),
            -500,
            "2026-12-01",
            "正文",
        );
        chapter(conn, &own, "unfiled", None, -1000, "2026-12-01", "正文");
        Ok(())
    })
    .unwrap();
    let snapshot = outline_progress_read_impl(&db, &own).unwrap();
    assert_eq!(
        snapshot
            .volumes
            .iter()
            .map(|v| v.id.as_str())
            .collect::<Vec<_>>(),
        [
            "empty-volume",
            "first-volume",
            "a-volume",
            "b-volume",
            "last-volume"
        ]
    );
    assert_eq!(
        snapshot
            .chapters
            .iter()
            .map(|c| c.id.as_str())
            .collect::<Vec<_>>(),
        [
            "first-chapter",
            "c-low-sort",
            "c-early",
            "c-a",
            "c-b",
            "last-chapter",
            "unfiled"
        ]
    );
    assert_eq!(
        snapshot.chapters[1].volume_title.as_deref(),
        Some("a-volume")
    );
    assert!(snapshot.chapters.last().unwrap().volume_title.is_none());
}

#[test]
fn outline_progress_preserves_author_states_and_returns_each_actual_chapter_once() {
    let db = Db::open_in_memory().unwrap();
    let own = project(&db, "novel");
    db.with_transaction(|conn| {
        chapter(conn, &own, "empty", None, 0, "2026-12-01", " \n\t\r\n");
        chapter(conn, &own, "written", None, 1, "2026-12-01", "  雪夜🙂\r\n");
        chapter(conn, &own, "only-dropped", None, 2, "2026-12-01", "尾声");
        chapter(conn, &own, "no-plan", None, 3, "2026-12-01", "未关联正文");
        node(conn, &own, "act", None, "act", "written", None);
        node(
            conn,
            &own,
            "unbound",
            Some("act"),
            "chapter_ref",
            "written",
            None,
        );
        node(
            conn,
            &own,
            "empty-revised",
            Some("act"),
            "chapter_ref",
            "revised",
            Some("empty"),
        );
        node(
            conn,
            &own,
            "written-planned",
            Some("act"),
            "beat",
            "planned",
            Some("written"),
        );
        node(
            conn,
            &own,
            "written-again",
            None,
            "chapter_ref",
            "written",
            Some("written"),
        );
        node(
            conn,
            &own,
            "dropped",
            None,
            "chapter_ref",
            "dropped",
            Some("only-dropped"),
        );
        Ok(())
    })
    .unwrap();
    let before = db
        .with_read(|conn| {
            Ok((
                conn.total_changes(),
                query_nodes(conn, &own)?,
                outline_revision_in_conn(conn, &own)?,
            ))
        })
        .unwrap();
    let snapshot = outline_progress_read_impl(&db, &own).unwrap();
    assert_eq!(snapshot.outline_revision, before.2);
    assert_eq!(snapshot.chapters.len(), 4);
    assert_eq!(
        snapshot
            .chapters
            .iter()
            .map(|c| c.word_count)
            .collect::<Vec<_>>(),
        [0, 3, 2, 5]
    );
    assert_eq!(
        snapshot.chapters.iter().map(|c| c.word_count).sum::<i64>(),
        10
    );
    assert_eq!(snapshot.nodes.len(), 6);
    assert_eq!(
        snapshot
            .nodes
            .iter()
            .find(|n| n.id == "dropped")
            .unwrap()
            .status,
        "dropped"
    );
    assert_eq!(
        snapshot
            .nodes
            .iter()
            .find(|n| n.id == "unbound")
            .unwrap()
            .parent_id
            .as_deref(),
        Some("act")
    );
    let value = serde_json::to_value(&snapshot).unwrap();
    for chapter in value["chapters"].as_array().unwrap() {
        assert!(chapter.get("content").is_none());
        assert!(chapter.get("contentSha256").is_none());
    }
    for node in value["nodes"].as_array().unwrap() {
        assert!(node.get("summary").is_none());
    }
    db.with_read(|conn| {
        assert_eq!(conn.total_changes(), before.0);
        assert_eq!(
            serde_json::to_value(query_nodes(conn, &own)?).unwrap(),
            serde_json::to_value(&before.1).unwrap()
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn outline_progress_is_project_scoped_even_with_foreign_outline_reference() {
    let db = Db::open_in_memory().unwrap();
    let own = project(&db, "novel");
    let foreign = project(&db, "novel");
    db.with_transaction(|conn| {
        volume(conn, &foreign, "foreign-volume", 0, "2026-12-01");
        chapter(
            conn,
            &foreign,
            "foreign-chapter",
            Some("foreign-volume"),
            0,
            "2026-12-01",
            "其他作品正文",
        );
        node(
            conn,
            &foreign,
            "foreign-node",
            None,
            "chapter_ref",
            "written",
            Some("foreign-chapter"),
        );
        // 简单章节 FK 允许旧损坏关联；查询仍不能取回其他作品章名、卷名或字数。
        node(
            conn,
            &own,
            "own-node",
            None,
            "chapter_ref",
            "planned",
            Some("foreign-chapter"),
        );
        Ok(())
    })
    .unwrap();
    let snapshot = outline_progress_read_impl(&db, &own).unwrap();
    assert!(snapshot.volumes.is_empty());
    assert!(snapshot.chapters.is_empty());
    assert_eq!(snapshot.nodes.len(), 1);
    assert_eq!(snapshot.nodes[0].id, "own-node");
}

mod snapshot;
