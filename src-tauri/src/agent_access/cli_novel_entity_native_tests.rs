//! 桌面原入口兼容，新增版本前置条件拒绝覆盖CLI已经提交的对象。
use super::*;
use crate::commands::novel_workspace as business;
#[test]
fn entity_native_character_read_and_checked_save_share_cli_version() {
    let (db, p) = fixture("native-character");
    let created = save(
        &db,
        &p,
        "character",
        json!({"name":"甲","notes":"原文"}),
        "native-char-create",
    )
    .unwrap()
    .data;
    let id = created["id"].as_str().unwrap();
    let row = business::novel_character_get_impl(&db, id).unwrap();
    assert_eq!(row.revision, 1);
    let update = |expected| {
        business::novel_character_save_checked_impl(
            &db,
            Some(id.into()),
            "cli-novel".into(),
            "界面修改".into(),
            row.aliases.clone(),
            row.intro.clone(),
            row.appearance.clone(),
            row.background.clone(),
            row.motivation.clone(),
            row.faction.clone(),
            row.status.clone(),
            row.notes.clone(),
            row.tags.clone(),
            None,
            expected,
        )
    };
    let saved = update(Some(1)).unwrap();
    assert_eq!(saved.revision, 2);
    assert_eq!(
        business::novel_character_get_impl(&db, id)
            .unwrap()
            .revision,
        2
    );
    assert!(matches!(update(Some(1)), Err(AppError::Conflict(_))));
    let cli = crate::agent_access::domains::novel::get_character(&db, &p, "cli-novel", id).unwrap();
    assert_eq!(cli["revision"], 2);
    assert_eq!(cli["notes"], "原文");
}
#[test]
fn entity_native_worldview_checked_save_returns_committed_version_and_rejects_stale_create() {
    let (db, p) = fixture("native-worldview");
    let created = save(
        &db,
        &p,
        "worldview",
        json!({"name":"城","kind":"location"}),
        "native-world-create",
    )
    .unwrap()
    .data;
    let id = created["id"].as_str().unwrap();
    assert_eq!(
        business::novel_worldview_get_impl(&db, id)
            .unwrap()
            .revision,
        1
    );
    let update = |expected| {
        business::novel_worldview_save_checked_impl(
            &db,
            Some(id.into()),
            "cli-novel".into(),
            "location".into(),
            "新城".into(),
            "描述".into(),
            vec![],
            None,
            expected,
        )
    };
    assert_eq!(update(Some(1)).unwrap().revision, 2);
    assert!(matches!(update(Some(1)), Err(AppError::Conflict(_))));
    assert_eq!(update(None).unwrap().revision, 3);
    assert!(business::novel_worldview_save_checked_impl(
        &db,
        None,
        "cli-novel".into(),
        "item".into(),
        "过期创建".into(),
        "".into(),
        vec![],
        None,
        Some(8)
    )
    .is_err());
    db.with_read(|c| {
        let n: i64 = c.query_row(
            "SELECT COUNT(*) FROM novel_worldview_entries WHERE project_id='cli-novel'",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(n, 1);
        Ok(())
    })
    .unwrap();
}
