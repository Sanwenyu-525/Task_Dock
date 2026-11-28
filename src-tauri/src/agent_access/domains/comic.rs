//! 漫剧领域业务用例（架构文档 §9.2 Phase 1 P0）。
//!
//! 业务校验只在 `commands::comic_workspace::comic_media_save_in_conn` 一处实现，
//! 本模块只编排权限、归属、版本与数据最小化；不复制 SQL，不修改 IPC 数据契约。
//!
//! 事务所有权与小说一致：MCP 由 `run_tool_call` 持事务；REST/CLI 传入入口
//! `WriteGuard`；文件导入使用导入租约守卫。

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::agent_access::store::{self, WriteGuard};
use crate::agent_access::{Page, Principal};
use crate::commands::comic_workspace::{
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
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::mcp::permissions::Capability;

use super::policy::{
    hide_missing_resource, page_window, project_relative_path, read_snapshot,
    resolve_authorized_project, resource_access_error, resource_owner_scope,
};
use super::registry::{DomainKind, DomainOperationDef, Interface, OperationAccess};
use super::revision::{bump_revision_from, read_revision_snapshot};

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
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest, Interface::File],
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
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest, Interface::File],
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

/// Agent 剧集摘要：**不含完整 `script`**（正文走后续独立剧本读取接口）。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentEpisodeSummary {
    pub id: String,
    pub project_id: String,
    pub episode_no: i64,
    pub title: String,
    pub synopsis: String,
    pub status: String,
    pub progress: i64,
    pub character_ids: Vec<String>,
    pub shot_count: i64,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    pub revision: i64,
    /// 剧本正文 UTF-8 字节长度；只给长度，不返回正文。
    pub script_bytes: i64,
    pub has_script: bool,
}

/// 有界剧本分页：只返回目标剧集的一段正文。
///
/// `offset` / `limit` / `returnedBytes` / `nextOffset` 均以 UTF-8 字节计。
/// `nextOffset` 为 `None` 表示本次已读到剧本末尾；调用方不得把分页结果拼成
/// “完整剧本”快照后绕过 revision 写回。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentEpisodeScript {
    pub project_id: String,
    pub episode_id: String,
    pub revision: i64,
    pub updated_at: String,
    pub offset: i64,
    pub limit: i64,
    pub total_bytes: i64,
    pub returned_bytes: i64,
    pub script: String,
    pub next_offset: Option<i64>,
}

/// 项目内文件引用：只给相对路径/存在状态/类型，绝不暴露本机绝对目录。
#[derive(Clone, Debug, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFileRef {
    /// 项目根目录内相对路径；无法安全转换时为 None。
    pub relative_path: Option<String>,
    /// 只有路径位于项目根内时才计算存在性；越界时不窥探用户文件。
    pub exists: bool,
    pub file_type: Option<String>,
}

#[derive(Clone, Debug, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentMediaVersion {
    pub id: String,
    pub project_id: String,
    pub shot_id: Option<String>,
    pub character_id: Option<String>,
    pub scene_id: Option<String>,
    pub media_kind: String,
    pub version_label: String,
    pub status: String,
    pub review_note: String,
    pub source: String,
    pub generation_run_id: Option<String>,
    pub generation_label: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub revision: i64,
    /// 原 `filePath` 的安全替代；不含绝对目录。
    pub file: AgentFileRef,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentComicCharacter {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub role: String,
    pub description: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    pub reference_image: AgentFileRef,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentComicScene {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub description: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    pub reference_image: AgentFileRef,
}

/// Agent 分镜 DTO：不返回历史 `assetRefs`（该列可能存本机绝对路径）。
///
/// 正式素材关联通过 `comic.media.list(shot_id)` 查询 `comic_media_versions`，
/// 镜头写入也不接受 `assetRefs`，避免 Agent 把历史路径当素材版本 ID 回写。
#[derive(Clone, Debug, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentComicShot {
    pub id: String,
    pub project_id: String,
    pub episode_id: String,
    pub shot_no: i64,
    pub description: String,
    pub character_ids: Vec<String>,
    pub scene_id: Option<String>,
    pub dialogue: String,
    pub shot_size: String,
    pub camera_move: String,
    pub duration_sec: f64,
    pub status: String,
    pub note: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    /// 供 `comic.shot.update` 的 `expectedRevision` 使用。
    pub revision: i64,
}

fn shot_dto(shot: ComicShot, revision: i64) -> AgentComicShot {
    AgentComicShot {
        id: shot.id,
        project_id: shot.project_id,
        episode_id: shot.episode_id,
        shot_no: shot.shot_no,
        description: shot.description,
        character_ids: shot.character_ids,
        scene_id: shot.scene_id,
        dialogue: shot.dialogue,
        shot_size: shot.shot_size,
        camera_move: shot.camera_move,
        duration_sec: shot.duration_sec,
        status: shot.status,
        note: shot.note,
        sort_order: shot.sort_order,
        created_at: shot.created_at,
        updated_at: shot.updated_at,
        revision,
    }
}

fn project_root(conn: &Connection, project_id: &str) -> AppResult<String> {
    Ok(conn
        .query_row(
            "SELECT root_path FROM workspace_projects WHERE id = ?1",
            [project_id],
            |r| r.get::<_, String>(0),
        )
        .unwrap_or_default())
}

/// 只有位于项目根内的路径才返回相对形式；越界路径一律不返回任何本机信息。
fn safe_file_ref(root_path: &str, raw_path: &str) -> AgentFileRef {
    let none = AgentFileRef {
        relative_path: None,
        exists: false,
        file_type: None,
    };
    if root_path.trim().is_empty() || raw_path.trim().is_empty() {
        return none;
    }
    let root = Path::new(root_path.trim());
    let file = Path::new(raw_path.trim());
    let Some(relative) = project_relative_path(root, file) else {
        return none;
    };
    let mut checked = root.to_path_buf();
    let mut exists = false;
    for part in relative.split('/') {
        checked.push(part);
        match std::fs::symlink_metadata(&checked) {
            Ok(metadata) if is_link(&metadata) => return none,
            Ok(metadata) => exists = metadata.is_file(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                exists = false;
                break;
            }
            Err(_) => return none,
        }
    }
    let file_type = file
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());
    AgentFileRef {
        relative_path: Some(relative),
        exists,
        file_type,
    }
}

fn is_link(metadata: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

/// 素材 DTO：`revision` 必须由调用方在同一数据库快照内取好。
///
/// 这里只做拼装与文件安全检查，**不读数据库**：文件系统探测必须在数据库快照
/// 结束之后执行，不能为了 stat 文件而长时间占用只读快照。
fn media_dto(root_path: &str, media: ComicMediaVersion, revision: i64) -> AgentMediaVersion {
    AgentMediaVersion {
        id: media.id,
        project_id: media.project_id,
        shot_id: media.shot_id,
        character_id: media.character_id,
        scene_id: media.scene_id,
        media_kind: media.media_kind,
        version_label: media.version_label,
        status: media.status,
        review_note: media.review_note,
        source: media.source,
        generation_run_id: media.generation_run_id,
        generation_label: media.generation_label,
        created_at: media.created_at,
        updated_at: media.updated_at,
        revision,
        file: safe_file_ref(root_path, &media.file_path),
    }
}

fn episode_dto(conn: &Connection, episode: ComicEpisode) -> AppResult<AgentEpisodeSummary> {
    let snapshot = read_revision_snapshot(
        conn,
        "comic.episode",
        &episode.id,
        &episode.updated_at,
    )?;
    let script_bytes = episode.script.len() as i64;
    let has_script = !episode.script.is_empty();
    Ok(AgentEpisodeSummary {
        id: episode.id,
        project_id: episode.project_id,
        episode_no: episode.episode_no,
        title: episode.title,
        synopsis: episode.synopsis,
        status: episode.status,
        progress: episode.progress,
        character_ids: episode.character_ids,
        shot_count: episode.shot_count,
        sort_order: episode.sort_order,
        created_at: episode.created_at,
        updated_at: episode.updated_at,
        revision: snapshot.revision,
        script_bytes,
        has_script,
    })
}

pub fn list_episodes(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentEpisodeSummary>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    // 授权、总数、页内容与每条 revision 必须来自同一 SQLite 快照。
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let (rows, total) = comic_episode_list_page_in_conn(conn, &project, limit, offset)?;
        let items = rows
            .into_iter()
            .map(|row| episode_dto(conn, row))
            .collect::<AppResult<Vec<_>>>()?;
        Ok((items, Page::new(limit, offset, total)))
    })
}

/// 单集元数据：返回摘要、剧本长度与 revision，但不返回剧本正文。
pub fn get_episode(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    episode_id: &str,
) -> AppResult<AgentEpisodeSummary> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let episode = read_episode_in_project(conn, &project, episode_id)
            .map_err(hide_missing_resource)?;
        episode_dto(conn, episode)
    })
}

