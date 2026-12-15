use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use task_dock_lib::collab::issue::load_issue;

#[test]
fn creation_requires_an_explicit_valid_preview_and_request_identity() {
    let db = database();
    let input = input();
    let preview = preview(&db, &input);
    let mut unconfirmed = confirmation(&preview);
    unconfirmed.confirmed = false;
    let forged = LifecycleIssueConfirmation {
        preview_token: "forged".into(),
        confirmed: true,
    };
    let mut tampered = confirmation(&preview);
    tampered.preview_token.replace_range(
        ..1,
        if preview.preview_token.starts_with('a') {
            "b"
        } else {
            "a"
        },
    );
    let before = state(&db);
    for confirmation in [None, Some(&unconfirmed)] {
        assert!(matches!(
            create_issue_for_lifecycle_at(&db, "a", "current", &input, confirmation, now()),
            Err(AppError::Forbidden(_))
        ));
    }
    for confirmation in [&forged, &tampered] {
        assert!(matches!(
            create_issue_for_lifecycle_at(&db, "a", "current", &input, Some(confirmation), now()),
            Err(AppError::Conflict(_))
        ));
    }
    assert_eq!(state(&db), before);

    let missing_identity = IssueInput {
        client_request_id: None,
        ..input
    };
    assert!(matches!(
        preview_issue_for_lifecycle_at(&db, "a", "current", &missing_identity, now()),
        Err(AppError::Validation(_))
    ));
    let confirmation = confirmation(&preview);
    assert!(matches!(
        create_issue_for_lifecycle_at(
            &db,
            "a",
            "current",
            &missing_identity,
            Some(&confirmation),
            now()
        ),
        Err(AppError::Validation(_))
    ));
    assert_eq!(state(&db), before);
}

#[test]
fn changing_either_credential_digest_cannot_forge_a_confirmation() {
    let db = database();
    let input = input();
    let preview = preview(&db, &input);
    let (payload, signature) = preview.preview_token.split_once('.').unwrap();
    let claims: serde_json::Value =
        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).unwrap()).unwrap();
    let before = state(&db);
    for field in ["input_digest", "candidate_digest", "scope_digest"] {
        let mut changed = claims.clone();
        changed[field] = serde_json::json!("forged-digest");
        let confirmation = LifecycleIssueConfirmation {
            preview_token: format!(
                "{}.{signature}",
                URL_SAFE_NO_PAD.encode(serde_json::to_vec(&changed).unwrap())
            ),
            confirmed: true,
        };
        assert!(matches!(
            create_issue_for_lifecycle_at(&db, "a", "current", &input, Some(&confirmation), now()),
            Err(AppError::Conflict(_))
        ));
        assert_eq!(state(&db), before);
    }
}

#[test]
fn an_empty_duplicate_result_still_requires_confirmation_before_creating() {
    let db = database();
    let input = IssueInput {
        kind: "tech_debt".into(),
        ..input()
    };
    let preview = preview(&db, &input);
    assert!(preview.candidates.is_empty());
    assert_eq!(preview.scope.total, 0);
    assert_eq!(preview.scope.scanned, 0);
    assert!(!preview.scope.truncated);
    let before = state(&db);
    assert!(matches!(
        create_issue_for_lifecycle_at(&db, "a", "current", &input, None, now()),
        Err(AppError::Forbidden(_))
    ));
    assert_eq!(state(&db), before);
    assert!(create_issue_for_lifecycle_at(
        &db,
        "a",
        "current",
        &input,
        Some(&confirmation(&preview)),
        now()
    )
    .is_ok());
}

#[test]
fn preview_is_bound_to_every_input_field_including_non_similarity_fields() {
    let db = database();
    let input = input();
    let confirmation = confirmation(&preview(&db, &input));
    let original = serde_json::to_value(&input).unwrap();
    let before = state(&db);
    for (field, value) in [
        ("kind", serde_json::json!("improvement")),
        ("title", serde_json::json!("保存筛选条件及排序")),
        ("description", serde_json::json!("新增筛选描述")),
        ("impact", serde_json::json!("新增影响")),
        ("priority", serde_json::json!("P0")),
        ("acceptance", serde_json::json!("另一个验收要求")),
        ("reproSteps", serde_json::json!(["打开筛选器"])),
        ("expectedResult", serde_json::json!("保留条件")),
        ("actualResult", serde_json::json!("条件丢失")),
        ("environment", serde_json::json!("Windows")),
        ("relatedFiles", serde_json::json!(["src/filter.ts"])),
        ("assignee", serde_json::json!("另一位开发者")),
        ("sourceSession", serde_json::json!("another-session")),
        ("clientRequestId", serde_json::json!("another-request")),
    ] {
        let mut changed = original.clone();
        changed[field] = value;
        let changed: IssueInput = serde_json::from_value(changed).unwrap();
        assert!(
            matches!(
                create_issue_for_lifecycle_at(
                    &db,
                    "a",
                    "current",
                    &changed,
                    Some(&confirmation),
                    now()
                ),
                Err(AppError::Conflict(_))
            ),
            "未绑定字段 {field}"
        );
        assert_eq!(state(&db), before, "输入不符不能写入：{field}");
    }
}

