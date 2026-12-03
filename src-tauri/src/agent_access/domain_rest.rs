//! Agent 专业领域 REST 路由映射（架构文档 §8.3）。
//!
//! 只做路径/字段搬运与 JSON 封装，业务全部转发 `agent_access::domains`。
//! 安全策略（loopback / Bearer / Origin / 限流 / Idempotency-Key）由现有 REST 层负责。
//!
//! 事务所有权：REST 外层已经持有 `RequestCacheGuard + OperationGuard`；
//! 领域写操作必须接收并使用这个守卫，**不得**重新申请 requestId 或第二份 Operation。

use std::collections::HashMap;

use serde::Deserialize;
use serde_json::{json, Value};

use crate::agent_access::store::WriteGuard;
use crate::agent_access::Page;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::domains::{comic, development, game, general, manifest, novel, registry};
use super::Principal;

#[derive(Deserialize)]
struct ContentBody {
    content: String,
    expected_revision: i64,
}

#[derive(Deserialize)]
struct MediaUpdateBody {
    version_label: String,
    status: Option<String>,
    #[serde(default)]
    review_note: String,
    expected_revision: i64,
}

#[derive(Deserialize)]
struct AdoptBody {
    expected_revision: i64,
}

#[derive(Deserialize)]
struct ShotUpdateBody {
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    character_ids: Option<Vec<String>>,
    #[serde(default)]
    scene_id: Option<String>,
    #[serde(default)]
    dialogue: Option<String>,
    #[serde(default)]
    shot_size: Option<String>,
    #[serde(default)]
    camera_move: Option<String>,
    #[serde(default)]
    duration_sec: Option<f64>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    note: Option<String>,
    expected_revision: i64,
}

#[derive(Deserialize)]
struct ScriptUpdateBody {
    content: String,
    expected_revision: i64,
}

impl From<ShotUpdateBody> for crate::commands::comic_workspace::ComicShotPatch {
    fn from(body: ShotUpdateBody) -> Self {
        Self {
            description: body.description,
            character_ids: body.character_ids,
            scene_id: body.scene_id,
            dialogue: body.dialogue,
            shot_size: body.shot_size,
            camera_move: body.camera_move,
            duration_sec: body.duration_sec,
            status: body.status,
            note: body.note,
        }
    }
}

fn parse<T: for<'de> Deserialize<'de>>(body: &[u8]) -> AppResult<T> {
    serde_json::from_slice(body).map_err(AppError::from)
}

pub(super) fn parse_sized<T: for<'de> Deserialize<'de>>(
    operation: &str,
    body: &[u8],
) -> AppResult<T> {
    registry::validate_payload_size(operation, body.len())?;
    serde_json::from_slice(body)
        .map_err(|_| AppError::Validation("请求体不符合该操作的 JSON 参数契约".into()))
}

fn q<'a>(query: &'a HashMap<String, String>, key: &str) -> Option<&'a str> {
    query.get(key).map(String::as_str).filter(|v| !v.is_empty())
}

fn q_i64(query: &HashMap<String, String>, key: &str) -> Option<i64> {
    query.get(key).and_then(|v| v.parse::<i64>().ok())
}

