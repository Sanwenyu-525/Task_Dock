//! 读取快照与并发隔离验收：业务数据与 revision 必须来自同一 SQLite 快照。
//!
//! 这里使用**真实数据库文件**并打开**两个独立的 `Db` 连接**（各自持有写连接与
//! 只读连接池），在同一个读事务中间提交另一个连接的写入，复现
//! 「旧正文 + 新 revision」的竞态。内存库单连接无法复现该问题，因此不作为证据。

use std::path::PathBuf;

use crate::agent_access::domains::policy::read_snapshot;
use crate::agent_access::domains::revision::{bump_revision_from, read_revision_snapshot};
use crate::agent_access::{Principal, Source};
use crate::commands::comic_workspace::{comic_media_list_page_in_conn, read_media_in_project};
use crate::commands::game_workspace::game_project_facts_get_in_conn;
use crate::commands::general_workspace::general_material_read_in_conn;
use crate::commands::project_workspace::{
    novel_chapter_list_page_in_conn, read_chapter_in_project, read_chapter_summary_in_project,
};
use crate::db::Db;

/// 临时数据库目录：先释放 `Db`（含只读连接池）再删目录，避免 Windows 句柄阻止清理。
struct TempDb {
    db: Option<Db>,
    dir: PathBuf,
}

impl TempDb {
    fn open(tag: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "taskdock-snapshot-{tag}-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open(&dir.join("task-dock.db")).unwrap();
        Self {
            db: Some(db),
            dir,
        }
    }

    fn db(&self) -> &Db {
        self.db.as_ref().expect("测试数据库已释放")
    }

    /// 第二个独立连接：共享同一个数据库文件，但不共享连接 / 事务 / 快照。
    fn second_connection(&self) -> Db {
        Db::open(&self.dir.join("task-dock.db")).unwrap()
    }
}

impl Drop for TempDb {
    fn drop(&mut self) {
        // 字段在 `drop` 之后才释放，这里必须先显式关闭连接再删目录。
        self.db.take();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn local() -> Principal {
    Principal::local(Source::Mcp)
}

fn seed_project(db: &Db, kind: &str, status: &str) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects
               (id,name,kind,status,root_path,dev_project_id,note,created_at,updated_at)
             VALUES (?1,'快照测试项目',?2,?3,'',NULL,'','2026-01-01','2026-01-01')",
            rusqlite::params![id, kind, status],
        )?;
        Ok(())
    })
    .unwrap();
    id
}

fn seed_chapter(db: &Db, project: &str, id: &str, content: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_chapters
               (id, project_id, volume_id, title, content, word_count, sort_order,
                created_at, updated_at)
             VALUES (?1, ?2, NULL, '第01章', ?3, 0, 0,
                '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![id, project, content],
        )?;
        Ok(())
    })
    .unwrap();
}

fn seed_comic_media(db: &Db, project: &str, media: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_episodes
               (id, project_id, episode_no, title, synopsis, script, status, progress,
                character_ids_json, sort_order, created_at, updated_at)
             VALUES (?1, ?2, 1, '第1集', '', '', 'draft', 0, '[]', 0,
                '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![format!("ep-{media}"), project],
        )?;
        conn.execute(
            "INSERT INTO comic_shots
               (id, project_id, episode_id, shot_no, description, character_ids_json,
                scene_id, dialogue, shot_size, camera_move, duration_sec, status,
                asset_refs_json, note, sort_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, 1, '镜头', '[]', NULL, '', '', '', 0, 'todo',
                '[]', '', 0, '2026-01-01', '2026-01-01')",
            rusqlite::params![format!("shot-{media}"), project, format!("ep-{media}")],
        )?;
        conn.execute(
            "INSERT INTO comic_media_versions
               (id, project_id, shot_id, character_id, scene_id, file_path, media_kind,
                version_label, status, review_note, source, created_at, updated_at)
             VALUES (?1, ?2, ?3, NULL, NULL, '', 'image', 'v1', 'candidate', '',
                'imported', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![media, project, format!("shot-{media}")],
        )?;
        Ok(())
    })
    .unwrap();
}