/// 有界读取剧本正文。
///
/// 单次最多 `MAX_SCRIPT_CHUNK_BYTES`，且总剧本超过 `MAX_SCRIPT_BYTES` 时拒绝，
/// 避免把 8 MiB 剧本整体塞进一次 Agent 响应。每次读取写一条不含正文的审计记录。
pub fn read_episode_script(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    episode_id: &str,
    offset: Option<i64>,
    limit: Option<i64>,
) -> AppResult<AgentEpisodeScript> {
    let offset_value = offset.unwrap_or(0);
    let limit_value = limit.unwrap_or(DEFAULT_SCRIPT_CHUNK_BYTES);
    if offset_value < 0 {
        return Err(AppError::Validation("offset 必须是非负整数".into()));
    }
    if !(MIN_SCRIPT_CHUNK_BYTES..=MAX_SCRIPT_CHUNK_BYTES).contains(&limit_value) {
        return Err(AppError::Validation(format!(
            "limit 必须在 {MIN_SCRIPT_CHUNK_BYTES}–{MAX_SCRIPT_CHUNK_BYTES} 字节之间"
        )));
    }

    let page = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let episode = read_episode_in_project(conn, &project, episode_id)
            .map_err(hide_missing_resource)?;
        let snapshot = read_revision_snapshot(
            conn,
            "comic.episode",
            &episode.id,
            &episode.updated_at,
        )?;
        let script = episode.script;
        if script.len() > MAX_SCRIPT_BYTES {
            return Err(AppError::Validation(format!(
                "剧本超过 {} MiB，无法通过 Agent 分页读取",
                MAX_SCRIPT_BYTES / (1024 * 1024)
            )));
        }
        let total_bytes = script.len();
        let start = usize::try_from(offset_value)
            .map_err(|_| AppError::Validation("offset 超出可用范围".into()))?;
        if start > total_bytes {
            return Err(AppError::Validation("offset 超出剧本长度".into()));
        }
        if !script.is_char_boundary(start) {
            return Err(AppError::Validation(
                "offset 必须落在 UTF-8 字符边界".into(),
            ));
        }
        let requested_end = start
            .saturating_add(usize::try_from(limit_value).unwrap_or(usize::MAX))
            .min(total_bytes);
        let mut end = requested_end;
        while end > start && !script.is_char_boundary(end) {
            end -= 1;
        }
        let returned_bytes = end.saturating_sub(start);
        let next_offset = if end < total_bytes {
            Some(end as i64)
        } else {
            None
        };
        Ok(AgentEpisodeScript {
            project_id: episode.project_id,
            episode_id: episode.id,
            revision: snapshot.revision,
            updated_at: snapshot.updated_at,
            offset: offset_value,
            limit: limit_value,
            total_bytes: total_bytes as i64,
            returned_bytes: returned_bytes as i64,
            script: script[start..end].to_string(),
            next_offset,
        })
    })?;

    let audit_detail = format!(
        "剧本分页读取：offset={} limit={} returned={} total={}",
        page.offset, page.limit, page.returned_bytes, page.total_bytes
    );
    store::log_activity(
        db,
        &store::ActivityEntry {
            principal,
            action: "comic.episode.script.read",
            resource_kind: "comic.episode",
            resource_id: &page.episode_id,
            project_id: &page.project_id,
            request_id: "",
            success: true,
            error_code: "",
            detail: &audit_detail,
            revision: Some(page.revision),
            duration_ms: 0,
        },
    );
    Ok(page)
}

/// Agent 提示词版本读取上限：单次响应必须落在 MCP 256 KiB body 内。
/// 超过该上限的 512 KiB 提示词不允许经 Agent 一次读出，避免用 UI 大正文放大 IPC。
pub const MAX_AGENT_PROMPT_BYTES: usize = 240 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPromptTemplate {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub category: String,
    pub description: String,
    pub version_count: i64,
    pub default_version_id: Option<String>,
    pub default_version_no: Option<i64>,
    pub default_content_hash: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// 提示词版本正文与元数据：正文只在 `comic.prompt.get` 返回，并受 240 KiB 上限。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPromptVersion {
    pub id: String,
    pub project_id: String,
    pub template_id: String,
    pub template_name: String,
    pub category: String,
    pub version_no: i64,
    pub content: String,
    pub content_hash: String,
    pub variables: Vec<String>,
    pub change_note: String,
    pub is_default: bool,
    pub created_at: String,
    pub template_updated_at: String,
}

pub fn list_prompts(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentPromptTemplate>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM comic_prompt_templates WHERE project_id = ?1",
            [&project],
            |row| row.get(0),
        )?;
        let total = u32::try_from(total)
            .map_err(|_| AppError::Validation("提示词模板数量超出可用范围".into()))?;
        let mut stmt = conn.prepare(
            "SELECT t.id, t.project_id, t.name, t.category, t.description,
                    t.created_at, t.updated_at,
                    (SELECT COUNT(*) FROM comic_prompt_versions v WHERE v.template_id = t.id),
                    (SELECT v.id FROM comic_prompt_versions v
                      WHERE v.template_id = t.id AND v.is_default = 1),
                    (SELECT v.version_no FROM comic_prompt_versions v
                      WHERE v.template_id = t.id AND v.is_default = 1),
                    (SELECT v.content_hash FROM comic_prompt_versions v
                      WHERE v.template_id = t.id AND v.is_default = 1)
             FROM comic_prompt_templates t
             WHERE t.project_id = ?1
             ORDER BY t.updated_at DESC, t.name COLLATE NOCASE
             LIMIT ?2 OFFSET ?3",
        )?;
        let rows = stmt.query_map(params![project, limit, offset], |row| {
            Ok(AgentPromptTemplate {
                id: row.get(0)?,
                project_id: row.get(1)?,
                name: row.get(2)?,
                category: row.get(3)?,
                description: row.get(4)?,
                created_at: row.get(5)?,
                updated_at: row.get(6)?,
                version_count: row.get(7)?,
                default_version_id: row.get(8)?,
                default_version_no: row.get(9)?,
                default_content_hash: row.get(10)?,
            })
        })?;
        let items = rows.collect::<Result<Vec<_>, _>>()?;
        Ok((items, Page::new(limit, offset, total)))
    })
}

