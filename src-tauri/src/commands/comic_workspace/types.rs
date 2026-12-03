//! 漫剧 IPC DTO 与概览统计类型。

use super::*;

// ── 返回模型 ──────────────────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicEpisode {
    pub id: String,
    pub project_id: String,
    pub episode_no: i64,
    pub title: String,
    pub synopsis: String,
    pub script: String,
    pub status: String,
    pub progress: i64,
    pub character_ids: Vec<String>,
    pub shot_count: i64,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicShot {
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
    pub asset_refs: Vec<String>,
    pub note: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicCharacter {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub role: String,
    pub description: String,
    pub ref_image_path: String,
    pub ref_image_exists: bool,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicScene {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub description: String,
    pub ref_image_path: String,
    pub ref_image_exists: bool,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicMediaVersion {
    pub id: String,
    pub project_id: String,
    pub shot_id: Option<String>,
    pub character_id: Option<String>,
    pub scene_id: Option<String>,
    pub file_path: String,
    /// 读时计算：引用路径当前是否存在；缺失不清理，由前端降级提示。
    pub file_exists: bool,
    pub media_kind: String,
    pub version_label: String,
    pub status: String,
    pub review_note: String,
    pub source: String,
    /// 可选的外部生成记录关联（v96）：删除素材版本不会删除生成历史。
    pub generation_run_id: Option<String>,
    /// 读时拼装：`提供商 · 模型 · 版本`，供列表直接展示；无关联时为 None。
    pub generation_label: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// 每集角色形象覆盖（v96）：只描述「这一集」，全局 `ComicCharacter` 仍是基础事实来源。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicEpisodeCharacterOverride {
    pub id: String,
    pub project_id: String,
    pub episode_id: String,
    pub character_id: String,
    pub role_in_episode: String,
    pub appearance_label: String,
    pub appearance_description: String,
    pub costume_description: String,
    pub hair_style_description: String,
    pub state_description: String,
    pub visual_prompt_override: String,
    pub ref_image_path: String,
    pub ref_image_exists: bool,
    /// 基础角色档案：与覆盖字段分开返回，前端合并时不得用空覆盖清空基础值。
    pub character: ComicCharacter,
    pub created_at: String,
    pub updated_at: String,
}

/// 提示词模板（含默认版本摘要，避免前端为每个模板再查一次版本列表）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicPromptTemplate {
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

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicPromptVersion {
    pub id: String,
    pub template_id: String,
    pub version_no: i64,
    pub content: String,
    pub variables_json: String,
    pub content_hash: String,
    pub change_note: String,
    pub is_default: bool,
    pub created_at: String,
}

/// 提示词渲染上下文中的角色：明确标注是否使用了本集覆盖。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicPromptContextCharacter {
    pub id: String,
    pub name: String,
    pub role: String,
    pub base_description: String,
    pub appearance_label: String,
    pub appearance_description: String,
    pub costume_description: String,
    pub hair_style_description: String,
    pub state_description: String,
    /// 本集专属的视觉提示词补充（v99）：只在渲染本集时进入角色块，
    /// 绝不写回 `comic_characters.description`，也不影响其它剧集。
    pub visual_prompt_override: String,
    pub ref_image_path: String,
    pub using_override: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicPromptContextScene {
    pub id: String,
    pub name: String,
    pub description: String,
    pub ref_image_path: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicPromptContextShot {
    pub id: String,
    pub shot_no: i64,
    pub description: String,
}

/// 渲染上下文的可核验来源：变量 + 实际使用的角色/场景/镜头。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicPromptContext {
    pub project_id: String,
    pub episode_id: String,
    pub shot_id: Option<String>,
    pub variables: BTreeMap<String, String>,
    pub characters: Vec<ComicPromptContextCharacter>,
    pub scenes: Vec<ComicPromptContextScene>,
    pub shot: Option<ComicPromptContextShot>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicPromptPreview {
    pub prompt_version_id: String,
    pub template_id: String,
    pub template_name: String,
    pub version_no: i64,
    pub content_hash: String,
    pub required_variables: Vec<String>,
    pub rendered: String,
    pub context: ComicPromptContext,
}

/// Skill 不可变内容快照（v96，v99 增加完整快照指纹）。
///
/// `content_hash` 是**实际装配内容**（SKILL.md 正文）的 SHA-256，与能力中心登记的
/// 「原始文件 hash」区分；`files_manifest_hash` 是附属文件清单的 SHA-256；
/// `snapshot_fingerprint` 由「来源 Skill + 正文 Hash + 声明版本 + 附属清单 Hash」
/// 规范化组成，是快照身份的唯一判定依据（只改声明版本或附属文件也会产生新快照）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicSkillSnapshot {
    pub id: String,
    pub project_id: String,
    pub source_skill_id: String,
    pub skill_name: String,
    pub declared_version: String,
    pub content_hash: String,
    pub content_snapshot: String,
    pub files_manifest_json: String,
    pub files_manifest_hash: String,
    pub snapshot_fingerprint: String,
    pub file_count: i64,
    pub created_at: String,
}

/// 外部生成记录（v96）：追溯一次真实外部生成用了哪个提示词版本 / Skill 快照。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicGenerationRun {
    pub id: String,
    pub project_id: String,
    pub episode_id: String,
    pub episode_title: String,
    pub shot_id: Option<String>,
    pub shot_no: Option<i64>,
    pub prompt_version_id: String,
    pub prompt_template_name: String,
    pub prompt_version_no: i64,
    /// 登记当时该提示词版本的内容 Hash（版本不可变，单独落库便于离线核对）。
    pub prompt_content_hash_snapshot: String,
    pub skill_snapshot_id: Option<String>,
    pub skill_name: Option<String>,
    pub skill_declared_version: Option<String>,
    /// 外部工具**实际收到**的提示词正文（用户确认后提交，不是登记时重新渲染的结果）。
    pub rendered_prompt_snapshot: String,
    /// 渲染上下文的 JSON 快照（角色/场景/镜头/变量），空串表示未保存。
    pub context_snapshot_json: String,
    pub skill_content_hash_snapshot: String,
    pub model_provider: String,
    pub model_name: String,
    pub model_version: String,
    pub parameters_json: String,
    pub seed: String,
    pub input_media_ids: Vec<String>,
    /// 该记录产出的素材版本（由 `comic_media_versions.generation_run_id` 反查）。
    pub output_media_ids: Vec<String>,
    pub external_job_id: String,
    pub note: String,
    pub created_at: String,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicGenerationRecordInput {
    pub project_id: String,
    pub episode_id: String,
    pub shot_id: Option<String>,
    pub prompt_version_id: String,
    /// 必填：外部 AI 实际使用的最终提示词。允许用户粘贴/微调后的版本，
    /// 后端**不得**用重新渲染的结果覆盖或截断它。
    pub rendered_prompt_snapshot: String,
    pub skill_snapshot_id: Option<String>,
    pub model_provider: String,
    pub model_name: String,
    pub model_version: String,
    pub parameters_json: Option<String>,
    #[serde(default)]
    pub seed: String,
    pub input_media_ids: Option<Vec<String>>,
    #[serde(default)]
    pub external_job_id: String,
    #[serde(default)]
    pub note: String,
}

// ── 命令响应包装 ───────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct ComicEpisodeList {
    pub episodes: Vec<ComicEpisode>,
}
#[derive(Serialize)]
pub struct ComicEpisodeGot {
    pub episode: ComicEpisode,
}
#[derive(Serialize)]
pub struct ComicEpisodeSaved {
    pub episode: ComicEpisode,
}
#[derive(Serialize)]
pub struct ComicShotList {
    pub shots: Vec<ComicShot>,
}
#[derive(Serialize)]
pub struct ComicShotGot {
    pub shot: ComicShot,
}
#[derive(Serialize)]
pub struct ComicShotSaved {
    pub shot: ComicShot,
}
#[derive(Serialize)]
pub struct ComicCharacterList {
    pub characters: Vec<ComicCharacter>,
}
#[derive(Serialize)]
pub struct ComicCharacterSaved {
    pub character: ComicCharacter,
}
#[derive(Serialize)]
pub struct ComicSceneList {
    pub scenes: Vec<ComicScene>,
}
#[derive(Serialize)]
pub struct ComicSceneSaved {
    pub scene: ComicScene,
}
#[derive(Serialize)]
pub struct ComicMediaList {
    pub versions: Vec<ComicMediaVersion>,
}
#[derive(Serialize)]
pub struct ComicMediaSaved {
    pub version: ComicMediaVersion,
}
#[derive(Serialize)]
pub struct ComicEpisodeCharacterOverrideList {
    pub overrides: Vec<ComicEpisodeCharacterOverride>,
}
#[derive(Serialize)]
pub struct ComicEpisodeCharacterOverrideSaved {
    pub record: ComicEpisodeCharacterOverride,
}
#[derive(Serialize)]
pub struct ComicPromptTemplateList {
    pub templates: Vec<ComicPromptTemplate>,
}
#[derive(Serialize)]
pub struct ComicPromptTemplateSaved {
    pub template: ComicPromptTemplate,
}
#[derive(Serialize)]
pub struct ComicPromptVersionList {
    pub versions: Vec<ComicPromptVersion>,
}
#[derive(Serialize)]
pub struct ComicPromptVersionSaved {
    pub version: ComicPromptVersion,
}
#[derive(Serialize)]
pub struct ComicPromptPreviewGot {
    pub preview: ComicPromptPreview,
}
#[derive(Serialize)]
pub struct ComicPromptContextGot {
    pub context: ComicPromptContext,
}
#[derive(Serialize)]
pub struct ComicSkillSnapshotList {
    pub snapshots: Vec<ComicSkillSnapshot>,
}
#[derive(Serialize)]
pub struct ComicSkillSnapshotSaved {
    pub snapshot: ComicSkillSnapshot,
}
#[derive(Serialize)]
pub struct ComicGenerationRunList {
    pub runs: Vec<ComicGenerationRun>,
}
#[derive(Serialize)]
pub struct ComicGenerationRunSaved {
    pub run: ComicGenerationRun,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicOk {
    pub ok: bool,
}

/// 漫剧项目概览统计（项目中枢「专业工作进展」摘要）。
///
/// 口径（全部来自整表聚合，不加载剧集 / 分镜 / 素材行）：
/// - `episode_count` / `completed_episode_count`：剧集总数与 `status = 'done'`；
/// - `shot_count` 与四个状态计数：镜头真实状态 `todo` / `doing` / `blocked` / `done`；
/// - `character_count` / `scene_count` / `media_count` / `adopted_media_count`；
/// - `updated_at`：五张领域表最近一次 `updated_at`；空项目为 `None`
///   （不拿「查询时间」冒充数据更新时间）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicOverviewStats {
    pub project_id: String,
    pub episode_count: i64,
    pub completed_episode_count: i64,
    pub shot_count: i64,
    pub completed_shot_count: i64,
    pub pending_shot_count: i64,
    pub doing_shot_count: i64,
    pub blocked_shot_count: i64,
    pub character_count: i64,
    pub scene_count: i64,
    pub media_count: i64,
    pub adopted_media_count: i64,
    pub updated_at: Option<String>,
}

// ── 校验与门禁 ─────────────────────────────────────────────────────────
