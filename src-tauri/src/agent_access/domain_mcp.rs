//! Agent 专业领域 MCP 工具（架构文档 §8.2）。
//!
//! 工具静态注册；Manifest 按 projectId 动态返回。业务分发只按注册中心的操作 ID，
//! 不在本文件写 SQL，也不自行做权限判定。
//!
//! 事务所有权：MCP 写操作的事务、审计重放、Operation 完成都由 `run_tool_call`
//! 拥有。本模块只消费它传入的 `write_conn`，调用领域 `*_in_conn` 核心，
//! **禁止**再调用 `db.with_conn` / `db.with_read` / `db.with_transaction`，
//! 也**禁止**调用领域幂等包装（否则会二次申请幂等键/Operation）。

use serde_json::{json, Value};

use crate::agent_access::domains::{comic, development, game, general, manifest, novel, registry};
use crate::error::{AppError, AppResult};
use crate::mcp::tools::{
    arg_str, outcome, schema, CallOutcome, ToolCtx, ToolDef, ToolError,
};
use crate::mcp::PlanningChanged;

use super::{Principal, Source};

const MANIFEST_TOOL: &str = "taskdock_get_project_domain_manifest";

/// 操作 ID → 静态工具名。新增操作必须同时登记，契约测试会校验一一对应。
pub const OP_TOOLS: &[(&str, &str)] = &[
    ("novel.chapter.list", "taskdock_novel_list_chapters"),
    ("novel.chapter.get", "taskdock_novel_get_chapter"),
    ("novel.chapter.content.read", "taskdock_novel_get_chapter_content"),
    (
        "novel.chapter.content.update",
        "taskdock_novel_update_chapter_content",
    ),
    ("novel.character.list", "taskdock_novel_list_characters"),
    ("novel.worldview.list", "taskdock_novel_list_worldview"),
    ("novel.ref.list", "taskdock_novel_list_entity_refs"),
    ("comic.episode.list", "taskdock_comic_list_episodes"),
    ("comic.episode.get", "taskdock_comic_get_episode"),
    (
        "comic.episode.script.read",
        "taskdock_comic_get_episode_script",
    ),
    (
        "comic.episode.script.update",
        "taskdock_comic_update_episode_script",
    ),
    ("comic.prompt.list", "taskdock_comic_list_prompts"),
    ("comic.prompt.get", "taskdock_comic_get_prompt_version"),
    ("comic.skill.list", "taskdock_comic_list_skill_snapshots"),
    ("comic.skill.get", "taskdock_comic_get_skill_snapshot"),
    (
        "comic.generation.list",
        "taskdock_comic_list_generation_runs",
    ),
    (
        "comic.generation.create",
        "taskdock_comic_create_generation_run",
    ),
    ("comic.shot.list", "taskdock_comic_list_shots"),
    ("comic.media.list", "taskdock_comic_list_media_versions"),
    (
        "comic.media.get",
        "taskdock_comic_get_media_version",
    ),
    ("comic.character.list", "taskdock_comic_list_characters"),
    ("comic.character.get", "taskdock_comic_get_character"),
    ("comic.scene.list", "taskdock_comic_list_scenes"),
    ("comic.scene.get", "taskdock_comic_get_scene"),
    ("comic.media.update", "taskdock_comic_save_media_version"),
    ("comic.media.adopt", "taskdock_comic_adopt_media_version"),
    ("comic.shot.update", "taskdock_comic_update_shot"),
    ("game.facts.get", "taskdock_game_get_facts"),
    ("game.facts.confirm", "taskdock_game_confirm_facts"),
    ("game.asset.list", "taskdock_game_list_assets"),
    ("game.asset.save", "taskdock_game_save_asset"),
    ("game.build.list", "taskdock_game_list_builds"),
    ("game.test.list", "taskdock_game_list_tests"),
    ("game.handoff.get", "taskdock_game_get_handoff"),
    ("game.delivery.create", "taskdock_game_create_delivery"),
    ("general.milestone.list", "taskdock_general_list_milestones"),
    ("general.material.list", "taskdock_general_list_materials"),
    ("general.material.read", "taskdock_general_get_material"),
    ("general.material.save", "taskdock_general_save_material"),
    ("general.stats.read", "taskdock_general_get_stats"),
    ("development.summary.get", "taskdock_development_get_summary"),
    ("development.git.snapshot.get", "taskdock_development_get_git_snapshot"),
    ("development.task_evidence.list", "taskdock_development_list_task_evidence"),
    ("development.build_trace.list", "taskdock_development_list_build_trace"),
    ("development.item.list", "taskdock_development_list_items"),
    ("development.item.get", "taskdock_development_get_item"),
    ("development.item.save", "taskdock_development_save_item"),
    ("game.build.create", "taskdock_game_create_build"),
    ("game.test.create", "taskdock_game_create_test"),
    ("general.milestone.save", "taskdock_general_save_milestone"),
    ("development.task_link.create", "taskdock_development_create_task_link"),
];

fn tool_name(op_id: &str) -> Option<&'static str> {
    OP_TOOLS
        .iter()
        .find(|(id, _)| *id == op_id)
        .map(|(_, name)| *name)
}

fn op_id_of(tool: &str) -> Option<&'static str> {
    OP_TOOLS
        .iter()
        .find(|(_, name)| *name == tool)
        .map(|(id, _)| *id)
}

pub(crate) fn write_operation(tool: &str) -> Option<&'static registry::DomainOperationDef> {
    registry::find_operation(op_id_of(tool)?)
        .filter(|op| op.access == registry::OperationAccess::Write)
}

// ── 精确参数 Schema（每个操作只声明自己接受的字段） ─────────────────

fn str_prop(desc: &str, max_len: u32) -> Value {
    json!({ "type": "string", "maxLength": max_len, "description": desc })
}

fn int_prop(desc: &str, minimum: i64, maximum: Option<i64>) -> Value {
    match maximum {
        Some(max) => json!({ "type": "integer", "minimum": minimum, "maximum": max, "description": desc }),
        None => json!({ "type": "integer", "minimum": minimum, "description": desc }),
    }
}

fn enum_prop(desc: &str, values: &[&str]) -> Value {
    json!({ "type": "string", "enum": values, "description": desc })
}

fn string_list_prop(desc: &str, max_items: usize, max_len: usize) -> Value {
    json!({
        "type": "array",
        "maxItems": max_items,
        "items": { "type": "string", "maxLength": max_len },
        "description": desc,
    })
}

