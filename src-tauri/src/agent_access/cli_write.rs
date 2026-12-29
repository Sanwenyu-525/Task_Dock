//! CLI 写操作分类与资源指针提取；不执行数据库写入。
use super::{operations, Value};

pub(crate) fn classify_cli_write(args: &[String]) -> Option<(&'static str, &'static str, String)> {
    let group = args.first()?.as_str();
    let has_subcommand = matches!(
        group,
        "project"
            | "task"
            | "plan"
            | "knowledge"
            | "decision"
            | "context"
            | "agent"
            | "sync"
            | "domain"
            | "novel"
            | "comic"
            | "game"
            | "general"
            | "development"
    );
    let sub = if has_subcommand {
        args.iter().skip(1).find(|a| !a.starts_with("--"))?.as_str()
    } else {
        "list"
    };
    let third = args
        .iter()
        .skip(2)
        .find(|a| !a.starts_with("--"))
        .map(String::as_str);
    if (group, sub) == ("novel", "source") {
        let def = crate::agent_access::domains::novel::source_operations::source_operation(third?)?;
        return (def.access == crate::agent_access::domains::registry::OperationAccess::Write)
            .then(|| (def.id, def.resource_kind, String::new()));
    }
    if group == "game" {
        if let Some(def) = third.and_then(|action| {
            crate::agent_access::domains::game::operations::project_operation(sub, action)
        }) {
            return (def.access == crate::agent_access::domains::registry::OperationAccess::Write)
                .then(|| (def.id, def.resource_kind, String::new()));
        }
    }
    let (action, kind) = match (group, sub, third) {
        ("novel", "writing-activity", Some("settings-save")) => {
            ("novel.writing_activity.settings_save", "novel.writing_activity")
        }
        ("novel", "writing-activity", Some("clear")) => {
            ("novel.writing_activity.clear", "novel.writing_activity")
        }
        ("novel", "research", Some("save")) => ("novel.object_research.save", "novel.object_research"),
        ("novel", "export", Some("create")) => ("novel.export.create", "novel.export"),
        ("project", "item", Some("save")) => ("workspace.item.save", "development.item"),
        ("project", "item", Some("delete")) => ("workspace.item.delete", "development.item"),
        ("project", "create", _) => ("project.create", "project"),
        ("project", "update", _) => ("project.update", "project"),
        ("task", "create", _) => ("task.create", "task"),
        ("task", "update", _) => ("task.update", "task"),
        ("task", "complete", _) => ("task.complete", "task"),
        ("task", "link", _) => ("task.link", "task_link"),
        ("task", "unlink", _) => ("task.unlink", "task_link"),
        ("knowledge", "create", _) => ("knowledge.create", "knowledge"),
        ("knowledge", "update", _) => ("knowledge.update", "knowledge"),
        ("decision", "create", _) => ("decision.create", "decision"),
        // Dedicated private route owns its durable receipt; never use generic logs.
        ("agent", "handoff", Some("evidence" | "proposal-submit")) => return None,
        ("agent", "handoff", Some("accept")) => ("handoff.accept", "handoff"),
        ("agent", "handoff", Some("reject")) => ("handoff.reject", "handoff"),
        ("agent", "handoff", Some("complete")) => ("handoff.complete", "handoff"),
        ("agent", "handoff", _) => ("handoff.create", "handoff"),
        ("agent", "report", _) => ("report.create", "report"),
        ("sync", "init", _) => ("sync.init", "sync"),
        ("sync", "export", _) => ("sync.export", "sync"),
        ("sync", "scan", _) => ("sync.scan", "sync"),
        ("sync", "resolve", _) => ("sync.resolve", "sync"),
        ("novel", "chapter", Some("update-content")) => {
            ("novel.chapter.content.update", "novel.chapter")
        }
        ("novel", "chapter", Some("research-save")) => {
            ("novel.chapter_research.save", "novel.chapter_research")
        }
        ("novel", "chapter", Some("goal-save")) => ("novel.chapter_goal.save", "novel.chapter_goal"),
        ("novel", "chapter", Some("delete")) => ("novel.chapter.delete", "novel.chapter"),
        ("novel", "continuity", Some("run")) => ("novel.continuity.run", "novel.continuity"),
        ("novel", "continuity", Some("ai-import")) => {
            ("novel.continuity.ai_import", "novel.continuity")
        }
        ("novel", "continuity-finding", Some("update")) => (
            "novel.continuity_finding.update",
            "novel.continuity_finding",
        ),
        ("novel", "continuity-finding", Some("delete")) => (
            "novel.continuity_finding.delete",
            "novel.continuity_finding",
        ),
        ("novel", "continuity-finding", Some("review-convert")) => (
            "novel.continuity_review.convert",
            "novel.review_issue",
        ),
        ("novel", "timeline-event", Some("save")) => {
            ("novel.timeline_event.save", "novel.timeline")
        }
        ("novel", "timeline-event", Some("delete")) => {
            ("novel.timeline_event.delete", "novel.timeline")
        }
        ("novel", "timeline-event", Some("links-set")) => {
            ("novel.timeline_event.links_set", "novel.timeline")
        }
        ("novel", "timeline-relation", Some("save")) => {
            ("novel.timeline_relation.save", "novel.timeline")
        }
        ("novel", "timeline-relation", Some("delete")) => {
            ("novel.timeline_relation.delete", "novel.timeline")
        }
        ("novel", "event-presentation", Some("save")) => {
            ("novel.event_presentation.save", "novel.timeline")
        }
        ("novel", "event-presentation", Some("delete")) => {
            ("novel.event_presentation.delete", "novel.timeline")
        }
        ("novel", "outline", Some("save")) => ("novel.outline_node.save", "novel.outline"),
        ("novel", "outline", Some("move")) => ("novel.outline_node.move", "novel.outline"),
        ("novel", "outline", Some("reorder")) => ("novel.outline.reorder", "novel.outline"),
        ("novel", "outline", Some("plotlines-set")) => {
            ("novel.outline_node.plotlines_set", "novel.outline")
        }
        ("novel", "outline", Some("delete")) => ("novel.outline_node.delete", "novel.outline"),
        ("novel", "plotline", Some("save")) => ("novel.plotline.save", "novel.plotlines"),
        ("novel", "plotline", Some("delete")) => ("novel.plotline.delete", "novel.plotlines"),
        ("novel", "plotline", Some("reorder")) => ("novel.plotline.reorder", "novel.plotlines"),
        ("novel", "character", Some("delete")) => ("novel.character.delete", "novel.character"),
        ("novel", "worldview", Some("delete")) => ("novel.worldview.delete", "novel.worldview"),
        ("novel", "ref", Some("add")) => ("novel.ref.add", "novel.entity_refs"),
        ("novel", "ref", Some("update")) => ("novel.ref.update", "novel.entity_refs"),
        ("novel", "ref", Some("delete")) => ("novel.ref.delete", "novel.entity_refs"),
        ("novel", "ref", Some("reorder")) => ("novel.ref.reorder", "novel.entity_refs"),
        ("novel", "scene", Some("save")) => ("novel.scene.save", "novel.scene"),
        ("novel", "scene", Some("delete")) => ("novel.scene.delete", "novel.scene"),
        ("novel", "scene", Some("reorder")) => ("novel.scene.reorder", "novel.scene"),
        ("novel", "scene", Some("links-set")) => ("novel.scene.links_set", "novel.scene"),
        ("novel", "rules", Some("save")) => ("novel.rules.save", "novel.creative_rules"),
        ("novel", "brief", Some("save")) => ("novel.story_brief.save", "novel.story_brief"),
        ("novel", "brief", Some("save-with-adoptions")) => {
            ("novel.story_brief.save_with_adoptions", "novel.story_brief")
        }
        ("novel", "goal", Some("save")) => ("novel.project_goal.save", "novel.project_goal"),
        ("novel", "review-round", Some("save")) => {
            ("novel.review_round.save", "novel.review_round")
        }
        ("novel", "review-round", Some("delete")) => {
            ("novel.review_round.delete", "novel.review_round")
        }
        ("novel", "review-issue", Some("save")) => {
            ("novel.review_issue.save", "novel.review_issue")
        }
        ("novel", "review-issue", Some("delete")) => {
            ("novel.review_issue.delete", "novel.review_issue")
        }
        ("novel", "revision", Some("create")) => (
            "novel.manuscript_revision.create",
            "novel.manuscript_revision",
        ),
        ("novel", "revision", Some("restore")) => {
            ("novel.manuscript_revision.restore", "novel.chapter")
        }
        ("novel", "revision", Some("delete")) => (
            "novel.manuscript_revision.delete",
            "novel.manuscript_revision",
        ),
        ("novel", "thread", Some("save")) => ("novel.story_thread.save", "novel.story_thread"),
        ("novel", "thread", Some("links-set")) => {
            ("novel.story_thread.links_set", "novel.story_thread")
        }
        ("novel", "thread", Some("delete")) => ("novel.story_thread.delete", "novel.story_thread"),
        ("novel", "arc", Some("save")) => ("novel.character_arc.save", "novel.character_arc"),
        ("novel", "arc", Some("delete")) => ("novel.character_arc.delete", "novel.character_arc"),
        ("novel", "arc-node", Some("save")) => {
            ("novel.character_arc_node.save", "novel.character_arc_node")
        }
        ("novel", "arc-node", Some("delete")) => (
            "novel.character_arc_node.delete",
            "novel.character_arc_node",
        ),
        ("novel", "relation-stage", Some("save")) => {
            ("novel.relation_stage.save", "novel.relation_stage")
        }
        ("novel", "relation-stage", Some("delete")) => {
            ("novel.relation_stage.delete", "novel.relation_stage")
        }
        ("novel", "relation", Some("save")) => {
            ("novel.character_relation.save", "novel.character_relation")
        }
        ("novel", "relation", Some("delete")) => (
            "novel.character_relation.delete",
            "novel.character_relation",
        ),
        ("novel", "volume", Some("delete")) => ("novel.volume.delete", "novel.volume"),
        ("novel", "character", Some("save")) => ("novel.character.save", "novel.character"),
        ("novel", "character", Some("save-with-adoptions")) => {
            ("novel.character.save_with_adoptions", "novel.character")
        }
        ("novel", "volume", Some("save")) => ("novel.volume.save", "novel.volume"),
        ("novel", "chapter", Some("save")) => ("novel.chapter.save", "novel.chapter"),
        ("novel", "worldview", Some("save")) => ("novel.worldview.save", "novel.worldview"),
        ("comic", "media", Some("update")) => ("comic.media.update", "comic.media_version"),
        ("comic", "media", Some("adopt")) => ("comic.media.adopt", "comic.media_version"),
        ("game", "build", Some("create")) => ("game.build.create", "game.build"),
        ("game", "test", Some("create")) => ("game.test.create", "game.test"),
        ("game", "handoff", Some("get")) => ("game.handoff.get", "game.handoff"),
        ("game", "delivery", Some("create")) => ("game.delivery.create", "game.delivery"),
        ("game", "asset", Some("save")) => ("game.asset.save", "game.asset"),
        ("game", "facts", Some("confirm")) => ("game.facts.confirm", "game.facts"),
        ("general", "milestone", Some("save")) => ("general.milestone.save", "general.milestone"),
        ("general", "material", Some("save")) => ("general.material.save", "general.material"),
        ("development", "task-link", Some("create")) => {
            ("development.task_link.create", "development.task_link")
        }
        ("development", "item", Some("save")) => ("development.item.save", "development.item"),
        _ => return None,
    };
    // 失败也要能落到具体资源上：领域写入的 ID 来自显式 flag，
    // 其他非创建类命令的位置参数才是目标 ID（不能把动作名当资源 ID）。
    let target = if action == "novel.manuscript_revision.restore"
        || action == "novel.manuscript_revision.create"
        || action == "novel.chapter_research.save"
        || action == "novel.object_research.save"
    {
        // 目标章节/新快照 ID 由同事务业务结果填写，不能把输入快照 ID 当作章节 ID。
        String::new()
    } else if action.starts_with("novel.ref.")
        || action.starts_with("novel.writing_activity.")
        || action.starts_with("novel.scene.")
        || action.starts_with("novel.outline")
        || action.starts_with("novel.timeline_event.")
        || action.starts_with("novel.timeline_relation.")
        || action.starts_with("novel.event_presentation.")
        || matches!(
            action,
            "novel.plotline.save"
                | "novel.plotline.delete"
                | "novel.plotline.reorder"
                | "novel.story_brief.save"
                | "novel.rules.save"
                | "novel.story_brief.save_with_adoptions"
                | "novel.project_goal.save"
                | "novel.continuity.run"
                | "novel.continuity.ai_import"
        )
    {
        flag_value(args, "--project-id").unwrap_or_default()
    } else if action == "novel.chapter.content.update" {
        flag_value(args, "--chapter-id").unwrap_or_default()
    } else if action.starts_with("comic.media.") {
        flag_value(args, "--media-id").unwrap_or_default()
    } else if matches!(
        action,
        "general.milestone.save"
            | "general.material.save"
            | "game.asset.save"
            | "game.facts.confirm"
            | "development.item.save"
            | "workspace.item.save"
            | "workspace.item.delete"
            | "novel.character.save"
            | "novel.character.save_with_adoptions"
            | "novel.continuity_finding.update"
            | "novel.continuity_finding.delete"
            | "novel.review_round.save"
            | "novel.review_round.delete"
            | "novel.review_issue.save"
            | "novel.review_issue.delete"
            | "novel.manuscript_revision.delete"
            | "novel.story_thread.save"
            | "novel.story_thread.links_set"
            | "novel.story_thread.delete"
            | "novel.character_arc.save"
            | "novel.character_arc.delete"
            | "novel.character_arc_node.save"
            | "novel.character_arc_node.delete"
            | "novel.relation_stage.save"
            | "novel.relation_stage.delete"
            | "novel.character_relation.save"
            | "novel.character_relation.delete"
            | "novel.worldview.save"
            | "novel.volume.save"
            | "novel.chapter.save"
            | "novel.chapter_goal.save"
            | "novel.chapter.delete"
            | "novel.volume.delete"
    ) {
        flag_value(args, "--payload")
            .and_then(|payload| serde_json::from_str::<Value>(&payload).ok())
            .and_then(|value| value["id"].as_str().map(str::to_string))
            .unwrap_or_default()
    } else {
        let id_index = if group == "agent" { 3 } else { 2 };
        if action.ends_with(".create")
            || matches!(
                (group, sub),
                ("sync", "init") | ("sync", "export") | ("sync", "scan")
            )
        {
            String::new()
        } else {
            args.get(id_index)
                .filter(|a| !a.starts_with("--"))
                .cloned()
                .unwrap_or_default()
        }
    };
    Some((action, kind, target))
}

