//! 发行批准的证据快照与可编辑台账隔离断言。
use super::*;

pub(super) fn assert_approval_facts_remain_historical(
    db: &Db,
    id: &str,
    approved: &GameLifecycleState,
) {
    let approval_snapshot = approved.activity[0].gate.as_ref().unwrap();
    assert!(approval_snapshot
        .evidence_snapshots
        .iter()
        .any(|snapshot| snapshot.evidence.kind == ReleasePlan
            && snapshot
                .build
                .as_ref()
                .is_some_and(|build| build["id"] == "main-build")));
    let test_snapshot = approval_snapshot
        .test_fact_snapshots
        .iter()
        .find(|snapshot| snapshot.fact["recordId"] == "main-test")
        .unwrap();
    assert_eq!(test_snapshot.fact["source"], "manual");
    assert_eq!(test_snapshot.fact["projectTest"]["summary"], "");
    db.with_conn(|conn| {
        conn.execute("UPDATE game_tests SET note = '审批后追加台账备注' WHERE project_id = ?1 AND id = 'main-test'", [id])?;
        Ok(())
    }).unwrap();
    let changed_ledger = get(db, id).unwrap();
    assert_eq!(
        changed_ledger.gate.next_stage,
        Some(Release),
        "台账事实变化使旧审批失效，即使旧hash未覆盖note"
    );
    let historical = changed_ledger
        .activity
        .iter()
        .find(|entry| entry.kind == "release_approved")
        .unwrap();
    assert_eq!(
        historical
            .gate
            .as_ref()
            .unwrap()
            .test_fact_snapshots
            .iter()
            .find(|snapshot| snapshot.fact["recordId"] == "main-test")
            .unwrap()
            .fact["projectTest"]["note"],
        ""
    );
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE game_tests SET note = '' WHERE project_id = ?1 AND id = 'main-test'",
            [id],
        )?;
        Ok(())
    })
    .unwrap();
}
