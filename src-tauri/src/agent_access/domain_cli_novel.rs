//! 小说 CLI 静态分发，复用统一参数解析与领域用例。
use super::*;
#[path = "domain_cli_novel_brief.rs"]
mod brief_cli;
#[path = "domain_cli_novel_character_adoptions.rs"]
mod character_adoptions_cli;
#[path = "domain_cli_novel_chapter_research.rs"]
mod chapter_research_cli;
#[path = "domain_cli_novel_object_research.rs"]
mod object_research_cli;
#[path = "domain_cli_novel_writing_activity.rs"]
mod writing_activity_cli;
#[path = "domain_cli_novel_arcs.rs"]
mod arcs_cli;
#[path = "domain_cli_novel_continuity.rs"]
mod continuity_cli;
#[path = "domain_cli_novel_exports.rs"]
mod exports_cli;
#[path = "domain_cli_novel_manuscripts.rs"]
mod manuscripts_cli;
#[path = "domain_cli_novel_outline.rs"]
mod outline_cli;
#[path = "domain_cli_novel_plotlines.rs"]
mod plotlines_cli;
#[path = "domain_cli_novel_refs.rs"]
mod refs_cli;
#[path = "domain_cli_novel_reviews.rs"]
mod reviews_cli;
#[path = "domain_cli_novel_scenes.rs"]
mod scenes_cli;
#[path = "domain_cli_novel_sources.rs"]
mod sources_cli;
#[path = "domain_cli_novel_threads.rs"]
mod threads_cli;
#[path = "domain_cli_novel_timeline.rs"]
mod timeline_cli;

