use super::*;
use task_dock_lib::collab::actor::{write_audit, Actor};

fn detail(db: &Db, root: &str, plan: &str, id: &str) -> serde_json::Value {
    let request = LifecycleObjectRequest {
        r#ref: EntityRef {
            workspace_project_id: root.into(),
            planning_project_id: Some(plan.into()),
            kind: "issue".into(),
            id: id.into(),
        },
    };
    serde_json::to_value(get_object(db, &request).unwrap()).unwrap()
}

fn audit(db: &Db, plan: &str, kind: &str, id: &str, reason: &str) {
    db.with_transaction(|conn| {
        write_audit(
            conn,
            plan,
            kind,
            id,
            "triage",
            &Actor::ui(),
            Some(1),
            Some(2),
            serde_json::json!({"reason":reason,"priority":"P0","impact":"真实审计内容"}),
        )
    })
    .unwrap();
}

#[test]
fn reopened_detail_reads_real_decisions_with_actor_time_and_refreshed_status_priority() {
    let db = setup();
    let r = target("a", "current", "i1");
    let rejected = write_issue_for_lifecycle(
        &db,
        &r,
        1,
        LifecycleIssueAction::Reject {
            reason: "本期价值不足，暂不采纳".into(),
        },
    )
    .unwrap();
    let reopened = write_issue_for_lifecycle(
        &db,
        &r,
        rejected.revision,
        LifecycleIssueAction::Reopen {
            reason: "用户提供了新的影响证据".into(),
        },
    )
    .unwrap();
    let accepted = write_issue_for_lifecycle(&db, &r, reopened.revision, accept()).unwrap();
    let first = detail(&db, "a", "current", "i1");
    assert_eq!(first["item"]["nativeStatus"]["value"], "triaged");
    assert_eq!(first["item"]["priority"]["raw"], "P1");
    assert_eq!(first["item"]["nativeRevision"], accepted.revision);
    let history = &first["triageHistory"];
    assert_eq!(history["state"], "ready");
    assert_eq!(history["truncated"], false);
    let entries = history["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 3, "普通update审计不能伪装为分诊决定");
    assert_eq!(entries[0]["action"], "triage");
    assert_eq!(entries[0]["reason"], "本期采纳，优先解决阻塞用户的流程");
    assert_eq!(entries[0]["priority"], "P1");
    assert_eq!(entries[0]["impact"], "影响日常录入和项目验收");
    assert_eq!(entries[1]["action"], "reopen");
    assert_eq!(entries[1]["reason"], "用户提供了新的影响证据");
    assert_eq!(entries[2]["action"], "reject");
    for entry in entries {
        assert!(!entry["id"].as_str().unwrap().is_empty());
        assert_eq!(entry["actor"], "local-user");
        chrono::DateTime::parse_from_rfc3339(entry["createdAt"].as_str().unwrap()).unwrap();
    }
    assert_eq!(
        detail(&db, "a", "current", "i1")["triageHistory"],
        *history,
        "重开详情必须读取相同的持久记录"
    );
    let before = state(&db);
    detail(&db, "a", "current", "i1");
    assert_eq!(state(&db), before, "读取历史不应补写审计");
}

#[test]
fn detail_rereads_current_description_impact_and_acceptance_from_the_exact_issue() {
    let db = setup();
    let accepted =
        write_issue_for_lifecycle(&db, &target("a", "current", "i1"), 1, accept()).unwrap();
    let initial = detail(&db, "a", "current", "i1");
    assert_eq!(initial["description"], "需求正文");
    assert_eq!(initial["triageContext"]["impact"], accepted.impact);
    assert_eq!(initial["triageContext"]["acceptance"], "");
    execute(
        &db,
        "UPDATE collab_issues SET description='其他计划正文',impact='其他计划影响',acceptance='其他计划验收' WHERE id='b1';
         UPDATE collab_issues SET description='其他项目正文',impact='其他项目影响',acceptance='其他项目验收' WHERE id='iforeign';
         UPDATE collab_issues SET description='原始需求的最新正文\n包含明确复现步骤',
             impact='最新影响：项目中所有录入用户',acceptance='验收：重开后逐项核对并保留记录',
             revision=revision+1,updated_at='2026-12-08T12:00:00Z' WHERE id='i1'",
    );
    let stored: (String, String, String, i64) = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT description,impact,acceptance,revision FROM collab_issues
                 WHERE id='i1' AND project_id='current'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )?)
        })
        .unwrap();
    let before = state(&db);
    let current = detail(&db, "a", "current", "i1");
    assert_eq!(current["item"]["ref"]["id"], "i1");
    assert_eq!(current["item"]["ref"]["workspaceProjectId"], "a");
    assert_eq!(current["item"]["ref"]["planningProjectId"], "current");
    assert_eq!(current["description"], stored.0);
    assert_eq!(current["triageContext"]["impact"], stored.1);
    assert_eq!(current["triageContext"]["acceptance"], stored.2);
    assert_eq!(current["item"]["nativeRevision"], stored.3);
    assert_ne!(current["description"], initial["description"]);
    assert_ne!(current["triageContext"], initial["triageContext"]);
    assert_eq!(
        current["triageHistory"], initial["triageHistory"],
        "当前影响变化不能重写原始采纳记录"
    );
    assert!(!current.to_string().contains("其他计划"));
    assert!(!current.to_string().contains("其他项目"));
    assert_eq!(state(&db), before, "详情同源读取不能回写字段或审计");
}