/// CLI 写命令 → (action, resource_kind)。
///
/// 只有真正的写命令才创建操作：读命令不产生「正在修改」状态。
/// 同一次 CLI 调用只对应一条记录（内部无论调用多少服务函数，都不再新建）。
pub(super) fn flag_value(args: &[String], flag: &str) -> Option<String> {
    super::take_flag(&mut args.to_vec(), flag).filter(|value| !value.starts_with("--"))
}

/// 从 CLI 输出数据中提取真实资源指针（不猜：只认返回对象里明确存在的字段）。
///
/// 提取复用 `operations::OperationResult::from_value`，与统一创建服务的返回形状对齐：
/// - 交接/报告：资源指针来自嵌套 `handoff`，顶层 revision 优先（HandoffCreated 形状）；
/// - 项目创建：统一创建形状（嵌套 `project.id` 是项目根），旧实现取不到顶层 `id`，
///   会丢掉资源指针导致 UI 无法定位；
/// - 其余（决策/任务/知识）：顶层 `id`，资源类型由写命令注册表（classify_cli_write）给出。
pub(super) fn cli_operation_result(data: &Value, kind: &str) -> operations::OperationResult {
    if let Some(handoff) = data.get("handoff") {
        let mut result = operations::OperationResult::from_value("handoff", handoff);
        // 顶层 revision 优先：HandoffCreated 的 revision 在外层，不在 handoff 对象里。
        if let Some(revision) = data.get("revision").and_then(|v| v.as_i64()) {
            result.revision = Some(revision);
        }
        return result;
    }
    let mut result = if kind.is_empty() {
        operations::OperationResult::new()
    } else {
        operations::OperationResult::from_value(kind, data)
    };
    // 顶层 revision 优先（决策/任务/报告都带顶层 revision，既有语义）。
    if let Some(revision) = data.get("revision").and_then(|v| v.as_i64()) {
        result.revision = Some(revision);
    }
    if kind == "novel.chapter_goal" {
        result.revision = data.get("goalRevision").and_then(Value::as_i64);
    }
    result
}