fn request_id_prop() -> Value {
    json!({
        "type": "string",
        "maxLength": 128,
        "minLength": 1,
        "description": "必填：本次写请求的唯一幂等标识（camelCase requestId，与 run_tool_call 读取一致）"
    })
}

fn project_prop() -> Value {
    json!({ "type": "string", "maxLength": 128, "description": "项目根 ID（workspace_projects.id），可使用计划 ID 解析" })
}

fn limit_prop() -> Value {
    int_prop("分页大小，默认 50，最大 200", 1, Some(200))
}

fn offset_prop() -> Value {
    int_prop("分页起点，默认 0", 0, None)
}

fn list_props(extra: Value) -> Value {
    let mut props = json!({
        "project_id": project_prop(),
        "limit": limit_prop(),
        "offset": offset_prop(),
    });
    if let (Value::Object(map), Value::Object(base)) = (extra, props.clone()) {
        let mut merged = base;
        for (k, v) in map {
            merged.insert(k, v);
        }
        props = Value::Object(merged);
    }
    props
}

fn write_schema(props: Value, required: &[&str]) -> Value {
    schema(
        json!({ "project_id": project_prop(), "requestId": request_id_prop(), "input": schema(props, required) }),
        &["project_id", "requestId", "input"],
    )
}

fn schema_for(op_id: &str) -> Option<Value> {
    let (props, required): (Value, &[&str]) = match op_id {
        "novel.chapter.list" => (list_props(json!({})), &["project_id"]),
        "novel.chapter.get" => (
            json!({
                "project_id": project_prop(),
                "chapter_id": str_prop("章节 ID", 128),
            }),
            &["project_id", "chapter_id"],
        ),
        "novel.chapter.content.read" => (
            json!({
                "project_id": project_prop(),
                "chapter_id": str_prop("章节 ID", 128),
            }),
            &["project_id", "chapter_id"],
        ),
        "novel.chapter.content.update" => (
            json!({
                "project_id": project_prop(),
                "chapter_id": str_prop("章节 ID", 128),
                "content": str_prop("章节正文；≤ 256KiB", 262144),
                "expected_revision": int_prop("必填：读取结果中的 revision；不匹配返回冲突", 0, None),
                "requestId": request_id_prop(),
            }),
            &[
                "project_id",
                "chapter_id",
                "content",
                "expected_revision",
                "requestId",
            ],
        ),
        "novel.character.list" => (
            list_props(json!({"query": str_prop("按名称/别名模糊搜索", 200)})),
            &["project_id"],
        ),
        "novel.worldview.list" => (
            list_props(json!({
                "kind": enum_prop("设定类型", crate::commands::novel_workspace::WORLDVIEW_KINDS),
                "query": str_prop("按名称/描述模糊搜索", 200),
            })),
            &["project_id"],
        ),
        "novel.ref.list" => (
            list_props(json!({
                "entity_type": enum_prop("引用实体类型", crate::commands::novel_workspace::ENTITY_TYPES),
                "entity_id": str_prop("实体 ID", 128),
            })),
            &["project_id"],
        ),
        "comic.episode.list" => (list_props(json!({})), &["project_id"]),
        "comic.episode.get" => (
            json!({
                "project_id": project_prop(),
                "episode_id": str_prop("剧集 ID", 128),
            }),
            &["project_id", "episode_id"],
        ),
        "comic.episode.script.read" => (
            json!({
                "project_id": project_prop(),
                "episode_id": str_prop("剧集 ID", 128),
                "offset": int_prop("UTF-8 字节偏移，默认 0；必须落在字符边界", 0, None),
                "limit": int_prop(
                    "单次读取字节数；默认 32768，最小 16，最大 131072",
                    comic::MIN_SCRIPT_CHUNK_BYTES,
                    Some(comic::MAX_SCRIPT_CHUNK_BYTES),
                ),
            }),
            &["project_id", "episode_id"],
        ),
        "comic.episode.script.update" => (
            json!({
                "project_id": project_prop(),
                "episode_id": str_prop("剧集 ID", 128),
                "content": str_prop(
                    "完整剧本正文（UTF-8）；空字符串表示清空；最大 240 KiB",
                    comic::MAX_AGENT_SCRIPT_BYTES as u32,
                ),
                "expected_revision": int_prop("必填：读取结果中的 revision；不匹配返回冲突", 0, None),
                "requestId": request_id_prop(),
            }),
            &[
                "project_id",
                "episode_id",
                "content",
                "expected_revision",
                "requestId",
            ],
        ),
        "comic.prompt.list" => (list_props(json!({})), &["project_id"]),
        "comic.prompt.get" => (
            json!({
                "project_id": project_prop(),
                "prompt_version_id": str_prop("提示词版本 ID（不可变版本）", 128),
            }),
            &["project_id", "prompt_version_id"],
        ),
        "comic.skill.list" => (
            list_props(json!({"skill_id": str_prop("只返回指定来源 Skill 的快照", 128)})),
            &["project_id"],
        ),
        "comic.skill.get" => (
            json!({
                "project_id": project_prop(),
                "snapshot_id": str_prop("Skill 快照 ID（不可变快照）", 128),
            }),
            &["project_id", "snapshot_id"],
        ),
        "comic.generation.list" => (
            list_props(json!({
                "episode_id": str_prop("只返回指定剧集的生成记录", 128),
                "shot_id": str_prop("只返回指定镜头的生成记录", 128),
            })),
            &["project_id"],
        ),
        "comic.generation.create" => (
            json!({
                "project_id": project_prop(),
                "episode_id": str_prop("剧集 ID", 128),
                "shot_id": str_prop("可选：镜头 ID，必须属于该剧集", 128),
                "prompt_version_id": str_prop("必填：本次生成使用的提示词版本 ID", 128),
                "rendered_prompt_snapshot": str_prop(
                    "必填：外部工具实际收到的提示词正文；最大 240 KiB",
                    comic::MAX_AGENT_GENERATION_PROMPT_BYTES as u32,
                ),
                "skill_snapshot_id": str_prop("可选：本次生成使用的 Skill 快照 ID", 128),
                "model_provider": str_prop("模型提供商，≤ 120 字符", 120),
                "model_name": str_prop("模型名称，≤ 120 字符", 120),
                "model_version": str_prop("模型版本，≤ 120 字符", 120),
                "parameters_json": str_prop("可选：生成参数 JSON 字符串，≤ 64 KiB", 65536),
                "seed": str_prop("随机种子，≤ 120 字符", 120),
                "input_media_ids": json!({
                    "type": "array",
                    "maxItems": 50,
                    "items": { "type": "string", "maxLength": 128 },
                    "description": "可选：本次生成使用的输入素材 ID，必须属于当前项目"
                }),
                "external_job_id": str_prop("外部任务 ID，≤ 240 字符", 240),
                "note": str_prop("备注，≤ 2000 字符", 2000),
                "requestId": request_id_prop(),
            }),
            &[
                "project_id",
                "episode_id",
                "prompt_version_id",
                "rendered_prompt_snapshot",
                "model_provider",
                "model_name",
                "model_version",
                "requestId",
            ],
        ),
        "comic.shot.list" => (
            list_props(json!({"episode_id": str_prop("只返回指定剧集的分镜", 128)})),
            &["project_id"],
        ),
        "comic.media.list" => (
            list_props(json!({"shot_id": str_prop("只返回指定镜头的素材版本", 128)})),
            &["project_id"],
        ),
        "comic.media.get" => (
            json!({
                "project_id": project_prop(),
                "media_id": str_prop("素材版本 ID", 128),
            }),
            &["project_id", "media_id"],
        ),
        "comic.character.list" => (list_props(json!({})), &["project_id"]),
        "comic.character.get" => (
            json!({
                "project_id": project_prop(),
                "character_id": str_prop("角色 ID", 128),
            }),
            &["project_id", "character_id"],
        ),
        "comic.scene.list" => (list_props(json!({})), &["project_id"]),
        "comic.scene.get" => (
            json!({
                "project_id": project_prop(),
                "scene_id": str_prop("场景 ID", 128),
            }),
            &["project_id", "scene_id"],
        ),
        "comic.media.update" => (
            json!({
                "project_id": project_prop(),
                "media_id": str_prop("素材版本 ID", 128),
                "version_label": str_prop("版本标注，≤ 240 字符", 240),
                "status": enum_prop("候选/拒收；adopted 必须走 adopt", &["candidate", "rejected"]),
                "review_note": str_prop("修改意见，≤ 4000 字符", 4000),
                "expected_revision": int_prop("必填：读取结果中的 revision；不匹配返回冲突", 0, None),
                "requestId": request_id_prop(),
            }),
            &[
                "project_id",
                "media_id",
                "version_label",
                "expected_revision",
                "requestId",
            ],
        ),
        "comic.media.adopt" => (
            json!({
                "project_id": project_prop(),
                "media_id": str_prop("素材版本 ID", 128),
                "expected_revision": int_prop("必填：读取结果中的 revision；不匹配返回冲突", 0, None),
                "requestId": request_id_prop(),
            }),
            &[
                "project_id",
                "media_id",
                "expected_revision",
                "requestId",
            ],
        ),
        "comic.shot.update" => (
            json!({
                "project_id": project_prop(),
                "shot_id": str_prop("分镜 ID", 128),
                "description": str_prop("镜头描述，≤ 4000 字符；省略保持原值", 4000),
                "character_ids": json!({
                    "type": "array",
                    "maxItems": 50,
                    "items": { "type": "string", "maxLength": 128 },
                    "description": "出场角色 ID；只能使用本集出场名单；空数组表示清空，省略保持原值"
                }),
                "scene_id": str_prop("场景 ID；空字符串解除关联，省略保持原值", 128),
                "dialogue": str_prop("台词，≤ 4000 字符；省略保持原值", 4000),
                "shot_size": str_prop("景别，≤ 240 字符；省略保持原值", 240),
                "camera_move": str_prop("运镜说明，≤ 4000 字符；省略保持原值", 4000),
                "duration_sec": json!({
                    "type": "number",
                    "minimum": 0,
                    "description": "预计时长（秒），非负；省略保持原值"
                }),
                "status": enum_prop(
                    "镜头状态；省略保持原值",
                    crate::commands::comic_workspace::SHOT_STATUSES,
                ),
                "note": str_prop("备注，≤ 4000 字符；省略保持原值", 4000),
                "expected_revision": int_prop("必填：读取结果中的 revision；不匹配返回冲突", 0, None),
                "requestId": request_id_prop(),
            }),
            &[
                "project_id",
                "shot_id",
                "expected_revision",
                "requestId",
            ],
        ),
        "game.facts.get" => (json!({"project_id": project_prop()}), &["project_id"]),
        "game.facts.confirm" => return Some(write_schema(
            json!({
                "id": str_prop("已有事实的 ID；首次确认时省略", 128),
                "engine": enum_prop("确认的引擎", game::CONFIRMABLE_ENGINES),
                "engine_version": str_prop("引擎版本，省略或为空表示未知", 500),
                "expected_revision": int_prop("更新必填，首次确认时省略", 0, None),
            }),
            &["engine"],
        )),
        "game.asset.list" => (list_props(json!({})), &["project_id"]),
        "game.build.list" => (list_props(json!({})), &["project_id"]),
        "game.test.list" => (list_props(json!({})), &["project_id"]),
        "game.handoff.get" => (
            json!({
                "project_id": project_prop(),
                "handoff_id": str_prop("对象交接包 ID", 128),
            }),
            &["project_id", "handoff_id"],
        ),
        "general.milestone.list" => (list_props(json!({})), &["project_id"]),
        "general.material.list" => (list_props(json!({})), &["project_id"]),
        "general.material.read" => (
            json!({"project_id": project_prop(), "material_id": str_prop("资料 ID", 128)}),
            &["project_id", "material_id"],
        ),
        "general.stats.read" => (json!({"project_id": project_prop()}), &["project_id"]),
        "development.summary.get" => (json!({"project_id": project_prop()}), &["project_id"]),
        "development.git.snapshot.get" => (json!({"project_id": project_prop()}), &["project_id"]),
        "development.task_evidence.list" | "development.build_trace.list" =>
            (list_props(json!({"task_id": str_prop("已关联到该项目的任务 ID", 128)})), &["project_id", "task_id"]),
        "development.item.list" => (
            list_props(json!({
                "parent_id": str_prop("父事项 ID；省略表示不按父级筛选", 64),
                "stage": str_prop("阶段；省略表示不按阶段筛选", 64),
                "status": enum_prop("事项状态", crate::commands::project_workspace::ITEM_STATUSES),
            })),
            &["project_id"],
        ),
        "development.item.get" => (
            json!({
                "project_id": project_prop(),
                "item_id": str_prop("开发事项 ID", 64),
            }),
            &["project_id", "item_id"],
        ),
        "development.item.save" => return Some(write_schema(
            json!({
                "id": str_prop("更新时提供事项 ID，创建时省略", 64),
                "title": str_prop("事项标题；创建必填", 240),
                "stage": {
                    "type": ["string", "null"],
                    "maxLength": 64,
                    "description": "阶段；null 表示清空，省略表示保持原值"
                },
                "status": enum_prop("事项状态", crate::commands::project_workspace::ITEM_STATUSES),
                "sort_order": int_prop("排序值", -1_000_000, Some(1_000_000)),
                "metadata_json": {
                    "type": ["string", "null"],
                    "maxLength": 65536,
                    "description": "JSON 元数据对象字符串；null 或空串重置为 {}"
                },
                "parent_id": {
                    "type": ["string", "null"],
                    "maxLength": 64,
                    "description": "父事项 ID；必须属于同一项目；null 表示解除父级"
                },
                "expected_revision": int_prop("更新必填，创建时省略", 0, None),
            }),
            &[],
        )),
        "game.asset.save" => return Some(write_schema(
            json!({
                "id": str_prop("更新时提供资源 ID，创建时省略", 128),
                "kind": enum_prop("资源类型", &["image", "model", "audio", "animation", "scene", "config", "other"]),
                "name": str_prop("资源名称", 240),
                "relative_path": str_prop("项目内相对引用", 4096),
                "item_id": str_prop("当前项目的事项 ID", 128),
                "note": str_prop("备注", 2000),
                "expected_revision": int_prop("更新必填，创建时省略", 0, None),
            }),
            &["kind", "name", "relative_path"],
        )),
        "general.material.save" => return Some(write_schema(
            json!({
                "id": str_prop("更新时提供资料 ID，创建时省略", 128),
                "kind": str_prop("创建时可标记为 link；更新不可变更类型", 16),
                "title": str_prop("资料标题，创建必填", 240),
                "url": str_prop("无内嵌凭据的 HTTP(S) 链接，创建必填", 2048),
                "note": str_prop("备注", 4000),
                "expected_revision": int_prop("更新必填，创建时省略", 0, None),
            }),
            &[],
        )),
        "game.build.create" => return Some(write_schema(
            json!({
                "target": str_prop("构建目标", 500),
                "status": enum_prop("登记的构建状态", &["planned", "success", "failed", "canceled", "unknown"]),
                "engine": str_prop("引擎", 500),
                "config": str_prop("构建配置", 500),
                "built_at": str_prop("构建时间（ISO 8601）", 128),
                "log_summary": str_prop("日志摘要", 2000),
                "item_id": str_prop("当前项目的事项 ID", 128),
                "note": str_prop("备注", 2000),
            }),
            &["target", "status"],
        )),
        "game.test.create" => return Some(write_schema(
            json!({
                "title": str_prop("测试标题", 240),
                "result": enum_prop("登记的测试结果", &["passed", "failed", "blocked", "skipped", "unknown"]),
                "build_id": str_prop("当前项目的构建 ID", 128),
                "scope": str_prop("测试范围", 500),
                "tested_at": str_prop("测试时间（ISO 8601）", 128),
                "summary": str_prop("结果摘要", 2000),
                "defect_count": int_prop("缺陷数量", 0, None),
                "item_id": str_prop("当前项目的事项 ID", 128),
                "note": str_prop("备注", 2000),
            }),
            &["title", "result"],
        )),
        "game.delivery.create" => return Some(write_schema(
            json!({
                "handoff_id": str_prop("对象交接包 ID", 128),
                "expected_handoff_revision": int_prop("读取交接时的 revision", 1, None),
                "result": enum_prop("自述结果；始终按 reported 记录", &["completed", "partial", "blocked", "failed"]),
                "summary": str_prop("回执摘要", 2000),
                "completed_items": string_list_prop("完成项", 30, 500),
                "changed_files": string_list_prop("变更文件引用", 30, 500),
                "commit_refs": string_list_prop("提交引用", 30, 500),
                "test_commands": string_list_prop("测试命令", 30, 500),
                "test_results": string_list_prop("逐条测试结果", 30, 500),
                "evidence": string_list_prop("证据引用", 30, 500),
                "unverified_scope": str_prop("未验证范围；completed 必填，没有写“无”", 4000),
                "deviations": str_prop("与设计/目标的偏差", 4000),
                "risks": str_prop("剩余风险", 4000),
                "rollback_plan": str_prop("回滚说明", 4000),
            }),
            &[
                "handoff_id",
                "expected_handoff_revision",
                "result",
                "summary",
                "unverified_scope",
            ],
        )),
        "general.milestone.save" => return Some(write_schema(
            json!({
                "id": str_prop("更新时提供里程碑 ID，创建时省略", 128),
                "title": str_prop("里程碑名称", 240),
                "target_date": str_prop("目标日 YYYY-MM-DD，空串清除", 10),
                "status": enum_prop("里程碑状态", &["open", "done", "skipped"]),
                "note": str_prop("备注", 4000),
                "sort_order": json!({ "type": "integer" }),
                "expected_revision": int_prop("更新时必填，创建时省略", 0, None),
            }),
            &["title"],
        )),
        "development.task_link.create" => return Some(write_schema(
            json!({
                "task_id": str_prop("已关联到该项目的任务 ID", 128),
                "handoff_pack_id": str_prop("该任务的开发交接包 ID", 128),
                "acceptance_record_id": str_prop("该任务的人工验收记录 ID", 128),
                "note": str_prop("关联备注", 500),
            }),
            &["task_id"],
        )),
        _ => return None,
    };
    Some(schema(props, required))
}

