//! CLI operation_tests（自 agent_access/cli.rs 1494–1633 行原样拆出）。

use super::*;

fn args(raw: &[&str]) -> Vec<String> {
    raw.iter().map(|s| s.to_string()).collect()
}

#[test]
fn write_commands_map_to_actions_and_reads_do_not() {
    // 同一次 CLI 调用只对应一条操作：读命令不产生「正在修改」。
    assert_eq!(
        classify_cli_write(&args(&["task", "create", "--title", "x"])),
        Some(("task.create", "task", String::new()))
    );
    assert_eq!(
        classify_cli_write(&args(&["task", "complete", "t1"])),
        Some(("task.complete", "task", "t1".to_string()))
    );
    assert_eq!(
        classify_cli_write(&args(&["agent", "handoff", "accept", "h1"])),
        Some(("handoff.accept", "handoff", "h1".to_string()))
    );
    assert_eq!(
        classify_cli_write(&args(&["agent", "report", "create", "--summary", "s"])),
        Some(("report.create", "report", String::new()))
    );
    assert_eq!(classify_cli_write(&args(&["agent", "handoff", "evidence", "h1"])), None);
    assert_eq!(classify_cli_write(&args(&["task", "list"])), None);
    assert_eq!(classify_cli_write(&args(&["status"])), None);
    assert_eq!(
        classify_cli_write(&args(&["knowledge", "search", "kw"])),
        None
    );
}

#[test]
fn domain_writes_use_flag_resource_ids_not_action_names() {
    // 旧实现把第二个非 flag 参数（update-content / update）当作资源 ID。
    assert_eq!(
        classify_cli_write(&args(&[
            "novel",
            "chapter",
            "update-content",
            "--project-id",
            "p1",
            "--chapter-id",
            "ch1",
            "--content",
            "x",
        ])),
        Some((
            "novel.chapter.content.update",
            "novel.chapter",
            "ch1".to_string()
        ))
    );
    assert_eq!(
        classify_cli_write(&args(&[
            "comic",
            "media",
            "update",
            "--project-id",
            "p1",
            "--media-id",
            "m1",
        ])),
        Some((
            "comic.media.update",
            "comic.media_version",
            "m1".to_string()
        ))
    );
    assert_eq!(
        classify_cli_write(&args(&[
            "comic",
            "media",
            "adopt",
            "--project-id",
            "p1",
            "--media-id",
            "m2",
        ])),
        Some(("comic.media.adopt", "comic.media_version", "m2".to_string()))
    );
    // 缺失显式 flag 时保持空目标，不猜动作名。
    assert_eq!(
        classify_cli_write(&args(&[
            "novel",
            "chapter",
            "update-content",
            "--project-id",
            "p1"
        ])),
        Some((
            "novel.chapter.content.update",
            "novel.chapter",
            String::new()
        ))
    );
    assert_eq!(
        classify_cli_write(&args(&["novel", "chapter", "list", "--project-id", "p1"])),
        None
    );
}

#[test]
fn operation_result_uses_only_returned_fields() {
    // 决策/任务：顶层 id + 顶层 revision（kind 来自写命令注册表）。
    let decision = serde_json::json!({ "id": "d1", "project_id": "p1", "revision": 3 });
    let result = cli_operation_result(&decision, "decision");
    assert_eq!(result.resource_kind.as_deref(), Some("decision"));
    assert_eq!(result.resource_id.as_deref(), Some("d1"));
    assert_eq!(result.project_id.as_deref(), Some("p1"));
    assert_eq!(result.revision, Some(3));

    // 交接：资源指针来自嵌套 handoff，顶层 revision 优先（HandoffCreated 形状）。
    let handoff = serde_json::json!({ "handoff": { "id": "h1" }, "revision": 7 });
    let result = cli_operation_result(&handoff, "handoff");
    assert_eq!(result.resource_kind.as_deref(), Some("handoff"));
    assert_eq!(result.resource_id.as_deref(), Some("h1"));
    assert_eq!(result.revision, Some(7));

    // 项目创建：统一创建返回形状（嵌套 project.id），旧实现取不到资源指针。
    let project = serde_json::json!({
        "created": true,
        "project": { "id": "proj-1", "name": "新项目" },
        "activePlan": { "id": "plan-1", "revision": 1 }
    });
    let result = cli_operation_result(&project, "project");
    assert_eq!(result.resource_kind.as_deref(), Some("project"));
    assert_eq!(result.resource_id.as_deref(), Some("proj-1"));
    assert_eq!(result.project_id.as_deref(), Some("proj-1"));
    assert_eq!(result.revision, Some(1), "回退到 activePlan.revision");

    // 无法识别时保持空目标，不猜测 ID。
    let unknown = serde_json::json!({ "message": "ok" });
    let result = cli_operation_result(&unknown, "task");
    assert!(result.resource_id.is_none());
    assert!(result.project_id.is_none());
}
