//! 漫剧领域业务用例（架构文档 §9.2 Phase 1 P0）。
//!
//! 业务校验只在 `commands::comic_workspace::comic_media_save_in_conn` 一处实现，
//! 本模块只编排权限、归属、版本与数据最小化；不复制 SQL，不修改 IPC 数据契约。
//!
//! 事务所有权与小说一致：MCP 由 `run_tool_call` 持事务；REST/CLI 传入入口
//! `WriteGuard`；文件导入使用导入租约守卫。

pub(crate) use std::path::Path;

pub(crate) use rusqlite::{params, Connection, OptionalExtension};
pub(crate) use serde::{Deserialize, Serialize};

pub(crate) use super::idempotency;
pub(crate) use crate::agent_access::store::{self, WriteGuard};
pub(crate) use crate::agent_access::{Page, Principal};
pub(crate) use crate::commands::comic_workspace::{
    comic_character_list_page_in_conn, comic_episode_list_page_in_conn,
    comic_episode_script_update_in_conn, comic_generation_record_create_in_conn,
    comic_generation_record_list_page_in_conn, comic_media_adopt_in_conn,
    comic_media_list_page_in_conn, comic_media_save_in_conn, comic_scene_list_page_in_conn,
    comic_shot_list_page_in_conn, comic_shot_update_in_conn, owner_project_id,
    read_character_in_project, read_episode_in_project, read_generation_run, read_media,
    read_media_in_project, read_scene_in_project, read_shot_in_project, ComicCharacter,
    ComicEpisode, ComicGenerationRecordInput, ComicGenerationRun, ComicMediaVersion, ComicScene,
    ComicShot, ComicShotPatch, MAX_SCRIPT_BYTES,
};
pub(crate) use crate::db::Db;
pub(crate) use crate::error::{AppError, AppResult};
pub(crate) use crate::mcp::permissions::Capability;

pub(crate) use super::policy::{
    hide_missing_resource, page_window, project_relative_path, read_snapshot,
    resolve_authorized_project, resource_access_error, resource_owner_scope,
};
pub(crate) use super::registry::{DomainKind, DomainOperationDef, Interface, OperationAccess};
pub(crate) use super::revision::{bump_revision_from, read_revision_snapshot};

/// 剧本正文按 UTF-8 字节分页读取的默认/最小/最大窗口。
/// 不提供“一次返回完整剧本”的入口：单次响应有界，调用方必须沿 `nextOffset` 继续。
pub const DEFAULT_SCRIPT_CHUNK_BYTES: i64 = 32 * 1024;
pub const MIN_SCRIPT_CHUNK_BYTES: i64 = 16;
pub const MAX_SCRIPT_CHUNK_BYTES: i64 = 128 * 1024;

/// Agent 剧本全文替换上限：必须小于 MCP `MAX_BODY`（256 KiB），
/// 并给 JSON 信封、`requestId` 与字段名留出余量。
pub const MAX_AGENT_SCRIPT_BYTES: usize = 240 * 1024;
/// 操作级 payload 上限：240 KiB 正文 + 4 KiB 信封余量。
pub const MAX_AGENT_SCRIPT_PAYLOAD_BYTES: usize = MAX_AGENT_SCRIPT_BYTES + 4 * 1024;

/// Agent 外部生成记录中「实际提交提示词」的字节上限。
/// 桌面编辑允许 512 KiB；Agent 入口必须落在 MCP 256 KiB body 内，超限拒绝。
pub const MAX_AGENT_GENERATION_PROMPT_BYTES: usize = 240 * 1024;
/// 生成记录创建操作级 payload 上限：240 KiB 正文 + 4 KiB 信封余量。
pub const MAX_AGENT_GENERATION_PAYLOAD_BYTES: usize = MAX_AGENT_GENERATION_PROMPT_BYTES + 4 * 1024;

