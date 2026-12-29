//! 小说空间（只读）的同步适配：桌面端 v170 迁移与三个只读实体的 pull 载荷。
//!
//! 契约（与 `apps/mobile/src/lib/sync/protocol.ts`、`apps/mobile/src/db/novels.ts` 对齐）：
//! - 实体：`novel_project` / `novel_volume` / `novel_chapter`（线上名 snake_case）；
//! - 字段名一律 camelCase（与 task / note 协议一致），时间一律 epoch ms；
//! - 数据来源：`workspace_projects(kind='novel')`、`novel_volumes`、`novel_chapters`（含正文）；
//! - 只读：手机端不产生小说写操作，`sync.rs` 的 push 分支对这三个实体返回 `permission_denied`；
//! - 删除：卷 / 章硬删除由触发器写墓碑；项目删除或 `kind` 不再是 `novel` 写项目墓碑；
//!   外键级联删除是否触发子表 DELETE 触发器取决于连接上的 `recursive_triggers`，
//!   因此 loader 额外校验父项目仍是 `kind='novel'`，失效时返回 `None`（由 pull 按墓碑下发）；
//! - 基线回填：迁移时把已有小说项目 / 卷 / 章写入 `sync_changes`（`seq` 为 AUTOINCREMENT，
//!   新号天然排在手机已有游标之后，手机无需清游标即可拉到）。

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

use super::sync::{iso_to_ms, SyncChange};
use crate::error::AppResult;
use crate::util::time::now_ms;

pub const ENTITY_PROJECT: &str = "novel_project";
pub const ENTITY_VOLUME: &str = "novel_volume";
pub const ENTITY_CHAPTER: &str = "novel_chapter";
/// 桌面 → 手机的小说设定/审校快照（v172，只读）；由 `novel_mobile_companion_push`
/// 直接写 `sync_changes`，不使用触发器。
pub const ENTITY_COMPANION: &str = "novel_companion";

/// 手机 pull 时通过 `entities=...` 声明需要的附加实体白名单。
pub const EXTRA_ENTITIES: [&str; 4] = [
    ENTITY_PROJECT,
    ENTITY_VOLUME,
    ENTITY_CHAPTER,
    ENTITY_COMPANION,
];

/// 是否为小说同步实体（不含 task / note / capture / life_*）。
pub fn is_entity(entity: &str) -> bool {
    EXTRA_ENTITIES.contains(&entity)
}

