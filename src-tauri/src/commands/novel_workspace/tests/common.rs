//! 小说测试共享夹具：内存库、项目、人物与关联种子。

use super::*;

pub(crate) fn memdb() -> Db {
    Db::open_in_memory().unwrap()
}

pub(crate) fn novel_project(db: &Db, name: &str) -> WorkspaceProject {
    workspace_project_save_impl(
        db,
        None,
        name.to_string(),
        "novel".to_string(),
        None,
        None,
        None,
    )
    .expect("创建小说项目")
}

pub(crate) fn other_project(db: &Db, name: &str, kind: &str) -> WorkspaceProject {
    workspace_project_save_impl(
        db,
        None,
        name.to_string(),
        kind.to_string(),
        None,
        None,
        None,
    )
    .expect("创建项目")
}

pub(crate) fn save_character(
    db: &Db,
    project_id: &str,
    name: &str,
    tags: &[&str],
) -> NovelCharacter {
    novel_character_save_impl(
        db,
        None,
        project_id.to_string(),
        name.to_string(),
        "别名".into(),
        "简介".into(),
        "外貌".into(),
        "背景".into(),
        "动机".into(),
        "阵营".into(),
        "active".into(),
        "备注".into(),
        tags.iter().map(|t| t.to_string()).collect(),
        None,
    )
    .expect("保存人物")
}

pub(crate) fn chapter_exists(db: &Db, id: &str) -> AppResult<bool> {
    db.with_read(|conn| {
        let found: Option<()> = conn
            .query_row(
                "SELECT 1 FROM novel_chapters WHERE id = ?1",
                params![id],
                |_| Ok(()),
            )
            .optional()?;
        Ok(found.is_some())
    })
}

pub(crate) fn save_worldview(
    db: &Db,
    project_id: &str,
    kind: &str,
    name: &str,
) -> NovelWorldviewEntry {
    novel_worldview_save_impl(
        db,
        None,
        project_id.to_string(),
        kind.to_string(),
        name.to_string(),
        "".into(),
        vec![],
        None,
    )
    .expect("保存世界观条目")
}

/// 人物列表分页：超过默认 200 条时按窗口返回，`total/truncated` 口径正确。

pub(crate) fn insert_test_event(db: &Db, project_id: &str, title: &str) -> String {
    let now = now_iso();
    let id = uuid::Uuid::new_v4().to_string();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_timeline_events
                 (id, project_id, title, time_kind, time_precision, status, created_at, updated_at)
                 VALUES (?1, ?2, ?3, 'unknown', 'unknown', 'planned', ?4, ?4)",
            params![id, project_id, title, now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    id
}

pub(crate) fn insert_test_scene(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
    title: &str,
) -> String {
    let now = now_iso();
    let id = uuid::Uuid::new_v4().to_string();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_scene_plans
                 (id, project_id, chapter_id, title, sort_order, status, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 0, 'planned', ?5, ?5)",
            params![id, project_id, chapter_id, title, now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    id
}

pub(crate) fn insert_test_event_link(
    db: &Db,
    project_id: &str,
    event_id: &str,
    entity_type: &str,
    entity_id: &str,
) {
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_timeline_event_links
                 (id, project_id, event_id, entity_type, entity_id, role, note, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, '', '', ?6)",
            params![
                uuid::Uuid::new_v4().to_string(),
                project_id,
                event_id,
                entity_type,
                entity_id,
                now
            ],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

pub(crate) fn insert_test_scene_link(
    db: &Db,
    project_id: &str,
    scene_id: &str,
    entity_type: &str,
    entity_id: &str,
) {
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_scene_links
                 (id, project_id, scene_id, entity_type, entity_id, role, note, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, '', '', ?6)",
            params![
                uuid::Uuid::new_v4().to_string(),
                project_id,
                scene_id,
                entity_type,
                entity_id,
                now
            ],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

pub(crate) fn count_event_links(
    db: &Db,
    project_id: &str,
    entity_type: &str,
    entity_id: &str,
) -> i64 {
    db.with_read(|conn| {
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM novel_timeline_event_links
                 WHERE project_id = ?1 AND entity_type = ?2 AND entity_id = ?3",
            params![project_id, entity_type, entity_id],
            |r| r.get(0),
        )?)
    })
    .unwrap()
}

pub(crate) fn count_scene_links(
    db: &Db,
    project_id: &str,
    entity_type: &str,
    entity_id: &str,
) -> i64 {
    db.with_read(|conn| {
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM novel_scene_links
                 WHERE project_id = ?1 AND entity_type = ?2 AND entity_id = ?3",
            params![project_id, entity_type, entity_id],
            |r| r.get(0),
        )?)
    })
    .unwrap()
}
