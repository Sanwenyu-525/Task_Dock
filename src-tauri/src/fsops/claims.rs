//! 回收站跨卷声明与冲突。

use super::*;

/// 回收站条目/卷的分层操作占用声明。
///
/// 两类资源：
/// - **卷**（父键 = `bin_root`）：整卷清空独占该卷；
/// - **条目**（父键 + `record_key`）：单个恢复/永久删除。
///
/// 冲突判定不是「字符串完全相同」——条目请求必须检查同卷是否被整卷独占，
/// 整卷请求必须检查该卷是否还有任何条目操作。不同卷之间互不影响，仍然并行。
/// 声明进程内生效；崩溃后任务本身也不存在，真实状态由下一次同步按 `$I`/`$R` 对账。
#[derive(Default)]
pub struct RecycleClaims {
    inner: Mutex<ClaimTable>,
}

#[derive(Default)]
pub struct ClaimTable {
    /// `bin_root` → 独占整卷的任务（清空）。
    volumes: HashMap<String, ClaimEntry>,
    /// `(bin_root, record_key)` → 条目任务（恢复 / 永久删除）。
    entries: HashMap<(String, String), ClaimEntry>,
}

#[derive(Clone)]
pub struct ClaimEntry {
    pub(crate) job_id: String,
    kind: &'static str,
}

/// 占用冲突：只描述「谁占着」，不含 `bin_root`（里面有用户 SID，不得进事件与日志）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClaimConflict {
    pub(crate) holder: &'static str,
    /// 冲突来自整卷独占（而不是同一条目）。
    pub(crate) volume_wide: bool,
}

impl ClaimConflict {
    /// 条目请求被拒时的用户文案。
    pub(crate) fn for_entry(self) -> String {
        if self.volume_wide {
            format!("该磁盘正在被其他任务（{}）清空，本次未执行", self.holder)
        } else {
            format!("该项目正在被其他任务（{}）处理，本次未执行", self.holder)
        }
    }
}

impl RecycleClaims {
    pub fn new() -> Self {
        Self::default()
    }

    /// 声明一个条目。返回 `None` 表示占用成功（同一任务重复声明是幂等的）。
    pub(crate) fn try_claim_entry(
        &self,
        bin_root: &str,
        record_key: &str,
        job_id: &str,
        kind: &'static str,
    ) -> Option<ClaimConflict> {
        let mut table = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        // 1. 整卷已被别的任务独占（清空进行中）→ 该卷内任何条目都不能再动。
        if let Some(holder) = table.volumes.get(bin_root) {
            if holder.job_id != job_id {
                return Some(ClaimConflict {
                    holder: holder.kind,
                    volume_wide: true,
                });
            }
            // 同一任务已持有整卷：条目声明被卷覆盖，无需重复登记。
            return None;
        }
        // 2. 同一条目已被别的任务占用（恢复 vs 永久删除）。
        let key = entry_claim_key(bin_root, record_key);
        if let Some(holder) = table.entries.get(&key) {
            if holder.job_id != job_id {
                return Some(ClaimConflict {
                    holder: holder.kind,
                    volume_wide: false,
                });
            }
            // 同一任务重复声明同一个 ID：幂等，不自我冲突。
            return None;
        }
        table.entries.insert(
            key,
            ClaimEntry {
                job_id: job_id.to_string(),
                kind,
            },
        );
        None
    }

    /// 声明整卷（清空）。返回 `None` 表示占用成功。
    pub(crate) fn try_claim_volume(
        &self,
        bin_root: &str,
        job_id: &str,
        kind: &'static str,
    ) -> Option<ClaimConflict> {
        let mut table = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(holder) = table.volumes.get(bin_root) {
            if holder.job_id != job_id {
                return Some(ClaimConflict {
                    holder: holder.kind,
                    volume_wide: true,
                });
            }
            return None;
        }
        // 该卷还有任何条目操作（含即将恢复的条目）→ 拒绝整卷清空。
        // 条目数受 MAX_OP_PATHS 与并发任务数约束，这里线性扫描足够。
        let conflict = table
            .entries
            .iter()
            .find(|((root, _), entry)| root == bin_root && entry.job_id != job_id)
            .map(|(_, entry)| entry.kind);
        if let Some(holder) = conflict {
            return Some(ClaimConflict {
                holder,
                volume_wide: false,
            });
        }
        table.volumes.insert(
            volume_claim_key(bin_root).to_string(),
            ClaimEntry {
                job_id: job_id.to_string(),
                kind,
            },
        );
        None
    }

    /// 释放某任务持有的全部声明（含取消、失败、panic 展开路径）。
    pub(crate) fn release_job(&self, job_id: &str) {
        let mut table = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        table.volumes.retain(|_, entry| entry.job_id != job_id);
        table.entries.retain(|_, entry| entry.job_id != job_id);
    }

    #[cfg(test)]
    pub(crate) fn active(&self) -> usize {
        let table = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        table.volumes.len() + table.entries.len()
    }
}

/// 进程级占用声明表：恢复、永久删除、清空在进程生命周期内互斥。
/// 用 `OnceLock` 而不是 App State，避免把共享枢纽文件（`lib.rs`）纳入本模块写入范围；
/// 声明本身不持有任务数据，任务注册表仍由 App State 管理。
pub fn recycle_claims() -> &'static RecycleClaims {
    static CLAIMS: std::sync::OnceLock<RecycleClaims> = std::sync::OnceLock::new();
    CLAIMS.get_or_init(RecycleClaims::new)
}

/// 任务结束时释放自己持有的全部声明（含取消、失败与 panic 展开路径）。
pub struct ClaimsGuard {
    pub(crate) claims: &'static RecycleClaims,
    pub(crate) job_id: String,
}

impl Drop for ClaimsGuard {
    fn drop(&mut self) {
        self.claims.release_job(&self.job_id);
    }
}

/// 条目资源键：卷父键（`bin_root`）+ 记录键。
///
/// `bin_root` 形如 `D:\$Recycle.Bin\S-1-5-21-...`，含用户 SID：**只在这里做内部键**，
/// 不得写入前端事件、诊断日志或用户可见消息。
pub fn entry_claim_key(bin_root: &str, record_key: &str) -> (String, String) {
    (bin_root.to_string(), record_key.to_string())
}

/// 卷资源父键：直接用 `bin_root`，这样「清空 D 盘」与「恢复 D 盘某条目」
/// 落在同一个资源命名空间里，不会因为一个用盘符、一个用 bin_root 而互不可见。
pub fn volume_claim_key(bin_root: &str) -> &str {
    bin_root
}

/// 成功操作后的索引写入失败：主结果不伪装成功，逐条记 `partial` 并标记对账。
pub fn record_index_failure(
    worker: &JobHandle,
    db: &Arc<Db>,
    bin_root: &str,
    volume: &str,
    label: String,
    error: String,
) {
    let marked = db
        .with_conn(|conn| {
            recycle_index::mark_reconcile_required(conn, bin_root, volume, "INDEX_UPDATE_FAILED")
        })
        .is_ok();
    worker.update(|s| s.index_pending += 1);
    record_result(
        worker,
        JobEntryResult {
            label,
            status: "partial".into(),
            code: "INDEX_UPDATE_FAILED".into(),
            message: Some(if marked {
                format!("系统操作已完成，但回收站索引更新失败，已标记重新对账：{error}")
            } else {
                format!("系统操作已完成，但回收站索引更新与对账标记均失败：{error}")
            }),
        },
    );
}
