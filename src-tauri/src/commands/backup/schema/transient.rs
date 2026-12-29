//! 本机瞬时状态的跨设备备份过滤；保持原表名单与恢复规则。

/// 设备本地瞬时状态：只服务本机未完成操作恢复，绝不进入跨设备备份，
/// 恢复旧备份时也一律忽略，防止用他机绝对路径删除/改写本机文件。
pub fn is_local_transient_table(table: &str) -> bool {
    // mobile_devices：令牌哈希是设备本地信任状态，随备份迁移到另一台机器会把
    // 「已配对」关系一起带走；按本机瞬时状态处理，恢复旧备份时也不写回。
    // sync_changes / sync_ops：同步游标与幂等日志与来源库绑定，同样不迁移。
    // mobile_files：记录指向 data_dir/mobile_files 下的文件，随备份迁移会留下
    // 指向不存在路径的记录；按本机瞬时状态处理。
    matches!(
        table,
        "game_cli_local_requests"
            | "novel_manuscript_recovery_drafts"
            | "novel_pending_origin"
            | "novel_pending_operations"
            | "novel_writing_activity_cli_requests"
            | "knowledge_managed_delete_jobs"
            | "shelf_file_ops"
            | "shelf_trash"
            | "mobile_devices"
            | "sync_changes"
            | "sync_ops"
            // 手机小说批注提交的所有权映射：绑定本机设备授权，恢复后不自动认领旧提交。
            | "novel_mobile_submission_owners"
            | "novel_annotation_receipts"
            | "novel_annotation_revision_responses"
            | "mobile_files"
            // 回收站索引是本机缓存：真实数据在系统回收站，绝不需要跨机迁移。
            | "component_usage_edges"
            | "component_dependency_edges"
            | "component_tokens"
            | "component_scan_runs"
            | "capability_skill_files"
            | "capability_skill_custom_roots"
            | "capability_skill_scan_runs"
            | "external_mcp_confirmations"
            | "capture_ingest_counter"
            | "recycle_index"
            | "recycle_volume_state"
            | "recycle_restored_metadata"
            // Agent 操作是短期过程状态：租约与执行进程绑定本机，恢复他机备份后
            // 旧 running 行永远等不到心跳，只会变成假「运行中」。
            | "agent_operations"
            // 外部资料来源根/扫描/文件/分节含本机绝对路径与文件身份，跨机无效；
            // 恢复旧备份时一律忽略，导入溯源（provenance）仍保留相对路径。
            | "novel_source_root_settings"
            | "novel_source_cli_requests"
            | "novel_source_scan_runs"
            | "novel_source_files"
            | "novel_source_file_sections"
    )
}
