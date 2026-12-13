//! 只推进内存作业和合成卷结果，不枚举真实磁盘、不调用 Shell。

use super::*;
use crate::recycle::volume::EmptyOutcome;

fn queued(total: usize) -> JobHandle {
    new_handle(JobSpec {
        kind: "empty",
        total,
        message: Some("永久删除，无法恢复".into()),
        cancelable: true,
    })
}

fn record(worker: &JobHandle, label: &str, plan: EmptyVolumePlan) {
    record_result(
        worker,
        JobEntryResult {
            label: label.into(),
            status: plan.entry_status.into(),
            code: plan.code,
            message: plan.message,
        },
    );
}

#[test]
fn current_volume_reports_only_stage_changes_without_erasing_cancel() {
    let worker = queued(2);
    assert!(worker.begin_running(true));
    assert!(set_empty_progress(&worker, "C:", false));
    assert!(!set_empty_progress(&worker, "C:", false));
    assert!(set_empty_progress(&worker, "D:", false));
    assert_eq!(worker.snapshot().phase, "executing");
    assert!(worker.snapshot().message.unwrap().contains("正在清空 D:"));
    assert!(set_empty_progress(&worker, "D:", true));
    assert_eq!(worker.snapshot().phase, "verifying");
    assert!(worker.snapshot().message.unwrap().contains("正在核对 D:"));
    assert_eq!(worker.snapshot().done, 0);
    assert!(worker.cancel());
    let cancelling = worker.snapshot().message;
    assert!(!set_empty_progress(&worker, "D:", true));
    assert_eq!(worker.snapshot().message, cancelling);
}

#[test]
fn prior_busy_volume_does_not_hide_uncertain_cancellation() {
    let worker = queued(2);
    assert!(worker.begin_running(true));
    record_result(
        &worker,
        JobEntryResult {
            label: "C:".into(),
            status: "failed".into(),
            code: "RECYCLE_VOLUME_BUSY".into(),
            message: Some("磁盘正在被其他任务清空".into()),
        },
    );
    assert!(worker.cancel());
    record(
        &worker,
        "D:",
        plan_empty_outcome(&EmptyOutcome::CancelledAfterStart { batches: 2 }, None),
    );
    finish_empty(&worker, true, false);
    let message = worker.snapshot().message.unwrap();
    assert!(message.contains("C: 磁盘正在被其他任务清空"));
    assert!(message.contains("D: 执行中取消") && message.contains("2 批"));
}

#[test]
fn empty_refuses_false_pause_but_accepts_cancel() {
    let pending = queued(1);
    assert!(pending.cancel());
    assert!(!pending.begin_running(true));
    assert!(pending.snapshot().message.unwrap().contains("未执行删除"));

    let worker = queued(1);
    assert!(worker.begin_running(true));
    assert!(!worker.pause());
    assert_eq!(worker.snapshot().status, "running");
    assert!(worker.cancel());
    assert_eq!(worker.snapshot().status, "cancelling");
    assert!(worker
        .snapshot()
        .message
        .unwrap()
        .contains("等待当前卷结果"));
    finish_empty(&worker, true, false);
    assert!(worker.snapshot().message.unwrap().contains("未被修改"));
}

#[test]
fn cancel_between_volumes_or_before_second_dispatch_cannot_undo_first() {
    for dispatched in [false, true] {
        let worker = queued(2);
        assert!(worker.begin_running(true));
        record(
            &worker,
            "C:",
            plan_empty_outcome(&EmptyOutcome::Completed, Some(Ok(()))),
        );
        assert_eq!((worker.snapshot().done, worker.snapshot().total), (1, 2));
        assert!(worker.cancel());
        if dispatched {
            record(
                &worker,
                "D:",
                plan_empty_outcome(&EmptyOutcome::CancelledBeforeStart, None),
            );
        }
        finish_empty(&worker, true, false);
        let snapshot = worker.snapshot();
        assert_eq!(snapshot.status, "cancelled");
        assert_eq!(snapshot.ok, 1);
        let message = snapshot.message.unwrap();
        assert!(message.contains("1/2 个卷"));
        assert!(message.contains("无法恢复"));
        assert!(!message.contains("未被修改"));
    }
}

#[test]
fn cancellation_without_heartbeat_is_not_proof_of_deletion_or_no_change() {
    let worker = queued(1);
    assert!(worker.begin_running(true));
    assert!(worker.cancel());
    record(
        &worker,
        "D:",
        plan_empty_outcome(&EmptyOutcome::CancelledAfterStart { batches: 0 }, None),
    );
    finish_empty(&worker, true, false);
    let message = worker.snapshot().message.unwrap();
    assert!(message.contains("0 批") && message.contains("未知"));
    assert!(!message.contains("未被修改") && !message.contains("部分项目已永久删除"));
}

#[test]
fn late_cancel_does_not_relabel_verified_volumes_as_cancelled() {
    let worker = queued(1);
    assert!(worker.begin_running(true));
    record(
        &worker,
        "C:",
        plan_empty_outcome(&EmptyOutcome::Completed, Some(Ok(()))),
    );
    assert!(worker.cancel());
    finish_empty(&worker, false, false);
    assert_eq!(worker.snapshot().status, "completed");
    assert!(worker
        .snapshot()
        .message
        .unwrap()
        .contains("已核对完成全部"));
}

#[test]
fn unverified_busy_and_index_failures_surface_actual_volume_reason() {
    let unknown = EmptyOutcome::Unverified {
        code: "SHELL_TIMEOUT".into(),
        message: "连续 15 分钟无批次进展".into(),
        batches: 3,
    };
    for (plan, detail, status) in [
        (
            plan_empty_outcome(&unknown, None),
            "连续 15 分钟无批次进展（已确认 3 批）",
            "failed",
        ),
        (
            plan_empty_outcome(&EmptyOutcome::Completed, Some(Err("仍有条目".into()))),
            "仍有条目",
            "partial",
        ),
        (
            plan_empty_outcome(
                &EmptyOutcome::Failed {
                    code: "RECYCLE_VOLUME_BUSY".into(),
                    message: "磁盘正在被其他任务清空".into(),
                },
                None,
            ),
            "磁盘正在被其他任务清空",
            "failed",
        ),
    ] {
        let worker = queued(1);
        assert!(worker.begin_running(true));
        record(&worker, "D:", plan);
        finish_empty(&worker, false, true);
        let snapshot = worker.snapshot();
        assert_eq!(snapshot.status, status);
        let message = snapshot.message.unwrap();
        assert!(message.contains("D:") && message.contains(detail));
        assert!(message.contains("自动同步失败"));
        assert!(!message.contains("回收站已清空"));
    }
}
