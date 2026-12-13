//! 统一文件操作服务（FileOperationService 的实现层）。
//!
//! 所有「批量、长耗时、可取消」的文件操作都在这里排队执行：
//! - `copy` / `move`：复用 [`crate::file_workspace::copy_paths`] /
//!   [`crate::file_workspace::move_paths`]；
//! - `delete` / `delete_permanent`：复用 [`crate::file_workspace::delete_paths`]
//!   （分批调用，不重复实现删除语义）；
//! - `restore` / `purge`：交给回收站原生层（`IFileOperation`），成功后更新索引；
//! - `empty`：逐卷 `SHEmptyRecycleBinW`，某卷失败不影响其他卷；
//! - 进度、成功/失败/跳过/部分完成计数、失败原因、取消：统一 `JobSnapshot`。
//!
//! ## 调度模型（2026-11 收敛）
//! - **固定工作线程池**（[`MAX_CONCURRENT_HEAVY`] 个 worker），不是「每个任务一个
//!   线程」：任务先进入 `pending`，被 worker 取走才变 `running`；
//! - 高 IO 操作受全局并发上限约束，轻量查询（列表/统计）根本不走任务队列；
//! - 队列有界（[`MAX_PENDING`]），满时显式拒绝而不是无限堆积；
//! - 取消：`pending` 直接终止；`running` 进入 `cancelling`，由任务在批次边界停止
//!   （已落地的不可逆操作无法回滚，文案必须如实说明）；复制/移动/重命名在顶层
//!   条目之间检查取消，当前单个文件/目录不能中途打断，取消不承诺立即结束。
//!
//! ## 约束
//! - 失败明细有界（最多 [`MAX_FAILURES`] 条），避免 4 万条失败把内存与事件载荷撑爆；
//! - 成功/失败逐条记录，单个条目失败不会中断整批；
//! - 任务只在进程内存在：应用退出后**不能恢复执行**，重启后注册表为空，
//!   不伪造「仍在运行」；
//! - `JobRegistry` 只淘汰**终态**任务；运行中的任务无论历史多长都不会被移除。

pub(crate) use std::collections::{HashMap, VecDeque};
pub(crate) use std::path::PathBuf;
pub(crate) use std::sync::atomic::{AtomicBool, Ordering};
pub(crate) use std::sync::{Arc, Condvar, Mutex};

pub(crate) use serde::Serialize;
pub(crate) use tauri::{AppHandle, Emitter, Manager};

pub(crate) use crate::db::Db;
pub(crate) use crate::error::{AppError, AppResult};
pub(crate) use crate::recycle::index as recycle_index;
pub(crate) use crate::recycle::ops::{self, NativeTarget, RestoreConflict};

/// 进度事件名（前端 `bridge.ts` 订阅同一常量）。
pub const JOB_EVENT: &str = "recycle:job-progress";

/// 每批交给文件工作区删除的条数（与其 `MAX_OP_PATHS` 一致）。
const DELETE_BATCH: usize = 500;
/// 回收站原生操作每批条数（Shell 队列一次提交，减少 COM 往返）。
const NATIVE_BATCH: usize = 40;
/// 失败明细上限。
const MAX_FAILURES: usize = 200;
/// 历史任务上限（只统计终态任务）。
const MAX_HISTORY: usize = 24;
/// 排队任务上限：超过时显式拒绝，避免无界堆积。
const MAX_PENDING: usize = 32;
/// 全局高 IO 并发上限（同时执行的批量文件任务数）。
const MAX_CONCURRENT_HEAVY: usize = 2;

/// 条目结果码：系统操作无法执行、本次**只从索引移除**（数据已不存在或元数据损坏）。
/// 不是失败，也绝不是「永久删除成功」——磁盘上的 `$I`/`$R` 没有被修改。
pub const RECYCLE_INDEX_ONLY: &str = "RECYCLE_INDEX_ONLY";

mod archive;
mod claims;
mod empty;
mod job;
mod recycle_ops;
mod scheduler;
mod submit;
mod transfer;
mod undo_delete;
mod write;