pub const OPERATIONS: &[DomainOperationDef] = &[
    DomainOperationDef {
        id: "comic.episode.list",
        domain: DomainKind::Comic,
        access: OperationAccess::Read,
        resource_kind: "comic.episode",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.episode.get",
        domain: DomainKind::Comic,
        access: OperationAccess::Read,
        resource_kind: "comic.episode",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.episode.script.read",
        domain: DomainKind::Comic,
        access: OperationAccess::Read,
        resource_kind: "comic.episode",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.shot.list",
        domain: DomainKind::Comic,
        access: OperationAccess::Read,
        resource_kind: "comic.shot",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.media.list",
        domain: DomainKind::Comic,
        access: OperationAccess::Read,
        resource_kind: "comic.media_version",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.media.get",
        domain: DomainKind::Comic,
        access: OperationAccess::Read,
        resource_kind: "comic.media_version",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.character.list",
        domain: DomainKind::Comic,
        access: OperationAccess::Read,
        resource_kind: "comic.character",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.character.get",
        domain: DomainKind::Comic,
        access: OperationAccess::Read,
        resource_kind: "comic.character",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.scene.list",
        domain: DomainKind::Comic,
        access: OperationAccess::Read,
        resource_kind: "comic.scene",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.scene.get",
        domain: DomainKind::Comic,
        access: OperationAccess::Read,
        resource_kind: "comic.scene",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.media.update",
        domain: DomainKind::Comic,
        access: OperationAccess::Write,
        resource_kind: "comic.media_version",
        permission: Capability::ProjectsWrite,
        interfaces: &[
            Interface::Cli,
            Interface::Mcp,
            Interface::Rest,
            Interface::File,
        ],
        revision_required: true,
        request_id_required: true,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.media.adopt",
        domain: DomainKind::Comic,
        access: OperationAccess::Write,
        resource_kind: "comic.media_version",
        permission: Capability::ProjectsWrite,
        interfaces: &[
            Interface::Cli,
            Interface::Mcp,
            Interface::Rest,
            Interface::File,
        ],
        revision_required: true,
        request_id_required: true,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.shot.update",
        domain: DomainKind::Comic,
        access: OperationAccess::Write,
        resource_kind: "comic.shot",
        permission: Capability::ProjectsWrite,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: true,
        request_id_required: true,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.episode.script.update",
        domain: DomainKind::Comic,
        access: OperationAccess::Write,
        resource_kind: "comic.episode",
        permission: Capability::ProjectsWrite,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: true,
        request_id_required: true,
        max_payload_bytes: Some(MAX_AGENT_SCRIPT_PAYLOAD_BYTES),
    },
    DomainOperationDef {
        id: "comic.prompt.list",
        domain: DomainKind::Comic,
        access: OperationAccess::Read,
        resource_kind: "comic.prompt",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.prompt.get",
        domain: DomainKind::Comic,
        access: OperationAccess::Read,
        resource_kind: "comic.prompt_version",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.skill.list",
        domain: DomainKind::Comic,
        access: OperationAccess::Read,
        resource_kind: "comic.skill_snapshot",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.skill.get",
        domain: DomainKind::Comic,
        access: OperationAccess::Read,
        resource_kind: "comic.skill_snapshot",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.generation.list",
        domain: DomainKind::Comic,
        access: OperationAccess::Read,
        resource_kind: "comic.generation_run",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "comic.generation.create",
        domain: DomainKind::Comic,
        access: OperationAccess::Write,
        resource_kind: "comic.generation_run",
        permission: Capability::ProjectsWrite,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: true,
        max_payload_bytes: Some(MAX_AGENT_GENERATION_PAYLOAD_BYTES),
    },
];

mod entities;
mod episodes;
mod generations;
mod media;
mod prompts;
mod shots;
mod skills;
mod types;

pub(crate) use entities::*;
pub(crate) use episodes::*;
pub(crate) use generations::*;
pub(crate) use media::*;
pub(crate) use prompts::*;
pub(crate) use shots::*;
pub(crate) use skills::*;
pub(crate) use types::*;

#[cfg(test)]
mod tests;
