use serde::Serialize;

/// 备份分类：决定快速备份策略与恢复顺序。
#[derive(Debug, Clone, Copy, Serialize)]
pub struct BackupTableRule {
    pub table: &'static str,
    pub class: &'static str,
    /// all = 全量；recent = 按上限截断；protected = 最近 + 受保护行
    pub quick_policy: &'static str,
    /// 恢复写入顺序（小的先写，满足外键依赖）
    pub restore_order: u32,
    pub depends_on: &'static [&'static str],
    /// true = 使用通用行格式（扩展模块）
    pub extended: bool,
}

macro_rules! rule {
    ($table:expr, $class:expr, $quick:expr, $order:expr, $dep:expr, $ext:expr) => {
        BackupTableRule {
            table: $table,
            class: $class,
            quick_policy: $quick,
            restore_order: $order,
            depends_on: $dep,
            extended: $ext,
        }
    };
}