pub fn definitions_for_registry() -> Vec<ToolDef> {
    let mut defs = vec![ToolDef {
        name: MANIFEST_TOOL,
        description: "按真实项目类型返回 Agent 领域能力 Manifest（能力发现，不是授权凭证；仍需项目读取授权）。",
        input_schema: schema(json!({ "project_id": project_prop() }), &["project_id"]),
        write: false,
    }];
    for op in registry::all_operations() {
        let Some(name) = tool_name(op.id) else { continue };
        defs.push(ToolDef {
            name,
            description: op.id,
            input_schema: schema_for(op.id).unwrap_or_else(|| {
                panic!("领域操作 {} 缺少精确 MCP 参数 Schema", op.id)
            }),
            write: op.access == registry::OperationAccess::Write,
        });
    }
    defs
}

pub fn is_owned(name: &str) -> bool {
    name == MANIFEST_TOOL || op_id_of(name).is_some()
}

fn need(args: &Value, key: &str) -> AppResult<String> {
    arg_str(args, key)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| AppError::Validation(format!("缺少参数 {key}")))
}

/// 正文/备注等原样字段：只要求存在，不 trim（正文首尾空白属于内容）。
fn raw_text(args: &Value, key: &str) -> AppResult<String> {
    arg_str(args, key)
        .map(str::to_string)
        .ok_or_else(|| AppError::Validation(format!("缺少参数 {key}")))
}

