//! 漫剧 v61/v96/v99 迁移 SQL 与契约常量（数据文件）。

/// v61：剧集 / 分镜 / 角色 / 场景 / 素材版本（漫剧 C1）。
///
/// 关系：
/// - `comic_episodes.project_id` → `workspace_projects` 级联；
/// - `comic_shots.episode_id` → `comic_episodes` 级联，`project_id` 级联；
/// - `comic_characters` / `comic_scenes.project_id` 级联；
/// - `comic_media_versions` 可挂到镜头（级联）/ 角色 / 场景（置空）；
/// - 剧集↔角色、镜头↔角色用 JSON 数组列承载（契约冻结表清单外不新增关系表）；
/// - 镜头↔场景用 `scene_id` 单外键。
pub const MIGRATION_61: (i64, &'static str) = (
    61,
    r#"
-- v61（漫剧 C1）：剧集 / 分镜 / 角色 / 场景 / 素材版本。
CREATE TABLE comic_episodes (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  episode_no INTEGER NOT NULL DEFAULT 0 CHECK (episode_no >= 0),
  title TEXT NOT NULL,
  synopsis TEXT NOT NULL DEFAULT '',
  script TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','scripting','storyboard','producing','reviewing','done')),
  progress INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  character_ids_json TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_comic_episodes_project
  ON comic_episodes(project_id, sort_order, created_at);

CREATE TABLE comic_characters (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  ref_image_path TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_comic_characters_project
  ON comic_characters(project_id, sort_order, created_at);

CREATE TABLE comic_scenes (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  ref_image_path TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_comic_scenes_project
  ON comic_scenes(project_id, sort_order, created_at);

CREATE TABLE comic_shots (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  episode_id TEXT NOT NULL REFERENCES comic_episodes(id) ON DELETE CASCADE,
  shot_no INTEGER NOT NULL DEFAULT 0 CHECK (shot_no >= 0),
  description TEXT NOT NULL DEFAULT '',
  character_ids_json TEXT NOT NULL DEFAULT '[]',
  scene_id TEXT REFERENCES comic_scenes(id) ON DELETE SET NULL,
  dialogue TEXT NOT NULL DEFAULT '',
  shot_size TEXT NOT NULL DEFAULT '',
  camera_move TEXT NOT NULL DEFAULT '',
  duration_sec REAL NOT NULL DEFAULT 0 CHECK (duration_sec >= 0),
  status TEXT NOT NULL DEFAULT 'todo'
    CHECK (status IN ('todo','doing','blocked','done')),
  asset_refs_json TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_comic_shots_episode
  ON comic_shots(episode_id, sort_order, created_at);
CREATE INDEX idx_comic_shots_project
  ON comic_shots(project_id, sort_order, created_at);
CREATE INDEX idx_comic_shots_scene ON comic_shots(scene_id);

CREATE TABLE comic_media_versions (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  shot_id TEXT REFERENCES comic_shots(id) ON DELETE CASCADE,
  character_id TEXT REFERENCES comic_characters(id) ON DELETE SET NULL,
  scene_id TEXT REFERENCES comic_scenes(id) ON DELETE SET NULL,
  file_path TEXT NOT NULL,
  media_kind TEXT NOT NULL DEFAULT 'image'
    CHECK (media_kind IN ('image','video','other')),
  version_label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'candidate'
    CHECK (status IN ('candidate','adopted','rejected')),
  review_note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'imported'
    CHECK (source IN ('imported','planned')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_comic_media_shot ON comic_media_versions(shot_id, created_at);
CREATE INDEX idx_comic_media_project ON comic_media_versions(project_id, created_at);
-- 同一镜头同一时刻只能有一个 adopted（角色/场景参考图不参与采用互斥）。
CREATE UNIQUE INDEX idx_comic_media_adopted_shot
  ON comic_media_versions(shot_id)
  WHERE status = 'adopted' AND shot_id IS NOT NULL;
"#,
);

/// v96：漫剧 C3——每集角色形象覆盖、提示词模板/不可变版本、Skill 快照、外部生成追溯。
///
/// 关系与边界：
/// - 覆盖表 `UNIQUE(episode_id, character_id)`：全局 `comic_characters` 仍是基础事实来源，
///   覆盖只描述「这一集」的服装/发型/状态，删除覆盖即恢复全局；
/// - 提示词版本只增不改：`UNIQUE(template_id, version_no)` + 部分唯一索引保证同模板只有一个默认版本；
///   生成记录对版本是 `ON DELETE RESTRICT`，被引用的版本无法删除；
/// - Skill 快照对 `capability_skills` **不建外键**：原始 Skill 删除/重建不能带走历史快照；
/// - `comic_media_versions.generation_run_id` 反向关联生成记录（一个记录可对多个输出素材）。
///
/// 兼容回填（迁移内、幂等）：历史镜头可能引用了角色，但剧集出场名单尚未登记。
/// 先按 `剧集名单 ∪ 该集全部镜头角色` 去重、且只保留当前项目真实存在的角色，
/// 回填 `comic_episodes.character_ids_json`，之后才启用严格校验。
pub const MIGRATION_96: (i64, &'static str) = (
    96,
    r#"
-- 每集角色形象覆盖（v96）：只覆盖本集，不写回全局角色档案。
CREATE TABLE comic_episode_character_overrides (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  episode_id TEXT NOT NULL REFERENCES comic_episodes(id) ON DELETE CASCADE,
  character_id TEXT NOT NULL REFERENCES comic_characters(id) ON DELETE CASCADE,
  role_in_episode TEXT NOT NULL DEFAULT '',
  appearance_label TEXT NOT NULL DEFAULT '',
  appearance_description TEXT NOT NULL DEFAULT '',
  costume_description TEXT NOT NULL DEFAULT '',
  hair_style_description TEXT NOT NULL DEFAULT '',
  state_description TEXT NOT NULL DEFAULT '',
  visual_prompt_override TEXT NOT NULL DEFAULT '',
  ref_image_path TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(episode_id, character_id)
);
CREATE INDEX idx_comic_ep_char_overrides_episode
  ON comic_episode_character_overrides(episode_id, created_at);
CREATE INDEX idx_comic_ep_char_overrides_project
  ON comic_episode_character_overrides(project_id, updated_at);

-- 提示词模板元信息（v96）：正文只在版本表，防止「改模板顺手改掉历史正文」。
CREATE TABLE comic_prompt_templates (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other'
    CHECK (category IN ('character_reference','scene_reference','storyboard',
                        'image_generation','video_generation','inpaint','other')),
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_comic_prompt_templates_name
  ON comic_prompt_templates(project_id, name);

-- 提示词版本（v96）：只插入新版本，不提供更新/删除入口；默认版本同模板唯一。
CREATE TABLE comic_prompt_versions (
  id TEXT PRIMARY KEY NOT NULL,
  template_id TEXT NOT NULL REFERENCES comic_prompt_templates(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL CHECK (version_no > 0),
  content TEXT NOT NULL,
  variables_json TEXT NOT NULL DEFAULT '[]',
  content_hash TEXT NOT NULL,
  change_note TEXT NOT NULL DEFAULT '',
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE(template_id, version_no)
);
CREATE UNIQUE INDEX idx_comic_prompt_versions_default
  ON comic_prompt_versions(template_id)
  WHERE is_default = 1;

-- Skill 内容快照（v96）：source_skill_id 故意不建外键，原始 Skill 删除不影响历史。
CREATE TABLE comic_skill_snapshots (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  source_skill_id TEXT NOT NULL,
  skill_name TEXT NOT NULL,
  declared_version TEXT NOT NULL DEFAULT '',
  content_hash TEXT NOT NULL,
  content_snapshot TEXT NOT NULL,
  files_manifest_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  UNIQUE(project_id, source_skill_id, content_hash)
);
CREATE INDEX idx_comic_skill_snapshots_project
  ON comic_skill_snapshots(project_id, created_at);

-- 外部生成记录（v96）：只登记真实发生的外部生成，不伪造成功、不调用模型。
CREATE TABLE comic_generation_runs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  episode_id TEXT NOT NULL REFERENCES comic_episodes(id) ON DELETE CASCADE,
  shot_id TEXT REFERENCES comic_shots(id) ON DELETE SET NULL,
  prompt_version_id TEXT NOT NULL
    REFERENCES comic_prompt_versions(id) ON DELETE RESTRICT,
  skill_snapshot_id TEXT REFERENCES comic_skill_snapshots(id) ON DELETE RESTRICT,
  rendered_prompt_snapshot TEXT NOT NULL,
  skill_content_hash_snapshot TEXT NOT NULL DEFAULT '',
  model_provider TEXT NOT NULL DEFAULT '',
  model_name TEXT NOT NULL DEFAULT '',
  model_version TEXT NOT NULL DEFAULT '',
  parameters_json TEXT NOT NULL DEFAULT '{}',
  seed TEXT NOT NULL DEFAULT '',
  input_media_ids_json TEXT NOT NULL DEFAULT '[]',
  external_job_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_comic_generation_runs_project
  ON comic_generation_runs(project_id, created_at);
CREATE INDEX idx_comic_generation_runs_episode
  ON comic_generation_runs(episode_id, created_at);
CREATE INDEX idx_comic_generation_runs_shot
  ON comic_generation_runs(shot_id, created_at);

ALTER TABLE comic_media_versions
  ADD COLUMN generation_run_id TEXT REFERENCES comic_generation_runs(id) ON DELETE SET NULL;
CREATE INDEX idx_comic_media_generation
  ON comic_media_versions(generation_run_id);

-- 兼容回填：剧集出场名单 ∪ 本集全部镜头角色（去重、只保留本项目真实角色）。
-- 只在 JSON 合法时重写；非法历史值保持原样（读侧本来就按空数组降级），
-- 避免迁移因单条脏数据整体失败。
UPDATE comic_episodes
SET character_ids_json = (
  SELECT json_group_array(DISTINCT cid)
  FROM (
    SELECT je.value AS cid
    FROM json_each(comic_episodes.character_ids_json) AS je
    UNION
    SELECT js.value AS cid
    FROM comic_shots AS sh, json_each(sh.character_ids_json) AS js
    WHERE sh.episode_id = comic_episodes.id
      AND json_valid(sh.character_ids_json) = 1
  )
  WHERE cid IS NOT NULL
    AND cid <> ''
    AND EXISTS (
      SELECT 1 FROM comic_characters c
      WHERE c.id = cid AND c.project_id = comic_episodes.project_id
    )
)
WHERE json_valid(character_ids_json) = 1
  AND EXISTS (
    SELECT 1 FROM comic_shots sh
    WHERE sh.episode_id = comic_episodes.id
      AND json_valid(sh.character_ids_json) = 1
  );
"#,
);

/// 漫剧第三阶段返工（v99）：Skill 快照身份 + 生成记录提示词快照。
///
/// 解决的问题：
/// 1. 旧 `UNIQUE(project_id, source_skill_id, content_hash)` 让「只改 SKILL.md 声明版本」
///    或「只改附属文件」的捕获直接复用旧快照，返回过期元数据；
///    新身份 = `snapshot_fingerprint`（来源 Skill + 正文 Hash + 声明版本 + 附属清单 Hash）。
/// 2. 生成记录缺少「实际使用提示词」的独立落库字段，历史记录的提示词 Hash 只能靠联表推断。
/// 3. 历史生成记录的提示词快照此前没有任何数据库级不可变约束。
///
/// 数据安全：
/// - 快照表重建不丢行：旧表整行暂存 TEMP → 新表按**原 id** 回填 → 自检行数与 id 集合；
/// - `comic_generation_runs.skill_snapshot_id` 的外键在事务内无法关闭，改用
///   `PRAGMA defer_foreign_keys` 把检查推迟到提交：新表回填后引用重新成立，
///   迁移失败则整体回滚，不会留下半套表；
/// - 历史快照的 `files_manifest_hash` 记为 `''`（当时没有算过，不猜测、不回填假值），
///   指纹按同一 `json_array` 口径回填，保证历史行身份稳定且互不冲突。
pub const MIGRATION_99: (i64, &'static str) = (
    99,
    r#"
PRAGMA defer_foreign_keys = ON;

-- 1) Skill 快照表重建（保留全部历史行与原 id）
DROP TABLE IF EXISTS temp._v99_comic_skill_snapshots;
CREATE TEMP TABLE _v99_comic_skill_snapshots AS SELECT * FROM comic_skill_snapshots;

DROP TABLE comic_skill_snapshots;
CREATE TABLE comic_skill_snapshots (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  source_skill_id TEXT NOT NULL,
  skill_name TEXT NOT NULL,
  declared_version TEXT NOT NULL DEFAULT '',
  content_hash TEXT NOT NULL,
  content_snapshot TEXT NOT NULL,
  files_manifest_json TEXT NOT NULL DEFAULT '[]',
  files_manifest_hash TEXT NOT NULL DEFAULT '',
  snapshot_fingerprint TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, source_skill_id, snapshot_fingerprint)
);
INSERT INTO comic_skill_snapshots
  (id, project_id, source_skill_id, skill_name, declared_version, content_hash,
   content_snapshot, files_manifest_json, files_manifest_hash, snapshot_fingerprint, created_at)
SELECT id, project_id, source_skill_id, skill_name, declared_version, content_hash,
       content_snapshot, files_manifest_json, '',
       json_array(source_skill_id, content_hash, declared_version, ''), created_at
FROM temp._v99_comic_skill_snapshots;
CREATE INDEX idx_comic_skill_snapshots_project
  ON comic_skill_snapshots(project_id, created_at);

-- 自检：行数一致且 id 集合无缺失；任一不满足让 CHECK 失败，整个迁移回滚。
DROP TABLE IF EXISTS temp._v99_guard;
CREATE TEMP TABLE _v99_guard (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO temp._v99_guard
SELECT CASE WHEN
  (SELECT COUNT(*) FROM comic_skill_snapshots)
    = (SELECT COUNT(*) FROM temp._v99_comic_skill_snapshots)
  AND NOT EXISTS (
    SELECT id FROM temp._v99_comic_skill_snapshots
    EXCEPT
    SELECT id FROM comic_skill_snapshots
  )
  THEN 1 ELSE 0 END;
DROP TABLE temp._v99_guard;
DROP TABLE temp._v99_comic_skill_snapshots;

-- 2) 生成记录：提示词内容 Hash 与实际提示词快照的不可变约束
ALTER TABLE comic_generation_runs
  ADD COLUMN prompt_content_hash_snapshot TEXT NOT NULL DEFAULT '';
ALTER TABLE comic_generation_runs
  ADD COLUMN context_snapshot_json TEXT NOT NULL DEFAULT '';
-- 历史行回填：版本不可变，联表取当时的内容 Hash 是事实值；取不到则保持空串。
UPDATE comic_generation_runs
SET prompt_content_hash_snapshot = COALESCE((
  SELECT v.content_hash FROM comic_prompt_versions v
  WHERE v.id = comic_generation_runs.prompt_version_id
), '')
WHERE prompt_content_hash_snapshot = '';

DROP TRIGGER IF EXISTS trg_comic_generation_prompt_snapshot_immutable;
CREATE TRIGGER trg_comic_generation_prompt_snapshot_immutable
BEFORE UPDATE OF rendered_prompt_snapshot ON comic_generation_runs
WHEN OLD.rendered_prompt_snapshot <> NEW.rendered_prompt_snapshot
BEGIN
  SELECT RAISE(ABORT, '生成记录的提示词快照不可修改');
END;

-- 恢复到立即外键检查：若重建后的引用不成立，此处即失败并回滚。
PRAGMA defer_foreign_keys = OFF;
"#,
);

// ── 常量与上限 ─────────────────────────────────────────────────────────
pub const MAX_TITLE_CHARS: usize = 240;
pub const MAX_LONG_TEXT_CHARS: usize = 4000;
pub const MAX_SCRIPT_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_PATH_CHARS: usize = 4096;
pub const MAX_REF_COUNT: usize = 50;
pub const MAX_ASSET_REFS: usize = 20;
/// 列表默认限量（契约 §3.9）。
pub const MAX_LIST_ROWS: i64 = 200;

pub const EPISODE_STATUSES: &[&str] = &[
    "draft",
    "scripting",
    "storyboard",
    "producing",
    "reviewing",
    "done",
];
pub const SHOT_STATUSES: &[&str] = &["todo", "doing", "blocked", "done"];
pub const MEDIA_KINDS: &[&str] = &["image", "video", "other"];
pub const MEDIA_IMPORT_STATUSES: &[&str] = &["candidate", "rejected"];

// v96 上限：文本字段一律有长度 + 控制字符校验；提示词正文与 Skill 快照单独按字节限流。
pub const MAX_PROMPT_NAME_CHARS: usize = 120;
pub const MAX_PROMPT_BODY_CHARS: usize = 200_000;
pub const MAX_PROMPT_BODY_BYTES: usize = 512 * 1024;
pub const MAX_CHANGE_NOTE_CHARS: usize = 2_000;
pub const MAX_GENERATION_NOTE_CHARS: usize = 2_000;
pub const MAX_MODEL_FIELD_CHARS: usize = 120;
pub const MAX_EXTERNAL_JOB_CHARS: usize = 240;
pub const MAX_SEED_CHARS: usize = 120;
pub const MAX_JSON_BYTES: usize = 64 * 1024;
pub const MAX_SKILL_SNAPSHOT_BYTES: usize = 1024 * 1024;
pub const MAX_SKILL_MANIFEST_FILES: usize = 500;
pub const MAX_SKILL_MANIFEST_FILE_BYTES: u64 = 16 * 1024 * 1024;
/// 单次捕获的文件指纹总预算：超过后只记大小、不再读取内容，避免超大 Skill 目录拖死 UI。
pub const MAX_SKILL_MANIFEST_TOTAL_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_OVERRIDE_PROMPT_CHARS: usize = 20_000;
/// 参考图在提示词中的固定占位文本（v99）：外部生成工具无法读取本机绝对路径，
/// 直接拼路径既无用又会把用户机器目录泄漏给第三方模型，因此只给可执行的动作说明。
/// 本机界面仍可从结构化上下文的 `refImagePath` 查看真实路径。
pub const REFERENCE_IMAGE_BLOCK_LINE: &str =
    "参考图：已在 Task Dock 关联，请在外部生成工具手动上传";
/// 生成记录上下文摘要最多保留的角色/场景条数：超出时写 `truncated=true`，
/// 明确标注被裁剪，而不是悄悄丢数据。
pub const MAX_CONTEXT_SNAPSHOT_ITEMS: usize = 50;
pub const PROMPT_CATEGORIES: &[&str] = &[
    "character_reference",
    "scene_reference",
    "storyboard",
    "image_generation",
    "video_generation",
    "inpaint",
    "other",
];

/// 漫剧提示词允许的占位符集合（本轮固定，不引入模板语言）。
///
/// 只做文本替换：禁止 eval / 动态代码 / 函数调用 / 任意路径读取。
pub const COMIC_PROMPT_VARIABLES: &[&str] = &[
    "project.name",
    "episode.title",
    "episode.synopsis",
    "episode.script",
    "characters.block",
    "scene.block",
    "shot.description",
    "shot.dialogue",
    "shot.shot_size",
    "shot.camera_move",
];
