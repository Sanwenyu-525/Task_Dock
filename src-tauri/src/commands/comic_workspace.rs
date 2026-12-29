//! AI 漫剧工作空间专业后端（C1，2026-11-16）：剧集 / 分镜 / 角色场景 / 产物版本。
//!
//! ## 归属
//! 本文件由**漫剧线**独占编写；`commands/mod.rs`、`db/mod.rs`、`lib.rs`、`backup.rs`
//! 由集成负责人维护，本文件不得修改它们。
//!
//! ## 约定
//! - 命令命名前缀 `comic_`，形参见 `project_workspace.rs`（`*_impl(db, ...)` + 薄 `#[tauri::command]`）。
//! - 写入门禁：`kind = ai_comic` 且 `status = active`；读取允许归档项目（归档 = 只读）。
//! - 素材只存**路径引用 + 元数据**，不复制用户原始文件；文件失效时读侧返回 `file_exists=false`，
//!   前端降级为「文件缺失」提示，不崩溃、不静默清理引用。
//! - 删除剧集/镜头/角色/场景/版本只删本地元数据行，**绝不删除、移动、重命名用户素材原文件**。
//! - AI 生成能力本轮**未接入**：不提供生成命令；导入命令只接受 `source = imported`，
//!   不伪造已生成产物。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::Arc;
use tauri::State;

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

mod characters;
mod episodes;
mod generation;
mod media;
mod overrides;
mod overview;
mod prompt_context;
mod prompts;
mod scenes;
mod schema;
mod shots;
mod skills;
mod store;
mod types;
mod validate;
pub mod workflows;

pub use characters::*;
pub use episodes::*;
pub use generation::*;
pub use media::*;
pub use overrides::*;
pub use overview::*;
pub use prompt_context::*;
pub use prompts::*;
pub use scenes::*;
pub use schema::*;
pub use shots::*;
pub use skills::*;
pub use store::*;
pub use types::*;
pub use validate::*;
// ── 薄包装（注册进 lib.rs 由集成负责人完成） ─────────────────────────────

#[tauri::command]
pub fn comic_episode_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<ComicEpisodeList> {
    Ok(ComicEpisodeList {
        episodes: comic_episode_list_impl(&db, &project_id)?,
    })
}