fn need_i64(args: &Value, key: &str) -> AppResult<i64> {
    args.get(key)
        .and_then(Value::as_i64)
        .ok_or_else(|| AppError::Validation(format!("参数 {key} 必须是整数")))
}

fn opt_i64(args: &Value, key: &str) -> Option<i64> {
    args.get(key).and_then(Value::as_i64)
}

fn need_request_id(args: &Value) -> AppResult<String> {
    let id = need(args, "requestId")?;
    if id.chars().count() > 128 {
        return Err(AppError::Validation("requestId 超过 128 字符".into()));
    }
    Ok(id)
}

fn principal_of(ctx: &ToolCtx) -> Principal {
    Principal::agent(ctx.agent.row_id.clone(), ctx.agent.agent_id.clone(), Source::Mcp)
}

fn page_list<T: serde::Serialize>(
    items: Vec<T>,
    page: crate::agent_access::Page,
) -> AppResult<Value> {
    Ok(json!({ "items": items, "page": page }))
}

pub(crate) fn call(
    ctx: &ToolCtx,
    name: &str,
    args: &Value,
    write_conn: Option<&rusqlite::Connection>,
) -> Option<Result<CallOutcome, ToolError>> {
    if !is_owned(name) {
        return None;
    }
    let db = ctx.db.as_ref();
    let principal = principal_of(ctx);
    let result = (|| -> AppResult<(Value, &'static str, String, Option<PlanningChanged>)> {
        if name == MANIFEST_TOOL {
            let raw = need(args, "project_id")?;
            let value =
                serde_json::to_value(manifest::build_for_principal(db, &principal, &raw)?)?;
            return Ok((value, "project", raw, None));
        }
        let op = op_id_of(name).ok_or_else(|| AppError::Validation("未知领域操作".into()))?;
        let def = registry::find_operation(op)
            .ok_or_else(|| AppError::Validation("操作未注册".into()))?;
        let raw_project = need(args, "project_id")?;
        let is_write = def.access == registry::OperationAccess::Write;
        let conn = if is_write {
            Some(write_conn.ok_or_else(|| {
                AppError::Unavailable("MCP 写操作缺少 run_tool_call 事务连接".into())
            })?)
        } else {
            None
        };
        let mut changed = None;
        let limit = opt_i64(args, "limit");
        let offset = opt_i64(args, "offset");

        let (value, id) = match op {
            "novel.chapter.list" => {
                let (items, page) =
                    novel::list_chapters(db, &principal, &raw_project, opt_i64(args, "limit"), opt_i64(args, "offset"))?;
                (page_list(items, page)?, raw_project.clone())
            }
            "novel.chapter.get" => {
                let id = need(args, "chapter_id")?;
                (
                    serde_json::to_value(novel::get_chapter(
                        db,
                        &principal,
                        &raw_project,
                        &id,
                    )?)?,
                    id,
                )
            }
            "novel.chapter.content.read" => {
                let id = need(args, "chapter_id")?;
                (
                    serde_json::to_value(novel::read_chapter_content(
                        db,
                        &principal,
                        &raw_project,
                        &id,
                    )?)?,
                    id,
                )
            }
            "novel.chapter.content.update" => {
                let conn = conn.ok_or_else(|| {
                    AppError::Unavailable("领域写操作缺少事务连接".into())
                })?;
                let id = need(args, "chapter_id")?;
                let content = raw_text(args, "content")?;
                let revision = need_i64(args, "expected_revision")?;
                let _request_id = need_request_id(args)?;
                let (summary, new_revision) = novel::update_chapter_content_in_conn(
                    conn,
                    &principal,
                    &raw_project,
                    &id,
                    content,
                    revision,
                    &crate::agent_access::store::NoGuard,
                )?;
                changed = Some(PlanningChanged {
                    kind: "novel.chapter",
                    project_id: Some(summary.chapter.project_id.clone()),
                    plan_id: None,
                    feature_id: None,
                    revision: Some(new_revision),
                });
                (json!({ "summary": summary, "revision": new_revision }), id)
            }
            "novel.character.list" => {
                let (items, page) = novel::list_characters(
                    db,
                    &principal,
                    &raw_project,
                    arg_str(args, "query"),
                    opt_i64(args, "limit"),
                    opt_i64(args, "offset"),
                )?;
                (page_list(items, page)?, raw_project.clone())
            }
            "novel.worldview.list" => {
                let (items, page) = novel::list_worldview(
                    db,
                    &principal,
                    &raw_project,
                    arg_str(args, "kind"),
                    arg_str(args, "query"),
                    opt_i64(args, "limit"),
                    opt_i64(args, "offset"),
                )?;
                (page_list(items, page)?, raw_project.clone())
            }
            "novel.ref.list" => {
                let (items, page) = novel::list_refs(
                    db,
                    &principal,
                    &raw_project,
                    arg_str(args, "entity_type"),
                    arg_str(args, "entity_id"),
                    opt_i64(args, "limit"),
                    opt_i64(args, "offset"),
                )?;
                (page_list(items, page)?, raw_project.clone())
            }
            "comic.episode.list" => {
                let (items, page) = comic::list_episodes(
                    db,
                    &principal,
                    &raw_project,
                    opt_i64(args, "limit"),
                    opt_i64(args, "offset"),
                )?;
                (page_list(items, page)?, raw_project.clone())
            }
            "comic.episode.get" => {
                let id = need(args, "episode_id")?;
                (
                    serde_json::to_value(comic::get_episode(
                        db,
                        &principal,
                        &raw_project,
                        &id,
                    )?)?,
                    id,
                )
            }
            "comic.episode.script.read" => {
                let id = need(args, "episode_id")?;
                (
                    serde_json::to_value(comic::read_episode_script(
                        db,
                        &principal,
                        &raw_project,
                        &id,
                        opt_i64(args, "offset"),
                        opt_i64(args, "limit"),
                    )?)?,
                    id,
                )
            }
            "comic.episode.script.update" => {
                let conn = conn.ok_or_else(|| {
                    AppError::Unavailable("领域写操作缺少事务连接".into())
                })?;
                let episode_id = need(args, "episode_id")?;
                let content = raw_text(args, "content")?;
                let revision = need_i64(args, "expected_revision")?;
                let _request_id = need_request_id(args)?;
                let (episode, new_revision) = comic::update_episode_script_in_conn(
                    conn,
                    &principal,
                    &raw_project,
                    &episode_id,
                    &content,
                    revision,
                    &crate::agent_access::store::NoGuard,
                )?;
                changed = Some(PlanningChanged {
                    kind: "comic.episode",
                    project_id: Some(episode.project_id.clone()),
                    plan_id: None,
                    feature_id: None,
                    revision: Some(new_revision),
                });
                (json!({ "episode": episode, "revision": new_revision }), episode_id)
            }
            "comic.prompt.list" => {
                let (items, page) = comic::list_prompts(
                    db,
                    &principal,
                    &raw_project,
                    opt_i64(args, "limit"),
                    opt_i64(args, "offset"),
                )?;
                (page_list(items, page)?, raw_project.clone())
            }
            "comic.prompt.get" => {
                let id = need(args, "prompt_version_id")?;
                (
                    serde_json::to_value(comic::get_prompt(
                        db,
                        &principal,
                        &raw_project,
                        &id,
                    )?)?,
                    id,
                )
            }
            "comic.skill.list" => {
                let (items, page) = comic::list_skill_snapshots(
                    db,
                    &principal,
                    &raw_project,
                    arg_str(args, "skill_id"),
                    opt_i64(args, "limit"),
                    opt_i64(args, "offset"),
                )?;
                (page_list(items, page)?, raw_project.clone())
            }
            "comic.skill.get" => {
                let id = need(args, "snapshot_id")?;
                (
                    serde_json::to_value(comic::get_skill_snapshot(
                        db,
                        &principal,
                        &raw_project,
                        &id,
                    )?)?,
                    id,
                )
            }
            "comic.generation.list" => {
                let (items, page) = comic::list_generations(
                    db,
                    &principal,
                    &raw_project,
                    arg_str(args, "episode_id"),
                    arg_str(args, "shot_id"),
                    opt_i64(args, "limit"),
                    opt_i64(args, "offset"),
                )?;
                (page_list(items, page)?, raw_project.clone())
            }
            "comic.generation.create" => {
                let conn = conn.ok_or_else(|| {
                    AppError::Unavailable("领域写操作缺少事务连接".into())
                })?;
                let _request_id = need_request_id(args)?;
                let input_media_ids = match args.get("input_media_ids") {
                    None | Some(Value::Null) => None,
                    Some(Value::Array(_)) => Some(
                        serde_json::from_value::<Vec<String>>(args["input_media_ids"].clone())
                            .map_err(|_| {
                                AppError::Validation("input_media_ids 必须是字符串数组".into())
                            })?,
                    ),
                    Some(_) => {
                        return Err(AppError::Validation(
                            "input_media_ids 必须是字符串数组".into(),
                        ))
                    }
                };
                let input = crate::commands::comic_workspace::ComicGenerationRecordInput {
                    project_id: raw_project.clone(),
                    episode_id: need(args, "episode_id")?,
                    shot_id: arg_str(args, "shot_id").map(str::to_string),
                    prompt_version_id: need(args, "prompt_version_id")?,
                    rendered_prompt_snapshot: need(args, "rendered_prompt_snapshot")?,
                    skill_snapshot_id: arg_str(args, "skill_snapshot_id").map(str::to_string),
                    model_provider: need(args, "model_provider")?,
                    model_name: need(args, "model_name")?,
                    model_version: need(args, "model_version")?,
                    parameters_json: arg_str(args, "parameters_json").map(str::to_string),
                    seed: arg_str(args, "seed").unwrap_or("").to_string(),
                    input_media_ids,
                    external_job_id: arg_str(args, "external_job_id")
                        .unwrap_or("")
                        .to_string(),
                    note: arg_str(args, "note").unwrap_or("").to_string(),
                };
                let run = comic::create_generation_in_conn(
                    conn,
                    &principal,
                    &raw_project,
                    input,
                    &crate::agent_access::store::NoGuard,
                )?;
                let id = run.id.clone();
                (serde_json::to_value(run)?, id)
            }
            "comic.shot.list" => {
                let (items, page) = comic::list_shots(
                    db,
                    &principal,
                    &raw_project,
                    arg_str(args, "episode_id"),
                    opt_i64(args, "limit"),
                    opt_i64(args, "offset"),
                )?;
                (page_list(items, page)?, raw_project.clone())
            }
            "comic.media.list" => {
                let (items, page) = comic::list_media(
                    db,
                    &principal,
                    &raw_project,
                    arg_str(args, "shot_id"),
                    opt_i64(args, "limit"),
                    opt_i64(args, "offset"),
                )?;
                (page_list(items, page)?, raw_project.clone())
            }
            "comic.media.get" => {
                let id = need(args, "media_id")?;
                (
                    serde_json::to_value(comic::get_media(
                        db,
                        &principal,
                        &raw_project,
                        &id,
                    )?)?,
                    id,
                )
            }
            "comic.character.list" => {
                let (items, page) = comic::list_characters(
                    db,
                    &principal,
                    &raw_project,
                    opt_i64(args, "limit"),
                    opt_i64(args, "offset"),
                )?;
                (page_list(items, page)?, raw_project.clone())
            }
            "comic.character.get" => {
                let id = need(args, "character_id")?;
                (
                    serde_json::to_value(comic::get_character(
                        db,
                        &principal,
                        &raw_project,
                        &id,
                    )?)?,
                    id,
                )
            }
            "comic.scene.list" => {
                let (items, page) = comic::list_scenes(
                    db,
                    &principal,
                    &raw_project,
                    opt_i64(args, "limit"),
                    opt_i64(args, "offset"),
                )?;
                (page_list(items, page)?, raw_project.clone())
            }
            "comic.scene.get" => {
                let id = need(args, "scene_id")?;
                (
                    serde_json::to_value(comic::get_scene(
                        db,
                        &principal,
                        &raw_project,
                        &id,
                    )?)?,
                    id,
                )
            }
            "comic.media.update" => {
                let conn = conn.ok_or_else(|| {
                    AppError::Unavailable("领域写操作缺少事务连接".into())
                })?;
                let id = need(args, "media_id")?;
                let label = need(args, "version_label")?;
                let status = arg_str(args, "status").map(str::to_string);
                let note = arg_str(args, "review_note").unwrap_or("").to_string();
                let revision = need_i64(args, "expected_revision")?;
                let _request_id = need_request_id(args)?;
                let (media, new_revision) = comic::update_media_in_conn(
                    conn,
                    &principal,
                    &raw_project,
                    &id,
                    label,
                    status,
                    note,
                    revision,
                    &crate::agent_access::store::NoGuard,
                )?;
                changed = Some(PlanningChanged {
                    kind: "comic.media_version",
                    project_id: Some(media.project_id.clone()),
                    plan_id: None,
                    feature_id: None,
                    revision: Some(new_revision),
                });
                (json!({ "media": media, "revision": new_revision }), id)
            }
            "comic.media.adopt" => {
                let conn = conn.ok_or_else(|| {
                    AppError::Unavailable("领域写操作缺少事务连接".into())
                })?;
                let id = need(args, "media_id")?;
                let revision = need_i64(args, "expected_revision")?;
                let _request_id = need_request_id(args)?;
                let (media, new_revision) = comic::adopt_media_in_conn(
                    conn,
                    &principal,
                    &raw_project,
                    &id,
                    revision,
                    &crate::agent_access::store::NoGuard,
                )?;
                changed = Some(PlanningChanged {
                    kind: "comic.media_version",
                    project_id: Some(media.project_id.clone()),
                    plan_id: None,
                    feature_id: None,
                    revision: Some(new_revision),
                });
                (json!({ "media": media, "revision": new_revision }), id)
            }
            "comic.shot.update" => {
                let conn = conn.ok_or_else(|| {
                    AppError::Unavailable("领域写操作缺少事务连接".into())
                })?;
                let shot_id = need(args, "shot_id")?;
                let revision = need_i64(args, "expected_revision")?;
                let _request_id = need_request_id(args)?;
                let character_ids = match args.get("character_ids") {
                    None | Some(Value::Null) => None,
                    Some(Value::Array(_)) => Some(
                        serde_json::from_value::<Vec<String>>(args["character_ids"].clone())
                            .map_err(|_| {
                                AppError::Validation("character_ids 必须是字符串数组".into())
                            })?,
                    ),
                    Some(_) => {
                        return Err(AppError::Validation(
                            "character_ids 必须是字符串数组".into(),
                        ))
                    }
                };
                let duration_sec = match args.get("duration_sec") {
                    None | Some(Value::Null) => None,
                    Some(value) => Some(value.as_f64().ok_or_else(|| {
                        AppError::Validation("duration_sec 必须是数字".into())
                    })?),
                };
                let patch = crate::commands::comic_workspace::ComicShotPatch {
                    description: arg_str(args, "description").map(str::to_string),
                    character_ids,
                    scene_id: arg_str(args, "scene_id").map(str::to_string),
                    dialogue: arg_str(args, "dialogue").map(str::to_string),
                    shot_size: arg_str(args, "shot_size").map(str::to_string),
                    camera_move: arg_str(args, "camera_move").map(str::to_string),
                    duration_sec,
                    status: arg_str(args, "status").map(str::to_string),
                    note: arg_str(args, "note").map(str::to_string),
                };
                let (shot, new_revision) = comic::update_shot_in_conn(
                    conn,
                    &principal,
                    &raw_project,
                    &shot_id,
                    patch,
                    revision,
                    &crate::agent_access::store::NoGuard,
                )?;
                changed = Some(PlanningChanged {
                    kind: "comic.shot",
                    project_id: Some(shot.project_id.clone()),
                    plan_id: None,
                    feature_id: None,
                    revision: Some(new_revision),
                });
                (json!({ "shot": shot, "revision": new_revision }), shot_id)
            }
            "game.facts.get" => {
                (serde_json::to_value(game::get_facts(db, &principal, &raw_project)?)?, raw_project.clone())
            },
            "game.asset.list" => {
                let (items, page) = game::list_assets(db, &principal, &raw_project, limit, offset)?;
                (page_list(items, page)?, raw_project.clone())
            },
            "game.build.list" => {
                let (items, page) = game::list_builds(db, &principal, &raw_project, limit, offset)?;
                (page_list(items, page)?, raw_project.clone())
            },
            "game.test.list" => {
                let (items, page) = game::list_tests(db, &principal, &raw_project, limit, offset)?;
                (page_list(items, page)?, raw_project.clone())
            },
            "game.handoff.get" => {
                let id = need(args, "handoff_id")?;
                (game::get_handoff(db, &principal, &raw_project, &id)?, id)
            },
            "general.milestone.list" => {
                let (items, page) = general::list_milestones(db, &principal, &raw_project, limit, offset)?;
                (page_list(items, page)?, raw_project.clone())
            },
            "general.material.list" => {
                let (items, page) = general::list_materials(db, &principal, &raw_project, limit, offset)?;
                (page_list(items, page)?, raw_project.clone())
            },
            "general.stats.read" => {
                (serde_json::to_value(general::read_stats(db, &principal, &raw_project)?)?, raw_project.clone())
            },
            "general.material.read" => {
                let id = need(args, "material_id")?;
                let item = general::read_material(db, &principal, &raw_project, &id)?;
                (serde_json::to_value(item)?, id)
            }
            "development.summary.get" => {
                (serde_json::to_value(development::get_summary(db, &principal, &raw_project)?)?, raw_project.clone())
            },
            "development.git.snapshot.get" => {
                (serde_json::to_value(development::get_git_snapshot(db, &principal, &raw_project)?)?, raw_project.clone())
            },
            "development.task_evidence.list" => {
                let (items, page) = development::list_task_evidence(db, &principal, &raw_project, &need(args, "task_id")?, limit, offset)?;
                (page_list(items, page)?, raw_project.clone())
            },
            "development.build_trace.list" => {
                let (items, page) = development::list_build_trace(
                    db, &principal, &raw_project, &need(args, "task_id")?, limit, offset,
                )?;
                (page_list(items, page)?, raw_project.clone())
            },
            "development.item.list" => {
                let (items, page) = development::list_items(
                    db,
                    &principal,
                    &raw_project,
                    arg_str(args, "parent_id").map(str::to_string),
                    arg_str(args, "stage").map(str::to_string),
                    arg_str(args, "status").map(str::to_string),
                    limit,
                    offset,
                )?;
                (page_list(items, page)?, raw_project.clone())
            },
            "development.item.get" => {
                let item_id = need(args, "item_id")?;
                let item = development::get_item(db, &principal, &raw_project, &item_id)?;
                (serde_json::to_value(item)?, item_id)
            },
            "game.facts.confirm" | "game.build.create" | "game.test.create" | "game.asset.save"
            | "game.delivery.create"
            | "general.milestone.save" | "general.material.save" | "development.task_link.create"
            | "development.item.save" => {
                let conn = conn.ok_or_else(|| AppError::Unavailable("领域写操作缺少事务连接".into()))?;
                let request_id = need_request_id(args)?;
                let input = args.get("input").cloned().ok_or_else(|| AppError::Validation("缺少 input".into()))?;
                registry::validate_payload_size(op, input.to_string().len())?;
                let guard = crate::agent_access::store::NoGuard;
                let value = match op {
                    "game.facts.confirm" => serde_json::to_value(game::confirm_facts_in_conn(
                        conn, &principal, &raw_project, serde_json::from_value(input)?, &guard,
                    )?)?,
                    "game.build.create" => serde_json::to_value(game::create_build_in_conn(
                        conn, &principal, &raw_project, serde_json::from_value(input)?, &guard,
                    )?)?,
                    "game.test.create" => serde_json::to_value(game::create_test_in_conn(
                        conn, &principal, &raw_project, serde_json::from_value(input)?, &guard,
                    )?)?,
                    "game.delivery.create" => game::submit_delivery_in_conn(
                        conn, &principal, &raw_project, serde_json::from_value(input)?, &request_id, &guard,
                    )?,
                    "game.asset.save" => serde_json::to_value(game::save_asset_in_conn(
                        conn, &principal, &raw_project, serde_json::from_value(input)?, &guard,
                    )?)?,
                    "general.milestone.save" => serde_json::to_value(general::save_milestone_in_conn(
                        conn, &principal, &raw_project, serde_json::from_value(input)?, &guard,
                    )?)?,
                    "general.material.save" => serde_json::to_value(general::save_material_in_conn(
                        conn, &principal, &raw_project, serde_json::from_value(input)?, &guard,
                    )?)?,
                    "development.task_link.create" => serde_json::to_value(development::create_task_link_in_conn(
                        conn, &principal, &raw_project, serde_json::from_value(input)?, &guard,
                    )?)?,
                    "development.item.save" => {
                        let item = development::save_item_in_conn(
                            conn,
                            &principal,
                            &raw_project,
                            serde_json::from_value(input)?,
                            &guard,
                        )?;
                        development::item_response(&item)?
                    },
                    _ => unreachable!(),
                };
                let id = need(&value, "id")?;
                changed = Some(PlanningChanged {
                    kind: def.resource_kind,
                    project_id: Some(need(&value, "projectId")?),
                    plan_id: None,
                    feature_id: None,
                    revision: value.get("revision").and_then(Value::as_i64),
                });
                (value, id)
            }
            _ => return Err(AppError::Validation(format!("领域操作未实现：{op}"))),
        };
        Ok((value, def.resource_kind, id, changed))
    })();

    Some(match result {
        Ok((value, kind, id, changed)) => Ok(outcome(value, kind, id, changed)),
        Err(err) => Err(ToolError::Failed(err)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tools_match_registered_operations() {
        let defs = definitions_for_registry();
        assert_eq!(defs.len(), registry::all_operations().len() + 1);
        for op in registry::all_operations() {
            assert!(tool_name(op.id).is_some(), "缺少工具映射：{}", op.id);
            assert!(defs.iter().any(|d| d.name == tool_name(op.id).unwrap()));
            assert!(schema_for(op.id).is_some(), "缺少参数 Schema：{}", op.id);
        }
        assert!(is_owned(MANIFEST_TOOL));
    }

    fn def(name: &str) -> ToolDef {
        definitions_for_registry()
            .into_iter()
            .find(|d| d.name == name)
            .unwrap()
    }

    #[test]
    fn write_schemas_require_revision_and_camel_case_request_id() {
        for op in [
            "novel.chapter.content.update",
            "comic.media.update",
            "comic.media.adopt",
            "comic.shot.update",
        ] {
            let d = def(tool_name(op).unwrap());
            let required = d.input_schema["required"].as_array().unwrap();
            let names: Vec<&str> = required.iter().filter_map(|v| v.as_str()).collect();
            assert!(names.contains(&"expected_revision"), "{op}");
            assert!(names.contains(&"requestId"), "{op} 必须使用 camelCase requestId");
            assert!(!names.contains(&"request_id"), "{op} 不得混用 snake_case");
            assert!(!d.input_schema["properties"]["request_id"].is_object());
        }
    }

    #[test]
    fn schemas_have_exact_required_fields_and_enums() {
        let update = def("taskdock_novel_update_chapter_content");
        let mut required: Vec<&str> = update.input_schema["required"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        required.sort_unstable();
        assert_eq!(
            required,
            vec![
                "chapter_id",
                "content",
                "expected_revision",
                "project_id",
                "requestId"
            ]
        );
        assert_eq!(
            update.input_schema["properties"]["content"]["maxLength"],
            262144
        );

        let media = def("taskdock_comic_save_media_version");
        assert_eq!(
            media.input_schema["properties"]["version_label"]["maxLength"],
            240
        );
        assert_eq!(
            media.input_schema["properties"]["review_note"]["maxLength"],
            4000
        );
        assert_eq!(
            media.input_schema["properties"]["status"]["enum"],
            json!(["candidate", "rejected"])
        );

        let adopt = def("taskdock_comic_adopt_media_version");
        assert!(adopt.input_schema["properties"]["status"].is_null());
        assert!(adopt.input_schema["properties"]["version_label"].is_null());

        let shot = def("taskdock_comic_update_shot");
        assert_eq!(shot.input_schema["properties"]["description"]["maxLength"], 4000);
        assert_eq!(shot.input_schema["properties"]["character_ids"]["type"], "array");
        assert_eq!(
            shot.input_schema["properties"]["character_ids"]["maxItems"],
            50
        );
        assert_eq!(
            shot.input_schema["properties"]["status"]["enum"],
            json!(["todo", "doing", "blocked", "done"])
        );
        assert!(shot.input_schema["properties"]["assetRefs"].is_null());

        // 未知字段一律拒绝（additionalProperties=false）
        assert_eq!(update.input_schema["additionalProperties"], false);
        // 参数类型
        assert_eq!(
            media.input_schema["properties"]["expected_revision"]["type"],
            "integer"
        );
    }

    #[test]
    fn list_schemas_advertise_default_limit_window() {
        for name in [
            "taskdock_novel_list_chapters",
            "taskdock_comic_list_episodes",
            "taskdock_comic_list_media_versions",
        ] {
            let d = def(name);
            assert_eq!(d.input_schema["properties"]["limit"]["maximum"], 200);
            assert_eq!(d.input_schema["properties"]["limit"]["minimum"], 1);
            assert_eq!(d.input_schema["properties"]["offset"]["minimum"], 0);
        }
    }
}