pub fn get_prompt(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    version_id: &str,
) -> AppResult<AgentPromptVersion> {
    let prompt = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let prompt = conn
            .query_row(
                "SELECT v.id, t.project_id, v.template_id, t.name, t.category, v.version_no,
                        v.content, v.variables_json, v.content_hash, v.change_note,
                        v.is_default, v.created_at, t.updated_at
                 FROM comic_prompt_versions v
                 JOIN comic_prompt_templates t ON t.id = v.template_id
                 WHERE v.id = ?1 AND t.project_id = ?2",
                params![version_id, project],
                |row| {
                    let variables_json: String = row.get(7)?;
                    Ok(AgentPromptVersion {
                        id: row.get(0)?,
                        project_id: row.get(1)?,
                        template_id: row.get(2)?,
                        template_name: row.get(3)?,
                        category: row.get(4)?,
                        version_no: row.get(5)?,
                        content: row.get(6)?,
                        variables: serde_json::from_str(&variables_json).unwrap_or_default(),
                        content_hash: row.get(8)?,
                        change_note: row.get(9)?,
                        is_default: row.get::<_, i64>(10)? != 0,
                        created_at: row.get(11)?,
                        template_updated_at: row.get(12)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("提示词版本不存在或已被删除".into()))
            .map_err(hide_missing_resource)?;
        if prompt.content.len() > MAX_AGENT_PROMPT_BYTES {
            return Err(AppError::Validation(format!(
                "提示词版本正文超过 {} KiB，不能通过 Agent 读取",
                MAX_AGENT_PROMPT_BYTES / 1024
            )));
        }
        Ok(prompt)
    })?;

    let audit_detail = format!(
        "提示词版本读取：template={} version={} bytes={}",
        prompt.template_id,
        prompt.version_no,
        prompt.content.len()
    );
    store::log_activity(
        db,
        &store::ActivityEntry {
            principal,
            action: "comic.prompt.get",
            resource_kind: "comic.prompt_version",
            resource_id: &prompt.id,
            project_id: &prompt.project_id,
            request_id: "",
            success: true,
            error_code: "",
            detail: &audit_detail,
            revision: None,
            duration_ms: 0,
        },
    );
    Ok(prompt)
}

/// Agent Skill 快照正文读取上限：与 Prompt 一致，单次响应必须落在 MCP 256 KiB body 内。
/// 超过该上限的 1 MiB 快照不允许经 Agent 一次读出，避免把大正文放大到 IPC。
pub const MAX_AGENT_SKILL_SNAPSHOT_BYTES: usize = 240 * 1024;

fn skill_manifest_file_count(raw: &str) -> i64 {
    serde_json::from_str::<serde_json::Value>(raw)
        .ok()
        .and_then(|value| {
            value.as_array().map(|items| {
                items
                    .iter()
                    .filter(|item| {
                        item.get("isDir").and_then(|flag| flag.as_bool()) != Some(true)
                    })
                    .count() as i64
            })
        })
        .unwrap_or(0)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSkillSnapshotSummary {
    pub id: String,
    pub project_id: String,
    pub source_skill_id: String,
    pub skill_name: String,
    pub declared_version: String,
    pub content_hash: String,
    pub snapshot_fingerprint: String,
    pub file_count: i64,
    pub content_bytes: i64,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSkillSnapshot {
    pub id: String,
    pub project_id: String,
    pub source_skill_id: String,
    pub skill_name: String,
    pub declared_version: String,
    pub content_hash: String,
    pub files_manifest_hash: String,
    pub snapshot_fingerprint: String,
    pub file_count: i64,
    pub content_bytes: i64,
    pub content: String,
    pub created_at: String,
}

pub fn list_skill_snapshots(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    skill_id: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentSkillSnapshotSummary>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    let skill_id = skill_id.map(str::trim).filter(|value| !value.is_empty());
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM comic_skill_snapshots
             WHERE project_id = ?1 AND (?2 IS NULL OR source_skill_id = ?2)",
            params![project, skill_id],
            |row| row.get(0),
        )?;
        let total = u32::try_from(total)
            .map_err(|_| AppError::Validation("Skill 快照数量超出可用范围".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, project_id, source_skill_id, skill_name, declared_version,
                    content_hash, snapshot_fingerprint, files_manifest_json,
                    length(CAST(content_snapshot AS BLOB)) AS content_bytes, created_at
             FROM comic_skill_snapshots
             WHERE project_id = ?1 AND (?2 IS NULL OR source_skill_id = ?2)
             ORDER BY created_at DESC, id DESC
             LIMIT ?3 OFFSET ?4",
        )?;
        let rows = stmt.query_map(params![project, skill_id, limit, offset], |row| {
            let manifest: String = row.get(7)?;
            Ok(AgentSkillSnapshotSummary {
                id: row.get(0)?,
                project_id: row.get(1)?,
                source_skill_id: row.get(2)?,
                skill_name: row.get(3)?,
                declared_version: row.get(4)?,
                content_hash: row.get(5)?,
                snapshot_fingerprint: row.get(6)?,
                file_count: skill_manifest_file_count(&manifest),
                content_bytes: row.get(8)?,
                created_at: row.get(9)?,
            })
        })?;
        let items = rows.collect::<Result<Vec<_>, _>>()?;
        Ok((items, Page::new(limit, offset, total)))
    })
}

pub fn get_skill_snapshot(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    snapshot_id: &str,
) -> AppResult<AgentSkillSnapshot> {
    let snapshot = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let snapshot = conn
            .query_row(
                "SELECT id, project_id, source_skill_id, skill_name, declared_version,
                        content_hash, files_manifest_hash, snapshot_fingerprint,
                        files_manifest_json, content_snapshot, created_at
                 FROM comic_skill_snapshots
                 WHERE id = ?1 AND project_id = ?2",
                params![snapshot_id, project],
                |row| {
                    let manifest: String = row.get(8)?;
                    let content: String = row.get(9)?;
                    Ok(AgentSkillSnapshot {
                        id: row.get(0)?,
                        project_id: row.get(1)?,
                        source_skill_id: row.get(2)?,
                        skill_name: row.get(3)?,
                        declared_version: row.get(4)?,
                        content_hash: row.get(5)?,
                        files_manifest_hash: row.get(6)?,
                        snapshot_fingerprint: row.get(7)?,
                        file_count: skill_manifest_file_count(&manifest),
                        content_bytes: content.len() as i64,
                        content,
                        created_at: row.get(10)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("Skill 快照不存在或已被删除".into()))
            .map_err(hide_missing_resource)?;
        if snapshot.content.len() > MAX_AGENT_SKILL_SNAPSHOT_BYTES {
            return Err(AppError::Validation(format!(
                "Skill 快照正文超过 {} KiB，不能通过 Agent 读取",
                MAX_AGENT_SKILL_SNAPSHOT_BYTES / 1024
            )));
        }
        Ok(snapshot)
    })?;

    let audit_detail = format!(
        "Skill 快照读取：source={} bytes={} fingerprint={}",
        snapshot.source_skill_id,
        snapshot.content.len(),
        snapshot.snapshot_fingerprint
    );
    store::log_activity(
        db,
        &store::ActivityEntry {
            principal,
            action: "comic.skill.get",
            resource_kind: "comic.skill_snapshot",
            resource_id: &snapshot.id,
            project_id: &snapshot.project_id,
            request_id: "",
            success: true,
            error_code: "",
            detail: &audit_detail,
            revision: None,
            duration_ms: 0,
        },
    );
    Ok(snapshot)
}

/// Agent 外部生成记录摘要：不含实际提示词正文与上下文明细 JSON，避免一次响应放大。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentGenerationRun {
    pub id: String,
    pub project_id: String,
    pub episode_id: String,
    pub episode_title: String,
    pub shot_id: Option<String>,
    pub shot_no: Option<i64>,
    pub prompt_version_id: String,
    pub prompt_template_name: String,
    pub prompt_version_no: i64,
    pub prompt_content_hash_snapshot: String,
    pub skill_snapshot_id: Option<String>,
    pub skill_name: Option<String>,
    pub skill_declared_version: Option<String>,
    pub skill_content_hash_snapshot: String,
    pub model_provider: String,
    pub model_name: String,
    pub model_version: String,
    pub seed: String,
    pub input_media_ids: Vec<String>,
    pub output_media_ids: Vec<String>,
    pub external_job_id: String,
    pub note: String,
    pub rendered_prompt_bytes: i64,
    pub created_at: String,
}

impl From<ComicGenerationRun> for AgentGenerationRun {
    fn from(run: ComicGenerationRun) -> Self {
        let rendered_prompt_bytes = run.rendered_prompt_snapshot.len() as i64;
        Self {
            id: run.id,
            project_id: run.project_id,
            episode_id: run.episode_id,
            episode_title: run.episode_title,
            shot_id: run.shot_id,
            shot_no: run.shot_no,
            prompt_version_id: run.prompt_version_id,
            prompt_template_name: run.prompt_template_name,
            prompt_version_no: run.prompt_version_no,
            prompt_content_hash_snapshot: run.prompt_content_hash_snapshot,
            skill_snapshot_id: run.skill_snapshot_id,
            skill_name: run.skill_name,
            skill_declared_version: run.skill_declared_version,
            skill_content_hash_snapshot: run.skill_content_hash_snapshot,
            model_provider: run.model_provider,
            model_name: run.model_name,
            model_version: run.model_version,
            seed: run.seed,
            input_media_ids: run.input_media_ids,
            output_media_ids: run.output_media_ids,
            external_job_id: run.external_job_id,
            note: run.note,
            rendered_prompt_bytes,
            created_at: run.created_at,
        }
    }
}

pub fn list_generations(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    episode_id: Option<&str>,
    shot_id: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentGenerationRun>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let (rows, total) = comic_generation_record_list_page_in_conn(
            conn,
            &project,
            episode_id,
            shot_id,
            i64::from(offset),
            i64::from(limit),
        )?;
        let items = rows.into_iter().map(AgentGenerationRun::from).collect();
        Ok((
            items,
            Page::new(limit, offset, total.min(i64::from(u32::MAX)) as u32),
        ))
    })
}

pub(crate) fn create_generation_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    mut input: ComicGenerationRecordInput,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGenerationRun> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, true)?;
    if input.rendered_prompt_snapshot.len() > MAX_AGENT_GENERATION_PROMPT_BYTES {
        return Err(AppError::Validation(format!(
            "实际提示词超过 {} KiB，不能通过 Agent 登记",
            MAX_AGENT_GENERATION_PROMPT_BYTES / 1024
        )));
    }
    input.project_id = project.clone();
    let run = comic_generation_record_create_in_conn(conn, input)?;
    guard.record_operation(conn, "comic.generation_run", &run.id)?;
    Ok(run.into())
}

pub fn create_generation_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: ComicGenerationRecordInput,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGenerationRun> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let run = create_generation_in_conn(conn, principal, project_ref, input, guard)?;
        guard.complete(conn)?;
        Ok(run)
    })
}

