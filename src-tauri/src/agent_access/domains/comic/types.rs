//! DTO 与读取辅助。

use super::*;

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

pub(crate) fn shot_dto(shot: ComicShot, revision: i64) -> AgentComicShot {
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

pub(crate) fn project_root(conn: &Connection, project_id: &str) -> AppResult<String> {
    Ok(conn
        .query_row(
            "SELECT root_path FROM workspace_projects WHERE id = ?1",
            [project_id],
            |r| r.get::<_, String>(0),
        )
        .unwrap_or_default())
}

/// 只有位于项目根内的路径才返回相对形式；越界路径一律不返回任何本机信息。
pub(crate) fn safe_file_ref(root_path: &str, raw_path: &str) -> AgentFileRef {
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

pub(crate) fn is_link(metadata: &std::fs::Metadata) -> bool {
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
pub(crate) fn media_dto(
    root_path: &str,
    media: ComicMediaVersion,
    revision: i64,
) -> AgentMediaVersion {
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

pub(crate) fn episode_dto(
    conn: &Connection,
    episode: ComicEpisode,
) -> AppResult<AgentEpisodeSummary> {
    let snapshot = read_revision_snapshot(conn, "comic.episode", &episode.id, &episode.updated_at)?;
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