/// 同一个读事务内：先读业务行 → 另一连接提交新业务行与新 revision → 再读 revision。
///
/// 正确实现返回「旧业务行 + 旧 revision」；若业务行与 revision 分别读取（不同快照），
/// 就会返回「旧正文 + 新 revision」，让旧版本的写请求通过乐观并发校验。
#[test]
fn novel_chapter_read_keeps_content_and_revision_on_one_snapshot() {
    let fixture = TempDb::open("novel");
    let db = fixture.db();
    let other = fixture.second_connection();
    let project = seed_project(db, "novel", "active");
    seed_chapter(db, &project, "ch1", "旧正文");
    let p = local();

    let (content, revision) = read_snapshot(db, |conn| {
        let chapter = read_chapter_in_project(conn, &project, "ch1")?;
        assert_eq!(chapter.content, "旧正文");
        // 另一连接在 A 的快照建立之后提交：新正文 + 版本 1。
        other.with_transaction(|writer| {
            writer.execute(
                "UPDATE novel_chapters
                 SET content='新正文', updated_at='2026-02-02T00:00:00Z' WHERE id='ch1'",
                [],
            )?;
            bump_revision_from(
                writer,
                "novel.chapter",
                "ch1",
                Some(0),
                &p,
                "2026-01-01T00:00:00Z",
                "2026-02-02T00:00:00Z",
                "",
            )?;
            Ok(())
        })?;
        let snapshot =
            read_revision_snapshot(conn, "novel.chapter", "ch1", &chapter.summary.updated_at)?;
        Ok((chapter.content, snapshot.revision))
    })
    .unwrap();

    assert_eq!(content, "旧正文");
    assert_eq!(
        revision, 0,
        "旧正文必须配旧 revision；「旧正文 + 新 revision」会让旧快照覆盖新提交"
    );

    // 快照结束后重新读取，必须拿到新正文与新 revision。
    let fresh = read_snapshot(db, |conn| {
        let chapter = read_chapter_in_project(conn, &project, "ch1")?;
        let snapshot =
            read_revision_snapshot(conn, "novel.chapter", "ch1", &chapter.summary.updated_at)?;
        Ok((chapter.content, snapshot.revision))
    })
    .unwrap();
    assert_eq!(fresh.0, "新正文");
    assert_eq!(fresh.1, 1);
}

#[test]
fn comic_media_read_keeps_business_row_and_revision_on_one_snapshot() {
    let fixture = TempDb::open("comic");
    let db = fixture.db();
    let other = fixture.second_connection();
    let project = seed_project(db, "ai_comic", "active");
    seed_comic_media(db, &project, "m1");
    let p = local();

    let (label, revision) = read_snapshot(db, |conn| {
        let media = read_media_in_project(conn, &project, "m1")?;
        assert_eq!(media.version_label, "v1");
        other.with_transaction(|writer| {
            writer.execute(
                "UPDATE comic_media_versions
                 SET version_label='v2', updated_at='2026-02-02T00:00:00Z' WHERE id='m1'",
                [],
            )?;
            bump_revision_from(
                writer,
                "comic.media_version",
                "m1",
                Some(0),
                &p,
                "2026-01-01T00:00:00Z",
                "2026-02-02T00:00:00Z",
                "",
            )?;
            Ok(())
        })?;
        let snapshot = read_revision_snapshot(
            conn,
            "comic.media_version",
            "m1",
            &media.updated_at,
        )?;
        Ok((media.version_label, snapshot.revision))
    })
    .unwrap();

    assert_eq!(label, "v1");
    assert_eq!(revision, 0, "素材元数据与 revision 必须同快照");

    let (total, rows) = read_snapshot(db, |conn| {
        let (rows, total) = comic_media_list_page_in_conn(conn, &project, None, 50, 0)?;
        Ok((total, rows))
    })
    .unwrap();
    assert_eq!(total, 1);
    assert_eq!(rows[0].version_label, "v2");
}

#[test]
fn game_facts_read_keeps_engine_and_revision_on_one_snapshot() {
    let fixture = TempDb::open("game");
    let db = fixture.db();
    let other = fixture.second_connection();
    let project = seed_project(db, "game", "active");
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO game_project_facts
               (id,project_id,engine,detection_method,evidence,created_at,updated_at)
             VALUES ('facts1',?1,'godot','manual','','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            [&project],
        )?;
        Ok(())
    })
    .unwrap();
    let p = local();

    let (engine, revision) = read_snapshot(db, |conn| {
        let row = game_project_facts_get_in_conn(conn, &project)?.unwrap();
        assert_eq!(row.engine, "godot");
        other.with_transaction(|writer| {
            writer.execute(
                "UPDATE game_project_facts
                 SET engine='unity', updated_at='2026-02-02T00:00:00Z' WHERE id='facts1'",
                [],
            )?;
            bump_revision_from(
                writer,
                "game.facts",
                "facts1",
                Some(0),
                &p,
                "2026-01-01T00:00:00Z",
                "2026-02-02T00:00:00Z",
                "",
            )?;
            Ok(())
        })?;
        let snapshot = read_revision_snapshot(conn, "game.facts", "facts1", &row.updated_at)?;
        Ok((row.engine, snapshot.revision))
    })
    .unwrap();

    assert_eq!(engine, "godot");
    assert_eq!(revision, 0, "引擎事实与 revision 必须同快照");
}

