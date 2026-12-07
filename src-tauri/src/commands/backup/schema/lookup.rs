//! 备份表策略查询；登记事实继续由父模块统一维护。
use super::{BackupTableRule, BACKUP_TABLES, EXTENDED_TABLES};

pub fn table_rule(table: &str) -> Option<&'static BackupTableRule> {
    BACKUP_TABLES.iter().find(|r| r.table == table)
}

pub fn is_extended_table(table: &str) -> bool {
    EXTENDED_TABLES.contains(&table)
}
