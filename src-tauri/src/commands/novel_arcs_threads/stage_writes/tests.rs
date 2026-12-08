use super::*;
use crate::agent_access::{domains::novel as agent_novel, store::NoGuard, Principal, Source};
use crate::commands::{novel_workspace as relations, project_workspace as projects};

struct Fixture {
    db: Db,
    project: String,
    from: String,
    to: String,
    relation: String,
}

impl Fixture {
    fn new() -> Self {
        let db = Db::open_in_memory().unwrap();
        let project = projects::workspace_project_save_impl(
            &db,
            None,
            "当前关系事实".into(),
            "novel".into(),
            None,
            None,
            None,
        )
        .unwrap()
        .id;
        let from = uuid::Uuid::new_v4().to_string();
        let to = uuid::Uuid::new_v4().to_string();
        db.with_transaction(|conn| {
            for (id, name) in [(&from, "甲"), (&to, "乙")] {
                conn.execute(
                    "INSERT INTO novel_characters (id,project_id,name,created_at,updated_at)
                    VALUES (?1,?2,?3,?4,?4)",
                    params![id, project, name, now_iso()],
                )?;
            }
            Ok(())
        })
        .unwrap();
        let relation = relations::novel_character_relation_save_impl(
            &db,
            None,
            project.clone(),
            from.clone(),
            to.clone(),
            "friend".into(),
            "原关系说明".into(),
        )
        .unwrap()
        .id;
        Self {
            db,
            project,
            from,
            to,
            relation,
        }
    }

    fn relation(&self) -> relations::NovelCharacterRelation {
        self.db
            .with_read(|conn| {
                relations::read_relation_in_project(conn, &self.project, &self.relation)
            })
            .unwrap()
    }

    fn save(
        &self,
        id: Option<String>,
        draft: NovelRelationStageDraft,
        expected: Option<i64>,
    ) -> AppResult<NovelRelationStage> {
        relation_stage_save_checked_impl(
            &self.db,
            &self.project,
            &self.relation,
            id,
            draft,
            expected,
        )
    }

    fn direct(&self, kind: &str, to: &str) -> AppResult<relations::NovelCharacterRelation> {
        relations::novel_character_relation_save_checked_impl(
            &self.db,
            Some(self.relation.clone()),
            self.project.clone(),
            self.from.clone(),
            to.into(),
            kind.into(),
            "更新说明".into(),
            Some(self.relation().revision),
        )
    }
}

fn draft(kind: &str, current: bool) -> NovelRelationStageDraft {
    NovelRelationStageDraft {
        label: format!("{kind} 阶段"),
        relation_type: kind.into(),
        change_reason: "作者确认".into(),
        chapter_id: None,
        scene_id: None,
        start_event_id: None,
        end_event_id: None,
        effective_from: "战前".into(),
        effective_to: "战后".into(),
        is_current: current,
        sort_order: 0,
    }
}

