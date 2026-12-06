//! 迁移分片 04：外部资料接入（Phase 1）。
//!
//! 单独分片以避开并行任务正在编辑的 `part_03.rs`；注册顺序仍由 `migrations.rs`
//! 统一维护。若集成时 v126 由其他任务占用/撤回，需由集成负责人重新编号后再提交。

use crate::commands::novel_sources::MIGRATION_127;

pub(crate) const MIGRATIONS_PART_04: &[(i64, &'static str)] = &[MIGRATION_127];
