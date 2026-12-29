//! 命令层：前端 invoke 的统一入口。

pub mod actions;
pub mod agent_stats;
pub mod agents;
pub mod audio;
pub mod audit;
pub mod backup;
pub mod clipboard;
pub mod command_phrases;
pub mod context;
pub mod data;
pub mod desktop_shell;
pub mod dev_workbench;
pub mod diagnostics;
// 创作工作台五线专业后端（v59–v63，2026-11-16）：各线独占自己的文件，
// 本清单与 `lib.rs` 的命令注册、`db/mod.rs` 的迁移追加由集成负责人统一维护。
pub mod comic_workspace;
pub mod development_workspace;
pub mod development_lifecycle_actions;
pub mod game_workspace;
// 游戏内容对象：对象注册表、关系、类型扩展、设计版本与质量证据。
pub mod dragdrop;
pub mod duplicate_delete;
pub mod file_workspace;
pub mod file_workspace_archive;
pub mod file_workspace_network;
pub mod file_editor;
pub mod file_workspace_folders;
pub mod focus;
pub mod game_content;
pub mod game_handoff;
pub mod general_workspace;
pub mod global_search;
pub mod hotkeys;
pub mod life;
pub mod lifecycle;
pub mod mobile_sync;
pub mod navigation;
pub mod notes;
pub mod novel_arcs_threads;
pub mod novel_beta_read;
pub mod novel_continuity;
pub mod novel_candidates;
pub mod novel_draft_inbox;
pub mod novel_chapter_research;
pub mod novel_object_research;
pub mod novel_research_source;
pub mod novel_pending_operations;
pub mod novel_delete_impact;
pub mod novel_exports;
pub mod novel_exports_ipc;
pub mod novel_handoff;
pub mod novel_manuscript_recovery;
pub mod novel_mobile_companion;
pub mod novel_mobile_intake;
pub mod novel_annotations;
pub mod novel_annotation_revision;
pub(crate) mod novel_annotation_revision_request;
pub(crate) mod novel_annotation_revision_response;
pub(crate) mod novel_annotation_revision_apply;
pub mod novel_material_reviews;
pub(crate) mod novel_material_proposals;
pub mod novel_revisions;
pub mod novel_sources;
pub mod novel_story_planning;
pub(crate) mod novel_creative_rules;
pub mod novel_text_search;
pub mod novel_timeline_scene;
pub mod novel_workspace;
pub mod novel_writing_activity;
pub mod planning;
pub mod project_workspace;
pub mod projection_layout;
pub mod projection_window;
pub mod recycle;
pub mod resource_cleanup;
pub mod restore;
pub mod scenario;
pub mod security_audit;
pub mod settings;
pub mod shelf;
pub mod system;
pub mod task_analytics;
pub mod tasks;
pub mod transfer;
pub mod user_preferences;
pub mod virtual_display;
pub mod voice_packs;
pub mod workflows;
pub mod workspace;
pub mod workspace_resources;

use chrono::DateTime;

/// UTC ISO8601 → 本地时间可读字符串（前端展示用）。
pub fn format_local(iso: &str) -> String {
    match DateTime::parse_from_rfc3339(iso) {
        Ok(dt) => {
            let local = dt.with_timezone(&chrono::Local);
            local.format("%m-%d %H:%M").to_string()
        }
        Err(_) => iso.to_string(),
    }
}