#[test]
fn selecting_current_stage_updates_the_parent_and_actor_once_without_rewriting_history() {
    assert_eq!(relations::RELATION_TYPES, RELATION_TYPES);
    let f = Fixture::new();
    let first = f.save(None, draft("friend", true), None).unwrap();
    let parent_before = f.relation();
    let actor = Principal::local(Source::Cli);
    let second =
        f.db.with_transaction(|conn| {
            relation_stage_save_in_conn(
                conn,
                &f.project,
                &f.relation,
                None,
                draft("enemy", true),
                None,
                &actor,
            )
        })
        .unwrap();
    let parent = f.relation();
    assert_eq!(parent.relation_type, "enemy");
    assert_eq!(parent.from_character_id, f.from);
    assert_eq!(parent.to_character_id, f.to);
    assert_eq!(parent.description, "原关系说明");
    assert_eq!(parent.revision, parent_before.revision + 1);
    let listed =
        relations::novel_character_relation_list_impl(&f.db, &f.project, Some(&f.to)).unwrap();
    assert_eq!(listed[0].relation_type, "enemy");
    assert_eq!(listed[0].id, f.relation);
    let stages = character_arc_snapshot_impl(&f.db, &f.project)
        .unwrap()
        .relation_stages;
    let old = stages.iter().find(|row| row.id == first.id).unwrap();
    assert!(!old.is_current);
    assert_eq!(old.relation_type, first.relation_type);
    assert_eq!(old.change_reason, first.change_reason);
    assert_eq!(old.effective_from, first.effective_from);
    assert_eq!(old.effective_to, first.effective_to);
    assert_eq!(old.revision, first.revision + 1);
    assert!(
        stages
            .iter()
            .find(|row| row.id == second.id)
            .unwrap()
            .is_current
    );
    let source: String = f.db.with_read(|conn| Ok(conn.query_row(
        "SELECT source FROM agent_resource_revisions WHERE resource_kind='novel.character_relation' AND resource_id=?1",
        [&f.relation], |row| row.get(0),
    )?)).unwrap();
    assert_eq!(source, "cli");
    f.save(
        Some(second.id),
        draft("family", true),
        Some(second.revision),
    )
    .unwrap();
    assert_eq!(f.relation().relation_type, "family");
    assert_eq!(f.relation().revision, parent.revision + 1);
}

#[test]
fn clearing_or_deleting_current_keeps_last_type_and_never_promotes_history() {
    let f = Fixture::new();
    let historical = f.save(None, draft("friend", false), None).unwrap();
    let current = f.save(None, draft("enemy", true), None).unwrap();
    f.save(
        Some(historical.id),
        draft("family", false),
        Some(historical.revision),
    )
    .unwrap();
    assert_eq!(f.relation().relation_type, "enemy");
    f.save(
        Some(current.id),
        draft("enemy", false),
        Some(current.revision),
    )
    .unwrap();
    assert_eq!(f.relation().relation_type, "enemy");
    assert!(character_arc_snapshot_impl(&f.db, &f.project)
        .unwrap()
        .relation_stages
        .iter()
        .all(|row| !row.is_current));
    // 没有当前阶段时仍允许直接修改类型；历史阶段继续保留原事实。
    assert_eq!(f.direct("lover", &f.to).unwrap().relation_type, "lover");
    let current = f.save(None, draft("mentor", true), None).unwrap();
    let before = f.relation().revision;
    relation_stage_delete_checked_impl(&f.db, &f.project, &current.id, Some(current.revision))
        .unwrap();
    assert_eq!(f.relation().relation_type, "mentor");
    assert_eq!(f.relation().revision, before + 1);
    let stages = character_arc_snapshot_impl(&f.db, &f.project)
        .unwrap()
        .relation_stages;
    assert!(stages.iter().all(|row| !row.is_current));
    assert!(stages.iter().any(|row| row.relation_type == "family"));
}