#[test]
fn general_material_read_keeps_summary_and_revision_on_one_snapshot() {
    let fixture = TempDb::open("general");
    let db = fixture.db();
    let other = fixture.second_connection();
    let project = seed_project(db, "general", "active");
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO general_materials
               (id, project_id, kind, title, path, note, sort_order, created_at, updated_at)
             VALUES ('mat1', ?1, 'link', '旧标题', 'https://example.com/a', '', 0,
                '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [&project],
        )?;
        Ok(())
    })
    .unwrap();
    let p = local();

    let (title, revision) = read_snapshot(db, |conn| {
        let row = general_material_read_in_conn(conn, "mat1")?;
        let summary = row.summary(conn)?;
        assert_eq!(summary.title, "旧标题");
        other.with_transaction(|writer| {
            writer.execute(
                "UPDATE general_materials
                 SET title='新标题', updated_at='2026-02-02T00:00:00Z' WHERE id='mat1'",
                [],
            )?;
            bump_revision_from(
                writer,
                "general.material",
                "mat1",
                Some(0),
                &p,
                "2026-01-01T00:00:00Z",
                "2026-02-02T00:00:00Z",
                "",
            )?;
            Ok(())
        })?;
        // 与生产路径一致：summary 的 revision 必须与同一快照里的业务行对应。
        let snapshot = read_revision_snapshot(conn, "general.material", "mat1", &summary.updated_at)?;
        Ok((summary.title, snapshot.revision))
    })
    .unwrap();

    assert_eq!(title, "旧标题");
    assert_eq!(revision, 0, "资料摘要与 revision 必须同快照");
}

/// 分页：总数与页内容必须来自同一快照。
///
/// 读事务建立后由另一连接插入新行，同一事务内的总数与页内容都不应变化；
/// 事务结束后新行才可见。若总数与页内容分别读取，会出现「total=2、rows=1」
/// 这类自相矛盾的分页结果。
#[test]
fn list_total_and_page_rows_share_one_snapshot_across_concurrent_insert() {
    let fixture = TempDb::open("paging");
    let db = fixture.db();
    let other = fixture.second_connection();
    let project = seed_project(db, "novel", "active");
    seed_chapter(db, &project, "ch1", "第一条");

    let (first_total, first_len, second_total, second_len) = read_snapshot(db, |conn| {
        let (rows, total) = novel_chapter_list_page_in_conn(conn, &project, 50, 0)?;
        let first = (total, rows.len());
        other.with_transaction(|writer| {
            writer.execute(
                "INSERT INTO novel_chapters
                   (id, project_id, volume_id, title, content, word_count, sort_order,
                    created_at, updated_at)
                 VALUES ('ch2', ?1, NULL, '第02章', '', 0, 1,
                    '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z')",
                [&project],
            )?;
            Ok(())
        })?;
        let (rows, total) = novel_chapter_list_page_in_conn(conn, &project, 50, 0)?;
        let second = (total, rows.len());
        Ok((first.0, first.1, second.0, second.1))
    })
    .unwrap();

    assert_eq!(first_total, 1);
    assert_eq!(first_len, 1);
    assert_eq!(second_total, first_total, "并发插入不得改变同一快照内的总数");
    assert_eq!(second_len, first_len);

    let (rows, total) = read_snapshot(db, |conn| {
        let (rows, total) = novel_chapter_list_page_in_conn(conn, &project, 50, 0)?;
        Ok((rows, total))
    })
    .unwrap();
    assert_eq!(total, 2, "快照结束后新行必须可见");
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].id, "ch1");
    assert_eq!(rows[1].id, "ch2");
}

/// 章节归属查询本身也必须是项目作用域：不存在与跨项目返回同一错误类型。
#[test]
fn chapter_summary_lookup_is_project_scoped() {
    let fixture = TempDb::open("scope");
    let db = fixture.db();
    let a = seed_project(db, "novel", "active");
    let b = seed_project(db, "novel", "active");
    seed_chapter(db, &a, "ch-a", "A");
    seed_chapter(db, &b, "ch-b", "B");

    db.with_conn(|conn| {
        assert!(read_chapter_summary_in_project(conn, &a, "ch-a").is_ok());
        let foreign = read_chapter_summary_in_project(conn, &a, "ch-b").unwrap_err();
        let missing = read_chapter_summary_in_project(conn, &a, "ch-missing").unwrap_err();
        assert_eq!(
            crate::agent_access::error_code(&foreign),
            crate::agent_access::error_code(&missing)
        );
        assert_eq!(foreign.user_message(), missing.user_message());
        assert!(!foreign.user_message().contains(&b));
        Ok(())
    })
    .unwrap();
}
