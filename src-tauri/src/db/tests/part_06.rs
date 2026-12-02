//! db 测试分片 06/07。

use super::*;

#[test]
fn v57_novel_kind_migration_preserves_workspace_rows_and_fk_integrity() {
    let dir = std::env::temp_dir().join(format!("td-mig57-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("t.db");
    let now = "2026-11-15T09:00:00+00:00";
    let layout_dev = r#"{"version":1,"moduleOrder":["items","overview"],"hiddenModules":[],"activeModule":"items"}"#;
    let layout_comic = r#"{"version":1,"moduleOrder":["overview","items"],"hiddenModules":["links"],"activeModule":"overview"}"#;

    {
        let conn = Connection::open(&path).unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        // 只应用到 v56（v57 之前最后一条），模拟真实用户库。
        let idx56 = MIGRATIONS.iter().position(|(v, _)| *v == 56).unwrap();
        apply_migrations(&conn, 0, &MIGRATIONS[..idx56 + 1]).unwrap();

        conn.execute(
            "INSERT INTO dev_projects (id, name, root_path, note, created_at, updated_at)
                 VALUES ('dev-1', '开发登记', 'C:/repo', '', ?1, ?1)",
            [now],
        )
        .unwrap();

        for (id, name, kind) in [
            ("p-dev", "开发项目", "development"),
            ("p-game", "游戏项目", "game"),
            ("p-comic", "漫剧项目", "ai_comic"),
            ("p-gen", "通用项目", "general"),
        ] {
            conn.execute(
                    "INSERT INTO workspace_projects
                     (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
                     VALUES (?1, ?2, ?3, 'active', ?4, NULL, ?5, ?6, ?6)",
                    rusqlite::params![
                        id,
                        name,
                        kind,
                        format!("C:/ws/{id}"),
                        format!("备注-{name}"),
                        now
                    ],
                )
                .unwrap();
        }
        // 归档状态与开发项目弱引用也是迁移必须保留的列。
        conn.execute(
            "UPDATE workspace_projects SET status = 'archived', updated_at = ?1 WHERE id = 'p-gen'",
            [now],
        )
        .unwrap();
        conn.execute(
            "UPDATE workspace_projects SET dev_project_id = 'dev-1' WHERE id = 'p-dev'",
            [],
        )
        .unwrap();

        for (pid, module, layout, opened) in [
            (
                "p-dev",
                "items",
                layout_dev,
                Some("2026-11-15T08:00:00+00:00"),
            ),
            ("p-game", "overview", "{}", None),
            (
                "p-comic",
                "overview",
                layout_comic,
                Some("2026-11-14T20:00:00+00:00"),
            ),
            ("p-gen", "settings", "{}", None),
        ] {
            conn.execute(
                    "INSERT INTO workspace_instances (project_id, active_module, layout_json, last_opened_at)
                     VALUES (?1, ?2, ?3, ?4)",
                    rusqlite::params![pid, module, layout, opened],
                )
                .unwrap();
        }

        // 多级父子事项：父 → 子 → 孙，含 stage / status / sort_order / metadata_json。
        for (id, pid, parent, title, stage, status, sort, meta) in [
            (
                "i-root",
                "p-comic",
                None,
                "第一集",
                "episode",
                "doing",
                0,
                r#"{"episode":1}"#,
            ),
            (
                "i-child",
                "p-comic",
                Some("i-root"),
                "镜头 1",
                "shot",
                "todo",
                1,
                r#"{"shot":1}"#,
            ),
            (
                "i-grand",
                "p-comic",
                Some("i-child"),
                "镜头 1 细节",
                "",
                "done",
                2,
                r#"{"note":"细节"}"#,
            ),
            ("i-gen", "p-gen", None, "通用事项", "", "archived", 3, "{}"),
        ] {
            conn.execute(
                "INSERT INTO workspace_items
                     (id, project_id, parent_id, title, stage, status, sort_order, metadata_json,
                      created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
                rusqlite::params![id, pid, parent, title, stage, status, sort, meta, now],
            )
            .unwrap();
        }

        conn.execute(
                "INSERT INTO tasks (id, title, created_at, updated_at) VALUES ('t-1', '任务一', ?1, ?1)",
                [now],
            )
            .unwrap();
        for pid in ["p-dev", "p-comic"] {
            conn.execute(
                "INSERT INTO workspace_task_links (project_id, task_id, created_at)
                     VALUES (?1, 't-1', ?2)",
                rusqlite::params![pid, now],
            )
            .unwrap();
        }

        conn.execute(
                "INSERT INTO shelf_items
                 (id, kind, display_name, source_kind, storage_mode, content, created_at, updated_at)
                 VALUES ('s-1', 'text', '暂存片段', 'manual', 'link', '正文', ?1, ?1)",
                [now],
            )
            .unwrap();
        conn.execute(
            "INSERT INTO shelf_project_links (project_id, item_id, created_at)
                 VALUES ('p-gen', 's-1', ?1)",
            [now],
        )
        .unwrap();
    }

    // 升级到 v57：迁移自检不通过会直接让 Db::open 失败（事务回滚）。
    let db = Db::open(&path).unwrap();
    db.with_read(|conn| {
            let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            assert_eq!(version, MIGRATIONS[MIGRATIONS.len() - 1].0, "必须升级到最新版（v57 五类型 + v58 卷/章）");

            let fk_violations: i64 = conn
                .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(fk_violations, 0, "迁移后不得存在外键错误");

            let projects: Vec<(String, String, String, String, String, Option<String>, String, String, String)> =
                conn.prepare(
                    "SELECT id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at
                     FROM workspace_projects ORDER BY id",
                )
                .map_err(AppError::from)?
                .query_map([], |r| {
                    Ok((
                        r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?,
                        r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?,
                    ))
                })
                .map_err(AppError::from)?
                .collect::<Result<_, _>>()
                .map_err(AppError::from)?;
            assert_eq!(projects.len(), 4, "四个历史项目都必须保留");
            assert_eq!(
                projects,
                vec![
                    (
                        String::from("p-comic"),
                        String::from("漫剧项目"),
                        String::from("ai_comic"),
                        String::from("active"),
                        String::from("C:/ws/p-comic"),
                        None,
                        String::from("备注-漫剧项目"),
                        String::from(now),
                        String::from(now),
                    ),
                    (
                        String::from("p-dev"),
                        String::from("开发项目"),
                        String::from("development"),
                        String::from("active"),
                        String::from("C:/ws/p-dev"),
                        Some(String::from("dev-1")),
                        String::from("备注-开发项目"),
                        String::from(now),
                        String::from(now),
                    ),
                    (
                        String::from("p-game"),
                        String::from("游戏项目"),
                        String::from("game"),
                        String::from("active"),
                        String::from("C:/ws/p-game"),
                        Option::<String>::None,
                        String::from("备注-游戏项目"),
                        String::from(now),
                        String::from(now),
                    ),
                    (
                        String::from("p-gen"),
                        String::from("通用项目"),
                        String::from("general"),
                        String::from("archived"),
                        String::from("C:/ws/p-gen"),
                        Option::<String>::None,
                        String::from("备注-通用项目"),
                        String::from(now),
                        String::from(now),
                    ),
                ]
            );

            let instances: Vec<(String, String, String, Option<String>)> = conn
                .prepare(
                    "SELECT project_id, active_module, layout_json, last_opened_at
                     FROM workspace_instances ORDER BY project_id",
                )
                .map_err(AppError::from)?
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .map_err(AppError::from)?
                .collect::<Result<_, _>>()
                .map_err(AppError::from)?;
            assert_eq!(instances.len(), 4, "四个窗口实例都必须保留");
            assert_eq!(instances[0].0, "p-comic");
            assert_eq!(instances[0].1, "overview");
            assert_eq!(instances[0].2, layout_comic, "布局 JSON 必须原样保留");
            assert_eq!(instances[0].3.as_deref(), Some("2026-11-14T20:00:00+00:00"));
            assert_eq!(instances[1].2, layout_dev);
            assert_eq!(instances[1].1, "items");
            assert_eq!(instances[3].1, "settings");

            let items: Vec<(String, String, Option<String>, String, String, String, i64, String)> = conn
                .prepare(
                    "SELECT id, project_id, parent_id, title, stage, status, sort_order, metadata_json
                     FROM workspace_items ORDER BY sort_order, id",
                )
                .map_err(AppError::from)?
                .query_map([], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?))
                })
                .map_err(AppError::from)?
                .collect::<Result<_, _>>()
                .map_err(AppError::from)?;
            assert_eq!(items.len(), 4, "事项不得丢行");
            assert_eq!(items[0].0, "i-root");
            assert_eq!(items[1].2.as_deref(), Some("i-root"), "父子关系必须保留");
            assert_eq!(items[2].2.as_deref(), Some("i-child"), "多级父子关系必须保留");
            assert_eq!(items[1].5, "todo");
            assert_eq!(items[2].7, r#"{"note":"细节"}"#, "metadata_json 必须原样保留");
            assert_eq!(items[3].7, "{}");

            let task_links: i64 = conn.query_row(
                "SELECT COUNT(*) FROM workspace_task_links WHERE task_id = 't-1'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(task_links, 2, "项目任务关联必须保留");
            let shelf_links: i64 = conn.query_row(
                "SELECT COUNT(*) FROM shelf_project_links WHERE project_id = 'p-gen'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(shelf_links, 1, "暂存条目与项目关联必须保留");

            let indexes: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN
                     ('idx_workspace_projects_status','idx_workspace_projects_dev',
                      'idx_workspace_items_project','idx_workspace_items_parent',
                      'idx_workspace_task_links_task','idx_shelf_project_links_item')",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            assert_eq!(indexes, 6, "重建后索引必须全部恢复");

            Ok::<_, AppError>(())
        })
        .unwrap();

    // 五种类型全部合法；非法类型仍被 CHECK 拒绝。
    // 读连接带 query_only，写入必须走写连接。
    db.with_conn(|conn| {
            for kind in ["development", "game", "ai_comic", "general", "novel"] {
                conn.execute(
                    "INSERT INTO workspace_projects
                     (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
                     VALUES (?1, ?1, ?2, 'active', '', NULL, '', ?3, ?3)",
                    rusqlite::params![format!("kind-{kind}"), kind, now],
                )
                .map_err(AppError::from)?;
            }
            assert!(conn
                .execute(
                    "INSERT INTO workspace_projects
                     (id, name, kind, status, created_at, updated_at)
                     VALUES ('kind-music', '非法', 'music', 'active', ?1, ?1)",
                    [now],
                )
                .is_err());
            Ok::<_, AppError>(())
        })
        .unwrap();

    // 重建后的外键真实生效：novel 项目删除时级联清理实例与事项。
    let novel = crate::commands::project_workspace::workspace_project_save_impl(
        &db,
        None,
        "小说项目".into(),
        "novel".into(),
        None,
        None,
        Some("简介".into()),
    )
    .unwrap();
    crate::commands::project_workspace::workspace_instance_save_impl(
        &db,
        &novel.id,
        "items".into(),
        Some("{}".into()),
    )
    .unwrap();
    crate::commands::project_workspace::workspace_item_save_impl(
        &db,
        None,
        novel.id.clone(),
        None,
        "第一章".into(),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    crate::commands::project_workspace::workspace_project_delete_impl(&db, &novel.id).unwrap();
    db.with_read(|conn| {
        for table in ["workspace_instances", "workspace_items"] {
            let left: i64 = conn.query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE project_id = ?1"),
                rusqlite::params![novel.id],
                |r| r.get(0),
            )?;
            assert_eq!(left, 0, "{table} 必须随 novel 项目级联删除");
        }
        Ok::<_, AppError>(())
    })
    .unwrap();

    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

/// v58（B1）：新增小说卷/章两表与索引；升级只加表，不动任何既有行。
/// 同时锁定：章节 volume_id 可为 NULL（未分卷）；删除项目级联清理卷/章；
/// 删除卷级联清理其章节；升级后无外键违例。
#[test]
fn v58_novel_chapter_tables_preserve_existing_rows_and_cascade() {
    let dir = std::env::temp_dir().join(format!("td-mig58-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("t.db");
    let now = "2026-11-16T10:00:00+00:00";
    {
        let conn = Connection::open(&path).unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        // 只应用到 v57（v58 之前最后一条），模拟升级前的真实用户库。
        let idx57 = MIGRATIONS.iter().position(|(v, _)| *v == 57).unwrap();
        apply_migrations(&conn, 0, &MIGRATIONS[..idx57 + 1]).unwrap();

        conn.execute(
                "INSERT INTO workspace_projects
                 (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
                 VALUES ('p-novel', '长篇小说', 'novel', 'active', 'C:/novel', NULL, '简介', ?1, ?1)",
                [now],
            )
            .unwrap();
        conn.execute(
                "INSERT INTO workspace_instances (project_id, active_module, layout_json, last_opened_at)
                 VALUES ('p-novel', 'items', '{\"version\":1}', ?1)",
                [now],
            )
            .unwrap();
        conn.execute(
                "INSERT INTO workspace_items
                 (id, project_id, parent_id, title, stage, status, sort_order, metadata_json,
                  created_at, updated_at)
                 VALUES ('i-1', 'p-novel', NULL, '第一章提纲', 'chapter', 'doing', 0, '{}', ?1, ?1)",
                [now],
            )
            .unwrap();
    }

    let db = Db::open(&path).unwrap();
    db.with_read(|conn| {
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        assert_eq!(
            version,
            MIGRATIONS[MIGRATIONS.len() - 1].0,
            "必须升级到最新版（v58）"
        );

        let tables: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table'
                     AND name IN ('novel_volumes','novel_chapters')",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)?;
        assert_eq!(tables, 2, "v58 必须创建卷、章两张表");

        let indexes: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN
                     ('idx_novel_volumes_project','idx_novel_chapters_project',
                      'idx_novel_chapters_volume')",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)?;
        assert_eq!(indexes, 3, "v58 索引必须全部创建");

        let volumes: i64 = conn
            .query_row("SELECT COUNT(*) FROM novel_volumes", [], |r| r.get(0))
            .map_err(AppError::from)?;
        let chapters: i64 = conn
            .query_row("SELECT COUNT(*) FROM novel_chapters", [], |r| r.get(0))
            .map_err(AppError::from)?;
        assert_eq!((volumes, chapters), (0, 0), "升级不得预置演示数据");

        let project: (String, String, String) = conn.query_row(
            "SELECT name, kind, note FROM workspace_projects WHERE id = 'p-novel'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        assert_eq!(project, ("长篇小说".into(), "novel".into(), "简介".into()));
        let items: i64 = conn
            .query_row("SELECT COUNT(*) FROM workspace_items", [], |r| r.get(0))
            .map_err(AppError::from)?;
        assert_eq!(items, 1, "既有事项不得因 v58 丢行");
        let instances: i64 = conn
            .query_row("SELECT COUNT(*) FROM workspace_instances", [], |r| r.get(0))
            .map_err(AppError::from)?;
        assert_eq!(instances, 1, "既有窗口实例不得因 v58 丢行");

        let fk: i64 = conn
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                r.get(0)
            })
            .map_err(AppError::from)?;
        assert_eq!(fk, 0, "升级后不得存在外键错误");
        Ok::<_, AppError>(())
    })
    .unwrap();

    // 卷 → 章（含未分卷草稿）可写入；删除卷/项目按外键级联。
    db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_volumes (id, project_id, title, sort_order, created_at, updated_at)
                 VALUES ('v-1', 'p-novel', '第一卷', 0, ?1, ?1)",
                [now],
            )?;
            conn.execute(
                "INSERT INTO novel_chapters
                 (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
                 VALUES ('c-1', 'p-novel', 'v-1', '第一章', '正文', 2, 0, ?1, ?1)",
                [now],
            )?;
            conn.execute(
                "INSERT INTO novel_chapters
                 (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
                 VALUES ('c-2', 'p-novel', NULL, '未分卷', '', 0, 0, ?1, ?1)",
                [now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

    db.with_conn(|conn| {
        conn.execute("DELETE FROM novel_volumes WHERE id = 'v-1'", [])?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    db.with_read(|conn| {
        let left: i64 = conn.query_row("SELECT COUNT(*) FROM novel_chapters", [], |r| r.get(0))?;
        assert_eq!(left, 1, "删除卷必须级联删除其章节，未分卷章节保留");
        Ok::<_, AppError>(())
    })
    .unwrap();

    db.with_conn(|conn| {
        conn.execute("DELETE FROM workspace_projects WHERE id = 'p-novel'", [])?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    db.with_read(|conn| {
        let left: i64 = conn.query_row("SELECT COUNT(*) FROM novel_chapters", [], |r| r.get(0))?;
        assert_eq!(left, 0, "删除项目必须级联清理剩余章节");
        let fk: i64 = conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
            r.get(0)
        })?;
        assert_eq!(fk, 0, "级联删除后不得留下外键违例");
        Ok::<_, AppError>(())
    })
    .unwrap();

    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}