#[test]
fn a_preview_cannot_be_reused_for_another_owned_plan_or_another_project() {
    let db = database();
    let input = input();
    let confirmation = confirmation(&preview(&db, &input));
    let before = state(&db);
    for (root, plan) in [("a", "old"), ("b", "foreign")] {
        assert!(matches!(
            create_issue_for_lifecycle_at(&db, root, plan, &input, Some(&confirmation), now()),
            Err(AppError::Conflict(_))
        ));
        assert_eq!(state(&db), before);
    }
}

#[test]
fn expired_preview_requires_a_new_preview_before_first_creation() {
    let db = database();
    let input = input();
    let confirmation = confirmation(&preview(&db, &input));
    let before = state(&db);
    for time in [
        now() - Duration::seconds(1),
        now() + Duration::minutes(10),
        now() + Duration::minutes(11),
    ] {
        assert!(matches!(
            create_issue_for_lifecycle_at(&db, "a", "current", &input, Some(&confirmation), time),
            Err(AppError::Conflict(_))
        ));
        assert_eq!(state(&db), before);
    }
    let refreshed =
        preview_issue_for_lifecycle_at(&db, "a", "current", &input, now() + Duration::minutes(11))
            .unwrap();
    assert!(create_issue_for_lifecycle_at(
        &db,
        "a",
        "current",
        &input,
        Some(&super::confirmation(&refreshed)),
        now() + Duration::minutes(11)
    )
    .is_ok());
}

#[test]
fn candidate_revisions_membership_and_scope_updates_require_a_new_preview() {
    let db = database();
    let input = input();
    for sql in [
        "UPDATE collab_issues SET revision=revision+1 WHERE id='candidate-a'",
        "UPDATE collab_issues SET priority='P0' WHERE id='candidate-a'",
        "INSERT INTO collab_issues(id,project_id,kind,title,description,status,created_at,updated_at) VALUES ('new-candidate','current','feature','保存筛选条件','切换项目后保留筛选条件','open','2026-12-08','2026-12-08')",
        "UPDATE collab_issues SET status='archived' WHERE id='candidate-z'",
        "UPDATE planning_projects SET revision=revision+1 WHERE id='current'",
        "UPDATE workspace_projects SET revision=revision+1 WHERE id='a'",
        "UPDATE planning_projects SET updated_at='2026-12-08T04:00:01Z' WHERE id='current'",
        "UPDATE workspace_projects SET updated_at='2026-12-08T04:00:02Z' WHERE id='a'",
    ] {
        let confirmation = confirmation(&preview(&db, &input));
        execute(&db, sql);
        let before = state(&db);
        assert!(matches!(create_issue_for_lifecycle_at(&db, "a", "current", &input, Some(&confirmation), now()), Err(AppError::Conflict(_))), "未检测预览后变更：{sql}");
        assert_eq!(state(&db), before);
    }
    let confirmation = confirmation(&preview(&db, &input));
    assert!(
        create_issue_for_lifecycle_at(&db, "a", "current", &input, Some(&confirmation), now())
            .is_ok()
    );
}