fn recover_generation(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    id: &str,
) -> AppResult<AgentGenerationRun> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
    let owner: Option<String> = conn
        .query_row(
            "SELECT project_id FROM comic_generation_runs WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .optional()?;
    if owner.as_deref() != Some(project.as_str()) {
        return Err(resource_access_error());
    }
    Ok(read_generation_run(conn, id)?.into())
}

pub fn create_generation_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: ComicGenerationRecordInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGenerationRun> {
    let payload = serde_json::json!({ "projectId": project_ref, "input": input });
    super::idempotency::execute(
        db,
        principal,
        "comic.generation.create",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, _, id| recover_generation(conn, principal, project_ref, id),
        |conn, stacked| create_generation_in_conn(conn, principal, project_ref, input, stacked),
    )
}

pub fn rebuild_committed_generation(
    db: &Db,
    principal: &Principal,
    id: &str,
) -> AppResult<serde_json::Value> {
    read_snapshot(db, |conn| {
        let project: String = conn
            .query_row(
                "SELECT project_id FROM comic_generation_runs WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(resource_access_error)?;
        let run = recover_generation(conn, principal, &project, id)?;
        Ok(resource_owner_scope(Ok(serde_json::json!(run)))?)
    })
}

pub fn list_shots(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    episode_id: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentComicShot>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let (rows, total) =
            comic_shot_list_page_in_conn(conn, &project, episode_id, limit, offset)
                .map_err(|err| match (episode_id, err) {
                    // 过滤参数指向其他项目或不存在的剧集时，不得泄露存在性差异。
                    (Some(_), AppError::Validation(_) | AppError::NotFound(_)) => {
                        resource_access_error()
                    }
                    (_, other) => other,
                })?;
        let items = rows
            .into_iter()
            .map(|shot| {
                let revision =
                    read_revision_snapshot(conn, "comic.shot", &shot.id, &shot.updated_at)?.revision;
                Ok(shot_dto(shot, revision))
            })
            .collect::<AppResult<Vec<_>>>()?;
        Ok((items, Page::new(limit, offset, total)))
    })
}

fn shot_patch_json(patch: &ComicShotPatch) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    if let Some(value) = &patch.description {
        map.insert("description".into(), serde_json::json!(value));
    }
    if let Some(value) = &patch.character_ids {
        map.insert("characterIds".into(), serde_json::json!(value));
    }
    if let Some(value) = &patch.scene_id {
        map.insert("sceneId".into(), serde_json::json!(value));
    }
    if let Some(value) = &patch.dialogue {
        map.insert("dialogue".into(), serde_json::json!(value));
    }
    if let Some(value) = &patch.shot_size {
        map.insert("shotSize".into(), serde_json::json!(value));
    }
    if let Some(value) = &patch.camera_move {
        map.insert("cameraMove".into(), serde_json::json!(value));
    }
    if let Some(value) = patch.duration_sec {
        let value = serde_json::Number::from_f64(value)
            .map(serde_json::Value::Number)
            .unwrap_or(serde_json::Value::Null);
        map.insert("durationSec".into(), value);
    }
    if let Some(value) = &patch.status {
        map.insert("status".into(), serde_json::json!(value));
    }
    if let Some(value) = &patch.note {
        map.insert("note".into(), serde_json::json!(value));
    }
    serde_json::Value::Object(map)
}

fn recover_shot(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    shot_id: &str,
) -> AppResult<(AgentComicShot, i64)> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
    let shot = read_shot_in_project(conn, &project, shot_id).map_err(hide_missing_resource)?;
    let revision = read_revision_snapshot(conn, "comic.shot", shot_id, &shot.updated_at)?.revision;
    Ok((shot_dto(shot, revision), revision))
}

/// REST 幂等恢复：只读已提交分镜，重建 `{ shot, revision }`。
pub fn rebuild_committed_shot(
    db: &Db,
    principal: &Principal,
    shot_id: &str,
) -> AppResult<serde_json::Value> {
    read_snapshot(db, |conn| {
        let project =
            owner_project_id(conn, "comic_shots", shot_id).map_err(hide_missing_resource)?;
        let (shot, revision) = recover_shot(conn, principal, &project, shot_id)?;
        Ok(serde_json::json!({ "shot": shot, "revision": revision }))
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn update_shot_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    shot_id: &str,
    patch: ComicShotPatch,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentComicShot, i64)> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, true)?;
    let before = read_shot_in_project(conn, &project, shot_id).map_err(hide_missing_resource)?;
    let snapshot = read_revision_snapshot(conn, "comic.shot", shot_id, &before.updated_at)?;
    if snapshot.revision != expected_revision {
        return Err(AppError::Conflict(format!(
            "版本冲突：expectedRevision={expected_revision}，当前 revision={}",
            snapshot.revision
        )));
    }
    // 引用先按项目作用域读取：跨项目/不存在统一为「资源不可访问」，
    // 不能让 Agent 通过角色/场景 ID 探测其他项目。
    if let Some(character_ids) = patch.character_ids.as_ref() {
        for character_id in character_ids.iter().filter(|id| !id.trim().is_empty()) {
            read_character_in_project(conn, &project, character_id)
                .map_err(hide_missing_resource)?;
        }
    }
    if let Some(scene_id) = patch.scene_id.as_deref() {
        if !scene_id.trim().is_empty() {
            read_scene_in_project(conn, &project, scene_id).map_err(hide_missing_resource)?;
        }
    }
    let (saved_at, _) = comic_shot_update_in_conn(conn, &project, shot_id, &patch)?;
    let revision = bump_revision_from(
        conn,
        "comic.shot",
        shot_id,
        Some(expected_revision),
        principal,
        &before.updated_at,
        &saved_at,
        "",
    )?;
    guard.record_operation(conn, "comic.shot", shot_id)?;
    let shot = read_shot_in_project(conn, &project, shot_id)?;
    Ok((shot_dto(shot, revision), revision))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn update_shot_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    shot_id: &str,
    patch: ComicShotPatch,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentComicShot, i64)> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let value = update_shot_in_conn(
            conn,
            principal,
            project_ref,
            shot_id,
            patch,
            expected_revision,
            guard,
        )?;
        guard.complete(conn)?;
        Ok(value)
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn update_shot_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    shot_id: &str,
    patch: ComicShotPatch,
    expected_revision: i64,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentComicShot, i64)> {
    let payload = serde_json::json!({
        "projectId": project_ref,
        "shotId": shot_id,
        "expectedRevision": expected_revision,
        "patch": shot_patch_json(&patch),
    });
    super::idempotency::execute(
        db,
        principal,
        "comic.shot.update",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, _kind, id| recover_shot(conn, principal, project_ref, id),
        |conn, stacked| {
            update_shot_in_conn(
                conn,
                principal,
                project_ref,
                shot_id,
                patch,
                expected_revision,
                stacked,
            )
        },
    )
}

fn recover_episode_script(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    episode_id: &str,
) -> AppResult<(AgentEpisodeSummary, i64)> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
    let episode =
        read_episode_in_project(conn, &project, episode_id).map_err(hide_missing_resource)?;
    let summary = episode_dto(conn, episode)?;
    let revision = summary.revision;
    Ok((summary, revision))
}

/// REST 幂等恢复：只读已提交剧集，重建 `{ episode, revision }`。
pub fn rebuild_committed_episode_script(
    db: &Db,
    principal: &Principal,
    episode_id: &str,
) -> AppResult<serde_json::Value> {
    read_snapshot(db, |conn| {
        let project =
            owner_project_id(conn, "comic_episodes", episode_id).map_err(hide_missing_resource)?;
        let (episode, revision) = recover_episode_script(conn, principal, &project, episode_id)?;
        Ok(serde_json::json!({ "episode": episode, "revision": revision }))
    })
}

/// 受控剧本全文替换。
///
/// 只接受 `content`，不改变剧集标题、状态、进度、出场角色或排序。
/// 现有剧本超过 240 KiB 时一律拒绝（包括“只写一小段”），避免 Agent
/// 通过截断或重写把 UI 的长剧本静默缩短。
pub fn update_episode_script_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    episode_id: &str,
    content: &str,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentEpisodeSummary, i64)> {
    if content.len() > MAX_AGENT_SCRIPT_BYTES {
        return Err(AppError::Validation(format!(
            "剧本内容超过 Agent 写入上限 {} KiB",
            MAX_AGENT_SCRIPT_BYTES / 1024
        )));
    }
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, true)?;
    let before =
        read_episode_in_project(conn, &project, episode_id).map_err(hide_missing_resource)?;
    if before.script.len() > MAX_AGENT_SCRIPT_BYTES {
        return Err(AppError::Validation(format!(
            "现有剧本超过 {} KiB，拒绝 Agent 全文替换；请由 UI 继续编辑",
            MAX_AGENT_SCRIPT_BYTES / 1024
        )));
    }
    let snapshot = read_revision_snapshot(conn, "comic.episode", episode_id, &before.updated_at)?;
    if snapshot.revision != expected_revision {
        return Err(AppError::Conflict(format!(
            "版本冲突：expectedRevision={expected_revision}，当前 revision={}",
            snapshot.revision
        )));
    }
    let saved_at = comic_episode_script_update_in_conn(conn, &project, episode_id, content)?;
    let revision = bump_revision_from(
        conn,
        "comic.episode",
        episode_id,
        Some(expected_revision),
        principal,
        &before.updated_at,
        &saved_at,
        "",
    )?;
    guard.record_operation(conn, "comic.episode", episode_id)?;
    let episode = read_episode_in_project(conn, &project, episode_id)?;
    Ok((episode_dto(conn, episode)?, revision))
}

