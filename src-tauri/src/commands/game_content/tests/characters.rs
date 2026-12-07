//! character 首类扩展：既有 CRUD / revision / 快照 / 迁移兼容性。
use super::*;
use sha2::{Digest, Sha256};

const CHARACTER_MIGRATION: &str = include_str!("../schema_character.sql");
// 来自角色扩展前的字段顺序与 JSON 约定；不能用当前 DTO 生成此底本。
const LEGACY_SNAPSHOT: &str = r#"{"schemaVersion":1,"objectType":"system","name":"旧系统","summary":"","fields":{"goal":"","experience":"","rules":"","dependencies":"","purpose":"","triggers":"","preconditions":"","stateRules":"","parameters":"","failureCases":"","objective":"","flow":"","entryExit":"","gates":"","rewards":""},"parameters":[]}"#;

fn character_input(project: &str, name: &str) -> GameContentSaveInput {
    GameContentSaveInput {
        fields: GameContentFieldsInput {
            character_role: Some("前排防护".into()),
            character_motivation: Some("保护同伴".into()),
            character_background: Some("旧城守卫".into()),
            ..Default::default()
        },
        ..save_input(project, "character", name)
    }
}

fn create_design_version(db: &Db, object: &GameContentObject) -> GameContentDesignVersion {
    game_content_design_version_create_impl(
        db,
        GameContentDesignVersionInput {
            project_id: object.project_id.clone(),
            object_id: object.id.clone(),
            ..Default::default()
        },
    )
    .unwrap()
}

#[test]
fn character_uses_existing_crud_revision_project_and_archive_guards() {
    let db = memdb();
    let project = make_project(&db, "角色项目", "game");
    let other = make_project(&db, "其他项目", "game");
    let character = game_content_save_impl(&db, character_input(&project.id, "守卫")).unwrap();
    assert_eq!(character.object_type, "character");
    assert_eq!(character.fields.character_role, "前排防护");
    assert_eq!(character.fields.character_motivation, "保护同伴");
    assert_eq!(character.fields.character_background, "旧城守卫");
    let listed =
        game_content_list_impl(&db, &project.id, Some("character".into()), None, None, None)
            .unwrap();
    assert_eq!(listed.total, 1);
    assert_eq!(listed.objects[0].id, character.id);
    assert!(
        game_content_list_impl(&db, &other.id, Some("character".into()), None, None, None)
            .unwrap()
            .objects
            .is_empty()
    );
    let updated = game_content_save_impl(
        &db,
        GameContentSaveInput {
            id: Some(character.id.clone()),
            expected_revision: Some(character.revision),
            ..character_input(&project.id, "资深守卫")
        },
    )
    .unwrap();
    assert_eq!(updated.revision, character.revision + 1);
    assert!(matches!(
        game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(character.id.clone()),
                expected_revision: Some(character.revision),
                ..character_input(&project.id, "过期写入")
            }
        ),
        Err(AppError::Conflict(_))
    ));
    assert!(matches!(
        game_content_save_impl(
            &db,
            GameContentSaveInput {
                id: Some(character.id.clone()),
                expected_revision: Some(updated.revision),
                ..character_input(&other.id, "跨项目写入")
            }
        ),
        Err(AppError::NotFound(_))
    ));
    let item = make_item(&db, &project.id, "角色制作");
    game_content_link_create_impl(
        &db,
        link_input(&project.id, &character.id, "item", &item.id, None),
    )
    .unwrap();
    assert_eq!(
        game_content_link_list_impl(&db, &project.id, &character.id, None, None)
            .unwrap()
            .total,
        1
    );
    workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();
    assert!(game_content_save_impl(&db, character_input(&project.id, "归档写入")).is_err());
    assert_eq!(
        game_content_get_impl(&db, &character.id)
            .unwrap()
            .object
            .name,
        "资深守卫"
    );
}

#[test]
fn character_schema_rejects_cross_type_fields_and_unbounded_text() {
    let db = memdb();
    let project = make_project(&db, "角色字段", "game");
    let mut wrong = character_input(&project.id, "角色");
    wrong.fields.goal = Some("系统字段不能提交给角色".into());
    assert!(matches!(
        game_content_save_impl(&db, wrong),
        Err(AppError::Validation(_))
    ));
    let mut wrong_type = character_input(&project.id, "系统");
    wrong_type.object_type = "system".into();
    assert!(matches!(
        game_content_save_impl(&db, wrong_type),
        Err(AppError::Validation(_))
    ));
    let mut overlong = character_input(&project.id, "过长背景");
    overlong.fields.character_background = Some("中".repeat(4001));
    assert!(matches!(
        game_content_save_impl(&db, overlong),
        Err(AppError::Validation(_))
    ));
    assert_eq!(
        game_content_list_impl(&db, &project.id, None, None, None, None)
            .unwrap()
            .total,
        0
    );
}