#[allow(clippy::too_many_arguments)]
pub(super) fn execute_novel(
    db: &Db,
    principal: &Principal,
    sub: &str,
    args: &mut Vec<String>,
    request_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
    guard: &dyn WriteGuard,
) -> AppResult<(Value, Option<Page>)> {
    let action = take_action(args);
    if sub == "chapter" && action == "update-content" {
        let input = chapter_content_args(args)?;
        let (summary, revision) = novel::update_chapter_content_with_request(
            db, principal, &input.project, &input.chapter, input.content,
            input.expected_revision, request_id, guard,
        )?;
        return Ok((json!({ "summary": summary, "revision": revision }), None));
    }
    let project = required_project(args)?;
    if sub == "rules" && action == "save" {
        return Ok((novel::save_creative_rules(db, principal, &project, parse_payload(args, "novel.rules.save")?, request_id, guard)?, None));
    }
    if sub == "rules" && matches!(action.as_str(), "get" | "list") {
        return Ok((to_value(novel::get_creative_rules(db, principal, &project)?)?, None));
    }
    if sub == "writing-activity" {
        return writing_activity_cli::execute(db, principal, &project, &action, args, request_id, guard);
    }
    if sub == "research" {
        return object_research_cli::execute(
            db, principal, &project, &action, args, request_id, limit, offset, guard,
        );
    }
    if sub == "chapter"
        && matches!(
            action.as_str(),
            "research-save" | "research-list" | "research-note"
        )
    {
        return chapter_research_cli::execute(
            db, principal, &project, &action, args, request_id, limit, offset, guard,
        );
    }
    if sub == "character"
        && matches!(
            action.as_str(),
            "save-with-adoptions" | "adoptions" | "adoption-note"
        )
    {
        return character_adoptions_cli::execute(
            db, principal, &project, &action, args, request_id, limit, offset, guard,
        );
    }
    if sub == "brief" && action != "get" && action != "save" {
        return brief_cli::execute(
            db, principal, &project, &action, args, request_id, limit, offset, guard,
        );
    }
    if sub == "export" {
        return exports_cli::execute(db, principal, &project, &action, args, request_id, limit, offset, guard);
    }
    if sub == "source" {
        return sources_cli::execute(db, principal, &project, &action, args, request_id, limit, offset, guard);
    }
    if sub == "ref" && action != "list" {
        return refs_cli::execute(db, principal, &project, &action, args, request_id, guard);
    }
    if sub == "scene" && action != "snapshot" {
        return scenes_cli::execute(db, principal, &project, &action, args, request_id, guard);
    }
    if sub == "outline" {
        return outline_cli::execute(db, principal, &project, &action, args, request_id, guard);
    }
    if sub == "plotline" {
        return plotlines_cli::execute(db, principal, &project, &action, args, request_id, guard);
    }
    if sub == "continuity-finding" || (sub == "continuity" && action != "snapshot") {
        return continuity_cli::execute(
            db, principal, &project, sub, &action, args, request_id, limit, offset, guard,
        );
    }
    if let Some(kind) = novel::ReviewKind::from_cli(sub) {
        return reviews_cli::execute(
            db, principal, &project, kind, &action, args, request_id, guard,
        );
    }
    if sub == "revision" {
        return manuscripts_cli::execute(
            db, principal, &project, &action, args, request_id, limit, offset, guard,
        );
    }
    if sub == "thread" && action != "snapshot" {
        return threads_cli::execute(db, principal, &project, &action, args, request_id, guard);
    }
    if action != "snapshot" {
        if let Some(kind) = novel::ArcResourceKind::from_cli(sub) {
            return arcs_cli::execute(
                db, principal, &project, kind, &action, args, request_id, guard,
            );
        }
    }
    if let Some(kind) = novel::TimelineResourceKind::from_cli(sub) {
        return timeline_cli::execute(
            db, principal, &project, kind, &action, args, request_id, guard,
        );
    }
    if let Some(kind) = crate::commands::novel_workspace::NovelEntityKind::from_cli(sub) {
        if action == "delete-impact" {
            return Ok((
                novel::preview_entity_deletion(
                    db,
                    principal,
                    &project,
                    kind,
                    &required(args, kind.flag())?,
                )?,
                None,
            ));
        }
        if action == "delete" {
            return Ok((
                novel::delete_entity(
                    db,
                    principal,
                    &project,
                    kind,
                    parse_payload(args, kind.delete_operation())?,
                    request_id,
                    guard,
                )?,
                None,
            ));
        }
    }
    let mut page = None;
    let value = match (sub, action.as_str()) {
        ("chapter", "recent") => novel::recent_chapters(db, principal, &project, limit)?,
        ("planning", "summary") => novel::planning_summary(db, principal, &project)?,
        ("timeline", "recent") => novel::recent_timeline_events(db, principal, &project, limit)?,

        ("brief", "get") => novel::get_brief(db, principal, &project)?,
        ("brief", "save") => {
            let input = parse_payload::<novel::SaveBriefInput>(args, "novel.story_brief.save")?;
            novel::save_brief(db, principal, &project, input, request_id, guard)?
        }
        ("relation", "delete-impact") => {
            let id = required(args, "--relation-id")?;
            novel::preview_relation_deletion(db, principal, &project, &id)?
        }
        ("relation", "delete") => {
            let input =
                parse_payload::<novel::DeleteInput>(args, "novel.character_relation.delete")?;
            novel::delete_relation(db, principal, &project, input, request_id, guard)?
        }
        ("relation", "list") => {
            let character = take_flag(args, "--character-id");
            let (rows, p) = novel::list_relations(
                db,
                principal,
                &project,
                character.as_deref(),
                limit,
                offset,
            )?;
            page = Some(p);
            to_value(rows)?
        }
        ("relation", "get") => {
            let id = required(args, "--relation-id")?;
            novel::get_relation(db, principal, &project, &id)?
        }
        ("relation", "save") => {
            let input =
                parse_payload::<novel::SaveRelationInput>(args, "novel.character_relation.save")?;
            novel::save_relation(db, principal, &project, input, request_id, guard)?
        }
        ("timeline", "snapshot") => match take_flag(args, "--character-id") {
            Some(id) => novel::read_character_events(db, principal, &project, &id, limit, offset)?,
            None => novel::read_project_snapshot(db, principal, &project, novel::SnapshotKind::Timeline)?,
        },
        ("scene", "snapshot") => {
            let worldview = take_flag(args, "--worldview-id");
            let outline = take_flag(args, "--outline-node-id");
            match (worldview, outline) {
                (None, None) => novel::read_project_snapshot(db, principal, &project, novel::SnapshotKind::ScenePlanning)?,
                (Some(id), None) => novel::scenes_using_worldview(db, principal, &project, &id, limit, offset)?,
                (None, Some(id)) => novel::scenes_using_outline_node(db, principal, &project, &id, limit, offset)?,
                (Some(_), Some(_)) => return Err(usage("场景反查一次只能指定一种引用来源")),
            }
        }
        ("thread", "snapshot") => {
            let chapter_id = take_flag(args, "--chapter-id");
            let link_id = take_flag(args, "--link-id");
            if chapter_id.is_some() || link_id.is_some() {
                novel::read_thread_locations(
                    db, principal, &project, chapter_id.as_deref(), link_id.as_deref(),
                )?
            } else {
                novel::read_project_snapshot(db, principal, &project, novel::SnapshotKind::StoryThread)?
            }
        }
        (_, "snapshot") => {
            let kind = novel::SnapshotKind::from_cli(sub).ok_or_else(|| usage("未知小说快照"))?;
            novel::read_project_snapshot(db, principal, &project, kind)?
        }
        ("overview", "stats") => novel::overview_stats(db, principal, &project)?,
        ("goal", "save") => {
            let input = parse_payload::<novel::SaveGoalInput>(args, "novel.project_goal.save")?;
            novel::save_goal(db, principal, &project, input, request_id, guard)?
        }
        ("chapter", "delete-impact") => {
            let id = required(args, "--chapter-id")?;
            novel::preview_deletion(db, principal, &project, novel::DeleteKind::Chapter, &id)?
        }
        ("chapter", "delete") => {
            let input = parse_payload::<novel::DeleteInput>(args, "novel.chapter.delete")?;
            novel::delete_resource(
                db,
                principal,
                &project,
                novel::DeleteKind::Chapter,
                input,
                request_id,
                guard,
            )?
        }
        ("volume", "delete-impact") => {
            let id = required(args, "--volume-id")?;
            novel::preview_deletion(db, principal, &project, novel::DeleteKind::Volume, &id)?
        }
        ("volume", "delete") => {
            let input = parse_payload::<novel::DeleteInput>(args, "novel.volume.delete")?;
            novel::delete_resource(
                db,
                principal,
                &project,
                novel::DeleteKind::Volume,
                input,
                request_id,
                guard,
            )?
        }
        ("volume", "list") => {
            let (items, p) = novel::list_volumes(db, principal, &project, limit, offset)?;
            page = Some(p);
            to_value(items)?
        }
        ("volume", "get") => {
            let id = required(args, "--volume-id")?;
            novel::get_volume(db, principal, &project, &id)?
        }
        ("volume", "save") => {
            let input = parse_payload::<novel::SaveVolumeInput>(args, "novel.volume.save")?;
            novel::save_volume(db, principal, &project, input, request_id, guard)?
        }
        ("chapter", "save") => {
            let input = parse_payload::<novel::SaveChapterInput>(args, "novel.chapter.save")?;
            novel::save_chapter(db, principal, &project, input, request_id, guard)?
        }
        ("chapter", "goal-save") => {
            let input = parse_payload::<novel::SaveChapterGoalInput>(args, "novel.chapter_goal.save")?;
            novel::save_chapter_goal(db, principal, &project, input, request_id, guard)?
        }
        ("chapter", "list") => {
            let (items, p) = novel::list_chapters(db, principal, &project, limit, offset)?;
            page = Some(p);
            to_value(items)?
        }
        ("chapter", "get") => {
            let id = required(args, "--chapter-id")?;
            to_value(novel::get_chapter(db, principal, &project, &id)?)?
        }
        ("chapter", "content") => {
            let id = required(args, "--chapter-id")?;
            to_value(novel::read_chapter_content(db, principal, &project, &id)?)?
        }
        ("chapter", "annotations") => {
            let id = required(args, "--chapter-id")?;
            let (items,p) = novel::list_chapter_annotations(db, principal, &project, &id, limit, offset)?;
            page = Some(p);
            to_value(items)?
        }
        ("character", "list") => {
            let (items, p) = novel::list_characters_filtered(
                db,
                principal,
                &project,
                take_flag(args, "--query").as_deref(),
                take_flag(args, "--faction-entry-id").as_deref(),
                limit,
                offset,
            )?;
            page = Some(p);
            to_value(items)?
        }
        ("character", "get") => {
            let id = required(args, "--character-id")?;
            to_value(novel::get_character(db, principal, &project, &id)?)?
        }
        ("character", "save") => {
            let input = parse_payload::<novel::SaveCharacterInput>(args, "novel.character.save")?;
            novel::save_character(db, principal, &project, input, request_id, guard)?
        }
        ("worldview", "save") => {
            let input = parse_payload::<novel::SaveWorldviewInput>(args, "novel.worldview.save")?;
            novel::save_worldview(db, principal, &project, input, request_id, guard)?
        }
        ("worldview", "get") => {
            let id = required(args, "--worldview-id")?;
            to_value(novel::get_worldview(db, principal, &project, &id)?)?
        }
        ("worldview", "list") => {
            let (items, p) = novel::list_worldview(
                db,
                principal,
                &project,
                take_flag(args, "--kind").as_deref(),
                take_flag(args, "--query").as_deref(),
                limit,
                offset,
            )?;
            page = Some(p);
            to_value(items)?
        }
        ("ref", "list") => {
            let (items, p) = novel::list_refs(
                db,
                principal,
                &project,
                take_flag(args, "--entity-type").as_deref(),
                take_flag(args, "--entity-id").as_deref(),
                limit,
                offset,
            )?;
            page = Some(p);
            to_value(items)?
        }
        _ => return Err(usage("不支持的小说领域命令")),
    };
    Ok((value, page))
}