/// REST/CLI 事务入口：调用方已持有 `WriteGuard`。
#[allow(clippy::too_many_arguments)]
pub(crate) fn update_episode_script_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    episode_id: &str,
    content: &str,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentEpisodeSummary, i64)> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let value = update_episode_script_in_conn(
            conn,
            principal,
            project_ref,
            episode_id,
            content,
            expected_revision,
            guard,
        )?;
        guard.complete(conn)?;
        Ok(value)
    })
}

/// CLI 入口：`requestId` 幂等、事务模板与分镜/素材写入一致。
#[allow(clippy::too_many_arguments)]
pub(crate) fn update_episode_script_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    episode_id: &str,
    content: &str,
    expected_revision: i64,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentEpisodeSummary, i64)> {
    let payload = serde_json::json!({
        "projectId": project_ref,
        "episodeId": episode_id,
        "content": content,
        "expectedRevision": expected_revision,
    });
    super::idempotency::execute(
        db,
        principal,
        "comic.episode.script.update",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, _kind, id| recover_episode_script(conn, principal, project_ref, id),
        |conn, stacked| {
            update_episode_script_in_conn(
                conn,
                principal,
                project_ref,
                episode_id,
                content,
                expected_revision,
                stacked,
            )
        },
    )
}

pub fn list_media(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    shot_id: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentMediaVersion>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    // 快照内只做数据库读取；文件存在性检查在快照结束后执行。
    let (root, rows, total) = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let root = project_root(conn, &project)?;
        let (rows, total) =
            comic_media_list_page_in_conn(conn, &project, shot_id, limit, offset)
                .map_err(|err| match (shot_id, err) {
                    // 过滤参数指向其他项目或不存在的镜头时，不得泄露存在性差异。
                    (Some(_), AppError::Validation(_) | AppError::NotFound(_)) => {
                        resource_access_error()
                    }
                    (_, other) => other,
                })?;
        let rows = rows
            .into_iter()
            .map(|row| {
                let revision = read_revision_snapshot(
                    conn,
                    "comic.media_version",
                    &row.id,
                    &row.updated_at,
                )?
                .revision;
                Ok((row, revision))
            })
            .collect::<AppResult<Vec<_>>>()?;
        Ok((root, rows, total))
    })?;
    let items = rows
        .into_iter()
        .map(|(row, revision)| media_dto(&root, row, revision))
        .collect();
    Ok((items, Page::new(limit, offset, total)))
}

pub fn get_media(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    media_id: &str,
) -> AppResult<AgentMediaVersion> {
    let id = media_id.trim();
    if id.is_empty() {
        return Err(AppError::Validation("素材 ID 不能为空".into()));
    }
    let (root, media, revision) = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let root = project_root(conn, &project)?;
        // 项目作用域单条查询：不存在与跨项目都表现为「不可访问」。
        let media = read_media_in_project(conn, &project, id).map_err(hide_missing_resource)?;
        let revision =
            read_revision_snapshot(conn, "comic.media_version", id, &media.updated_at)?.revision;
        Ok((root, media, revision))
    })?;
    Ok(media_dto(&root, media, revision))
}

fn character_dto(root_path: &str, character: ComicCharacter) -> AgentComicCharacter {
    AgentComicCharacter {
        id: character.id,
        project_id: character.project_id,
        name: character.name,
        role: character.role,
        description: character.description,
        sort_order: character.sort_order,
        created_at: character.created_at,
        updated_at: character.updated_at,
        reference_image: safe_file_ref(root_path, &character.ref_image_path),
    }
}

fn scene_dto(root_path: &str, scene: ComicScene) -> AgentComicScene {
    AgentComicScene {
        id: scene.id,
        project_id: scene.project_id,
        name: scene.name,
        description: scene.description,
        sort_order: scene.sort_order,
        created_at: scene.created_at,
        updated_at: scene.updated_at,
        reference_image: safe_file_ref(root_path, &scene.ref_image_path),
    }
}

pub fn list_characters(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentComicCharacter>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    let (root, rows, total) = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let root = project_root(conn, &project)?;
        let (rows, total) = comic_character_list_page_in_conn(conn, &project, limit, offset)?;
        Ok((root, rows, total))
    })?;
    let items = rows
        .into_iter()
        .map(|character| character_dto(&root, character))
        .collect();
    Ok((items, Page::new(limit, offset, total)))
}

pub fn get_character(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    character_id: &str,
) -> AppResult<AgentComicCharacter> {
    let id = character_id.trim();
    if id.is_empty() {
        return Err(AppError::Validation("角色 ID 不能为空".into()));
    }
    let (root, character) = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let root = project_root(conn, &project)?;
        let character =
            read_character_in_project(conn, &project, id).map_err(hide_missing_resource)?;
        Ok((root, character))
    })?;
    Ok(character_dto(&root, character))
}

pub fn list_scenes(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentComicScene>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    let (root, rows, total) = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let root = project_root(conn, &project)?;
        let (rows, total) = comic_scene_list_page_in_conn(conn, &project, limit, offset)?;
        Ok((root, rows, total))
    })?;
    let items = rows
        .into_iter()
        .map(|scene| scene_dto(&root, scene))
        .collect();
    Ok((items, Page::new(limit, offset, total)))
}

pub fn get_scene(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    scene_id: &str,
) -> AppResult<AgentComicScene> {
    let id = scene_id.trim();
    if id.is_empty() {
        return Err(AppError::Validation("场景 ID 不能为空".into()));
    }
    let (root, scene) = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let root = project_root(conn, &project)?;
        let scene = read_scene_in_project(conn, &project, id).map_err(hide_missing_resource)?;
        Ok((root, scene))
    })?;
    Ok(scene_dto(&root, scene))
}

/// 素材版本编辑（REST / 独立调用）：入口守卫 + 唯一业务事务。
#[allow(clippy::too_many_arguments)]
pub fn update_media_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    media_id: &str,
    version_label: String,
    status: Option<String>,
    review_note: String,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentMediaVersion, i64)> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let value = update_media_in_conn(
            conn,
            principal,
            project_ref,
            media_id,
            version_label,
            status,
            review_note,
            expected_revision,
            guard,
        )?;
        guard.complete(conn)?;
        Ok(value)
    })
}

/// CLI 入口：幂等占位 + OperationGuard 叠加在同一事务。
#[allow(clippy::too_many_arguments)]
pub fn update_media_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    media_id: &str,
    version_label: String,
    status: Option<String>,
    review_note: String,
    expected_revision: i64,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentMediaVersion, i64)> {
    let payload = serde_json::json!({
        "projectId": project_ref,
        "mediaId": media_id,
        "versionLabel": version_label,
        "status": status,
        "reviewNote": review_note,
        "expectedRevision": expected_revision,
    });
    super::idempotency::execute(
        db,
        principal,
        "comic.media.update",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, _kind, id| recover_media(conn, principal, project_ref, id),
        |conn, stacked| {
            update_media_in_conn(
                conn,
                principal,
                project_ref,
                media_id,
                version_label,
                status,
                review_note,
                expected_revision,
                stacked,
            )
        },
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn update_media_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    media_id: &str,
    version_label: String,
    status: Option<String>,
    review_note: String,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentMediaVersion, i64)> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, true)?;
    // 项目作用域读取：跨项目素材与不存在的素材返回同一个错误。
    let before = read_media_in_project(conn, &project, media_id).map_err(hide_missing_resource)?;
    let snapshot = read_revision_snapshot(
        conn,
        "comic.media_version",
        media_id,
        &before.updated_at,
    )?;
    if snapshot.revision != expected_revision {
        return Err(AppError::Conflict(format!(
            "版本冲突：expectedRevision={expected_revision}，当前 revision={}",
            snapshot.revision
        )));
    }
    let (_owner, saved_at) =
        comic_media_save_in_conn(conn, media_id, version_label, status, review_note)?;
    let revision = bump_revision_from(
        conn,
        "comic.media_version",
        media_id,
        Some(expected_revision),
        principal,
        &before.updated_at,
        &saved_at,
        "",
    )?;
    guard.record_operation(conn, "comic.media_version", media_id)?;
    let root = project_root(conn, &project)?;
    let media = read_media(conn, media_id)?;
    Ok((media_dto(&root, media, revision), revision))
}

