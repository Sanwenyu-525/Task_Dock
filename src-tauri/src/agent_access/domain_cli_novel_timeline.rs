//! 时间线三类资源CLI静态路由，整图读取沿用timeline snapshot。
use super::*;
pub(super) fn execute(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: novel::TimelineResourceKind,
    action: &str,
    args: &mut Vec<String>,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<(Value, Option<Page>)> {
    let operation = |action: &str| format!("{}.{action}", kind.operation());
    let value = match action {
        "get" => novel::get_timeline_resource(db, p, project, kind, &required(args, kind.flag())?)?,
        "save" => match kind {
            novel::TimelineResourceKind::Event => novel::save_timeline_event(
                db,
                p,
                project,
                parse_payload(args, &operation("save"))?,
                request,
                guard,
            )?,
            novel::TimelineResourceKind::Relation => novel::save_timeline_relation(
                db,
                p,
                project,
                parse_payload(args, &operation("save"))?,
                request,
                guard,
            )?,
            novel::TimelineResourceKind::Presentation => novel::save_event_presentation(
                db,
                p,
                project,
                parse_payload(args, &operation("save"))?,
                request,
                guard,
            )?,
        },
        "links-set" if kind == novel::TimelineResourceKind::Event => {
            novel::set_timeline_event_links(
                db,
                p,
                project,
                parse_payload(args, "novel.timeline_event.links_set")?,
                request,
                guard,
            )?
        }
        "delete-impact" => {
            novel::preview_timeline_deletion(db, p, project, kind, &required(args, kind.flag())?)?
        }
        "delete" => novel::delete_timeline_resource(
            db,
            p,
            project,
            kind,
            parse_payload(args, &operation("delete"))?,
            request,
            guard,
        )?,
        _ => return Err(usage("未知时间线资源命令")),
    };
    Ok((value, None))
}