/// v170：小说空间（只读）同步
///
/// - 触发器：项目（新增 / 更新 / 转出 novel → 墓碑 / 删除 → 墓碑）、卷与章的增改删；
/// - 基线回填：已有小说数据一次性写入 `sync_changes`，手机首次同步即可拿到；
///   每条记录只有一行，`changed_at` 取源表 `updated_at`，保留期整理（retention）只删
///   「过期且同记录还有更新行」的旧行，回填行作为最新行不会被误删。
pub const MIGRATION_170: (i64, &str) = (
    170,
    r#"
-- ── 项目（workspace_projects，仅 kind='novel'） ──
CREATE TRIGGER trg_sync_novel_projects_insert AFTER INSERT ON workspace_projects
WHEN NEW.kind = 'novel' BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('novel_project', NEW.id, 0, NEW.updated_at);
END;

CREATE TRIGGER trg_sync_novel_projects_update AFTER UPDATE ON workspace_projects
WHEN NEW.kind = 'novel' BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('novel_project', NEW.id, 0, NEW.updated_at);
END;

CREATE TRIGGER trg_sync_novel_projects_kind_off AFTER UPDATE ON workspace_projects
WHEN OLD.kind = 'novel' AND NEW.kind <> 'novel' BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('novel_project', OLD.id, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

CREATE TRIGGER trg_sync_novel_projects_delete AFTER DELETE ON workspace_projects
WHEN OLD.kind = 'novel' BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('novel_project', OLD.id, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

-- ── 卷 ──
CREATE TRIGGER trg_sync_novel_volumes_insert AFTER INSERT ON novel_volumes BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('novel_volume', NEW.id, 0, NEW.updated_at);
END;

CREATE TRIGGER trg_sync_novel_volumes_update AFTER UPDATE ON novel_volumes BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('novel_volume', NEW.id, 0, NEW.updated_at);
END;

CREATE TRIGGER trg_sync_novel_volumes_delete AFTER DELETE ON novel_volumes BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('novel_volume', OLD.id, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

-- ── 章（含正文） ──
CREATE TRIGGER trg_sync_novel_chapters_insert AFTER INSERT ON novel_chapters BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('novel_chapter', NEW.id, 0, NEW.updated_at);
END;

CREATE TRIGGER trg_sync_novel_chapters_update AFTER UPDATE ON novel_chapters BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('novel_chapter', NEW.id, 0, NEW.updated_at);
END;

CREATE TRIGGER trg_sync_novel_chapters_delete AFTER DELETE ON novel_chapters BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('novel_chapter', OLD.id, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

-- ── 基线回填（已有小说一次性进入变更日志） ──
INSERT INTO sync_changes (entity, id, deleted, changed_at)
SELECT 'novel_project', id, 0, updated_at FROM workspace_projects
WHERE kind = 'novel' ORDER BY updated_at ASC;

INSERT INTO sync_changes (entity, id, deleted, changed_at)
SELECT 'novel_volume', v.id, 0, v.updated_at FROM novel_volumes v
JOIN workspace_projects p ON p.id = v.project_id AND p.kind = 'novel'
ORDER BY v.updated_at ASC;

INSERT INTO sync_changes (entity, id, deleted, changed_at)
SELECT 'novel_chapter', c.id, 0, c.updated_at FROM novel_chapters c
JOIN workspace_projects p ON p.id = c.project_id AND p.kind = 'novel'
ORDER BY c.updated_at ASC;
"#,
);

struct NovelProjectRow {
    name: String,
    status: String,
    note: String,
    created_at: String,
    updated_at: String,
}

fn load_novel_project_row(conn: &Connection, id: &str) -> AppResult<Option<NovelProjectRow>> {
    Ok(conn
        .query_row(
            "SELECT name, status, note, created_at, updated_at
               FROM workspace_projects WHERE id = ?1 AND kind = 'novel'",
            params![id],
            |row| {
                Ok(NovelProjectRow {
                    name: row.get(0)?,
                    status: row.get(1)?,
                    note: row.get(2)?,
                    created_at: row.get(3)?,
                    updated_at: row.get(4)?,
                })
            },
        )
        .optional()?)
}

fn project_is_novel(conn: &Connection, project_id: &str) -> AppResult<bool> {
    let kind: Option<String> = conn
        .query_row(
            "SELECT kind FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(kind.as_deref() == Some("novel"))
}

pub(crate) fn load_novel_project_change(
    conn: &Connection,
    id: &str,
    rev: i64,
) -> AppResult<Option<SyncChange>> {
    let Some(row) = load_novel_project_row(conn, id)? else {
        return Ok(None);
    };
    let updated_at = iso_to_ms(&row.updated_at).unwrap_or_else(now_ms);
    let fields = json!({
        "name": row.name,
        "status": row.status,
        "note": row.note,
        "createdAt": iso_to_ms(&row.created_at).unwrap_or(0),
        "updatedAt": updated_at,
    });
    Ok(Some(SyncChange {
        entity: ENTITY_PROJECT.into(),
        id: id.to_string(),
        rev,
        deleted: false,
        fields,
        updated_at,
    }))
}

struct NovelVolumeRow {
    project_id: String,
    title: String,
    sort_order: i64,
    created_at: String,
    updated_at: String,
}

fn load_novel_volume_row(conn: &Connection, id: &str) -> AppResult<Option<NovelVolumeRow>> {
    Ok(conn
        .query_row(
            "SELECT project_id, title, sort_order, created_at, updated_at
               FROM novel_volumes WHERE id = ?1",
            params![id],
            |row| {
                Ok(NovelVolumeRow {
                    project_id: row.get(0)?,
                    title: row.get(1)?,
                    sort_order: row.get(2)?,
                    created_at: row.get(3)?,
                    updated_at: row.get(4)?,
                })
            },
        )
        .optional()?)
}

pub(crate) fn load_novel_volume_change(
    conn: &Connection,
    id: &str,
    rev: i64,
) -> AppResult<Option<SyncChange>> {
    let Some(row) = load_novel_volume_row(conn, id)? else {
        return Ok(None);
    };
    // 父项目不再是小说（已删除或转成其它 kind）：按删除下发，手机端据此清理。
    if !project_is_novel(conn, &row.project_id)? {
        return Ok(None);
    }
    let updated_at = iso_to_ms(&row.updated_at).unwrap_or_else(now_ms);
    let fields = json!({
        "projectId": row.project_id,
        "title": row.title,
        "sortOrder": row.sort_order,
        "createdAt": iso_to_ms(&row.created_at).unwrap_or(0),
        "updatedAt": updated_at,
    });
    Ok(Some(SyncChange {
        entity: ENTITY_VOLUME.into(),
        id: id.to_string(),
        rev,
        deleted: false,
        fields,
        updated_at,
    }))
}

struct NovelChapterRow {
    project_id: String,
    volume_id: Option<String>,
    title: String,
    content: String,
    word_count: i64,
    sort_order: i64,
    created_at: String,
    updated_at: String,
}

fn load_novel_chapter_row(conn: &Connection, id: &str) -> AppResult<Option<NovelChapterRow>> {
    Ok(conn
        .query_row(
            "SELECT project_id, volume_id, title, content, word_count, sort_order,
                    created_at, updated_at
               FROM novel_active_chapters WHERE id = ?1",
            params![id],
            |row| {
                Ok(NovelChapterRow {
                    project_id: row.get(0)?,
                    volume_id: row.get(1)?,
                    title: row.get(2)?,
                    content: row.get(3)?,
                    word_count: row.get(4)?,
                    sort_order: row.get(5)?,
                    created_at: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            },
        )
        .optional()?)
}

pub(crate) fn load_novel_chapter_change(
    conn: &Connection,
    id: &str,
    rev: i64,
) -> AppResult<Option<SyncChange>> {
    let Some(row) = load_novel_chapter_row(conn, id)? else {
        return Ok(None);
    };
    if !project_is_novel(conn, &row.project_id)? {
        return Ok(None);
    }
    let updated_at = iso_to_ms(&row.updated_at).unwrap_or_else(now_ms);
    let volume_id = match row.volume_id.as_deref() {
        Some(value) if !value.is_empty() => json!(value),
        _ => Value::Null,
    };
    let fields = json!({
        "projectId": row.project_id,
        "volumeId": volume_id,
        "title": row.title,
        "content": row.content,
        "wordCount": row.word_count,
        "sortOrder": row.sort_order,
        "createdAt": iso_to_ms(&row.created_at).unwrap_or(0),
        "updatedAt": updated_at,
    });
    Ok(Some(SyncChange {
        entity: ENTITY_CHAPTER.into(),
        id: id.to_string(),
        rev,
        deleted: false,
        fields,
        updated_at,
    }))
}

/// v172：小说设定/审校快照的 pull 载荷。
///
/// 与三只小说实体不同，快照表没有触发器：`novel_mobile_companion_push`
/// 写入快照后显式插入一条 `sync_changes('novel_companion', project_id, ...)`。
/// 项目已删除或不再是小说时返回 `None`，由 pull 按墓碑下发；
/// 从未推送过快照（无对应行）同样返回 `None`，手机保持空态。
pub(crate) fn load_novel_companion_change(
    conn: &Connection,
    id: &str,
    rev: i64,
) -> AppResult<Option<SyncChange>> {
    if !project_is_novel(conn, id)? {
        return Ok(None);
    }
    let row = conn
        .query_row(
            "SELECT payload, generated_at, updated_at
               FROM novel_mobile_snapshots WHERE project_id = ?1",
            params![id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?;
    let Some((payload, generated_at, updated_at)) = row else {
        return Ok(None);
    };
    let updated_ms = iso_to_ms(&updated_at).unwrap_or(generated_at);
    let fields = json!({
        "projectId": id,
        // payload 是整包 JSON 字符串，手机端按整包覆盖本地快照。
        "payload": payload,
        "generatedAt": generated_at,
        "updatedAt": updated_ms,
    });
    Ok(Some(SyncChange {
        entity: ENTITY_COMPANION.into(),
        id: id.to_string(),
        rev,
        deleted: false,
        fields,
        updated_at: updated_ms,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;

    fn insert_project(conn: &Connection, id: &str, kind: &str, updated_at: &str) {
        conn.execute(
            "INSERT INTO workspace_projects
               (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'active', '', NULL, ?4, ?5, ?5)",
            params![id, format!("项目-{id}"), kind, format!("备注-{id}"), updated_at],
        )
        .unwrap();
    }

    fn insert_volume(conn: &Connection, id: &str, project_id: &str, sort_order: i64, updated_at: &str) {
        conn.execute(
            "INSERT INTO novel_volumes (id, project_id, title, sort_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![id, project_id, format!("卷-{id}"), sort_order, updated_at],
        )
        .unwrap();
    }

    fn insert_chapter(
        conn: &Connection,
        id: &str,
        project_id: &str,
        volume_id: Option<&str>,
        content: &str,
        word_count: i64,
        sort_order: i64,
        updated_at: &str,
    ) {
        conn.execute(
            "INSERT INTO novel_chapters
               (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
            params![
                id,
                project_id,
                volume_id,
                format!("章-{id}"),
                content,
                word_count,
                sort_order,
                updated_at
            ],
        )
        .unwrap();
    }

    fn change_rows(conn: &Connection, entity: &str, id: &str) -> Vec<(i64, i64)> {
        let mut stmt = conn
            .prepare(
                "SELECT deleted, seq FROM sync_changes WHERE entity = ?1 AND id = ?2 ORDER BY seq ASC",
            )
            .unwrap();
        let rows = stmt
            .query_map(params![entity, id], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
            })
            .unwrap();
        rows.map(|row| row.unwrap()).collect()
    }

    #[test]
    fn migration_backfills_only_novel_projects_and_their_children() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE sync_changes (
              seq INTEGER PRIMARY KEY AUTOINCREMENT,
              entity TEXT NOT NULL,
              id TEXT NOT NULL,
              deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
              changed_at TEXT NOT NULL
            );
            CREATE TABLE workspace_projects (
              id TEXT PRIMARY KEY NOT NULL,
              name TEXT NOT NULL,
              kind TEXT NOT NULL,
              status TEXT NOT NULL DEFAULT 'active',
              root_path TEXT NOT NULL DEFAULT '',
              dev_project_id TEXT,
              note TEXT NOT NULL DEFAULT '',
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );
            CREATE TABLE novel_volumes (
              id TEXT PRIMARY KEY NOT NULL,
              project_id TEXT NOT NULL,
              title TEXT NOT NULL,
              sort_order INTEGER NOT NULL DEFAULT 0,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );
            CREATE TABLE novel_chapters (
              id TEXT PRIMARY KEY NOT NULL,
              project_id TEXT NOT NULL,
              volume_id TEXT,
              title TEXT NOT NULL,
              content TEXT NOT NULL DEFAULT '',
              word_count INTEGER NOT NULL DEFAULT 0,
              sort_order INTEGER NOT NULL DEFAULT 0,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );
            "#,
        )
        .unwrap();
        insert_project(&conn, "p1", "novel", "2026-11-01T08:00:00.000Z");
        insert_project(&conn, "p2", "game", "2026-11-02T08:00:00.000Z");
        insert_volume(&conn, "v1", "p1", 0, "2026-11-03T08:00:00.000Z");
        insert_volume(&conn, "v2", "p2", 0, "2026-11-03T08:00:00.000Z");
        insert_chapter(&conn, "c1", "p1", Some("v1"), "正文", 2, 0, "2026-11-04T08:00:00.000Z");
        insert_chapter(&conn, "c2", "p2", Some("v2"), "别的", 2, 0, "2026-11-04T08:00:00.000Z");

        conn.execute_batch(MIGRATION_170.1).unwrap();

        // 只有小说项目及其卷 / 章进入回填；游戏项目被排除。
        assert_eq!(change_rows(&conn, ENTITY_PROJECT, "p1").len(), 1);
        assert_eq!(change_rows(&conn, ENTITY_PROJECT, "p2").len(), 0);
        assert_eq!(change_rows(&conn, ENTITY_VOLUME, "v1").len(), 1);
        assert_eq!(change_rows(&conn, ENTITY_VOLUME, "v2").len(), 0);
        assert_eq!(change_rows(&conn, ENTITY_CHAPTER, "c1").len(), 1);
        assert_eq!(change_rows(&conn, ENTITY_CHAPTER, "c2").len(), 0);

        let (deleted, _) = change_rows(&conn, ENTITY_PROJECT, "p1")[0];
        assert_eq!(deleted, 0);
        // 回填按 项目 → 卷 → 章的次序写入，seq 递增。
        let mut seqs: Vec<i64> = Vec::new();
        for (entity, id) in [
            (ENTITY_PROJECT, "p1"),
            (ENTITY_VOLUME, "v1"),
            (ENTITY_CHAPTER, "c1"),
        ] {
            let rows = change_rows(&conn, entity, id);
            assert_eq!(rows.len(), 1);
            seqs.push(rows[0].1);
        }
        let mut sorted = seqs.clone();
        sorted.sort_unstable();
        assert_eq!(seqs, sorted, "回填 seq 必须按 项目 → 卷 → 章 递增");
        assert_eq!(seqs.len(), 3);
    }

    #[test]
    fn triggers_track_novel_writes_and_ignore_other_project_kinds() {
        let db = Db::open_in_memory().unwrap();
        db.with_conn(|conn| {
            insert_project(conn, "p1", "novel", "2026-12-01T00:00:00.000Z");
            assert_eq!(change_rows(conn, ENTITY_PROJECT, "p1").len(), 1);

            // 非小说项目不写同步日志。
            insert_project(conn, "g1", "game", "2026-12-01T00:00:00.000Z");
            assert_eq!(change_rows(conn, ENTITY_PROJECT, "g1").len(), 0);

            // 更新小说项目 → 追加一条 deleted=0。
            conn.execute(
                "UPDATE workspace_projects SET status = 'archived' WHERE id = 'p1'",
                [],
            )?;
            let rows = change_rows(conn, ENTITY_PROJECT, "p1");
            assert_eq!(rows.len(), 2);
            assert!(rows.iter().all(|(deleted, _)| *deleted == 0));

            // 卷 / 章的增改删。
            insert_volume(conn, "v1", "p1", 0, "2026-12-01T00:00:00.000Z");
            conn.execute(
                "UPDATE novel_volumes SET title = '新卷名' WHERE id = 'v1'",
                [],
            )?;
            insert_chapter(conn, "c1", "p1", Some("v1"), "初稿", 2, 0, "2026-12-01T00:00:00.000Z");
            conn.execute(
                "UPDATE novel_chapters SET content = '二稿' WHERE id = 'c1'",
                [],
            )?;
            assert_eq!(change_rows(conn, ENTITY_VOLUME, "v1").len(), 2);
            assert_eq!(change_rows(conn, ENTITY_CHAPTER, "c1").len(), 2);

            conn.execute("DELETE FROM novel_chapters WHERE id = 'c1'", [])?;
            let rows = change_rows(conn, ENTITY_CHAPTER, "c1");
            assert_eq!(rows.last().map(|(deleted, _)| *deleted), Some(1));

            // 项目 kind 改成别的 → 墓碑。
            conn.execute(
                "UPDATE workspace_projects SET kind = 'general' WHERE id = 'p1'",
                [],
            )?;
            let rows = change_rows(conn, ENTITY_PROJECT, "p1");
            assert_eq!(rows.last().map(|(deleted, _)| *deleted), Some(1));

            // 删除小说项目 → 墓碑。
            insert_project(conn, "p2", "novel", "2026-12-01T00:00:00.000Z");
            conn.execute("DELETE FROM workspace_projects WHERE id = 'p2'", [])?;
            let rows = change_rows(conn, ENTITY_PROJECT, "p2");
            assert_eq!(rows.last().map(|(deleted, _)| *deleted), Some(1));
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn loaders_return_camel_case_fields_and_defend_missing_parent() {
        let db = Db::open_in_memory().unwrap();
        db.with_conn(|conn| {
            insert_project(conn, "p1", "novel", "2026-12-01T08:00:00.000Z");
            insert_volume(conn, "v1", "p1", 2, "2026-12-01T08:00:00.000Z");
            insert_chapter(conn, "c1", "p1", Some("v1"), "潮水退到很远的地方。", 10, 3, "2026-12-01T08:00:00.000Z");
            insert_chapter(conn, "c2", "p1", None, "未分卷章节", 5, 4, "2026-12-01T08:00:00.000Z");

            let project = load_novel_project_change(conn, "p1", 7)?.expect("项目存在");
            assert_eq!(project.entity, "novel_project");
            assert_eq!(project.rev, 7);
            assert_eq!(project.fields["name"], "项目-p1");
            assert_eq!(project.fields["status"], "active");
            assert_eq!(project.fields["note"], "备注-p1");
            assert!(project.fields["createdAt"].as_i64().unwrap() > 0);
            assert_eq!(project.fields["updatedAt"].as_i64(), Some(project.updated_at));

            let volume = load_novel_volume_change(conn, "v1", 8)?.expect("卷存在");
            assert_eq!(volume.fields["projectId"], "p1");
            assert_eq!(volume.fields["title"], "卷-v1");
            assert_eq!(volume.fields["sortOrder"], 2);

            let chapter = load_novel_chapter_change(conn, "c1", 9)?.expect("章存在");
            assert_eq!(chapter.entity, "novel_chapter");
            assert_eq!(chapter.fields["projectId"], "p1");
            assert_eq!(chapter.fields["volumeId"], "v1");
            assert_eq!(chapter.fields["content"], "潮水退到很远的地方。");
            assert_eq!(chapter.fields["wordCount"], 10);
            assert_eq!(chapter.fields["sortOrder"], 3);

            let loose = load_novel_chapter_change(conn, "c2", 10)?.expect("未分卷章存在");
            assert!(loose.fields["volumeId"].is_null());

            // 不是小说项目（kind 不是 novel）→ 三个 loader 都返回 None（pull 按墓碑下发）。
            conn.execute(
                "UPDATE workspace_projects SET kind = 'general' WHERE id = 'p1'",
                [],
            )?;
            assert!(load_novel_project_change(conn, "p1", 11)?.is_none());
            assert!(load_novel_volume_change(conn, "v1", 12)?.is_none());
            assert!(load_novel_chapter_change(conn, "c1", 13)?.is_none());
            assert!(load_novel_chapter_change(conn, "no-such", 14)?.is_none());
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn is_entity_knows_only_novel_entities() {
        for entity in EXTRA_ENTITIES {
            assert!(is_entity(entity));
        }
        assert!(!is_entity("task"));
        assert!(!is_entity("note"));
        assert!(!is_entity("life_item"));
    }
}