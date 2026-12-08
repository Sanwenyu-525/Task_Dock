use super::*;
use crate::commands::{novel_story_planning as planning, project_workspace as workspace};
use serde_json::Value;

mod safety;

struct Fixture {
    db: Db,
    project: String,
    other: String,
    node: String,
    child: String,
    plotline: String,
    chapter: String,
}
impl Fixture {
    fn new() -> Self {
        let db = Db::open_in_memory().unwrap();
        let project = workspace::workspace_project_save_impl(
            &db,
            None,
            "删除关联".into(),
            "novel".into(),
            None,
            None,
            None,
        )
        .unwrap()
        .id;
        let other = workspace::workspace_project_save_impl(
            &db,
            None,
            "其他小说".into(),
            "novel".into(),
            None,
            None,
            None,
        )
        .unwrap()
        .id;
        let chapter = workspace::novel_chapter_save_impl(
            &db,
            None,
            project.clone(),
            None,
            "保留章节".into(),
            None,
        )
        .unwrap()
        .id;
        workspace::novel_chapter_save_content_impl(
            &db,
            &chapter,
            "不得因规划删除而变化的正文".into(),
        )
        .unwrap();
        let other_chapter = workspace::novel_chapter_save_impl(
            &db,
            None,
            other.clone(),
            None,
            "其他章节".into(),
            None,
        )
        .unwrap()
        .id;
        let make_node = |title: &str, parent_id| {
            planning::outline_node_save_impl(
                &db,
                &project,
                None,
                NovelOutlineNodeDraft {
                    parent_id,
                    node_kind: "beat".into(),
                    title: title.into(),
                    summary: "保留计划说明".into(),
                    status: "planned".into(),
                    target_chapter_id: Some(chapter.clone()),
                    sort_order: 0,
                },
            )
            .unwrap()
            .id
        };
        let node = make_node("父节点", None);
        let child = make_node("后代节点", Some(node.clone()));
        let plotline = planning::plotline_save_impl(
            &db,
            &project,
            None,
            NovelPlotlineDraft {
                name: "主线".into(),
                kind: "main".into(),
                core_question: "核心问题".into(),
                summary: "主线说明".into(),
                status: "active".into(),
                sort_order: 0,
            },
        )
        .unwrap()
        .id;
        planning::node_plotlines_set_impl(&db, &project, &child, vec![plotline.clone()]).unwrap();
        db.with_transaction(|conn| {
            for (id, owner, chapter_id) in [("s1", &project, &chapter), ("s2", &project, &chapter), ("other-scene", &other, &other_chapter)] {
                conn.execute("INSERT INTO novel_scene_plans(id,project_id,chapter_id,title,summary,created_at,updated_at) VALUES(?1,?2,?3,?1,'场景原说明','same-time','same-time')", params![id,owner,chapter_id])?;
            }
            for (id, owner) in [("e1", &project), ("e2", &project), ("other-event", &other)] {
                conn.execute("INSERT INTO novel_timeline_events(id,project_id,title,summary,created_at,updated_at) VALUES(?1,?2,?1,'事件原说明','same-time','same-time')", params![id,owner])?;
            }
            conn.execute("INSERT INTO novel_story_threads(id,project_id,thread_kind,title,created_at,updated_at) VALUES('thread',?1,'clue','保留线索','same-time','same-time')", [&project])?;
            conn.execute("INSERT INTO novel_story_thread_links(id,project_id,thread_id,role,target_type,target_id,note,created_at) VALUES('evidence',?1,'thread','evidence','plotline',?2,'历史证据正文','same-time')", params![project,plotline])?;
            Ok(())
        }).unwrap();
        Self {
            db,
            project,
            other,
            node,
            child,
            plotline,
            chapter,
        }
    }
    fn target_id(&self, target: ReferenceTarget) -> &str {
        match target {
            ReferenceTarget::Outline => &self.node,
            ReferenceTarget::Plotline => &self.plotline,
        }
    }
    fn link(
        &self,
        scene: bool,
        owner: &str,
        target: ReferenceTarget,
        entity: &str,
        id: &str,
        project: &str,
    ) {
        let (table, column) = if scene {
            ("novel_scene_links", "scene_id")
        } else {
            ("novel_timeline_event_links", "event_id")
        };
        self.db.with_transaction(|conn| {
            conn.execute(&format!("INSERT INTO {table}(id,project_id,{column},entity_type,entity_id,role,note,created_at) VALUES(?1,?2,?3,?4,?5,'关联角色','关联原备注','same-time')"), params![id,project,owner,target.query_parts().1,entity])?;
            Ok(())
        }).unwrap();
    }
    fn preview(&self, target: ReferenceTarget) -> Value {
        self.db
            .with_read(|conn| match target {
                ReferenceTarget::Outline => {
                    planning::outline_delete_impact_in_conn(conn, &self.project, &self.node)
                }
                ReferenceTarget::Plotline => {
                    planning::plotline_delete_impact_in_conn(conn, &self.project, &self.plotline)
                }
            })
            .unwrap()
    }
    fn delete(&self, target: ReferenceTarget, hash: Option<&str>) -> AppResult<()> {
        let actor = Principal::local(crate::agent_access::Source::Ui);
        self.db.with_transaction(|conn| match target {
            ReferenceTarget::Outline => planning::outline_delete_checked_in_conn(
                conn,
                &self.project,
                &self.node,
                true,
                None,
                hash,
                &actor,
            ),
            ReferenceTarget::Plotline => planning::plotline_delete_in_conn(
                conn,
                &self.project,
                &self.plotline,
                None,
                hash,
                &actor,
            ),
        })
    }
    fn revisions(&self) -> (i64, i64, i64, i64) {
        self.db
            .with_read(|conn| {
                Ok((
                    planning::outline_revision_in_conn(conn, &self.project)?,
                    planning::plotline_revision_in_conn(conn, &self.project)?,
                    timeline::scene_revision_in_conn(conn, &self.project)?,
                    timeline::timeline_revision_in_conn(conn, &self.project)?,
                ))
            })
            .unwrap()
    }
    fn count(&self, table: &str, project: &str) -> i64 {
        self.db
            .with_read(|conn| {
                Ok(conn.query_row(
                    &format!("SELECT COUNT(*) FROM {table} WHERE project_id=?1"),
                    [project],
                    |r| r.get(0),
                )?)
            })
            .unwrap()
    }
}