#[allow(clippy::too_many_arguments)]
pub fn adopt_media_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    media_id: &str,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentMediaVersion, i64)> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let value = adopt_media_in_conn(
            conn,
            principal,
            project_ref,
            media_id,
            expected_revision,
            guard,
        )?;
        guard.complete(conn)?;
        Ok(value)
    })
}

pub fn adopt_media_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    media_id: &str,
    expected_revision: i64,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentMediaVersion, i64)> {
    let payload = serde_json::json!({
        "projectId": project_ref,
        "mediaId": media_id,
        "expectedRevision": expected_revision,
    });
    super::idempotency::execute(
        db,
        principal,
        "comic.media.adopt",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, _kind, id| recover_media(conn, principal, project_ref, id),
        |conn, stacked| {
            adopt_media_in_conn(
                conn,
                principal,
                project_ref,
                media_id,
                expected_revision,
                stacked,
            )
        },
    )
}

pub(crate) fn adopt_media_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    media_id: &str,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentMediaVersion, i64)> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, true)?;
    let before = read_media_in_project(conn, &project, media_id).map_err(hide_missing_resource)?;
    let snapshot = read_revision_snapshot(
        conn,
        "comic.media_version",
        media_id,
        &before.updated_at,
    )?;
    if snapshot.revision != expected_revision {
        return Err(AppError::Conflict(format!(
            "版本冲突：expectedRevision={expected_revision}，当前 revision={}",
            snapshot.revision
        )));
    }
    let (_owner, _shot_id, saved_at, replaced) = comic_media_adopt_in_conn(conn, media_id)?;
    // 被替换的旧 adopted 版本一并推进版本（文档 §7.4）。
    for (old_id, old_before) in &replaced {
        let old_saved_at: String = conn.query_row(
            "SELECT updated_at FROM comic_media_versions WHERE id = ?1",
            [old_id],
            |r| r.get(0),
        )?;
        bump_revision_from(
            conn,
            "comic.media_version",
            old_id,
            None,
            principal,
            old_before,
            &old_saved_at,
            "",
        )?;
    }
    let revision = bump_revision_from(
        conn,
        "comic.media_version",
        media_id,
        Some(expected_revision),
        principal,
        &before.updated_at,
        &saved_at,
        "",
    )?;
    guard.record_operation(conn, "comic.media_version", media_id)?;
    let root = project_root(conn, &project)?;
    let media = read_media(conn, media_id)?;
    Ok((media_dto(&root, media, revision), revision))
}

/// REST 幂等恢复：只读已提交素材版本，重建 `{ media, revision }`。
///
/// 项目由素材真实归属反查，资源不存在或归属项目不可访问时统一为
/// 「资源不可访问」，不回显其他项目 ID。
pub fn rebuild_committed(
    db: &Db,
    principal: &Principal,
    media_id: &str,
) -> AppResult<serde_json::Value> {
    read_snapshot(db, |conn| {
        let media = read_media(conn, media_id).map_err(hide_missing_resource)?;
        let project = media.project_id.clone();
        let (dto, revision) =
            resource_owner_scope(recover_media(conn, principal, &project, media_id))?;
        Ok(serde_json::json!({ "media": dto, "revision": revision }))
    })
}