#[tauri::command]
pub fn comic_episode_get(db: State<'_, Arc<Db>>, id: String) -> AppResult<ComicEpisodeGot> {
    Ok(ComicEpisodeGot {
        episode: comic_episode_get_impl(&db, &id)?,
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn comic_episode_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    episode_no: Option<i64>,
    title: String,
    synopsis: String,
    script: String,
    status: String,
    progress: i64,
    character_ids: Option<Vec<String>>,
    sort_order: Option<i64>,
    expected_updated_at: Option<String>,
) -> AppResult<ComicEpisodeSaved> {
    Ok(ComicEpisodeSaved {
        episode: comic_episode_save_with_token_impl(
            &db,
            id,
            project_id,
            episode_no,
            title,
            synopsis,
            script,
            status,
            progress,
            character_ids,
            sort_order,
            expected_updated_at,
        )?,
    })
}

#[tauri::command]
pub fn comic_episode_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<ComicOk> {
    comic_episode_delete_impl(&db, &id)?;
    Ok(ComicOk { ok: true })
}

#[tauri::command]
pub fn comic_episode_reorder(
    db: State<'_, Arc<Db>>,
    project_id: String,
    episode_ids: Vec<String>,
) -> AppResult<ComicEpisodeList> {
    Ok(ComicEpisodeList {
        episodes: comic_episode_reorder_impl(&db, &project_id, episode_ids)?,
    })
}

#[tauri::command]
pub fn comic_shot_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    episode_id: Option<String>,
) -> AppResult<ComicShotList> {
    Ok(ComicShotList {
        shots: comic_shot_list_impl(&db, &project_id, episode_id)?,
    })
}

#[tauri::command]
pub fn comic_shot_get(db: State<'_, Arc<Db>>, id: String) -> AppResult<ComicShotGot> {
    Ok(ComicShotGot {
        shot: comic_shot_get_impl(&db, &id)?,
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn comic_shot_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    episode_id: String,
    shot_no: Option<i64>,
    description: String,
    character_ids: Option<Vec<String>>,
    scene_id: Option<String>,
    dialogue: String,
    shot_size: String,
    camera_move: String,
    duration_sec: Option<f64>,
    status: String,
    asset_refs: Option<Vec<String>>,
    note: String,
    sort_order: Option<i64>,
) -> AppResult<ComicShotSaved> {
    Ok(ComicShotSaved {
        shot: comic_shot_save_impl(
            &db,
            id,
            project_id,
            episode_id,
            shot_no,
            description,
            character_ids,
            scene_id,
            dialogue,
            shot_size,
            camera_move,
            duration_sec,
            status,
            asset_refs,
            note,
            sort_order,
        )?,
    })
}

#[tauri::command]
pub fn comic_shot_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<ComicOk> {
    comic_shot_delete_impl(&db, &id)?;
    Ok(ComicOk { ok: true })
}

#[tauri::command]
pub fn comic_shot_reorder(
    db: State<'_, Arc<Db>>,
    project_id: String,
    episode_id: String,
    shot_ids: Vec<String>,
) -> AppResult<ComicShotList> {
    Ok(ComicShotList {
        shots: comic_shot_reorder_impl(&db, &project_id, &episode_id, shot_ids)?,
    })
}

#[tauri::command]
pub fn comic_character_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<ComicCharacterList> {
    Ok(ComicCharacterList {
        characters: comic_character_list_impl(&db, &project_id)?,
    })
}

#[tauri::command]
pub fn comic_character_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    name: String,
    role: String,
    description: String,
    ref_image_path: Option<String>,
    sort_order: Option<i64>,
) -> AppResult<ComicCharacterSaved> {
    Ok(ComicCharacterSaved {
        character: comic_character_save_impl(
            &db,
            id,
            project_id,
            name,
            role,
            description,
            ref_image_path,
            sort_order,
        )?,
    })
}

#[tauri::command]
pub fn comic_character_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<ComicOk> {
    comic_character_delete_impl(&db, &id)?;
    Ok(ComicOk { ok: true })
}

#[tauri::command]
pub fn comic_scene_list(db: State<'_, Arc<Db>>, project_id: String) -> AppResult<ComicSceneList> {
    Ok(ComicSceneList {
        scenes: comic_scene_list_impl(&db, &project_id)?,
    })
}

#[tauri::command]
pub fn comic_scene_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    name: String,
    description: String,
    ref_image_path: Option<String>,
    sort_order: Option<i64>,
) -> AppResult<ComicSceneSaved> {
    Ok(ComicSceneSaved {
        scene: comic_scene_save_impl(
            &db,
            id,
            project_id,
            name,
            description,
            ref_image_path,
            sort_order,
        )?,
    })
}

#[tauri::command]
pub fn comic_scene_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<ComicOk> {
    comic_scene_delete_impl(&db, &id)?;
    Ok(ComicOk { ok: true })
}

#[tauri::command]
pub fn comic_media_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    shot_id: Option<String>,
) -> AppResult<ComicMediaList> {
    Ok(ComicMediaList {
        versions: comic_media_list_impl(&db, &project_id, shot_id)?,
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn comic_media_import(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    shot_id: Option<String>,
    character_id: Option<String>,
    scene_id: Option<String>,
    file_path: String,
    media_kind: String,
    version_label: Option<String>,
    review_note: Option<String>,
    generation_run_id: Option<String>,
) -> AppResult<ComicMediaSaved> {
    Ok(ComicMediaSaved {
        version: comic_media_import_with_run_impl(
            &db,
            id,
            project_id,
            shot_id,
            character_id,
            scene_id,
            file_path,
            media_kind,
            version_label,
            review_note,
            generation_run_id,
        )?,
    })
}

#[tauri::command]
pub fn comic_media_save(
    db: State<'_, Arc<Db>>,
    id: String,
    version_label: Option<String>,
    status: Option<String>,
    review_note: Option<String>,
) -> AppResult<ComicMediaSaved> {
    Ok(ComicMediaSaved {
        version: comic_media_save_impl(&db, &id, version_label, status, review_note)?,
    })
}

#[tauri::command]
pub fn comic_media_adopt(db: State<'_, Arc<Db>>, id: String) -> AppResult<ComicMediaSaved> {
    Ok(ComicMediaSaved {
        version: comic_media_adopt_impl(&db, &id)?,
    })
}

#[tauri::command]
pub fn comic_media_delete(db: State<'_, Arc<Db>>, id: String) -> AppResult<ComicOk> {
    comic_media_delete_impl(&db, &id)?;
    Ok(ComicOk { ok: true })
}

// ── v96 薄包装：每集形象覆盖 / 提示词 / Skill 快照 / 生成记录 ────────────

#[tauri::command]
pub fn comic_episode_character_override_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    episode_id: String,
) -> AppResult<ComicEpisodeCharacterOverrideList> {
    Ok(ComicEpisodeCharacterOverrideList {
        overrides: comic_episode_character_override_list_impl(&db, &project_id, &episode_id)?,
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn comic_episode_character_override_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    episode_id: String,
    character_id: String,
    role_in_episode: String,
    appearance_label: String,
    appearance_description: String,
    costume_description: String,
    hair_style_description: String,
    state_description: String,
    visual_prompt_override: String,
    ref_image_path: String,
) -> AppResult<ComicEpisodeCharacterOverrideSaved> {
    Ok(ComicEpisodeCharacterOverrideSaved {
        record: comic_episode_character_override_save_impl(
            &db,
            &project_id,
            &episode_id,
            &character_id,
            role_in_episode,
            appearance_label,
            appearance_description,
            costume_description,
            hair_style_description,
            state_description,
            visual_prompt_override,
            ref_image_path,
        )?,
    })
}

#[tauri::command]
pub fn comic_episode_character_override_delete(
    db: State<'_, Arc<Db>>,
    project_id: String,
    episode_id: String,
    character_id: String,
) -> AppResult<ComicOk> {
    comic_episode_character_override_delete_impl(&db, &project_id, &episode_id, &character_id)?;
    Ok(ComicOk { ok: true })
}

#[tauri::command]
pub fn comic_prompt_template_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<ComicPromptTemplateList> {
    Ok(ComicPromptTemplateList {
        templates: comic_prompt_template_list_impl(&db, &project_id)?,
    })
}

#[tauri::command]
pub fn comic_prompt_template_save(
    db: State<'_, Arc<Db>>,
    id: Option<String>,
    project_id: String,
    name: String,
    category: String,
    description: String,
) -> AppResult<ComicPromptTemplateSaved> {
    Ok(ComicPromptTemplateSaved {
        template: comic_prompt_template_save_impl(
            &db,
            id,
            project_id,
            name,
            category,
            description,
        )?,
    })
}

#[tauri::command]
pub fn comic_prompt_version_list(
    db: State<'_, Arc<Db>>,
    template_id: String,
) -> AppResult<ComicPromptVersionList> {
    Ok(ComicPromptVersionList {
        versions: comic_prompt_version_list_impl(&db, &template_id)?,
    })
}

#[tauri::command]
pub fn comic_prompt_version_create(
    db: State<'_, Arc<Db>>,
    template_id: String,
    content: String,
    variables_json: String,
    change_note: String,
) -> AppResult<ComicPromptVersionSaved> {
    Ok(ComicPromptVersionSaved {
        version: comic_prompt_version_create_impl(
            &db,
            &template_id,
            content,
            variables_json,
            change_note,
        )?,
    })
}

#[tauri::command]
pub fn comic_prompt_version_set_default(
    db: State<'_, Arc<Db>>,
    template_id: String,
    version_id: String,
) -> AppResult<ComicPromptVersionSaved> {
    Ok(ComicPromptVersionSaved {
        version: comic_prompt_version_set_default_impl(&db, &template_id, &version_id)?,
    })
}

#[tauri::command]
pub fn comic_prompt_context_get(
    db: State<'_, Arc<Db>>,
    project_id: String,
    episode_id: String,
    shot_id: Option<String>,
) -> AppResult<ComicPromptContextGot> {
    Ok(ComicPromptContextGot {
        context: build_comic_prompt_context_impl(
            &db,
            &project_id,
            &episode_id,
            shot_id.as_deref(),
        )?,
    })
}

#[tauri::command]
pub fn comic_prompt_render(
    db: State<'_, Arc<Db>>,
    project_id: String,
    prompt_version_id: String,
    episode_id: String,
    shot_id: Option<String>,
) -> AppResult<ComicPromptPreviewGot> {
    Ok(ComicPromptPreviewGot {
        preview: comic_prompt_render_impl(
            &db,
            &project_id,
            &prompt_version_id,
            &episode_id,
            shot_id.as_deref(),
        )?,
    })
}

#[tauri::command]
pub fn comic_skill_snapshot_capture(
    db: State<'_, Arc<Db>>,
    project_id: String,
    skill_id: String,
) -> AppResult<ComicSkillSnapshotSaved> {
    Ok(ComicSkillSnapshotSaved {
        snapshot: comic_skill_snapshot_capture_impl(&db, &project_id, &skill_id)?,
    })
}

#[tauri::command]
pub fn comic_skill_snapshot_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    skill_id: Option<String>,
) -> AppResult<ComicSkillSnapshotList> {
    Ok(ComicSkillSnapshotList {
        snapshots: comic_skill_snapshot_list_impl(&db, &project_id, skill_id.as_deref())?,
    })
}

#[tauri::command]
pub fn comic_skill_snapshot_get(
    db: State<'_, Arc<Db>>,
    snapshot_id: String,
) -> AppResult<ComicSkillSnapshotSaved> {
    Ok(ComicSkillSnapshotSaved {
        snapshot: comic_skill_snapshot_get_impl(&db, &snapshot_id)?,
    })
}

#[tauri::command]
pub fn comic_generation_record_create(
    db: State<'_, Arc<Db>>,
    input: ComicGenerationRecordInput,
) -> AppResult<ComicGenerationRunSaved> {
    Ok(ComicGenerationRunSaved {
        run: comic_generation_record_create_impl(&db, input)?,
    })
}

#[tauri::command]
pub fn comic_generation_record_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    episode_id: Option<String>,
    shot_id: Option<String>,
) -> AppResult<ComicGenerationRunList> {
    Ok(ComicGenerationRunList {
        runs: comic_generation_record_list_impl(
            &db,
            &project_id,
            episode_id.as_deref(),
            shot_id.as_deref(),
        )?,
    })
}

/// 漫剧项目概览统计（项目中枢专业摘要；只读，不触发任何领域写入）。
#[tauri::command]
pub fn comic_overview_stats(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<ComicOverviewStats> {
    comic_overview_stats_impl(&db, &project_id)
}

// ── 测试 ──────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests;
