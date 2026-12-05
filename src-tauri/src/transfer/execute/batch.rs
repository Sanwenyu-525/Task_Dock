//! 发送执行：batch 领域。
//! 由 `execute/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

/// 供命令层读取批次进度（不触发收尾）。
pub fn batch(app: &AppHandle, batch_id: &str) -> AppResult<TransferBatch> {
    let db = app.state::<Arc<Db>>().inner().clone();
    batches::get(&db, batch_id)
}

/// 发送成功后的保留天数（设置项在命令层读取后传入）。
pub fn retention_days(options: &TransferOptions) -> i64 {
    retention(options)
}
