//! 迁移分片 05：浏览器分区（v128）。
//!
//! 单独分片，避免修改并行任务正在编辑的 `part_03.rs` / `part_04.rs`；
//! 注册顺序仍由 `migrations.rs` 统一维护，编号追加在当前最新版本之后。

use crate::navigation::browser_groups::MIGRATION_128;

pub(crate) const MIGRATIONS_PART_05: &[(i64, &'static str)] = &[MIGRATION_128];