#[test]
fn outline_subtree_delete_detaches_current_references_once_and_preserves_objects() {
    let f = Fixture::new();
    for (scene, owner, entity, id) in [
        (true, "s1", &f.node, "s-root"),
        (true, "s1", &f.child, "s-child"),
        (true, "s2", &f.child, "s-second"),
        (false, "e1", &f.node, "e-root"),
        (false, "e1", &f.child, "e-child"),
    ] {
        f.link(
            scene,
            owner,
            ReferenceTarget::Outline,
            entity,
            id,
            &f.project,
        );
    }
    f.link(
        true,
        "s1",
        ReferenceTarget::Plotline,
        &f.plotline,
        "s-unrelated",
        &f.project,
    );
    f.link(
        true,
        "other-scene",
        ReferenceTarget::Outline,
        &f.node,
        "other-link",
        &f.other,
    );
    let before = f.revisions();
    let preview = f.preview(ReferenceTarget::Outline);
    assert_eq!(preview["impact"]["sceneLinksRemoved"], 3);
    assert_eq!(preview["impact"]["eventLinksRemoved"], 2);
    assert_eq!(preview["impact"]["scenesTouched"], 2);
    assert_eq!(preview["impact"]["timelineEventsTouched"], 1);
    assert_eq!(preview["currentReferences"]["scenes"][0]["title"], "s1");
    assert_eq!(
        preview["currentReferences"]["sceneLinks"][0]["role"],
        "关联角色"
    );
    assert_eq!(f.revisions(), before, "预览不得创建或推进版本");
    f.delete(ReferenceTarget::Outline, preview["previewHash"].as_str())
        .unwrap();
    assert_eq!(
        f.revisions(),
        (before.0 + 1, before.1 + 1, before.2 + 1, before.3 + 1)
    );
    assert_eq!(f.count("novel_scene_links", &f.project), 1);
    assert_eq!(f.count("novel_timeline_event_links", &f.project), 0);
    assert_eq!(f.count("novel_scene_links", &f.other), 1);
    assert_eq!(f.count("novel_scene_plans", &f.project), 2);
    assert_eq!(f.count("novel_timeline_events", &f.project), 2);
    assert_eq!(
        workspace::novel_chapter_get_impl(&f.db, &f.chapter)
            .unwrap()
            .content,
        "不得因规划删除而变化的正文"
    );
    assert_eq!(f.count("novel_story_thread_links", &f.project), 1);
    let scene =
        f.db.with_read(|conn| timeline::scene_detail_in_conn(conn, &f.project, "s1"))
            .unwrap();
    assert_eq!(scene["revision"], before.2 + 1);
    assert_eq!(scene["summary"], "场景原说明");
    assert_eq!(scene["links"].as_array().unwrap().len(), 1);
}

