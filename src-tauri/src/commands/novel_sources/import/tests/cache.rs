use std::time::{Duration, Instant};

use super::super::{
    apply, plan, CachedPlan, ImportPlanCache, NovelImportResult, MAX_CACHED_PLANS,
    MAX_CACHED_RECEIPTS, PLAN_TTL, RECEIPT_TTL,
};
use super::Fixture;
use crate::error::AppError;

fn template(fixture: &Fixture) -> CachedPlan {
    fixture
        .db
        .with_read(|conn| {
            plan::build_import_plan_in_conn(conn, &fixture.project, fixture.request.clone())
        })
        .unwrap()
}

fn entry(template: &CachedPlan, id: &str, expires_at: Instant) -> CachedPlan {
    let mut cached = template.clone();
    cached.plan.plan_id = id.into();
    cached.expires_at = expires_at;
    cached
}

fn receipt_result(id: &str) -> NovelImportResult {
    NovelImportResult {
        plan_id: id.into(),
        applied_at: "2026-12-08T00:00:00Z".into(),
        created: 1,
        updated: 0,
        linked: 0,
        skipped: 0,
        conflicts: 0,
        chapters: vec![],
    }
}

#[test]
fn receipts_and_live_previews_have_independent_capacity_and_stale_write_conflicts() {
    let fixture = Fixture::new();
    let template = template(&fixture);
    let now = Instant::now();
    let mut cache = ImportPlanCache::default();
    for index in 0..MAX_CACHED_RECEIPTS {
        cache.insert_receipt(
            &fixture.project,
            None,
            receipt_result(&format!("receipt-{index}")),
            now + Duration::from_secs(index as u64),
        );
    }
    for index in 0..MAX_CACHED_PLANS {
        let id = format!("preview-{index}");
        cache.insert_pending(
            entry(
                &template,
                &id,
                now + PLAN_TTL + Duration::from_secs(index as u64),
            ),
            now,
        );
    }
    assert_eq!(cache.pending.len(), MAX_CACHED_PLANS);
    assert_eq!(cache.receipts.len(), MAX_CACHED_RECEIPTS);
    let first = cache.pending.get("preview-0").unwrap().clone();
    let second = cache.pending.get("preview-1").unwrap().clone();
    let result = fixture
        .db
        .with_transaction(|conn| apply::apply_prepared_in_conn(conn, &fixture.project, &first))
        .unwrap();
    assert_eq!(result.created, 1);
    cache.insert_receipt(&fixture.project, None, result, now + Duration::from_secs(10));
    assert!(!cache.pending.contains_key("preview-0"));
    assert_eq!(cache.pending.len(), MAX_CACHED_PLANS - 1);
    assert_eq!(cache.receipts.len(), MAX_CACHED_RECEIPTS);
    assert!(!cache.receipts.contains_key("receipt-0"));
    assert_eq!(
        cache
            .replay_receipt(&fixture.project, "preview-0", None, now)
            .unwrap()
            .unwrap()
            .created,
        1
    );
    assert!(matches!(
        fixture
            .db
            .with_transaction(|conn| apply::apply_prepared_in_conn(
                conn,
                &fixture.project,
                &second
            )),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(fixture.chapter_count(), 1);
}

#[test]
fn a_successful_receipt_survives_pending_eviction_and_new_previews() {
    let fixture = Fixture::new();
    let template = template(&fixture);
    let now = Instant::now();
    let mut cache = ImportPlanCache::default();
    cache.insert_pending(
        entry(&template, "committed", now + Duration::from_secs(100)),
        now,
    );
    for index in 1..MAX_CACHED_PLANS {
        cache.insert_pending(
            entry(
                &template,
                &format!("preview-{index}"),
                now + Duration::from_secs(200 + index as u64),
            ),
            now,
        );
    }
    let applying = cache.pending.get("committed").unwrap().clone();
    let result = fixture
        .db
        .with_transaction(|conn| apply::apply_prepared_in_conn(conn, &fixture.project, &applying))
        .unwrap();
    // 模拟事务期间另一个预览拿满待确认槽位：完成提交的计划已被挤出。
    cache.insert_pending(entry(&template, "meanwhile", now + PLAN_TTL), now);
    assert!(!cache.pending.contains_key("committed"));
    cache.insert_receipt(&fixture.project, None, result.clone(), now);
    for index in 0..(MAX_CACHED_PLANS * 2) {
        cache.insert_pending(
            entry(
                &template,
                &format!("new-{index}"),
                now + PLAN_TTL + Duration::from_secs(index as u64),
            ),
            now,
        );
    }
    assert_eq!(cache.pending.len(), MAX_CACHED_PLANS);
    assert_eq!(cache.receipts.len(), 1);
    let replay = cache
        .replay_receipt(&fixture.project, "committed", None, now)
        .unwrap()
        .unwrap();
    assert_eq!(
        serde_json::to_value(replay).unwrap(),
        serde_json::to_value(result).unwrap()
    );
    assert!(matches!(
        cache.replay_receipt("other-project", "committed", None, now),
        Err(AppError::NotFound(_))
    ));
    assert!(cache
        .replay_receipt(&fixture.project, "committed", None, now + RECEIPT_TTL)
        .unwrap()
        .is_none());
    assert_eq!(fixture.chapter_count(), 1);
}

#[test]
fn expiry_and_oldest_eviction_are_independent_for_previews_and_receipts() {
    let fixture = Fixture::new();
    let template = template(&fixture);
    let now = Instant::now();
    let mut cache = ImportPlanCache::default();
    for index in 0..MAX_CACHED_PLANS {
        cache.insert_pending(
            entry(
                &template,
                &format!("preview-{index}"),
                now + PLAN_TTL + Duration::from_secs(index as u64 + 1),
            ),
            now,
        );
    }
    for index in 0..MAX_CACHED_RECEIPTS {
        cache.insert_receipt(
            &fixture.project,
            None,
            receipt_result(&format!("receipt-{index}")),
            now + Duration::from_secs(index as u64),
        );
    }
    cache.insert_pending(
        entry(
            &template,
            "latest-preview",
            now + PLAN_TTL + Duration::from_secs(100),
        ),
        now + Duration::from_secs(8),
    );
    assert!(!cache.pending.contains_key("preview-0"));
    assert!(cache.pending.contains_key("preview-1"));
    assert_eq!(cache.receipts.len(), MAX_CACHED_RECEIPTS);
    cache.insert_receipt(
        &fixture.project,
        None,
        receipt_result("latest-receipt"),
        now + Duration::from_secs(16),
    );
    assert!(!cache.receipts.contains_key("receipt-0"));
    assert!(cache.receipts.contains_key("receipt-1"));
    assert_eq!(cache.pending.len(), MAX_CACHED_PLANS);
    cache.clear_expired(now + RECEIPT_TTL + Duration::from_secs(8));
    assert!(cache.pending.is_empty());
    assert_eq!(cache.receipts.len(), 1);
    assert!(cache.receipts.contains_key("latest-receipt"));
    cache.clear_expired(now + RECEIPT_TTL + Duration::from_secs(16));
    assert!(cache.receipts.is_empty());
}

#[test]
fn restore_epoch_invalidates_cached_confirmations_and_receipts_even_for_identical_data() {
    use super::super::{source_restore_epoch, preview_import_impl, PLAN_CACHE};
    use crate::commands::backup::{NOVEL_PREVIEW_EPOCH_KEY, RESTORE_COMMIT_KEY};
    use crate::commands::project_workspace::workspace_project_set_status_impl;
    use rusqlite::params;

    let fixture = Fixture::new();
    let preview = preview_import_impl(&fixture.db, &fixture.project, fixture.request.clone()).unwrap();
    let result = apply::apply_import_impl(&fixture.db, &fixture.project, &preview.plan_id).unwrap();
    assert_eq!(result.created, 1);
    assert_eq!(fixture.chapter_count(), 1);
    assert_eq!(apply::apply_import_impl(&fixture.db, &fixture.project, &preview.plan_id).unwrap().created, 1);
    let prior_epoch = fixture.db.with_read(source_restore_epoch).unwrap();
    workspace_project_set_status_impl(&fixture.db, &fixture.project, "archived".into()).unwrap();
    assert!(apply::apply_import_impl(&fixture.db, &fixture.project, &preview.plan_id).unwrap_err().to_string().contains("归档"));
    workspace_project_set_status_impl(&fixture.db, &fixture.project, "active".into()).unwrap();
    let pending = template(&fixture);
    let cli_plan = fixture.preview();
    let prepared = fixture.prepare(&cli_plan).unwrap();
    // 模拟备份提交后旋转真实代次；正文、文件、来源及章节ID完全不变。
    fixture.db.with_transaction(|conn| {
        conn.execute("INSERT INTO application_settings(key,value,updated_at) VALUES(?1,?2,'t')
            ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![NOVEL_PREVIEW_EPOCH_KEY,serde_json::to_string("restored-identical")?])?;
        Ok(())
    }).unwrap();
    let new_epoch = fixture.db.with_read(source_restore_epoch).unwrap();
    assert_ne!(prior_epoch, new_epoch);
    assert_eq!(fixture.chapter_count(), 1);
    assert!(matches!(fixture.db.with_transaction(|conn| apply::apply_prepared_in_conn(conn, &fixture.project, &pending)),Err(AppError::Conflict(_))));
    assert!(matches!(fixture.db.with_transaction(|conn| prepared.apply_in_conn(conn, &fixture.project)),Err(AppError::Conflict(_))));
    assert!(matches!(fixture.prepare(&cli_plan),Err(AppError::Conflict(_))));
    // 即使结果仍位于回执缓存，真实 apply 入口也不再假报已提交。
    {
        let mut cache = PLAN_CACHE.lock().unwrap();
        cache.insert_receipt(&fixture.project, prior_epoch, result, Instant::now());
    }
    assert!(apply::apply_import_impl(&fixture.db, &fixture.project, &preview.plan_id).unwrap_err().to_string().contains("import_plan_stale"));
    let fresh = preview_import_impl(&fixture.db, &fixture.project, fixture.request.clone()).unwrap();
    assert_eq!(fresh.summary.skip, 1);
    assert_eq!(apply::apply_import_impl(&fixture.db, &fixture.project, &fresh.plan_id).unwrap().skipped, 1);

    fixture.db.with_transaction(|conn| {
        conn.execute("INSERT INTO application_settings(key,value,updated_at) VALUES(?1,'invalid','t')",[RESTORE_COMMIT_KEY])?;
        Ok(())
    }).unwrap();
    assert!(matches!(preview_import_impl(&fixture.db, &fixture.project, fixture.request.clone()),Err(AppError::Conflict(_))));
    assert!(matches!(apply::apply_import_impl(&fixture.db, &fixture.project, &fresh.plan_id),Err(AppError::Conflict(_))));
    fixture.db.with_transaction(|conn| {
        conn.execute("DELETE FROM application_settings WHERE key=?1",[RESTORE_COMMIT_KEY])?;
        conn.execute("UPDATE application_settings SET value='invalid' WHERE key=?1",[NOVEL_PREVIEW_EPOCH_KEY])?;
        Ok(())
    }).unwrap();
    assert!(matches!(apply::apply_import_impl(&fixture.db, &fixture.project, &fresh.plan_id),Err(AppError::Conflict(_))));
    assert_eq!(fixture.chapter_count(), 1);
}
