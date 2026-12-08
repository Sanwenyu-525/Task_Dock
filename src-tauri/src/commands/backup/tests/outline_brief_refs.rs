use super::*;
use crate::commands::{novel_story_planning as planning, project_workspace};
use planning::brief_references::{outline_brief_refs_list_impl, outline_brief_refs_save_impl};

#[test]
fn outline_brief_refs_and_cleared_version_survive_full_and_quick_restore() {
    let db = memdb();
    let project = project_workspace::workspace_project_save_impl(
        &db,
        None,
        "大纲企划依据备份".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let save_brief = |theme: &str| {
        let draft =
            serde_json::from_value(json!({ "title": "旧地图", "theme": theme, "status": "draft" }))
                .unwrap();
        planning::story_brief_save_impl(&db, &project, draft).unwrap();
    };
    let node = |title: &str| {
        let draft = serde_json::from_value(
            json!({ "title": title, "nodeKind": "beat", "status": "planned", "sortOrder": 0 }),
        )
        .unwrap();
        planning::outline_node_save_impl(&db, &project, None, draft)
            .unwrap()
            .id
    };
    save_brief("保守秘密");
    let active = node("渡口承诺");
    let cleared = node("删掉采用关系");
    let brief = outline_brief_refs_list_impl(&db, &project, None, None)
        .unwrap()
        .brief_revision;
    for id in [&active, &cleared] {
        outline_brief_refs_save_impl(&db, &project, id, vec!["theme".into()], brief, 0).unwrap();
    }
    outline_brief_refs_save_impl(&db, &project, &cleared, vec![], brief, 1).unwrap();
    save_brief("公开秘密须付出代价");
    let expected = serde_json::to_value(
        outline_brief_refs_list_impl(&db, &project, Some(&active), None).unwrap(),
    )
    .unwrap();
    assert_eq!(expected["nodes"][0]["fields"][0]["stale"], true);

    let root = temp_dir("v155-outline-brief");
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let bundle = root.join(format!("{}.jsonl", kind.as_str()));
        let written = write_bundle(&db, BackupSources::default(), &bundle, kind).unwrap();
        assert_eq!(
            written.counts["novel_outline_brief_ref_versions"].as_u64(),
            Some(2)
        );
        assert_eq!(written.counts["novel_outline_brief_refs"].as_u64(), Some(1));
        let target_root = root.join(kind.as_str());
        std::fs::create_dir(&target_root).unwrap();
        let target_path = target_root.join("task-dock.db");
        let target = Db::open(&target_path).unwrap();
        let options = RestoreOptions {
            allow_partial: kind == BackupKind::Quick,
            ..Default::default()
        };
        assert_eq!(
            restore_bundle(&target_root, &target, &bundle, &options)
                .unwrap()
                .state,
            RestoreState::Completed
        );
        drop(target);
        let reopened = Db::open(&target_path).unwrap();
        let restored =
            outline_brief_refs_list_impl(&reopened, &project, Some(&active), None).unwrap();
        assert_eq!(serde_json::to_value(restored).unwrap(), expected);
        let removed =
            outline_brief_refs_list_impl(&reopened, &project, Some(&cleared), None).unwrap();
        assert_eq!(removed.nodes[0].refs_version, 2);
        assert!(removed.nodes[0].fields.is_empty());
    }
    std::fs::remove_dir_all(root).unwrap();
}