#[test]
fn character_relations_are_explicit_and_parent_rules_stay_compatible() {
    let db = memdb();
    let project = make_project(&db, "角色关系", "game");
    let character = game_content_save_impl(&db, character_input(&project.id, "守卫")).unwrap();
    let mechanic =
        game_content_save_impl(&db, save_input(&project.id, "mechanic", "格挡")).unwrap();
    game_content_relation_create_impl(
        &db,
        relation_input(&project.id, &character.id, &mechanic.id, "uses_mechanic"),
    )
    .unwrap();
    assert!(game_content_relation_create_impl(
        &db,
        relation_input(&project.id, &mechanic.id, &character.id, "uses_mechanic")
    )
    .is_err());
    assert!(game_content_relation_create_impl(
        &db,
        relation_input(&project.id, &character.id, &mechanic.id, "appears_in")
    )
    .is_err());
    let mut parent = character_input(&project.id, "错误父级");
    parent.parent_object_id = Some(mechanic.id);
    assert!(game_content_save_impl(&db, parent).is_err());
}

#[test]
fn legacy_object_and_design_json_and_hash_are_byte_identical() {
    let decoded: GameContentDesignSnapshot = serde_json::from_str(LEGACY_SNAPSHOT).unwrap();
    assert_eq!(serde_json::to_string(&decoded).unwrap(), LEGACY_SNAPSHOT);
    let db = memdb();
    let project = make_project(&db, "旧设计兼容", "game");
    let object = game_content_save_impl(&db, save_input(&project.id, "system", "旧系统")).unwrap();
    assert!(!serde_json::to_string(&object)
        .unwrap()
        .contains("characterRole"));
    let version = create_design_version(&db, &object);
    game_content_design_version_approve_impl(&db, &version.id).unwrap();
    let expected_hash = format!("{:x}", Sha256::digest(LEGACY_SNAPSHOT.as_bytes()));
    assert_eq!(version.content_hash, expected_hash);
    assert_eq!(
        serde_json::to_string(&version.content).unwrap(),
        LEGACY_SNAPSHOT
    );
    let (_, _, live_hash) = db
        .with_read(|conn| current_design_binding_in_conn(conn, &project.id, &object.id))
        .unwrap();
    assert_eq!(
        live_hash, expected_hash,
        "旧批准基线不得因增加角色字段而过期"
    );
}

#[test]
fn character_design_versions_snapshot_restore_and_preserve_approved_history() {
    let db = memdb();
    let project = make_project(&db, "角色设计版本", "game");
    let object = game_content_save_impl(&db, character_input(&project.id, "守卫")).unwrap();
    let version = create_design_version(&db, &object);
    game_content_design_version_approve_impl(&db, &version.id).unwrap();
    let mut input = character_input(&project.id, "守卫");
    input.id = Some(object.id.clone());
    input.expected_revision = Some(object.revision);
    input.fields.character_motivation = Some("调查失踪事件".into());
    let updated = game_content_save_impl(&db, input).unwrap();
    let (_, _, changed_hash) = db
        .with_read(|conn| current_design_binding_in_conn(conn, &project.id, &object.id))
        .unwrap();
    assert_ne!(changed_hash, version.content_hash);
    let restored = game_content_design_version_restore_impl(
        &db,
        GameContentDesignRestoreInput {
            id: version.id.clone(),
            expected_revision: Some(updated.revision),
        },
    )
    .unwrap();
    assert_eq!(restored.object.fields.character_motivation, "保护同伴");
    assert_eq!(
        restored.version.content.fields.character_background,
        "旧城守卫"
    );
    let all =
        game_content_design_version_list_impl(&db, &project.id, &object.id, None, None).unwrap();
    let original = all
        .versions
        .iter()
        .find(|row| row.id == version.id)
        .unwrap();
    assert_eq!(original.content_hash, version.content_hash);
    assert_eq!(original.status, "approved");
    assert_eq!(original.content.fields.character_motivation, "保护同伴");
}