#[test]
fn plotline_delete_detaches_current_links_but_preserves_weak_evidence_and_plan_text() {
    let f = Fixture::new();
    for (scene, owner, id) in [
        (true, "s1", "s1-plot"),
        (true, "s2", "s2-plot"),
        (false, "e1", "e1-plot"),
        (false, "e2", "e2-plot"),
    ] {
        f.link(
            scene,
            owner,
            ReferenceTarget::Plotline,
            &f.plotline,
            id,
            &f.project,
        );
    }
    f.link(
        false,
        "e1",
        ReferenceTarget::Outline,
        &f.node,
        "event-unrelated",
        &f.project,
    );
    let before = f.revisions();
    let preview = f.preview(ReferenceTarget::Plotline);
    assert_eq!(preview["impact"]["sceneLinksRemoved"], 2);
    assert_eq!(preview["impact"]["eventLinksRemoved"], 2);
    assert_eq!(preview["impact"]["weakThreadLinksPreserved"], 1);
    f.delete(ReferenceTarget::Plotline, preview["previewHash"].as_str())
        .unwrap();
    assert_eq!(
        f.revisions(),
        (before.0 + 1, before.1 + 1, before.2 + 1, before.3 + 1)
    );
    assert_eq!(f.count("novel_scene_links", &f.project), 0);
    assert_eq!(f.count("novel_timeline_event_links", &f.project), 1);
    assert_eq!(f.count("novel_outline_nodes", &f.project), 2);
    let evidence: String =
        f.db.with_read(|conn| {
            Ok(conn.query_row(
                "SELECT note FROM novel_story_thread_links WHERE id='evidence'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(evidence, "历史证据正文");
    let event =
        f.db.with_read(|conn| {
            timeline::timeline_detail_in_conn(
                conn,
                &f.project,
                timeline::TimelineResourceKind::Event,
                "e1",
            )
        })
        .unwrap();
    assert_eq!(event["revision"], before.3 + 1);
    assert_eq!(event["summary"], "事件原说明");
}

#[test]
fn deletion_without_current_links_does_not_touch_scene_or_timeline_versions() {
    for target in [ReferenceTarget::Outline, ReferenceTarget::Plotline] {
        let f = Fixture::new();
        let before = f.revisions();
        let preview = f.preview(target);
        assert!(preview["currentReferences"]["sceneRevision"].is_null());
        assert!(preview["currentReferences"]["timelineRevision"].is_null());
        f.delete(target, None).unwrap();
        let after = f.revisions();
        assert_eq!((after.2, after.3), (before.2, before.3));
    }
}
