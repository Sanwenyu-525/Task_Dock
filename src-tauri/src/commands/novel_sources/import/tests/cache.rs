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
    cache.insert_receipt(&fixture.project, result, now + Duration::from_secs(10));
    assert!(!cache.pending.contains_key("preview-0"));
    assert_eq!(cache.pending.len(), MAX_CACHED_PLANS - 1);
    assert_eq!(cache.receipts.len(), MAX_CACHED_RECEIPTS);
    assert!(!cache.receipts.contains_key("receipt-0"));
    assert_eq!(
        cache
            .replay_receipt(&fixture.project, "preview-0", now)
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
    cache.insert_receipt(&fixture.project, result.clone(), now);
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
        .replay_receipt(&fixture.project, "committed", now)
        .unwrap()
        .unwrap();
    assert_eq!(
        serde_json::to_value(replay).unwrap(),
        serde_json::to_value(result).unwrap()
    );
    assert!(matches!(
        cache.replay_receipt("other-project", "committed", now),
        Err(AppError::NotFound(_))
    ));
    assert!(cache
        .replay_receipt(&fixture.project, "committed", now + RECEIPT_TTL)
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