pub use archive::*;
pub use claims::*;
pub use empty::*;
pub use job::*;
pub use recycle_ops::*;
pub use scheduler::*;
pub use submit::*;
pub use transfer::*;
pub use undo_delete::start_undo_delete;
pub use write::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_one_really_writes_text_and_copies_without_app_handle() {
        let dir = std::env::temp_dir().join(format!("taskdock-write-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let text_target = dir.join("a.txt").to_string_lossy().to_string();
        let entry = WriteEntry {
            item_id: "i1".into(),
            label: "文本".into(),
            target: text_target.clone(),
            text: Some("真实写入内容".into()),
            copy_from: None,
            overwrite: false,
            merged: false,
        };
        let report = write_one_for_test(&entry);
        assert_eq!(report.status, "ok", "{}", report.reason.unwrap_or_default());
        assert_eq!(
            std::fs::read_to_string(&text_target).unwrap(),
            "真实写入内容"
        );

        let source = dir.join("src.txt");
        std::fs::write(&source, "复制来源").unwrap();
        let copy_target = dir.join("b.txt").to_string_lossy().to_string();
        let copy = WriteEntry {
            item_id: "i2".into(),
            label: "复制".into(),
            target: copy_target.clone(),
            text: None,
            copy_from: Some(source.to_string_lossy().to_string()),
            overwrite: false,
            merged: false,
        };
        let report = write_one_for_test(&copy);
        assert_eq!(report.status, "ok", "{}", report.reason.unwrap_or_default());
        assert_eq!(std::fs::read_to_string(&copy_target).unwrap(), "复制来源");

        let conflict = write_one_for_test(&entry);
        assert_eq!(conflict.status, "skipped");
        assert_eq!(conflict.code.as_deref(), Some("FS_OP_CONFLICT"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn backend_continuation_empty_selection_cannot_empty_all_volumes() {
        assert!(validate_empty_selection(Some(&[])).is_err());
        assert!(validate_empty_selection(None).is_ok());
        assert!(validate_empty_selection(Some(&["C:".into()])).is_ok());
    }

    fn make_handle(kind: &'static str, total: usize) -> JobHandle {
        new_handle(JobSpec {
            kind,
            total,
            message: None,
            cancelable: true,
        })
    }

    const BIN_C: &str = r"C:\$Recycle.Bin\S-1-5-21-1";
    const BIN_D: &str = r"D:\$Recycle.Bin\S-1-5-21-1";

    /// §4.2 并发测试矩阵：条目 ↔ 条目、条目 ↔ 整卷、跨卷互不影响。
    #[test]
    fn layered_claims_match_the_volume_entry_conflict_matrix() {
        let claims = RecycleClaims::new();
        // D 盘 A 条目被恢复任务占用。
        assert_eq!(claims.try_claim_entry(BIN_D, "A", "job-1", "restore"), None);
        // 同条目：恢复 / 永久删除都拒绝，并回报占用方类型。
        assert_eq!(
            claims.try_claim_entry(BIN_D, "A", "job-2", "restore"),
            Some(ClaimConflict {
                holder: "restore",
                volume_wide: false
            })
        );
        assert_eq!(
            claims.try_claim_entry(BIN_D, "A", "job-3", "purge"),
            Some(ClaimConflict {
                holder: "restore",
                volume_wide: false
            })
        );
        // D 盘清空：该卷存在条目操作 → 拒绝。
        assert_eq!(
            claims.try_claim_volume(BIN_D, "job-4", "empty"),
            Some(ClaimConflict {
                holder: "restore",
                volume_wide: false
            })
        );
        // 同卷不同条目、不同卷同条目都允许。
        assert_eq!(claims.try_claim_entry(BIN_D, "B", "job-5", "purge"), None);
        assert_eq!(claims.try_claim_entry(BIN_C, "A", "job-6", "restore"), None);
    }

    /// 先清空再操作条目：同卷条目一律拒绝，其余卷仍可并行。
    #[test]
    fn volume_claim_blocks_entries_on_the_same_disk_only() {
        let claims = RecycleClaims::new();
        assert_eq!(claims.try_claim_volume(BIN_D, "job-empty", "empty"), None);
        assert_eq!(
            claims.try_claim_entry(BIN_D, "A", "job-r", "restore"),
            Some(ClaimConflict {
                holder: "empty",
                volume_wide: true
            })
        );
        assert_eq!(
            claims.try_claim_entry(BIN_D, "B", "job-p", "purge"),
            Some(ClaimConflict {
                holder: "empty",
                volume_wide: true
            })
        );
        assert_eq!(
            claims.try_claim_volume(BIN_D, "job-empty-2", "empty"),
            Some(ClaimConflict {
                holder: "empty",
                volume_wide: true
            })
        );
        // 另一个卷不受影响（不做全局串行）。
        assert_eq!(claims.try_claim_entry(BIN_C, "A", "job-c", "restore"), None);
        // 但 C 盘此时也有在途条目：C 盘清空同样被拒绝（卷级检查对任何卷都成立）。
        assert_eq!(
            claims.try_claim_volume(BIN_C, "job-c-empty", "empty"),
            Some(ClaimConflict {
                holder: "restore",
                volume_wide: false
            })
        );
        claims.release_job("job-c");
        assert_eq!(claims.try_claim_volume(BIN_C, "job-c-empty", "empty"), None);
    }

    /// 同一任务内部重复声明（多次提交同一个 ID）不得自我冲突。
    #[test]
    fn repeated_claims_by_the_same_job_are_idempotent() {
        let claims = RecycleClaims::new();
        for _ in 0..3 {
            assert_eq!(claims.try_claim_entry(BIN_D, "A", "job-1", "restore"), None);
        }
        assert_eq!(claims.active(), 1, "重复声明只登记一条");

        let claims = RecycleClaims::new();
        assert!(claims.try_claim_volume(BIN_D, "job-1", "empty").is_none());
        assert!(claims.try_claim_volume(BIN_D, "job-1", "empty").is_none());
        assert!(claims
            .try_claim_entry(BIN_D, "A", "job-1", "empty")
            .is_none());
        assert_eq!(claims.active(), 1, "整卷占用已覆盖该卷全部条目");
    }

    /// 多线程同时竞争同一条目：只允许一个赢家。
    #[test]
    fn concurrent_claims_admit_exactly_one_winner() {
        let claims: &'static RecycleClaims = Box::leak(Box::new(RecycleClaims::new()));
        let barrier = Arc::new(std::sync::Barrier::new(8));
        let threads: Vec<_> = (0..8)
            .map(|index| {
                let barrier = Arc::clone(&barrier);
                std::thread::spawn(move || {
                    barrier.wait();
                    claims
                        .try_claim_entry(BIN_D, "A", &format!("job-{index}"), "restore")
                        .is_none()
                })
            })
            .collect();
        let winners = threads
            .into_iter()
            .map(|handle| usize::from(handle.join().unwrap()))
            .sum::<usize>();
        assert_eq!(winners, 1, "并发声明必须只有一个成功");
        assert_eq!(claims.active(), 1);
        for index in 0..8 {
            claims.release_job(&format!("job-{index}"));
        }
        assert_eq!(claims.active(), 0);
    }

    /// 正常结束 / 中途取消 / worker panic：占用都必须释放。
    #[test]
    fn claims_are_released_on_finish_cancel_and_panic() {
        let claims: &'static RecycleClaims = Box::leak(Box::new(RecycleClaims::new()));
        {
            let _guard = ClaimsGuard {
                claims,
                job_id: "job-finish".into(),
            };
            assert!(claims
                .try_claim_entry(BIN_D, "A", "job-finish", "restore")
                .is_none());
        }
        assert_eq!(claims.active(), 0);

        {
            let _guard = ClaimsGuard {
                claims,
                job_id: "job-cancel".into(),
            };
            assert!(claims
                .try_claim_entry(BIN_D, "A", "job-cancel", "purge")
                .is_none());
            assert!(claims
                .try_claim_volume(BIN_C, "job-cancel", "empty")
                .is_none());
        }
        assert_eq!(claims.active(), 0, "取消路径必须释放条目与卷两类占用");

        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(|_| {}));
        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = ClaimsGuard {
                claims,
                job_id: "job-panic".into(),
            };
            assert!(claims
                .try_claim_volume(BIN_D, "job-panic", "empty")
                .is_none());
            panic!("worker 异常退出");
        }));
        std::panic::set_hook(previous);
        assert!(panicked.is_err());
        assert_eq!(claims.active(), 0, "panic 展开必须释放占用");
        assert!(
            claims
                .try_claim_volume(BIN_D, "job-after", "empty")
                .is_none(),
            "释放后其他任务必须能取得整卷"
        );
        claims.release_job("job-after");
    }

    /// 清空结果 → 处置计划：启动前/启动后取消语义完全不同。
    #[test]
    fn empty_plan_distinguishes_cancel_before_start_from_cancel_after_start() {
        use crate::recycle::volume::EmptyOutcome;

        let before = plan_empty_outcome(&EmptyOutcome::CancelledBeforeStart, None);
        assert_eq!(before.entry_status, "skipped");
        assert!(!before.mark_reconcile, "启动前取消不得把缓存标成失效");
        assert!(before.cancelled);
        assert!(before.job_message.unwrap().contains("未被修改"));

        for batches in [0usize, 1, 9] {
            let after = plan_empty_outcome(&EmptyOutcome::CancelledAfterStart { batches }, None);
            assert_eq!(after.code, "RECYCLE_CANCELLED_AFTER_START");
            assert!(after.mark_reconcile, "启动后取消必须按真实 $I/$R 重新对账");
            assert!(after.cancelled);
            assert_ne!(after.entry_status, "ok", "已发生删除的取消不是成功");
            assert!(after.message.unwrap().contains(&batches.to_string()));
        }
    }

    /// Shell 结果与 SQLite 更新必须分开表达。
    #[test]
    fn empty_plan_separates_shell_result_from_index_update() {
        use crate::recycle::volume::EmptyOutcome;

        let ok = plan_empty_outcome(&EmptyOutcome::Completed, Some(Ok(())));
        assert_eq!((ok.entry_status, ok.code.as_str()), ("ok", "OK"));
        assert!(!ok.mark_reconcile);

        let index_failed =
            plan_empty_outcome(&EmptyOutcome::Completed, Some(Err("db locked".into())));
        assert_eq!(
            index_failed.entry_status, "partial",
            "系统操作已完成，不能记成 Shell 失败"
        );
        assert_eq!(index_failed.code, "INDEX_UPDATE_FAILED");
        assert!(index_failed.mark_reconcile, "索引失败必须触发重新对账");

        let failed = plan_empty_outcome(
            &EmptyOutcome::Failed {
                code: "EMPTY_REMAINS".into(),
                message: "仍有条目".into(),
            },
            None,
        );
        assert_eq!(failed.entry_status, "failed");
        assert!(failed.mark_reconcile);

        let unverified = plan_empty_outcome(
            &EmptyOutcome::Unverified {
                code: "EMPTY_UNVERIFIED".into(),
                message: "无法核对清空结果".into(),
                batches: 2,
            },
            None,
        );
        assert_eq!(unverified.entry_status, "failed");
        assert_eq!(
            unverified.code, "EMPTY_UNVERIFIED",
            "未核实必须有独立稳定码"
        );
        assert!(unverified.mark_reconcile);
        assert!(unverified
            .message
            .as_deref()
            .unwrap_or_default()
            .contains('2'));
        assert!(unverified.job_message.is_some(), "UI 必须被告知结果待核对");
    }

    /// 进程异常退出（子进程被杀）也不得被当成成功。
    #[test]
    fn empty_plan_never_reports_success_for_unknown_outcomes() {
        use crate::recycle::volume::EmptyOutcome;
        for outcome in [
            EmptyOutcome::CancelledBeforeStart,
            EmptyOutcome::CancelledAfterStart { batches: 0 },
            EmptyOutcome::Unverified {
                code: "EMPTY_UNVERIFIED".into(),
                message: "清空子进程异常退出".into(),
                batches: 4,
            },
            EmptyOutcome::Completed,
        ] {
            let plan = plan_empty_outcome(&outcome, None);
            assert_ne!(
                (plan.entry_status, plan.code.as_str()),
                ("ok", "OK"),
                "缺少对账结果的 {outcome:?} 不得报成功"
            );
        }
    }

    #[test]
    fn wait_terminal_wakes_on_finish_and_times_out_otherwise() {
        let handle = make_handle("purge", 1);
        assert!(!handle.wait_terminal(std::time::Duration::from_millis(20)));
        let waiter = handle.clone();
        let thread =
            std::thread::spawn(move || waiter.wait_terminal(std::time::Duration::from_secs(2)));
        std::thread::sleep(std::time::Duration::from_millis(20));
        finish(&handle, false);
        assert!(thread.join().unwrap());
        assert!(handle.is_terminal());
    }

    #[test]
    fn index_write_failure_is_reported_as_partial_not_success() {
        let handle = make_handle("purge", 1);
        record_result(
            &handle,
            JobEntryResult {
                label: "a.txt".into(),
                status: "partial".into(),
                code: "INDEX_UPDATE_FAILED".into(),
                message: Some("索引更新失败".into()),
            },
        );
        handle.update(|snapshot| snapshot.index_pending += 1);
        finish(&handle, false);
        let snapshot = handle.snapshot();
        assert_eq!(snapshot.status, "partial");
        assert_eq!(snapshot.index_pending, 1);
        assert_eq!(snapshot.ok, 0);
    }

    #[test]
    fn copy_move_diagnostic_carries_worker_trace_unchanged() {
        // worker 闭包按值捕获命令层解析后的 trace_id，纯构造边界断言：
        // 同一 trace 原样进入复制/移动的终态诊断事件，不重生成、不串号。
        let trace = crate::diagnostics::trace::new_trace_id();
        for kind in ["copy", "move"] {
            let handle = make_handle(kind, 1);
            let event = build_job_diagnostic(
                kind,
                Some("op-1"),
                Some(&trace),
                &handle,
                std::time::Instant::now(),
            );
            assert_eq!(event.action, kind);
            assert_eq!(event.operation_id.as_deref(), Some("op-1"));
            assert_eq!(event.trace_id.as_deref(), Some(trace.as_str()));
        }
    }

    #[test]
    fn diagnostic_without_trace_leaves_trace_empty() {
        // None（旧调用方不传）：事件不挂链路，行为与旧版一致。
        let handle = make_handle("copy", 1);
        let event = build_job_diagnostic("copy", None, None, &handle, std::time::Instant::now());
        assert!(event.trace_id.is_none());
    }

    #[test]
    fn backend_round2_streamed_transfer_report_does_not_count_twice() {
        let handle = make_handle("copy", 1);
        let entry = crate::file_workspace::FsEntryReport {
            source: "source".into(),
            target: Some("target".into()),
            status: "ok",
            reason: None,
            code: None,
            stage: None,
        };
        record_result(&handle, entry_of(&entry));
        record_transfer_report(
            &handle,
            Ok(crate::file_workspace::FsOpReport {
                operation_id: "stream".into(),
                attempted: 1,
                ok: 1,
                failed: 0,
                skipped: 0,
                partial: 0,
                entries: vec![entry],
            }),
            &[],
            None,
        );
        finish(&handle, false);
        assert_eq!((handle.snapshot().done, handle.snapshot().ok), (1, 1));
        assert_eq!(handle.snapshot().status, "completed");
        assert_eq!(handle.report().unwrap().entries.len(), 1);
    }

    #[test]
    fn failure_entries_are_bounded() {
        let handle = make_handle("purge", 1000);
        for i in 0..(MAX_FAILURES + 50) {
            record_result(
                &handle,
                JobEntryResult {
                    label: format!("f{i}"),
                    status: "failed".into(),
                    code: "X".into(),
                    message: None,
                },
            );
        }
        let snapshot = handle.snapshot();
        assert_eq!(snapshot.failed, MAX_FAILURES + 50);
        assert_eq!(snapshot.done, MAX_FAILURES + 50);
        assert_eq!(snapshot.failures.len(), MAX_FAILURES);
    }

    #[test]
    fn partial_status_counts_partial_entries() {
        let handle = make_handle("move", 2);
        record_result(
            &handle,
            JobEntryResult {
                label: "a".into(),
                status: "partial".into(),
                code: "FS_OP_MULTI_FAILURE".into(),
                message: None,
            },
        );
        record_result(
            &handle,
            JobEntryResult {
                label: "b".into(),
                status: "ok".into(),
                code: "OK".into(),
                message: None,
            },
        );
        finish(&handle, false);
        let snapshot = handle.snapshot();
        assert_eq!(snapshot.partial, 1);
        assert_eq!(snapshot.status, "partial");
        assert!(!snapshot.cancelable);
    }

    #[test]
    fn unfinished_job_is_not_reported_as_completed() {
        let handle = make_handle("delete", 10);
        handle.update(|s| s.ok = 5);
        finish(&handle, false);
        let snapshot = handle.snapshot();
        assert_eq!(snapshot.status, "partial");
        assert!(snapshot.message.is_some(), "必须说明未跑完");
    }

    #[test]
    fn finish_state_reflects_partial_and_cancel() {
        let handle = make_handle("delete", 10);
        handle.update(|s| {
            s.ok = 5;
            s.failed = 1;
            s.done = 6;
        });
        finish(&handle, false);
        let snapshot = handle.snapshot();
        assert_eq!(snapshot.status, "partial");
        assert!(!snapshot.cancelable);

        let handle = make_handle("delete", 10);
        finish(&handle, true);
        assert_eq!(handle.snapshot().status, "cancelled");
    }

    #[test]
    fn cancel_sets_flag_and_snapshot_field() {
        let handle = make_handle("delete", 10);
        assert!(!handle.cancel_requested());
        assert!(handle.cancel());
        assert!(handle.cancel_requested());
        assert!(handle.snapshot().cancel_requested);
        assert_eq!(handle.snapshot().status, "cancelled");
        // 终态任务不可再次取消。
        assert!(!handle.cancel());
    }

    #[test]
    fn running_non_cancelable_job_refuses_cancel() {
        let handle = new_handle(JobSpec {
            kind: "copy",
            total: 3,
            message: None,
            cancelable: false,
        });
        assert!(handle.snapshot().cancelable, "排队中的复制仍可取消");
        handle.begin_running(false);
        assert!(!handle.cancel(), "复制执行中不得谎称可取消");
        assert!(!handle.snapshot().cancel_requested);
        assert_eq!(handle.snapshot().status, "running");
    }

    #[test]
    fn pause_only_running_cancelable_jobs() {
        let pending = make_handle("copy", 3);
        assert!(!pending.pause(), "pending 任务尚未占用 worker，不提供暂停");
        assert_eq!(pending.snapshot().status, "pending");

        let running = new_handle(JobSpec {
            kind: "copy",
            total: 3,
            message: None,
            cancelable: true,
        });
        running.begin_running(true);
        assert!(running.pause());
        assert_eq!(running.snapshot().status, "paused");
        assert_eq!(running.snapshot().phase, "paused");
        assert!(!running.pause(), "重复暂停不重复改状态");
        assert!(running.resume());
        assert_eq!(running.snapshot().status, "running");
        assert!(!running.resume());

        let done = make_handle("copy", 1);
        finish(&done, false);
        assert!(!done.pause(), "终态任务不可暂停");
    }

    #[test]
    fn should_stop_blocks_while_paused_and_wakes_on_resume() {
        let handle = new_handle(JobSpec {
            kind: "copy",
            total: 3,
            message: None,
            cancelable: true,
        });
        handle.begin_running(true);
        assert!(handle.pause());
        let worker = handle.clone();
        let join = std::thread::spawn(move || worker.should_stop());
        std::thread::sleep(std::time::Duration::from_millis(120));
        assert!(!join.is_finished(), "暂停中的 worker 不应继续执行");
        assert!(handle.resume());
        assert!(!join.join().unwrap());
        assert_eq!(handle.snapshot().status, "running");
    }

    #[test]
    fn cancelling_paused_job_wakes_worker_without_resume() {
        let handle = new_handle(JobSpec {
            kind: "delete",
            total: 3,
            message: None,
            cancelable: true,
        });
        handle.begin_running(true);
        assert!(handle.pause());
        let worker = handle.clone();
        let join = std::thread::spawn(move || worker.should_stop());
        std::thread::sleep(std::time::Duration::from_millis(120));
        assert!(handle.cancel(), "暂停中的任务仍可取消");
        assert!(join.join().unwrap(), "取消应唤醒暂停等待并返回停止");
        assert_eq!(handle.snapshot().status, "cancelling");
        assert!(!handle.resume(), "取消后的任务不得被恢复");
    }

    #[test]
    fn retry_paths_only_include_failed_or_partial_and_dedupe() {
        let entry = |source: &str, status: &'static str| crate::file_workspace::FsEntryReport {
            source: source.into(),
            target: None,
            status,
            reason: None,
            code: None,
            stage: None,
        };
        let report = crate::file_workspace::FsOpReport {
            operation_id: "retry-fixture".into(),
            attempted: 4,
            ok: 1,
            failed: 1,
            skipped: 1,
            partial: 1,
            entries: vec![
                entry("D:\\a.txt", "ok"),
                entry("D:\\b.txt", "failed"),
                entry("d:\\b.txt", "partial"),
                entry("D:\\c.txt", "skipped"),
                entry("D:\\d.txt", "partial"),
            ],
        };
        let copy = RetryPlan::Copy {
            target_dir: "E:\\target".into(),
            conflict: "rename".into(),
        };
        let movement = RetryPlan::Move {
            target_dir: "E:\\target".into(),
            conflict: "rename".into(),
        };
        assert_eq!(
            retry_paths_from_report(&report, &copy),
            vec!["D:\\b.txt".to_string(), "D:\\d.txt".to_string()]
        );
        assert!(retry_paths_from_report(&report, &movement).is_empty());
        let mut mixed = report;
        mixed.entries.push(entry("D:\\e.txt", "failed"));
        assert_eq!(
            retry_paths_from_report(&mixed, &movement),
            vec!["D:\\e.txt".to_string()]
        );
    }

    #[test]
    fn backend_continuation_cancelled_job_cannot_be_restarted() {
        let handle = make_handle("delete", 1);
        assert!(!handle.cancel_requested());
        assert!(handle.cancel());
        // worker 的排队检查刚结束后发生取消，仍不能重新进入 running。
        handle.begin_running(true);
        assert_eq!(handle.snapshot().status, "cancelled");
        assert!(!handle.snapshot().cancelable);
    }

    #[test]
    fn backend_continuation_transfer_report_keeps_paths_and_real_results() {
        let root =
            std::env::temp_dir().join(format!("td-transfer-report-{}", uuid::Uuid::new_v4()));
        let source = root.join("source");
        let target = root.join("target");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(source.join("a.txt"), b"source").unwrap();
        std::fs::write(target.join("a.txt"), b"existing").unwrap();
        std::fs::write(source.join("b.txt"), b"new").unwrap();
        let paths = vec![
            source.join("a.txt").to_string_lossy().into_owned(),
            source.join("missing.txt").to_string_lossy().into_owned(),
            source.join("b.txt").to_string_lossy().into_owned(),
        ];
        let handle = make_handle("copy", paths.len());
        assert!(handle.report().is_none());
        let result = crate::file_workspace::copy_paths(
            &paths,
            &target,
            crate::file_workspace::parse_conflict("skip").unwrap(),
            Some("report-fixture".into()),
            &[],
        );
        record_transfer_report(&handle, result, &paths, Some("report-fixture"));
        finish(&handle, false);
        let report = handle.report().unwrap();
        assert_eq!((report.ok, report.failed, report.skipped), (1, 1, 1));
        assert_eq!(report.operation_id, "report-fixture");
        assert_eq!(
            report.entries.iter().map(|e| &e.source).collect::<Vec<_>>(),
            paths.iter().collect::<Vec<_>>()
        );
        assert_eq!(
            report.entries[2].target.as_deref(),
            Some(target.join("b.txt").to_str().unwrap())
        );
        assert_eq!(handle.snapshot().status, "partial");
        assert_eq!(std::fs::read(target.join("a.txt")).unwrap(), b"existing");
        assert_eq!(std::fs::read(target.join("b.txt")).unwrap(), b"new");
        for path in [
            source.join("a.txt"),
            source.join("b.txt"),
            target.join("a.txt"),
            target.join("b.txt"),
        ] {
            std::fs::remove_file(path).unwrap();
        }
        std::fs::remove_dir(source).unwrap();
        std::fs::remove_dir(target).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    #[test]
    fn backend_continuation_transfer_preflight_error_is_a_full_failed_report() {
        let handle = make_handle("move", 2);
        let paths = vec!["source-a".into(), "source-b".into()];
        record_transfer_report(
            &handle,
            Err(AppError::Validation("invalid target".into())),
            &paths,
            None,
        );
        finish(&handle, false);
        let report = handle.report().unwrap();
        assert_eq!(report.operation_id, handle.snapshot().id);
        assert_eq!(report.failed, 2);
        assert_eq!(report.entries.len(), 2);
        assert!(report
            .entries
            .iter()
            .all(|e| e.status == "failed" && e.stage.as_deref() == Some("prepare")));
        assert_eq!(handle.snapshot().status, "failed");
    }

    #[test]
    fn registry_never_evicts_running_jobs() {
        let registry = JobRegistry::new();
        let running = make_handle("delete", 10);
        running.begin_running(true);
        let running_id = registry.insert(running);
        for _ in 0..(MAX_HISTORY + 5) {
            let terminal = make_handle("purge", 1);
            terminal.update(|s| {
                s.status = "completed".into();
                s.finished_ms = 1;
            });
            registry.insert(terminal);
        }
        assert!(
            registry.get(&running_id).is_some(),
            "运行中的任务不得被历史任务挤出注册表"
        );
        let snapshots = registry.snapshots();
        assert!(snapshots.iter().any(|s| s.id == running_id));
        assert!(
            snapshots.len() <= MAX_HISTORY + 1,
            "终态历史应收敛到上限（运行中任务除外），实际 {}",
            snapshots.len()
        );
    }

    #[test]
    fn registry_snapshots_are_sorted_newest_first() {
        let registry = JobRegistry::new();
        for _ in 0..3 {
            let job = make_handle("delete", 1);
            job.update(|s| s.started_ms = chrono::Utc::now().timestamp_millis());
            registry.insert(job);
        }
        let snapshots = registry.snapshots();
        assert_eq!(snapshots.len(), 3);
        for pair in snapshots.windows(2) {
            assert!(pair[0].started_ms >= pair[1].started_ms);
        }
    }
}