/// 命中领域路由时返回 `Some((data, page))`，其余路径交回公共 REST 分发。
pub(crate) fn handle(
    db: &Db,
    principal: &Principal,
    method: &str,
    rest: &[&str],
    query: &HashMap<String, String>,
    body: &[u8],
    guard: &dyn WriteGuard,
) -> Option<AppResult<(Value, Option<Page>)>> {
    let matched = matches!(
        (method, rest),
        ("GET", ["projects", _, "domain-manifest"])
            | ("GET", ["projects", _, "novel", "chapters"])
            | ("GET", ["projects", _, "novel", "chapters", _])
            | ("GET", ["projects", _, "novel", "chapters", _, "content"])
            | ("PUT", ["projects", _, "novel", "chapters", _, "content"])
            | ("GET", ["projects", _, "novel", "characters"])
            | ("GET", ["projects", _, "novel", "worldview"])
            | ("GET", ["projects", _, "novel", "refs"])
            | ("GET", ["projects", _, "comic", "episodes"])
            | ("GET", ["projects", _, "comic", "episodes", _])
            | ("GET", ["projects", _, "comic", "episodes", _, "script"])
            | ("PUT", ["projects", _, "comic", "episodes", _, "script"])
            | ("GET", ["projects", _, "comic", "prompts"])
            | ("GET", ["projects", _, "comic", "prompts", _])
            | ("GET", ["projects", _, "comic", "skill-snapshots"])
            | ("GET", ["projects", _, "comic", "skill-snapshots", _])
            | ("GET", ["projects", _, "comic", "generation-runs"])
            | ("POST", ["projects", _, "comic", "generation-runs"])
            | ("GET", ["projects", _, "comic", "shots"])
            | ("PUT", ["projects", _, "comic", "shots", _])
            | ("GET", ["projects", _, "comic", "media-versions"])
            | ("GET", ["projects", _, "comic", "media-versions", _])
            | ("GET", ["projects", _, "comic", "characters"])
            | ("GET", ["projects", _, "comic", "characters", _])
            | ("GET", ["projects", _, "comic", "scenes"])
            | ("GET", ["projects", _, "comic", "scenes", _])
            | ("PUT", ["projects", _, "comic", "media-versions", _])
            | (
                "POST",
                ["projects", _, "comic", "media-versions", _, "adopt"]
            )
            | ("GET", ["projects", _, "game", "facts"])
            | ("POST", ["projects", _, "game", "facts"])
            | ("GET", ["projects", _, "game", "assets"])
            | ("GET", ["projects", _, "game", "builds"])
            | ("GET", ["projects", _, "game", "tests"])
            | ("GET", ["projects", _, "general", "milestones"])
            | ("GET", ["projects", _, "general", "materials"])
            | ("GET", ["projects", _, "general", "materials", _])
            | ("GET", ["projects", _, "general", "stats"])
            | ("GET", ["projects", _, "development", "summary"])
            | ("GET", ["projects", _, "development", "git-snapshot"])
            | ("GET", ["projects", _, "development", "task-evidence"])
            | ("GET", ["projects", _, "development", "build-trace"])
            | ("GET", ["projects", _, "development", "items"])
            | ("GET", ["projects", _, "development", "items", _])
            | ("POST", ["projects", _, "development", "items"])
            | ("PUT", ["projects", _, "development", "items", _])
            | ("POST", ["projects", _, "game", "assets"])
            | ("POST", ["projects", _, "game", "builds"])
            | ("POST", ["projects", _, "game", "tests"])
            | ("POST", ["projects", _, "general", "milestones"])
            | ("POST", ["projects", _, "general", "materials"])
            | ("POST", ["projects", _, "development", "task-links"])
    );
    if !matched {
        return None;
    }
    Some((|| {
        let raw_project = rest[1];
        let limit = q_i64(query, "limit");
        let offset = q_i64(query, "offset");
        let value = match (method, rest) {
            ("GET", ["projects", _, "game", "facts"]) => (
                serde_json::to_value(game::get_facts(db, principal, raw_project)?)?,
                None,
            ),
            ("POST", ["projects", _, "game", "facts"]) => {
                let input = parse_sized("game.facts.confirm", body)?;
                let facts =
                    game::confirm_facts_with_guard(db, principal, raw_project, input, guard)?;
                (serde_json::to_value(facts)?, None)
            }
            ("GET", ["projects", _, "game", "assets"]) => {
                let (items, page) = game::list_assets(db, principal, raw_project, limit, offset)?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("POST", ["projects", _, "game", "assets"]) => {
                let input = parse_sized("game.asset.save", body)?;
                (
                    serde_json::to_value(game::save_asset_with_guard(
                        db,
                        principal,
                        raw_project,
                        input,
                        guard,
                    )?)?,
                    None,
                )
            }
            ("GET", ["projects", _, "game", "builds"]) => {
                let (items, page) = game::list_builds(db, principal, raw_project, limit, offset)?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "game", "tests"]) => {
                let (items, page) = game::list_tests(db, principal, raw_project, limit, offset)?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "general", "milestones"]) => {
                let (items, page) =
                    general::list_milestones(db, principal, raw_project, limit, offset)?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "general", "materials"]) => {
                let (items, page) =
                    general::list_materials(db, principal, raw_project, limit, offset)?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "general", "materials", id]) => (
                serde_json::to_value(general::read_material(db, principal, raw_project, id)?)?,
                None,
            ),
            ("POST", ["projects", _, "general", "materials"]) => {
                let input = parse_sized("general.material.save", body)?;
                (
                    serde_json::to_value(general::save_material_with_guard(
                        db,
                        principal,
                        raw_project,
                        input,
                        guard,
                    )?)?,
                    None,
                )
            }
            ("GET", ["projects", _, "general", "stats"]) => (
                serde_json::to_value(general::read_stats(db, principal, raw_project)?)?,
                None,
            ),
            ("GET", ["projects", _, "development", "summary"]) => (
                serde_json::to_value(development::get_summary(db, principal, raw_project)?)?,
                None,
            ),
            ("GET", ["projects", _, "development", "git-snapshot"]) => (
                serde_json::to_value(development::get_git_snapshot(db, principal, raw_project)?)?,
                None,
            ),
            ("GET", ["projects", _, "development", "task-evidence"]) => {
                let (items, page) = development::list_task_evidence(
                    db,
                    principal,
                    raw_project,
                    q(query, "task_id")
                        .ok_or_else(|| AppError::Validation("缺少 task_id".into()))?,
                    limit,
                    offset,
                )?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "development", "build-trace"]) => {
                let task = q(query, "task_id")
                    .ok_or_else(|| AppError::Validation("缺少 task_id".into()))?;
                let (items, page) =
                    development::list_build_trace(db, principal, raw_project, task, limit, offset)?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "development", "items"]) => {
                let (items, page) = development::list_items(
                    db,
                    principal,
                    raw_project,
                    q(query, "parent_id").map(str::to_string),
                    q(query, "stage").map(str::to_string),
                    q(query, "status").map(str::to_string),
                    limit,
                    offset,
                )?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "development", "items", item]) => (
                serde_json::to_value(development::get_item(db, principal, raw_project, item)?)?,
                None,
            ),
            ("POST", ["projects", _, "development", "items"]) => {
                let input: development::SaveItemInput = parse_sized("development.item.save", body)?;
                if input.id.is_some() {
                    return Err(AppError::Validation(
                        "创建事项不接受 id；更新请使用 PUT".into(),
                    ));
                }
                let item =
                    development::save_item_with_guard(db, principal, raw_project, input, guard)?;
                (development::item_response(&item)?, None)
            }
            ("PUT", ["projects", _, "development", "items", item_id]) => {
                let mut input: development::SaveItemInput =
                    parse_sized("development.item.save", body)?;
                if input.id.as_deref().is_some_and(|id| id.trim() != *item_id) {
                    return Err(AppError::Validation(
                        "请求体 id 与路径事项 ID 不一致".into(),
                    ));
                }
                input.id = Some(item_id.to_string());
                let item =
                    development::save_item_with_guard(db, principal, raw_project, input, guard)?;
                (development::item_response(&item)?, None)
            }
            ("POST", ["projects", _, "game", "builds"]) => (
                serde_json::to_value(game::create_build_with_guard(
                    db,
                    principal,
                    raw_project,
                    parse_sized("game.build.create", body)?,
                    guard,
                )?)?,
                None,
            ),
            ("POST", ["projects", _, "game", "tests"]) => (
                serde_json::to_value(game::create_test_with_guard(
                    db,
                    principal,
                    raw_project,
                    parse_sized("game.test.create", body)?,
                    guard,
                )?)?,
                None,
            ),
            ("POST", ["projects", _, "general", "milestones"]) => (
                serde_json::to_value(general::save_milestone_with_guard(
                    db,
                    principal,
                    raw_project,
                    parse_sized("general.milestone.save", body)?,
                    guard,
                )?)?,
                None,
            ),
            ("POST", ["projects", _, "development", "task-links"]) => (
                serde_json::to_value(development::create_task_link_with_guard(
                    db,
                    principal,
                    raw_project,
                    parse_sized("development.task_link.create", body)?,
                    guard,
                )?)?,
                None,
            ),
            ("GET", ["projects", _, "domain-manifest"]) => {
                return Ok((
                    serde_json::to_value(manifest::build_for_principal(
                        db,
                        principal,
                        raw_project,
                    )?)?,
                    None,
                ));
            }
            ("GET", ["projects", _, "novel", "chapters"]) => {
                let (items, page) =
                    novel::list_chapters(db, principal, raw_project, limit, offset)?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "novel", "chapters", chapter]) => (
                serde_json::to_value(novel::get_chapter(db, principal, raw_project, chapter)?)?,
                None,
            ),
            ("GET", ["projects", _, "novel", "chapters", chapter, "content"]) => (
                serde_json::to_value(novel::read_chapter_content(
                    db,
                    principal,
                    raw_project,
                    chapter,
                )?)?,
                None,
            ),
            ("PUT", ["projects", _, "novel", "chapters", chapter, "content"]) => {
                let input: ContentBody = parse(body)?;
                let (summary, revision) = novel::update_chapter_content_with_guard(
                    db,
                    principal,
                    raw_project,
                    chapter,
                    input.content,
                    input.expected_revision,
                    guard,
                )?;
                (json!({ "summary": summary, "revision": revision }), None)
            }
            ("GET", ["projects", _, "novel", "characters"]) => {
                let (items, page) = novel::list_characters(
                    db,
                    principal,
                    raw_project,
                    q(query, "query"),
                    limit,
                    offset,
                )?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "novel", "worldview"]) => {
                let (items, page) = novel::list_worldview(
                    db,
                    principal,
                    raw_project,
                    q(query, "kind"),
                    q(query, "query"),
                    limit,
                    offset,
                )?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "novel", "refs"]) => {
                let (items, page) = novel::list_refs(
                    db,
                    principal,
                    raw_project,
                    q(query, "entityType"),
                    q(query, "entityId"),
                    limit,
                    offset,
                )?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "comic", "episodes"]) => {
                let (items, page) =
                    comic::list_episodes(db, principal, raw_project, limit, offset)?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "comic", "episodes", episode]) => (
                serde_json::to_value(comic::get_episode(db, principal, raw_project, episode)?)?,
                None,
            ),
            ("GET", ["projects", _, "comic", "episodes", episode, "script"]) => (
                serde_json::to_value(comic::read_episode_script(
                    db,
                    principal,
                    raw_project,
                    episode,
                    offset,
                    limit,
                )?)?,
                None,
            ),
            ("PUT", ["projects", _, "comic", "episodes", episode, "script"]) => {
                let input: ScriptUpdateBody = parse_sized("comic.episode.script.update", body)?;
                let (item, revision) = comic::update_episode_script_with_guard(
                    db,
                    principal,
                    raw_project,
                    episode,
                    &input.content,
                    input.expected_revision,
                    guard,
                )?;
                (json!({ "episode": item, "revision": revision }), None)
            }
            ("GET", ["projects", _, "comic", "prompts"]) => {
                let (items, page) = comic::list_prompts(db, principal, raw_project, limit, offset)?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "comic", "prompts", prompt_version]) => (
                serde_json::to_value(comic::get_prompt(
                    db,
                    principal,
                    raw_project,
                    prompt_version,
                )?)?,
                None,
            ),
            ("GET", ["projects", _, "comic", "skill-snapshots"]) => {
                let (items, page) = comic::list_skill_snapshots(
                    db,
                    principal,
                    raw_project,
                    q(query, "skillId"),
                    limit,
                    offset,
                )?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "comic", "skill-snapshots", snapshot]) => (
                serde_json::to_value(comic::get_skill_snapshot(
                    db,
                    principal,
                    raw_project,
                    snapshot,
                )?)?,
                None,
            ),
            ("GET", ["projects", _, "comic", "generation-runs"]) => {
                let (items, page) = comic::list_generations(
                    db,
                    principal,
                    raw_project,
                    q(query, "episodeId"),
                    q(query, "shotId"),
                    limit,
                    offset,
                )?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("POST", ["projects", _, "comic", "generation-runs"]) => {
                let mut value: Value = parse_sized("comic.generation.create", body)?;
                let object = value
                    .as_object_mut()
                    .ok_or_else(|| AppError::Validation("生成记录请求体必须是 JSON 对象".into()))?;
                object.insert("projectId".into(), Value::String(raw_project.to_string()));
                let input = serde_json::from_value::<
                    crate::commands::comic_workspace::ComicGenerationRecordInput,
                >(value)?;
                let run =
                    comic::create_generation_with_guard(db, principal, raw_project, input, guard)?;
                (serde_json::to_value(run)?, None)
            }
            ("GET", ["projects", _, "comic", "shots"]) => {
                let (items, page) = comic::list_shots(
                    db,
                    principal,
                    raw_project,
                    q(query, "episodeId"),
                    limit,
                    offset,
                )?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "comic", "media-versions"]) => {
                let (items, page) = comic::list_media(
                    db,
                    principal,
                    raw_project,
                    q(query, "shotId"),
                    limit,
                    offset,
                )?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "comic", "media-versions", media]) => (
                serde_json::to_value(comic::get_media(db, principal, raw_project, media)?)?,
                None,
            ),
            ("GET", ["projects", _, "comic", "characters"]) => {
                let (items, page) =
                    comic::list_characters(db, principal, raw_project, limit, offset)?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "comic", "characters", character]) => (
                serde_json::to_value(comic::get_character(db, principal, raw_project, character)?)?,
                None,
            ),
            ("GET", ["projects", _, "comic", "scenes"]) => {
                let (items, page) = comic::list_scenes(db, principal, raw_project, limit, offset)?;
                (serde_json::to_value(items)?, Some(page))
            }
            ("GET", ["projects", _, "comic", "scenes", scene]) => (
                serde_json::to_value(comic::get_scene(db, principal, raw_project, scene)?)?,
                None,
            ),
            ("PUT", ["projects", _, "comic", "shots", shot]) => {
                let input: ShotUpdateBody = parse(body)?;
                let expected_revision = input.expected_revision;
                let patch = input.into();
                let (item, revision) = comic::update_shot_with_guard(
                    db,
                    principal,
                    raw_project,
                    shot,
                    patch,
                    expected_revision,
                    guard,
                )?;
                (json!({ "shot": item, "revision": revision }), None)
            }
            ("PUT", ["projects", _, "comic", "media-versions", media]) => {
                let input: MediaUpdateBody = parse(body)?;
                let (item, revision) = comic::update_media_with_guard(
                    db,
                    principal,
                    raw_project,
                    media,
                    input.version_label,
                    input.status,
                    input.review_note,
                    input.expected_revision,
                    guard,
                )?;
                (json!({ "media": item, "revision": revision }), None)
            }
            ("POST", ["projects", _, "comic", "media-versions", media, "adopt"]) => {
                let input: AdoptBody = parse(body)?;
                let (item, revision) = comic::adopt_media_with_guard(
                    db,
                    principal,
                    raw_project,
                    media,
                    input.expected_revision,
                    guard,
                )?;
                (json!({ "media": item, "revision": revision }), None)
            }
            _ => return Err(AppError::NotFound("未知领域路由".into())),
        };
        Ok(value)
    })())
}
