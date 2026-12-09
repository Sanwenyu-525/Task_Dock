//! 项目结构化快照：授权与查询共用只读事务；审阅按本项目关联章节正文计算过期哈希，不导出正文。
use super::super::{
    policy::{read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use crate::agent_access::Principal;
use crate::commands::novel_timeline_scene::{referenced_scenes_in_conn, SceneReferenceTarget};
use crate::db::Db;
use crate::error::AppResult;
use serde_json::{json, Value};

#[derive(Clone, Copy)]
pub enum SnapshotKind {
    StoryPlanning,
    CharacterArc,
    StoryThread,
    Timeline,
    ScenePlanning,
    Continuity,
    Review,
}
impl SnapshotKind {
    pub fn from_cli(sub: &str) -> Option<Self> {
        match sub {
            "planning" => Some(Self::StoryPlanning),
            "arc" => Some(Self::CharacterArc),
            "thread" => Some(Self::StoryThread),
            "timeline" => Some(Self::Timeline),
            "scene" => Some(Self::ScenePlanning),
            "continuity" => Some(Self::Continuity),
            "review" => Some(Self::Review),
            _ => None,
        }
    }
}
pub fn read_project_snapshot(
    db: &Db,
    principal: &Principal,
    project: &str,
    kind: SnapshotKind,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project, DomainKind::Novel, false)?;
        Ok(match kind {
            SnapshotKind::StoryPlanning => json!(
                crate::commands::novel_story_planning::story_planning_snapshot_in_conn(
                    conn, &project
                )?
            ),
            SnapshotKind::CharacterArc => json!(
                crate::commands::novel_arcs_threads::character_arc_snapshot_in_conn(
                    conn, &project
                )?
            ),
            SnapshotKind::StoryThread => json!(
                crate::commands::novel_arcs_threads::story_thread_snapshot_in_conn(conn, &project)?
            ),
            SnapshotKind::Timeline => json!(
                crate::commands::novel_timeline_scene::timeline_snapshot_in_conn(conn, &project)?
            ),
            SnapshotKind::ScenePlanning => json!(
                crate::commands::novel_timeline_scene::scene_planning_snapshot_in_conn(
                    conn, &project
                )?
            ),
            SnapshotKind::Continuity => json!(
                crate::commands::novel_continuity::continuity_versioned_snapshot_in_conn(
                    conn, &project
                )?
            ),
            SnapshotKind::Review => json!(
                crate::commands::novel_revisions::review_snapshot_in_conn(conn, &project)?
            ),
        })
    })
}

pub fn read_character_events(
    db: &Db, principal: &Principal, project: &str, character: &str,
    limit: Option<i64>, offset: Option<i64>,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, principal, project, DomainKind::Novel, false)?;
        crate::commands::novel_timeline_scene::character_events_in_conn(
            conn, &project, character, limit.unwrap_or(25), offset.unwrap_or(0),
        )
    })
}

pub fn read_thread_locations(
    db: &Db,
    principal: &Principal,
    project: &str,
    chapter_id: Option<&str>,
    link_id: Option<&str>,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project, DomainKind::Novel, false)?;
        Ok(json!(
            crate::commands::novel_arcs_threads::story_thread_locations_in_conn(
                conn, &project, chapter_id, link_id,
            )?
        ))
    })
}

pub fn scenes_using_worldview(
    db: &Db, principal: &Principal, project: &str, id: &str, limit: Option<i64>, offset: Option<i64>,
) -> AppResult<Value> {
    scenes_using_reference(db, principal, project, SceneReferenceTarget::Worldview(id), limit, offset)
}

pub fn scenes_using_outline_node(
    db: &Db, principal: &Principal, project: &str, id: &str, limit: Option<i64>, offset: Option<i64>,
) -> AppResult<Value> {
    scenes_using_reference(db, principal, project, SceneReferenceTarget::OutlineNode(id), limit, offset)
}

fn scenes_using_reference(
    db: &Db, principal: &Principal, project: &str, target: SceneReferenceTarget<'_>,
    limit: Option<i64>, offset: Option<i64>,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, principal, project, DomainKind::Novel, false)?;
        referenced_scenes_in_conn(conn, &project, target, limit.unwrap_or(25), offset.unwrap_or(0))
    })
}