#[test]
fn unrelated_plan_project_kind_and_archived_changes_do_not_invalidate_confirmation() {
    let db = database();
    let input = input();
    let confirmation = confirmation(&preview(&db, &input));
    execute(&db, "UPDATE collab_issues SET title='相同标题的外部更新',revision=revision+1
        WHERE id IN ('other-plan','other-project','other-kind','other-bug','archived-candidate','mismatched-owner');");
    assert!(
        create_issue_for_lifecycle_at(&db, "a", "current", &input, Some(&confirmation), now())
            .is_ok()
    );
}

#[test]
fn changing_a_matching_candidate_beyond_the_display_limit_invalidates_the_preview() {
    let db = database();
    execute(&db, "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<10)
        INSERT INTO collab_issues(id,project_id,kind,title,description,status,created_at,updated_at)
        SELECT printf('limit-%02d',x),'current','feature','保存筛选条件','切换项目后保留筛选条件','open','2026-12-08','2026-12-08' FROM n;");
    let input = input();
    let preview = preview(&db, &input);
    assert_eq!(preview.candidates.len(), 8);
    assert!(!preview
        .candidates
        .iter()
        .any(|candidate| candidate.id == "limit-10"));
    execute(
        &db,
        "UPDATE collab_issues SET revision=revision+1 WHERE id='limit-10'",
    );
    let before = state(&db);
    assert!(matches!(
        create_issue_for_lifecycle_at(
            &db,
            "a",
            "current",
            &input,
            Some(&confirmation(&preview)),
            now()
        ),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(state(&db), before);
}

#[test]
fn confirmation_creates_one_open_issue_without_closing_merging_or_linking_candidates() {
    let db = database();
    let input = input();
    let confirmation = confirmation(&preview(&db, &input));
    let before = state(&db);
    let created =
        create_issue_for_lifecycle_at(&db, "a", "current", &input, Some(&confirmation), now())
            .unwrap();
    assert!(!created.idempotent_replay);
    assert_eq!(created.issue.project_id, "current");
    assert_eq!(created.issue.title, input.title);
    assert_eq!(created.issue.status, "open");
    assert_eq!(created.issue.revision, 1);
    assert!(created
        .duplicate_candidates
        .iter()
        .all(|candidate| candidate.id != "mismatched-owner"));
    let after = state(&db);
    assert_eq!(after.tables[0].len(), before.tables[0].len() + 1);
    assert_eq!(&after.tables[0][..before.tables[0].len()], before.tables[0]);
    assert_eq!(after.tables[1].len(), before.tables[1].len() + 1);
    assert_eq!(
        &after.tables[2..7],
        &before.tables[2..7],
        "新建不能创建重复关系、合并或关闭候选"
    );
    assert_eq!(after.tables[7].len(), before.tables[7].len() + 1);
    let replay =
        create_issue_for_lifecycle_at(&db, "a", "current", &input, Some(&confirmation), now())
            .unwrap();
    assert!(replay.idempotent_replay);
    assert_eq!(replay.issue.id, created.issue.id);
    assert_eq!(state(&db), after, "幂等重试不能增加审计或回执");
    let unconfirmed = LifecycleIssueConfirmation {
        confirmed: false,
        ..confirmation
    };
    for confirmation in [None, Some(&unconfirmed)] {
        assert!(matches!(
            create_issue_for_lifecycle_at(&db, "a", "current", &input, confirmation, now()),
            Err(AppError::Forbidden(_))
        ));
        assert_eq!(state(&db), after);
    }
}

#[test]
fn persisted_replay_after_reopening_the_database_returns_the_current_object_once() {
    let directory =
        std::env::temp_dir().join(format!("taskdock-intake-test-{}", uuid::Uuid::new_v4()));
    let path = directory.join("intake.db");
    let db = Db::open(&path).unwrap();
    fixture(&db);
    let input = input();
    let confirmation = confirmation(&preview(&db, &input));
    let created =
        create_issue_for_lifecycle_at(&db, "a", "current", &input, Some(&confirmation), now())
            .unwrap();
    db.with_transaction(|conn| {
        conn.execute("UPDATE collab_issues SET description='创建后由正常编辑更新',revision=revision+1 WHERE id=?1", [&created.issue.id])?;
        Ok(())
    }).unwrap();
    drop(db);

    let reopened = Db::open(&path).unwrap();
    let before = state(&reopened);
    let replay = create_issue_for_lifecycle_at(
        &reopened,
        "a",
        "current",
        &input,
        Some(&confirmation),
        now() + Duration::days(1),
    )
    .unwrap();
    assert!(replay.idempotent_replay);
    assert_eq!(replay.issue.id, created.issue.id);
    assert_eq!(replay.issue.revision, 2);
    assert_eq!(replay.issue.description, "创建后由正常编辑更新");
    assert_eq!(state(&reopened), before);
    assert_eq!(
        reopened
            .with_read(|conn| load_issue(conn, &created.issue.id))
            .unwrap()
            .revision,
        2
    );
    let changed = IssueInput {
        impact: "同请求标识绑定不同内容".into(),
        ..input
    };
    let changed_confirmation = super::confirmation(&preview(&reopened, &changed));
    assert!(matches!(
        create_issue_for_lifecycle_at(
            &reopened,
            "a",
            "current",
            &changed,
            Some(&changed_confirmation),
            now()
        ),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(state(&reopened), before);
    drop(reopened);
    std::fs::remove_dir_all(directory).unwrap();
}