#[test]
fn character_backup_roundtrips_fields_links_and_approved_design() {
    let db = memdb();
    let project = make_project(&db, "角色备份", "game");
    let object = game_content_save_impl(&db, character_input(&project.id, "守卫")).unwrap();
    let item = make_item(&db, &project.id, "角色制作");
    game_content_link_create_impl(
        &db,
        link_input(&project.id, &object.id, "item", &item.id, None),
    )
    .unwrap();
    let version = create_design_version(&db, &object);
    game_content_design_version_approve_impl(&db, &version.id).unwrap();
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let dir = temp_dir("character-backup");
        let target = dir.join("backup.json");
        write_bundle(&db, BackupSources::default(), &target, kind).unwrap();
        let read = read_bundle(&target, &dir.join("staging")).unwrap();
        let dst = memdb();
        let parsed = validate_bundle(&dst, &read.data, &read.rows_dir).unwrap();
        import_parsed_with(
            &dst,
            parsed,
            &ImportOptions {
                allow_extended: true,
                commit_marker: None,
            },
        )
        .unwrap();
        let restored = game_content_get_impl(&dst, &object.id).unwrap();
        assert_eq!(restored.object.fields.character_role, "前排防护");
        assert_eq!(restored.object.fields.character_motivation, "保护同伴");
        assert_eq!(restored.object.fields.character_background, "旧城守卫");
        assert_eq!(
            game_content_link_list_impl(&dst, &project.id, &object.id, None, None)
                .unwrap()
                .total,
            1
        );
        let versions =
            game_content_design_version_list_impl(&dst, &project.id, &object.id, None, None)
                .unwrap();
        assert_eq!(versions.versions[0].content_hash, version.content_hash);
        assert_eq!(versions.versions[0].status, "approved");
        std::fs::remove_dir_all(dir).unwrap();
    }
}

fn before_character_migration() -> rusqlite::Connection {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", true).unwrap();
    let migrations: Vec<_> = crate::db::MIGRATIONS
        .as_slice()
        .iter()
        .copied()
        .filter(|(version, _)| *version < 151)
        .collect();
    crate::db::apply_migrations(&conn, 0, &migrations).unwrap();
    conn.execute_batch("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
        VALUES('p','旧游戏','game','active','old','old');
      INSERT INTO game_content_objects(id,project_id,object_type,name,created_at,updated_at)
        VALUES('o','p','system','旧系统','old','old');
      INSERT INTO game_systems(object_id,project_id,goal,updated_at) VALUES('o','p','保留设计','old');
      INSERT INTO workspace_items(id,project_id,title,created_at,updated_at) VALUES('i','p','旧事项','old','old');
      INSERT INTO game_content_item_links(id,project_id,object_id,item_id,created_at,updated_at)
        VALUES('link','p','o','i','old','old');").unwrap();
    conn.execute("INSERT INTO game_design_versions(id,project_id,object_id,version_no,content_json,content_hash,created_at,updated_at)
        VALUES('v','p','o',1,?1,?2,'old','old')", params![LEGACY_SNAPSHOT, format!("{:x}", Sha256::digest(LEGACY_SNAPSHOT))]).unwrap();
    conn
}

#[test]
fn character_migration_preserves_existing_design_and_links_with_foreign_keys_enabled() {
    let conn = before_character_migration();
    crate::db::apply_migrations(&conn, 150, &[(151, CHARACTER_MIGRATION)]).unwrap();
    let old: (String, i64, String) = conn
        .query_row(
            "SELECT object_type,revision,updated_at FROM game_content_objects WHERE id='o'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(old, ("system".into(), 1, "old".into()));
    assert_eq!(
        conn.query_row(
            "SELECT goal FROM game_systems WHERE object_id='o'",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "保留设计"
    );
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM game_content_item_links WHERE id='link'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(
        conn.query_row(
            "SELECT content_json FROM game_design_versions WHERE id='v'",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        LEGACY_SNAPSHOT
    );
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        0
    );
    assert!(BACKUP_TABLES
        .iter()
        .any(|rule| rule.table == "game_characters"));
    conn.execute("INSERT INTO game_content_objects(id,project_id,object_type,name,created_at,updated_at) VALUES('c','p','character','新角色','now','now')", []).unwrap();
    assert!(conn.execute("INSERT INTO game_content_objects(id,project_id,object_type,name,created_at,updated_at) VALUES('bad','p','invalid','错误','now','now')", []).is_err());
}

#[test]
fn character_migration_failure_rolls_back_schema_rows_links_and_user_version() {
    let conn = before_character_migration();
    let version: i64 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap();
    let broken = format!("{CHARACTER_MIGRATION}\nINSERT INTO missing_v151_table VALUES(1);");
    assert!(crate::db::apply_migrations(&conn, version, &[(151, &broken)]).is_err());
    assert_eq!(
        conn.pragma_query_value::<i64, _>(None, "user_version", |row| row.get(0))
            .unwrap(),
        version
    );
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM game_content_item_links WHERE id='link'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(
        conn.query_row(
            "SELECT content_json FROM game_design_versions WHERE id='v'",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        LEGACY_SNAPSHOT
    );
    assert!(conn.execute("INSERT INTO game_content_objects(id,project_id,object_type,name,created_at,updated_at) VALUES('c','p','character','角色','now','now')", []).is_err());
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE name='game_characters'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}