#[cfg(test)]
mod atomic_write_tests {
    use super::*;

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("taskdock-atomic-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn entry(
        target: &std::path::Path,
        text: Option<&str>,
        copy_from: Option<&str>,
        overwrite: bool,
    ) -> WriteEntry {
        WriteEntry {
            item_id: "i1".into(),
            label: "x".into(),
            target: target.to_string_lossy().to_string(),
            text: text.map(|s| s.to_string()),
            copy_from: copy_from.map(|s| s.to_string()),
            overwrite,
            merged: false,
        }
    }

    #[test]
    fn overwrite_replaces_content_and_leaves_no_temp_files() {
        let dir = temp_dir("replace");
        let target = dir.join("a.txt");
        std::fs::write(&target, "旧内容").unwrap();
        let report = write_one_for_test(&entry(&target, Some("新内容"), None, true));
        assert_eq!(report.status, "ok", "{}", report.reason.unwrap_or_default());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "新内容");
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|name| name.contains("tdpart"))
            .collect();
        assert!(leftovers.is_empty(), "临时文件必须清理：{leftovers:?}");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn failed_copy_keeps_original_file_untouched() {
        let dir = temp_dir("keep");
        let target = dir.join("a.txt");
        std::fs::write(&target, "原始内容").unwrap();
        // 来源不存在 + overwrite：必须失败并保留原文件（旧实现会先删再写）。
        let report = write_one_for_test(&entry(
            &target,
            None,
            Some(&dir.join("missing.png").to_string_lossy()),
            true,
        ));
        assert_eq!(report.status, "failed");
        assert_eq!(report.code.as_deref(), Some("FS_OP_SOURCE_MISSING"));
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "原始内容");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn skipped_when_target_exists_without_overwrite() {
        let dir = temp_dir("skip");
        let target = dir.join("a.txt");
        std::fs::write(&target, "保留").unwrap();
        let report = write_one_for_test(&entry(&target, Some("覆盖？"), None, false));
        assert_eq!(report.status, "skipped");
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "保留");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn copy_source_writes_identical_bytes() {
        let dir = temp_dir("copy");
        let source = dir.join("src.bin");
        let payload: Vec<u8> = (0..2048u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(&source, &payload).unwrap();
        let target = dir.join("dst.bin");
        let report = write_one_for_test(&entry(
            &target,
            None,
            Some(&source.to_string_lossy()),
            false,
        ));
        assert_eq!(report.status, "ok", "{}", report.reason.unwrap_or_default());
        assert_eq!(std::fs::read(&target).unwrap(), payload);
        std::fs::remove_dir_all(&dir).ok();
    }
}