#[test]
fn duplicate_history_uses_the_real_source_audit_without_fabricating_target_history() {
    let db = setup();
    execute(
        &db,
        "INSERT INTO collab_issues(id,project_id,kind,title,status,created_at,updated_at)
        VALUES ('original','current','bug','保留的原始记录','open','2026','2026')",
    );
    write_issue_for_lifecycle(
        &db,
        &target("a", "current", "i1"),
        1,
        LifecycleIssueAction::Duplicate {
            target: target("a", "current", "original"),
            expected_target_revision: 1,
            reason: "相同根因，沿原始记录处理".into(),
        },
    )
    .unwrap();
    let source = detail(&db, "a", "current", "i1");
    let entries = source["triageHistory"]["entries"].as_array().unwrap();
    assert_eq!(source["item"]["nativeStatus"]["value"], "open");
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["action"], "duplicate");
    assert_eq!(entries[0]["reason"], "相同根因，沿原始记录处理");
    assert!(
        detail(&db, "a", "current", "original")["triageHistory"]["entries"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[test]
fn history_is_bound_to_actual_issue_plan_root_and_entity_kind() {
    let db = setup();
    write_issue_for_lifecycle(&db, &target("a", "current", "i1"), 1, accept()).unwrap();
    for (plan, kind, id) in [
        ("foreign", "issue", "i1"),
        ("old", "issue", "i1"),
        ("current", "plan", "i1"),
        ("current", "issue", "other-issue"),
        ("foreign", "issue", "iforeign"),
    ] {
        audit(&db, plan, kind, id, "其他对象的敏感分诊理由");
    }
    let scoped = detail(&db, "a", "current", "i1");
    let entries = scoped["triageHistory"]["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 1);
    assert!(!scoped.to_string().contains("其他对象的敏感分诊理由"));
    assert!(detail(&db, "a", "old", "b1")["triageHistory"]["entries"]
        .as_array()
        .unwrap()
        .is_empty());
    assert_eq!(
        detail(&db, "b", "foreign", "iforeign")["triageHistory"]["entries"][0]["reason"],
        "其他对象的敏感分诊理由"
    );
    for (root, plan) in [("b", "foreign"), ("a", "old"), ("a", "foreign")] {
        let req = LifecycleObjectRequest {
            r#ref: EntityRef {
                workspace_project_id: root.into(),
                planning_project_id: Some(plan.into()),
                kind: "issue".into(),
                id: "i1".into(),
            },
        };
        assert!(get_object(&db, &req).is_err());
    }
    for kind in ["feature", "task", "collab_plan"] {
        let id = match kind {
            "feature" => "f1",
            "task" => "t1",
            _ => "c1",
        };
        let nonissue = serde_json::to_value(get_object(&db, &object(kind, id)).unwrap()).unwrap();
        assert!(nonissue.get("triageHistory").is_none());
        assert!(nonissue.get("triageContext").is_none());
    }
}

#[test]
fn bounded_history_keeps_latest_twenty_actual_decisions_and_marks_truncation() {
    let db = setup();
    let r = target("a", "current", "i1");
    let mut revision = 1;
    for index in 0..12 {
        revision = write_issue_for_lifecycle(
            &db,
            &r,
            revision,
            LifecycleIssueAction::Reject {
                reason: format!("第{index}次拒绝"),
            },
        )
        .unwrap()
        .revision;
        revision = write_issue_for_lifecycle(
            &db,
            &r,
            revision,
            LifecycleIssueAction::Reopen {
                reason: format!("第{index}次重新评估"),
            },
        )
        .unwrap()
        .revision;
    }
    let value = detail(&db, "a", "current", "i1");
    assert_eq!(value["triageHistory"]["state"], "ready");
    assert_eq!(value["triageHistory"]["truncated"], true);
    let entries = value["triageHistory"]["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 20);
    assert_eq!(entries[0]["reason"], "第11次重新评估");
    assert_eq!(entries[19]["reason"], "第2次拒绝");
    let count: i64 = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM collab_audit WHERE entity_id='i1'",
                [],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(count, 24, "展示截断不能删除原始审计");
}

#[test]
fn malformed_or_unreadable_history_is_unavailable_without_hiding_the_issue() {
    for sql in [
        "INSERT INTO collab_audit(id,project_id,entity_kind,entity_id,action,actor,actor_kind,source,detail_json,created_at)
         VALUES ('invalid-audit','current','issue','i1','reject','local-user','ui','ui','{invalid','2026')",
        "DROP TABLE collab_audit",
    ] {
        let db = setup();
        execute(&db, sql);
        let value = detail(&db, "a", "current", "i1");
        assert_eq!(value["item"]["ref"]["id"], "i1");
        assert_eq!(value["triageHistory"]["state"], "unavailable");
        assert_eq!(value["triageHistory"]["truncated"], false);
        assert!(value["triageHistory"]["entries"].as_array().unwrap().is_empty());
    }
}

#[test]
fn legacy_generic_triage_stays_compatible_without_inventing_a_reason_or_priority_decision() {
    let db = setup();
    let issue = write_issue_for_lifecycle(
        &db,
        &target("a", "current", "i1"),
        1,
        LifecycleIssueAction::Triage,
    )
    .unwrap();
    assert_eq!(issue.status, "triaged");
    assert_eq!(issue.priority, "P2");
    let value = detail(&db, "a", "current", "i1");
    assert_eq!(value["triageHistory"]["state"], "ready");
    assert!(value["triageHistory"]["entries"]
        .as_array()
        .unwrap()
        .is_empty());
}
