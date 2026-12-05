//! 快速笔记数据层测试共享夹具。

use super::super::*;

pub(crate) fn temp_db(tag: &str) -> (std::path::PathBuf, Db) {
    let dir = std::env::temp_dir().join(format!("td-notes-{}-{}", tag, uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("创建临时目录失败");
    // notes 表由迁移 v25 创建（见 `tmp/acceptance/quick-notes/schema.sql`）
    let db = Db::open(&dir.join("t.db")).expect("打开临时数据库失败");
    (dir, db)
}

pub(crate) fn cleanup(dir: &std::path::Path) {
    let _ = std::fs::remove_dir_all(dir);
}

pub(crate) fn new_note(db: &Db, title: &str, content: &str) -> Note {
    create(
        db,
        CreateNoteInput {
            title: Some(title.into()),
            content: Some(content.into()),
            category_id: None,
        },
    )
    .expect("创建笔记失败")
}

pub(crate) fn update_input(title: &str, content: &str, revision: Option<i64>) -> UpdateNoteInput {
    UpdateNoteInput {
        title: title.into(),
        content: content.into(),
        expected_revision: revision,
        force: false,
    }
}

pub(crate) fn insert_task(db: &Db, id: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO tasks (id, title, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)",
            params![id, format!("任务{}", id), now_iso()],
        )?;
        Ok(())
    })
    .expect("插入任务失败");
}

pub(crate) fn insert_workspace(db: &Db, id: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_snapshots (id, name, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?3)",
            params![id, format!("现场{}", id), now_iso()],
        )?;
        Ok(())
    })
    .expect("插入工作现场失败");
}

pub(crate) fn insert_capture(db: &Db, id: &str, content: &str, url: Option<&str>, note: Option<&str>) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO quick_capture_items \
             (id, client_id, kind, content, url, note, status, created_at, updated_at) \
             VALUES (?1, ?1, 'text', ?2, ?3, ?4, 'inbox', ?5, ?5)",
            params![id, content, url, note, now_iso()],
        )?;
        Ok(())
    })
    .expect("插入收集箱条目失败");
}
