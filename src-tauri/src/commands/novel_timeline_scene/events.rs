//! 时间线事件、关系与呈现写入。

use super::*;

// ── 时间线事件写入 ──────────────────────────────────────────────────

pub fn timeline_event_save_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelTimelineEventDraft,
) -> AppResult<NovelTimelineEvent> {
    db.with_transaction(|conn| {
        timeline_event_save_in_conn(
            conn,
            project_id,
            id,
            draft,
            None,
            None,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}

pub fn timeline_event_delete_impl(db: &Db, project_id: &str, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        timeline_delete_in_conn(
            conn,
            project_id,
            TimelineResourceKind::Event,
            id,
            None,
            None,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}

pub fn timeline_relation_save_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelTimelineRelationDraft,
) -> AppResult<NovelTimelineRelation> {
    db.with_transaction(|conn| {
        timeline_relation_save_in_conn(
            conn,
            project_id,
            id,
            draft,
            None,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}

pub fn timeline_relation_delete_impl(db: &Db, project_id: &str, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        timeline_delete_in_conn(
            conn,
            project_id,
            TimelineResourceKind::Relation,
            id,
            None,
            None,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}

pub fn timeline_event_links_set_impl(
    db: &Db,
    project_id: &str,
    event_id: &str,
    links: Vec<NovelEventLinkDraft>,
) -> AppResult<Vec<NovelEventLink>> {
    db.with_transaction(|conn| {
        timeline_event_links_set_in_conn(
            conn,
            project_id,
            event_id,
            links,
            None,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}

pub fn event_presentation_save_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelEventPresentationDraft,
) -> AppResult<NovelEventPresentation> {
    db.with_transaction(|conn| {
        event_presentation_save_in_conn(
            conn,
            project_id,
            id,
            draft,
            None,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}

pub fn event_presentation_delete_impl(db: &Db, project_id: &str, id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        timeline_delete_in_conn(
            conn,
            project_id,
            TimelineResourceKind::Presentation,
            id,
            None,
            None,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}
