//! 事件、硬关系、呈现和关联共享项目版本，保护整张时间图。
use super::*;
use crate::agent_access::{
    domains::revision::{bump_revision_from, read_revision_snapshot},
    Principal,
};
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum TimelineResourceKind {
    Event,
    Relation,
    Presentation,
}
impl TimelineResourceKind {
    pub fn from_cli(group: &str) -> Option<Self> {
        match group {
            "timeline-event" => Some(Self::Event),
            "timeline-relation" => Some(Self::Relation),
            "event-presentation" => Some(Self::Presentation),
            _ => None,
        }
    }
    pub fn operation(self) -> &'static str {
        match self {
            Self::Event => "novel.timeline_event",
            Self::Relation => "novel.timeline_relation",
            Self::Presentation => "novel.event_presentation",
        }
    }
    pub fn flag(self) -> &'static str {
        match self {
            Self::Event => "--event-id",
            Self::Relation => "--relation-id",
            Self::Presentation => "--presentation-id",
        }
    }
}
pub fn timeline_revision_in_conn(conn: &Connection, project: &str) -> AppResult<i64> {
    Ok(read_revision_snapshot(conn, "novel.timeline", project, "")?.revision)
}
pub fn check_timeline_expected(
    conn: &Connection,
    project: &str,
    expected: Option<i64>,
) -> AppResult<()> {
    let actual = timeline_revision_in_conn(conn, project)?;
    if expected.is_some_and(|v| v != actual) {
        return Err(AppError::Conflict(
            "时间线事件、关系、呈现或关联已变化，请重新读取后确认".into(),
        ));
    }
    Ok(())
}
pub fn touch_timeline(conn: &Connection, project: &str, actor: &Principal) -> AppResult<i64> {
    bump_revision_from(conn, "novel.timeline", project, None, actor, "", "", "")
}
pub(super) fn strict_timeline_id(value: Option<String>) -> AppResult<Option<String>> {
    value
        .map(|s| {
            let id = s.trim();
            if id.is_empty() {
                Err(AppError::Validation(
                    "引用ID不能为空；无引用请传null".into(),
                ))
            } else {
                Ok(id.to_string())
            }
        })
        .transpose()
}
pub enum TimelineReferenceTarget<'a> {
    Chapter(&'a str),
    Volume(&'a str),
    Scene(&'a str),
}
/// 外层删除会级联删除或解除呈现场景引用；版本必须一同提交或回滚。
pub fn note_timeline_reference_delete(
    conn: &Connection,
    project: &str,
    target: TimelineReferenceTarget<'_>,
    actor: &Principal,
) -> AppResult<()> {
    let (id, clause) = match target {
        TimelineReferenceTarget::Chapter(id) => (id, "chapter_id=?2"),
        TimelineReferenceTarget::Volume(id) => (
            id,
            "chapter_id IN(SELECT id FROM novel_chapters WHERE project_id=?1 AND volume_id=?2)",
        ),
        TimelineReferenceTarget::Scene(id) => (id, "scene_id=?2"),
    };
    let affected:bool=conn.query_row(&format!("SELECT EXISTS(SELECT 1 FROM novel_event_presentations WHERE project_id=?1 AND ({clause}))"),params![project,id],|r|r.get(0))?;
    if affected {
        touch_timeline(conn, project, actor)?;
    }
    Ok(())
}