#[test]
fn direct_ui_and_cli_edits_cannot_disagree_with_current_or_reassign_its_history() {
    let f = Fixture::new();
    // 无阶段的合法方向调整继续可用。
    relations::novel_character_relation_save_impl(
        &f.db,
        Some(f.relation.clone()),
        f.project.clone(),
        f.to.clone(),
        f.from.clone(),
        "other".into(),
        String::new(),
    )
    .unwrap();
    relations::novel_character_relation_save_impl(
        &f.db,
        Some(f.relation.clone()),
        f.project.clone(),
        f.from.clone(),
        f.to.clone(),
        "friend".into(),
        String::new(),
    )
    .unwrap();
    let stage = f.save(None, draft("enemy", true), None).unwrap();
    let parent = f.relation();
    assert!(matches!(
        f.direct("friend", &f.to),
        Err(AppError::Conflict(_))
    ));
    let actor = Principal::local(Source::Cli);
    let input = agent_novel::SaveRelationInput {
        id: Some(f.relation.clone()),
        from_character_id: None,
        to_character_id: None,
        relation_type: Some("friend".into()),
        description: None,
        expected_revision: Some(parent.revision),
    };
    assert!(matches!(
        agent_novel::save_relation(
            &f.db,
            &actor,
            &f.project,
            input,
            &uuid::Uuid::new_v4().to_string(),
            &NoGuard
        ),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(f.relation().revision, parent.revision);
    assert!(matches!(
        relations::novel_character_relation_save_impl(
            &f.db,
            Some(f.relation.clone()),
            f.project.clone(),
            f.to.clone(),
            f.from.clone(),
            "enemy".into(),
            String::new()
        ),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(f.direct("enemy", &f.to).unwrap().description, "更新说明");
    let unchanged = character_arc_snapshot_impl(&f.db, &f.project)
        .unwrap()
        .relation_stages;
    assert_eq!(unchanged[0].id, stage.id);
    assert_eq!(unchanged[0].relation_type, "enemy");
    assert_eq!(unchanged[0].revision, stage.revision);
    // 取消当前后历史仍禁止改挂人物或反转方向。
    f.save(Some(stage.id), draft("enemy", false), Some(stage.revision))
        .unwrap();
    assert!(matches!(
        relations::novel_character_relation_save_impl(
            &f.db,
            Some(f.relation.clone()),
            f.project.clone(),
            f.to.clone(),
            f.from.clone(),
            "enemy".into(),
            String::new()
        ),
        Err(AppError::Conflict(_))
    ));
}

#[test]
fn conflicting_existing_relation_rolls_back_the_stage_switch_and_all_versions() {
    let f = Fixture::new();
    let first = f.save(None, draft("friend", true), None).unwrap();
    relations::novel_character_relation_save_impl(
        &f.db,
        None,
        f.project.clone(),
        f.from.clone(),
        f.to.clone(),
        "enemy".into(),
        "独立关系".into(),
    )
    .unwrap();
    let before = f.relation();
    assert!(matches!(
        f.save(None, draft("enemy", true), None),
        Err(AppError::Conflict(_))
    ));
    let after = f.relation();
    assert_eq!(after.relation_type, "friend");
    assert_eq!(after.revision, before.revision);
    let stages = character_arc_snapshot_impl(&f.db, &f.project)
        .unwrap()
        .relation_stages;
    assert_eq!(stages.len(), 1);
    assert_eq!(stages[0].id, first.id);
    assert!(stages[0].is_current);
    assert_eq!(stages[0].revision, first.revision);
}

#[test]
fn legacy_mismatch_is_repaired_only_when_author_saves_current_and_guards_still_apply() {
    let f = Fixture::new();
    let stage = f.save(None, draft("enemy", true), None).unwrap();
    f.db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_character_relations SET relation_type='friend' WHERE id=?1",
            [&f.relation],
        )?;
        Ok(())
    })
    .unwrap();
    let before = f.relation().revision;
    assert_eq!(
        character_arc_snapshot_impl(&f.db, &f.project)
            .unwrap()
            .relation_stages[0]
            .relation_type,
        "enemy"
    );
    assert_eq!(f.relation().relation_type, "friend", "只读不静默改旧数据");
    let repaired = f
        .save(
            Some(stage.id.clone()),
            draft("enemy", true),
            Some(stage.revision),
        )
        .unwrap();
    assert_eq!(f.relation().relation_type, "enemy");
    assert_eq!(f.relation().revision, before + 1);
    assert!(matches!(
        f.save(
            Some(stage.id.clone()),
            draft("family", true),
            Some(stage.revision)
        ),
        Err(AppError::Conflict(_))
    ));
    projects::workspace_project_set_status_impl(&f.db, &f.project, "archived".into()).unwrap();
    assert!(f
        .save(
            Some(stage.id),
            draft("family", true),
            Some(repaired.revision)
        )
        .is_err());
    assert_eq!(f.relation().relation_type, "enemy");
}