fn recover_media(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    media_id: &str,
) -> AppResult<(AgentMediaVersion, i64)> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
    let media = read_media_in_project(conn, &project, media_id).map_err(hide_missing_resource)?;
    let root = project_root(conn, &project)?;
    let revision =
        read_revision_snapshot(conn, "comic.media_version", media_id, &media.updated_at)?.revision;
    Ok((media_dto(&root, media, revision), revision))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_access::store::NoGuard;
    use crate::agent_access::Source;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT: AtomicUsize = AtomicUsize::new(0);

    fn local() -> Principal {
        Principal::local(Source::Cli)
    }

    fn seed_project(db: &Db, kind: &str, status: &str, root: &str) -> String {
        let id = format!("c-{}-{}", kind, NEXT.fetch_add(1, Ordering::Relaxed));
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO workspace_projects
                   (id,name,kind,status,root_path,dev_project_id,note,created_at,updated_at)
                 VALUES (?1,'漫剧项目',?2,?3,?4,NULL,'','2026-01-01','2026-01-01')",
                rusqlite::params![id, kind, status, root],
            )?;
            Ok(())
        })
        .unwrap();
        id
    }

    fn seed_episode(db: &Db, project: &str, id: &str, script: &str) {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO comic_episodes
                   (id, project_id, episode_no, title, synopsis, script, status, progress,
                    character_ids_json, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, 1, '第1集', '梗概', ?3, 'draft', 0, '[]', 0,
                    '2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                rusqlite::params![id, project, script],
            )?;
            Ok(())
        })
        .unwrap();
    }

    fn set_episode_roster(db: &Db, episode: &str, roster: &[&str]) {
        let json = serde_json::to_string(roster).unwrap();
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE comic_episodes SET character_ids_json = ?2 WHERE id = ?1",
                rusqlite::params![episode, json],
            )?;
            Ok(())
        })
        .unwrap();
    }

    fn seed_shot(db: &Db, project: &str, episode: &str, id: &str) {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO comic_shots
                   (id, project_id, episode_id, shot_no, description, character_ids_json,
                    scene_id, dialogue, shot_size, camera_move, duration_sec, status,
                    asset_refs_json, note, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, ?3, 1, '镜头', '[]', NULL, '', '', '', 0, 'todo',
                    '[]', '', 0, '2026-01-01', '2026-01-01')",
                rusqlite::params![id, project, episode],
            )?;
            Ok(())
        })
        .unwrap();
    }

    fn seed_media(db: &Db, project: &str, shot: &str, id: &str, path: &str) {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO comic_media_versions
                   (id, project_id, shot_id, character_id, scene_id, file_path, media_kind,
                    version_label, status, review_note, source, generation_run_id,
                    created_at, updated_at)
                 VALUES (?1, ?2, ?3, NULL, NULL, ?4, 'image', 'v1', 'candidate', '',
                    'imported', NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                rusqlite::params![id, project, shot, path],
            )?;
            Ok(())
        })
        .unwrap();
    }

    fn seed_character(db: &Db, project: &str, id: &str, path: &str) {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO comic_characters
                   (id, project_id, name, role, description, ref_image_path, sort_order,
                    created_at, updated_at)
                 VALUES (?1, ?2, '林远', '主角', '角色设定', ?3, 0,
                    '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                rusqlite::params![id, project, path],
            )?;
            Ok(())
        })
        .unwrap();
    }

    fn seed_scene(db: &Db, project: &str, id: &str, path: &str) {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO comic_scenes
                   (id, project_id, name, description, ref_image_path, sort_order,
                    created_at, updated_at)
                 VALUES (?1, ?2, '篮球场', '场景设定', ?3, 0,
                    '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                rusqlite::params![id, project, path],
            )?;
            Ok(())
        })
        .unwrap();
    }

    fn update(
        db: &Db,
        p: &Principal,
        project: &str,
        id: &str,
        label: &str,
        status: Option<&str>,
        note: &str,
        expected: i64,
    ) -> AppResult<(AgentMediaVersion, i64)> {
        update_media_with_guard(
            db,
            p,
            project,
            id,
            label.into(),
            status.map(|s| s.to_string()),
            note.into(),
            expected,
            &NoGuard,
        )
    }

    #[test]
    fn episode_list_hides_script_and_reports_revision() {
        let db = Db::open_in_memory().unwrap();
        let p = local();
        let project = seed_project(&db, "ai_comic", "active", "");
        seed_episode(&db, &project, "ep1", "完整剧本正文 SECRET");
        let (list, page) = list_episodes(&db, &p, &project, None, None).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(page.total, 1);
        let json = serde_json::to_value(&list[0]).unwrap();
        assert!(json.get("script").is_none(), "剧集列表不得返回完整剧本");
        assert_eq!(json["revision"], 0);
    }

    #[test]
    fn episode_get_and_script_read_are_bounded_and_project_scoped() {
        let db = Db::open_in_memory().unwrap();
        let p = local();
        let project = seed_project(&db, "ai_comic", "active", "");
        let other = seed_project(&db, "ai_comic", "active", "");
        seed_episode(&db, &project, "ep1", "ABCDE中文剧本");
        seed_episode(&db, &other, "ep-other", "OTHER SECRET SCRIPT");

        let detail = get_episode(&db, &p, &project, "ep1").unwrap();
        assert_eq!(detail.script_bytes, 17);
        assert!(detail.has_script);
        assert_eq!(detail.revision, 0);
        let json = serde_json::to_value(&detail).unwrap();
        assert!(json.get("script").is_none(), "剧集详情不得返回完整剧本");
        assert_eq!(json["scriptBytes"], 17);

        let first = read_episode_script(&db, &p, &project, "ep1", None, Some(16)).unwrap();
        assert_eq!(first.script, "ABCDE中文剧");
        assert_eq!(first.total_bytes, 17);
        assert_eq!(first.returned_bytes, 14);
        assert_eq!(first.next_offset, Some(14));
        assert_eq!(first.revision, 0);

        let second =
            read_episode_script(&db, &p, &project, "ep1", Some(14), Some(16)).unwrap();
        assert_eq!(second.script, "本");
        assert_eq!(second.next_offset, None);

        let cross = read_episode_script(&db, &p, &project, "ep-other", None, None)
            .unwrap_err()
            .to_string();
        let missing = read_episode_script(&db, &p, &project, "missing", None, None)
            .unwrap_err()
            .to_string();
        assert_eq!(cross, missing, "跨项目与不存在必须返回同一错误");

        assert!(read_episode_script(&db, &p, &project, "ep1", Some(15), None).is_err());
        assert!(read_episode_script(&db, &p, &project, "ep1", None, Some(8)).is_err());
        assert!(read_episode_script(&db, &p, &project, "ep1", Some(99), None).is_err());

        let (action, detail_text): (String, String) = db
            .with_read(|conn| {
                conn.query_row(
                    "SELECT action, detail FROM agent_activity_logs
                     WHERE action = 'comic.episode.script.read' AND resource_id = 'ep1'
                       AND detail LIKE '%returned=14%'
                     ORDER BY rowid DESC LIMIT 1",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(action, "comic.episode.script.read");
        assert!(detail_text.contains("returned=14"), "审计应记录分页窗口");
        assert!(!detail_text.contains("ABCDE"), "审计不得记录剧本正文");
    }

    #[test]
    fn character_and_scene_detail_is_project_scoped() {
        let db = Db::open_in_memory().unwrap();
        let p = local();
        let root = std::env::temp_dir().join(format!(
            "taskdock-comic-agent-detail-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(root.join("assets")).unwrap();
        std::fs::write(root.join("assets").join("char.png"), b"x").unwrap();
        let project = seed_project(&db, "ai_comic", "active", root.to_string_lossy().as_ref());
        let other = seed_project(&db, "ai_comic", "active", "");
        seed_character(
            &db,
            &project,
            "char-own",
            root.join("assets").join("char.png").to_string_lossy().as_ref(),
        );
        seed_character(&db, &other, "char-other", "");
        seed_scene(&db, &project, "scene-own", "");
        seed_scene(&db, &other, "scene-other", "");

        let character = get_character(&db, &p, &project, "char-own").unwrap();
        assert_eq!(character.name, "林远");
        assert_eq!(character.role, "主角");
        assert_eq!(
            character.reference_image.relative_path.as_deref(),
            Some("assets/char.png")
        );
        assert!(character.reference_image.exists);
        let json = serde_json::to_string(&character).unwrap();
        assert!(!json.contains(root.to_string_lossy().as_ref()), "不得泄露绝对路径");

        let scene = get_scene(&db, &p, &project, "scene-own").unwrap();
        assert_eq!(scene.name, "篮球场");
        assert!(scene.reference_image.relative_path.is_none());

        let (characters, page) = list_characters(&db, &p, &project, None, None).unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(characters[0].name, "林远");
        let (scenes, page) = list_scenes(&db, &p, &project, None, None).unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(scenes[0].name, "篮球场");

        let cross = get_character(&db, &p, &project, "char-other").unwrap_err();
        let missing = get_character(&db, &p, &project, "char-missing").unwrap_err();
        assert_eq!(format!("{:?}", cross), format!("{:?}", missing));
        let cross = get_scene(&db, &p, &project, "scene-other").unwrap_err();
        let missing = get_scene(&db, &p, &project, "scene-missing").unwrap_err();
        assert_eq!(format!("{:?}", cross), format!("{:?}", missing));
        assert!(matches!(
            get_character(&db, &p, &project, "  "),
            Err(AppError::Validation(_))
        ));
        assert!(matches!(
            get_scene(&db, &p, &project, ""),
            Err(AppError::Validation(_))
        ));

        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn candidate_and_rejected_updates_work_but_adopted_is_rejected() {
        let db = Db::open_in_memory().unwrap();
        let p = local();
        let project = seed_project(&db, "ai_comic", "active", "");
        seed_episode(&db, &project, "ep1", "");
        seed_shot(&db, &project, "ep1", "shot1");
        seed_media(&db, &project, "shot1", "m1", "");

        let (m, rev) = update(&db, &p, &project, "m1", "候选版", Some("candidate"), "备注", 0)
            .unwrap();
        assert_eq!(m.status, "candidate");
        assert_eq!(rev, 1);
        let (m2, rev2) = update(&db, &p, &project, "m1", "拒收版", Some("rejected"), "不行", 1)
            .unwrap();
        assert_eq!(m2.status, "rejected");
        assert_eq!(rev2, 2);
        let err = update(&db, &p, &project, "m1", "采用版", Some("adopted"), "", 2).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[test]
    fn version_label_and_review_note_limits_are_enforced_in_core() {
        let db = Db::open_in_memory().unwrap();
        let p = local();
        let project = seed_project(&db, "ai_comic", "active", "");
        seed_episode(&db, &project, "ep1", "");
        seed_shot(&db, &project, "ep1", "shot1");
        seed_media(&db, &project, "shot1", "m1", "");

        let label_241 = "a".repeat(241);
        let err = update(&db, &p, &project, "m1", &label_241, None, "", 0).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        let label_240 = "a".repeat(240);
        assert!(update(&db, &p, &project, "m1", &label_240, None, "", 0).is_ok());

        let note_4001 = "b".repeat(4001);
        let err = update(&db, &p, &project, "m1", "v", None, &note_4001, 1).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        let note_4000 = "b".repeat(4000);
        assert!(update(&db, &p, &project, "m1", "v", None, &note_4000, 1).is_ok());

        let err = update(&db, &p, &project, "m1", "v\u{1}", None, "", 2).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        // 失败事务不留下部分写入
        let (m, rev) = update(&db, &p, &project, "m1", "正常", None, "正常备注", 2).unwrap();
        assert_eq!(m.version_label, "正常");
        assert_eq!(rev, 3);
    }

    #[test]
    fn adopt_moves_revisions_on_both_old_and_new_versions() {
        let db = Db::open_in_memory().unwrap();
        let p = local();
        let project = seed_project(&db, "ai_comic", "active", "");
        seed_episode(&db, &project, "ep1", "");
        seed_shot(&db, &project, "ep1", "shot1");
        seed_media(&db, &project, "shot1", "m1", "");
        seed_media(&db, &project, "shot1", "m2", "");
        adopt_media_with_guard(&db, &p, &project, "m1", 0, &NoGuard).unwrap();
        let (_, r2) = adopt_media_with_guard(&db, &p, &project, "m2", 0, &NoGuard).unwrap();
        assert_eq!(r2, 1);
        let (media, page) = list_media(&db, &p, &project, Some("shot1"), None, None).unwrap();
        assert_eq!(page.total, 2);
        let m1 = media.iter().find(|m| m.id == "m1").unwrap();
        let m2 = media.iter().find(|m| m.id == "m2").unwrap();
        assert_eq!(m1.status, "candidate");
        assert!(m1.revision >= 1);
        assert_eq!(m2.status, "adopted");
        assert_eq!(m2.revision, 1);
        assert_eq!(
            media.iter().filter(|m| m.status == "adopted").count(),
            1,
            "同一镜头最多一个 adopted"
        );
    }

    #[test]
    fn stale_revision_does_not_overwrite_newer_content() {
        let db = Db::open_in_memory().unwrap();
        let p = local();
        let project = seed_project(&db, "ai_comic", "active", "");
        seed_episode(&db, &project, "ep1", "");
        seed_shot(&db, &project, "ep1", "shot1");
        seed_media(&db, &project, "shot1", "m1", "");
        update(&db, &p, &project, "m1", "新版本", None, "", 0).unwrap();
        let err = update(&db, &p, &project, "m1", "旧客户端", None, "", 0).unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)));
        let (list, _) = list_media(&db, &p, &project, None, None, None).unwrap();
        assert_eq!(list[0].version_label, "新版本");
    }

    #[test]
    fn shot_list_omits_legacy_asset_paths_and_reports_revision() {
        let db = Db::open_in_memory().unwrap();
        let p = local();
        let project = seed_project(&db, "ai_comic", "active", "");
        seed_episode(&db, &project, "ep1", "");
        seed_shot(&db, &project, "ep1", "shot1");
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE comic_shots SET asset_refs_json = ?2 WHERE id = ?1",
                rusqlite::params![
                    "shot1",
                    r#"["C:\\Users\\secret\\legacy-frame.png"]"#
                ],
            )?;
            Ok(())
        })
        .unwrap();

        let (shots, page) = list_shots(&db, &p, &project, None, None, None).unwrap();
        assert_eq!(page.total, 1);
        let json = serde_json::to_value(&shots[0]).unwrap();
        assert_eq!(json["revision"], 0);
        assert!(json.get("assetRefs").is_none(), "Agent DTO 不得返回历史绝对路径列");
        assert!(!json.to_string().contains("legacy-frame"));
        assert_eq!(shots[0].status, "todo");
    }

    #[test]
    fn shot_update_is_scoped_patch_and_revision_guarded() {
        let db = Db::open_in_memory().unwrap();
        let p = local();
        let project = seed_project(&db, "ai_comic", "active", "");
        let other = seed_project(&db, "ai_comic", "active", "");
        seed_episode(&db, &project, "ep1", "");
        set_episode_roster(&db, "ep1", &["char1"]);
        seed_shot(&db, &project, "ep1", "shot1");
        seed_character(&db, &project, "char1", "");
        seed_scene(&db, &project, "scene1", "");
        seed_episode(&db, &other, "ep-other", "");
        seed_shot(&db, &other, "ep-other", "shot-other");
        seed_scene(&db, &other, "scene-other", "");

        let patch = ComicShotPatch {
            description: Some("少年起跳投篮".into()),
            character_ids: Some(vec!["char1".into()]),
            scene_id: Some("scene1".into()),
            dialogue: Some("这一球，进了。".into()),
            shot_size: Some("中景".into()),
            camera_move: Some("低机位跟拍".into()),
            duration_sec: Some(3.5),
            status: Some("doing".into()),
            note: Some("Agent 写入".into()),
        };
        let (shot, revision) =
            update_shot_with_guard(&db, &p, &project, "shot1", patch, 0, &NoGuard).unwrap();
        assert_eq!(revision, 1);
        assert_eq!(shot.description, "少年起跳投篮");
        assert_eq!(shot.character_ids, vec!["char1".to_string()]);
        assert_eq!(shot.scene_id.as_deref(), Some("scene1"));
        assert_eq!(shot.duration_sec, 3.5);
        assert_eq!(shot.status, "doing");
        assert_eq!(shot.note, "Agent 写入");

        // 旧 revision 不得覆盖新内容。
        let stale = ComicShotPatch {
            description: Some("旧客户端覆盖".into()),
            ..Default::default()
        };
        let err = update_shot_with_guard(&db, &p, &project, "shot1", stale, 0, &NoGuard)
            .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)));

        // 空场景/角色数组可显式清空。
        let clear = ComicShotPatch {
            character_ids: Some(vec![]),
            scene_id: Some(String::new()),
            ..Default::default()
        };
        let (shot, revision) =
            update_shot_with_guard(&db, &p, &project, "shot1", clear, 1, &NoGuard).unwrap();
        assert_eq!(revision, 2);
        assert!(shot.character_ids.is_empty());
        assert!(shot.scene_id.is_none());

        // 非法状态、跨项目场景、空补丁均在业务层拒绝。
        let bad_status = ComicShotPatch {
            status: Some("adopted".into()),
            ..Default::default()
        };
        let err = update_shot_with_guard(&db, &p, &project, "shot1", bad_status, 2, &NoGuard)
            .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        let negative_duration = ComicShotPatch {
            duration_sec: Some(-1.0),
            ..Default::default()
        };
        let err = update_shot_with_guard(
            &db,
            &p,
            &project,
            "shot1",
            negative_duration,
            2,
            &NoGuard,
        )
        .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        let bad_scene = ComicShotPatch {
            scene_id: Some("scene-other".into()),
            ..Default::default()
        };
        let err = update_shot_with_guard(&db, &p, &project, "shot1", bad_scene, 2, &NoGuard)
            .unwrap_err();
        assert!(err.to_string().contains("资源不可访问"), "{err}");
        let err = update_shot_with_guard(
            &db,
            &p,
            &project,
            "shot1",
            ComicShotPatch::default(),
            2,
            &NoGuard,
        )
        .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));

        // 跨项目镜头统一隐藏；归档项目拒绝写入。
        let cross = ComicShotPatch {
            note: Some("x".into()),
            ..Default::default()
        };
        let err = update_shot_with_guard(&db, &p, &project, "shot-other", cross.clone(), 0, &NoGuard)
            .unwrap_err();
        let missing = update_shot_with_guard(&db, &p, &project, "shot-missing", cross, 0, &NoGuard)
            .unwrap_err();
        assert_eq!(format!("{:?}", err), format!("{:?}", missing));

        db.with_conn(|conn| {
            conn.execute(
                "UPDATE workspace_projects SET status = 'archived' WHERE id = ?1",
                [&project],
            )?;
            Ok(())
        })
        .unwrap();
        let archived = ComicShotPatch {
            note: Some("归档后写入".into()),
            ..Default::default()
        };
        assert!(
            update_shot_with_guard(&db, &p, &project, "shot1", archived, 2, &NoGuard).is_err(),
            "归档项目必须只读"
        );
    }

    #[test]
    fn media_paths_are_relativized_and_never_leak_absolute_root() {
        let db = Db::open_in_memory().unwrap();
        let p = local();
        let root = std::env::temp_dir().join("taskdock-domain-path-test");
        std::fs::create_dir_all(root.join("assets")).unwrap();
        let inside = root.join("assets").join("a.png");
        std::fs::write(&inside, b"x").unwrap();
        let outside = std::env::temp_dir().join("taskdock-outside-secret.png");
        std::fs::write(&outside, b"x").unwrap();

        let project = seed_project(&db, "ai_comic", "active", root.to_string_lossy().as_ref());
        seed_episode(&db, &project, "ep1", "");
        seed_shot(&db, &project, "ep1", "shot1");
        seed_media(&db, &project, "shot1", "in", inside.to_string_lossy().as_ref());
        seed_media(&db, &project, "shot1", "out", outside.to_string_lossy().as_ref());

        let (list, _) = list_media(&db, &p, &project, None, None, None).unwrap();
        let json = serde_json::to_value(&list).unwrap();
        let text = json.to_string();
        assert!(!text.contains(root.to_string_lossy().as_ref()), "不得泄露本机根目录");
        assert!(!text.contains("taskdock-outside-secret"), "不得泄露越界路径");
        let inside_dto = list.iter().find(|m| m.id == "in").unwrap();
        assert_eq!(inside_dto.file.relative_path.as_deref(), Some("assets/a.png"));
        assert!(inside_dto.file.exists);
        assert_eq!(inside_dto.file.file_type.as_deref(), Some("png"));
        let outside_dto = list.iter().find(|m| m.id == "out").unwrap();
        assert!(outside_dto.file.relative_path.is_none());
        assert!(!outside_dto.file.exists);
        let _ = std::fs::remove_dir_all(root);
        let _ = std::fs::remove_file(outside);
    }

    #[test]
    fn comic_kind_is_enforced_for_all_operations() {
        let db = Db::open_in_memory().unwrap();
        let p = local();
        let novel = seed_project(&db, "novel", "active", "");
        assert!(list_episodes(&db, &p, &novel, None, None).is_err());
    }

    #[test]
    fn file_references_reject_parent_components_before_probing() {
        let root = std::env::temp_dir().join("comic-ref-root");
        let outside = root.join("..").join("outside.png");
        let reference = safe_file_ref(&root.to_string_lossy(), &outside.to_string_lossy());
        assert!(reference.relative_path.is_none());
        assert!(!reference.exists);
        assert!(reference.file_type.is_none());
    }

    #[cfg(windows)]
    #[test]
    fn file_references_do_not_probe_through_windows_junctions() {
        use std::os::windows::process::CommandExt;

        let fixture = std::env::temp_dir().join(format!("taskdock-comic-path-{}", uuid::Uuid::new_v4()));
        let root = fixture.join("project");
        let outside = fixture.join("outside");
        let junction = root.join("linked-directory");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("image.png"), b"fixture").unwrap();
        let output = std::process::Command::new("cmd.exe")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&outside)
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .output()
            .unwrap();
        assert!(output.status.success(), "测试目录联接创建失败: {:?}", output.status);
        let path = junction.join("image.png");
        let reference = safe_file_ref(&root.to_string_lossy(), &path.to_string_lossy());
        std::fs::remove_dir(junction).unwrap();
        std::fs::remove_dir_all(fixture).unwrap();
        assert!(reference.relative_path.is_none());
        assert!(!reference.exists);
        assert!(reference.file_type.is_none());
    }
}
