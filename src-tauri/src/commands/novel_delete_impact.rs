//! 小说章节 / 卷删除影响：只读快照后端（不执行删除、零迁移）。
//!
//! ## 边界
//! - 本模块只统计「若删除该章节 / 卷，既有外键级联、SET NULL 丢定位、弱引用失效、
//!   保留对象」各影响面的行数，供删除确认展示；**不修改任何业务表**。
//! - 删除执行仍由 `project_workspace` 的 `novel_chapter_delete_impl` /
//!   `novel_volume_delete_impl` 在既有事务内完成；本模块不新增清理语句，
//!   也不改变任何既有 CASCADE / SET NULL 语义。
//! - 零迁移：不新增表、列、索引、触发器；统计全部基于已发布表结构。
//!
//! ## 影响面口径（与前端契约一一对应，字段名不可改）
//! - **cascade（永久级联，既有 FK CASCADE）**：正文快照、场景规划、场景关联、
//!   叙事呈现、章节实体引用；快照字数为被删快照 `word_count` 求和
//!   （与章节字数同口径：非空白字符数，不再混用 `char_count`）。
//! - **nulled（SET NULL 保留行但丢定位）**：审校问题 / 轮次、弧光节点、关系阶段、
//!   大纲节点、剧情线状态历史、连续性 Finding 定位。
//! - **weakInvalid（无 FK 弱引用，行保留但失效）**：剧情线关联、连续性 Finding 目标、
//!   证据引用、连续性运行记录。
//! - **preserved（保留不受影响）**：时间线事件本体与事件关联；这里的事件数指
//!   「因本次呈现被删而失去全部呈现的事件」去重数，关联行数指这些事件上仍保留的
//!   `novel_timeline_event_links` 行数（保留口径，不是被删除数）。
//!
//! ## 快照一致性
//! 统计走仓库既有只读路径 `Db::with_read`（文件库命中 `query_only` 读连接池；
//! 内存库回退写连接）。该路径闭包只拿到 `&Connection`，未暴露可开启显式事务的
//! 可变守卫，因此这里不手工 `BEGIN/COMMIT`，而是依赖 SQLite 单条 SELECT 的
//! 语句级隐式快照：每条聚合在同一读连接上读到一致的已提交版本。本模块所有计数
//! 都是删除前的预估展示值，不在统计路径写入任何业务表；与仓库其他只读快照命令
//! （时间线 / 审校 / 连续性）的读路径口径一致。

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::sync::Arc;
use tauri::State;

use crate::db::Db;
use crate::error::{AppError, AppResult};

// ── 序列化契约（前后端同一份，字段名不可改）────────────────────────────

/// 永久级联删除（既有 FK CASCADE）影响面。
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NovelDeleteImpactCascade {    /// 被级联删除的 `novel_manuscript_revisions` 行数。
    pub revisions: i64,
    /// 被级联删除快照的 `word_count` 求和（与章节字数同口径：非空白字符数）。
    pub revision_word_count: i64,
    /// 被级联删除的 `novel_scene_plans` 行数。
    pub scenes: i64,
    /// 随场景被级联删除的 `novel_scene_links` 行数。
    pub scene_links: i64,
    /// 被级联删除的 `novel_event_presentations` 行数。
    pub presentations: i64,
    /// 被级联删除的 `novel_entity_refs` 总数（= character + worldview）。
    /// 注：`novel_entity_refs.entity_type` 的 CHECK 白名单当前只有
    /// `character` / `worldview` 两类；本轮只统计这两类，其他 `entity_type`
    /// （当前约束下不存在）不计入。
    pub entity_refs: i64,
    /// `entity_type = 'character'` 的引用行数。
    pub entity_refs_character: i64,
    /// `entity_type = 'worldview'` 的引用行数。
    pub entity_refs_worldview: i64,
}

/// SET NULL 保留行但丢失定位的影响面。
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NovelDeleteImpactNulled {
    /// `chapter_id` / `revision_id` 将被置空的 `novel_review_issues` 行数。
    pub review_issues: i64,
    /// `scope_chapter_id`（卷目标另含 `scope_volume_id`）将被置空的轮次行数。
    pub review_rounds: i64,
    /// `chapter_id` 将被置空的弧光节点行数。
    pub arc_nodes: i64,
    /// `chapter_id` 将被置空的关系阶段行数。
    pub relation_stages: i64,
    /// `target_chapter_id` 将被置空的大纲节点行数。
    pub outline_nodes: i64,
    /// `chapter_id` 将被置空的剧情线状态历史行数。
    pub thread_status_history: i64,
    /// `scope_chapter_id` / `scope_scene_id` 将被置空的连续性 Finding 行数。
    pub continuity_finding_scopes: i64,
}

/// 无 FK 弱引用：行保留、目标失效。
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NovelDeleteImpactWeakInvalid {
    /// 受影响的剧情线关联总数（= chapter + scene 两类）。
    pub story_thread_links: i64,
    /// `target_type = 'chapter'` 且指向目标章节的关联行数。
    pub story_thread_link_chapters: i64,
    /// `target_type = 'scene'` 且指向目标章节所属场景的关联行数。
    pub story_thread_link_scenes: i64,
    /// `target_type` 为 chapter / scene / presentation 且指向目标对象的 Finding 行数。
    pub continuity_finding_targets: i64,
    /// `ref_type` 为 chapter / scene / presentation 且指向目标对象的证据行数。
    pub continuity_evidence: i64,
    /// `scope_kind` 为 chapter / scene 且 `scope_id` 指向目标对象的运行记录行数。
    pub continuity_runs: i64,
}

/// 保留不受影响的对象。
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NovelDeleteImpactPreserved {
    /// 因本次呈现被删而失去全部呈现的时间线事件去重数（事件本体保留）。
    pub timeline_events: i64,
    /// 上述事件上仍保留的 `novel_timeline_event_links` 行数（保留口径，非删除数）。
    pub timeline_event_links: i64,
}

/// 章节 / 卷删除影响快照（只读，不执行删除）。
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NovelDeleteImpact {
    /// `"chapter"` | `"volume"`。
    pub target_kind: String,
    /// 章 = 1；卷 = 卷内章节数。
    pub chapter_count: i64,
    /// `novel_chapters.word_count` 聚合（卷内求和）。
    pub word_count: i64,
    pub cascade: NovelDeleteImpactCascade,
    pub nulled: NovelDeleteImpactNulled,
    pub weak_invalid: NovelDeleteImpactWeakInvalid,
    pub preserved: NovelDeleteImpactPreserved,
}

// ── 校验 ─────────────────────────────────────────────────────────────

fn ensure_novel_project_read(conn: &Connection, project_id: &str) -> AppResult<()> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT kind, status FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match row {
        None => Err(AppError::NotFound("小说项目不存在".into())),
        Some((kind, _)) if kind != "novel" => {
            Err(AppError::Validation("该操作只适用于小说项目".into()))
        }
        // 归档项目 impact 仍可读：这里不要求 active。
        Some(_) => Ok(()),
    }
}

fn ensure_chapter_belongs(conn: &Connection, project_id: &str, chapter_id: &str) -> AppResult<()> {
    let owner: Option<String> = conn
        .query_row(
            "SELECT project_id FROM novel_chapters WHERE id = ?1",
            params![chapter_id],
            |r| r.get(0),
        )
        .optional()?;
    match owner {
        None => Err(AppError::NotFound("章节不存在或已被删除".into())),
        Some(owner) if owner != project_id => {
            Err(AppError::Validation("章节不属于当前小说项目".into()))
        }
        Some(_) => Ok(()),
    }
}

fn ensure_volume_belongs(conn: &Connection, project_id: &str, volume_id: &str) -> AppResult<()> {
    let owner: Option<String> = conn
        .query_row(
            "SELECT project_id FROM novel_volumes WHERE id = ?1",
            params![volume_id],
            |r| r.get(0),
        )
        .optional()?;
    match owner {
        None => Err(AppError::NotFound("卷不存在或已被删除".into())),
        Some(owner) if owner != project_id => {
            Err(AppError::Validation("卷不属于当前小说项目".into()))
        }
        Some(_) => Ok(()),
    }
}

// ── 只读聚合 ─────────────────────────────────────────────────────────

fn query_count(conn: &Connection, sql: &str, params: &[&dyn rusqlite::ToSql]) -> AppResult<i64> {
    Ok(conn.query_row(sql, params, |r| r.get::<_, i64>(0))?)
}

fn query_pair(
    conn: &Connection,
    sql: &str,
    params: &[&dyn rusqlite::ToSql],
) -> AppResult<(i64, i64)> {
    Ok(conn.query_row(sql, params, |r| Ok((r.get(0)?, r.get(1)?)))?)
}

fn query_triple(
    conn: &Connection,
    sql: &str,
    params: &[&dyn rusqlite::ToSql],
) -> AppResult<(i64, i64, i64)> {
    Ok(conn.query_row(sql, params, |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?)
}

enum ImpactTarget<'a> {
    Chapter(&'a str),
    Volume(&'a str),
}

fn compute_impact(db: &Db, project_id: &str, target: ImpactTarget) -> AppResult<NovelDeleteImpact> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let target_id = match target {
        ImpactTarget::Chapter(id) => id.trim().to_string(),
        ImpactTarget::Volume(id) => id.trim().to_string(),
    };
    if target_id.is_empty() {
        return Err(AppError::Validation(
            match target {
                ImpactTarget::Chapter(_) => "章节 ID 不能为空",
                ImpactTarget::Volume(_) => "卷 ID 不能为空",
            }
            .into(),
        ));
    }
    let is_volume = matches!(target, ImpactTarget::Volume(_));
    let target_kind = if is_volume { "volume" } else { "chapter" };

    db.with_read(|conn| {
        ensure_novel_project_read(conn, &project_id)?;
        match target {
            ImpactTarget::Chapter(_) => ensure_chapter_belongs(conn, &project_id, &target_id)?,
            ImpactTarget::Volume(_) => ensure_volume_belongs(conn, &project_id, &target_id)?,
        }

        // 章节与卷共用同一条聚合模板：唯一差异是 CTE 的归属谓词。
        // 章 = 该章；卷 = volume_id 匹配的全部章节。
        let cte = if is_volume {
            "WITH target_chapters(project_id, chapter_id, word_count) AS (
               SELECT project_id, id, word_count FROM novel_chapters
               WHERE project_id = ?1 AND volume_id = ?2
             )"
            .to_string()
        } else {
            "WITH target_chapters(project_id, chapter_id, word_count) AS (
               SELECT project_id, id, word_count FROM novel_chapters
               WHERE project_id = ?1 AND id = ?2
             )"
            .to_string()
        };
        // 场景 / 呈现子查询片段（CTE 已按项目过滤章节）。
        let scenes = "(SELECT s.id FROM novel_scene_plans s
                       WHERE s.project_id = ?1
                         AND s.chapter_id IN (SELECT chapter_id FROM target_chapters))";
        let presentations = "(SELECT p.id FROM novel_event_presentations p
                              WHERE p.project_id = ?1
                                AND p.chapter_id IN (SELECT chapter_id FROM target_chapters))";

        let params: &[&dyn rusqlite::ToSql] = &[&project_id, &target_id];

        let (chapter_count, word_count) = query_pair(
            conn,
            &format!("{cte} SELECT COUNT(*), COALESCE(SUM(word_count), 0) FROM target_chapters"),
            params,
        )?;

        let (revisions, revision_word_count) = query_pair(
            conn,
            &format!(
                "{cte} SELECT COUNT(*), COALESCE(SUM(r.word_count), 0)
                 FROM novel_manuscript_revisions r
                 WHERE r.project_id = ?1
                   AND r.chapter_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;

        let scenes_count = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_scene_plans s
                 WHERE s.project_id = ?1
                   AND s.chapter_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;

        let scene_links = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_scene_links l
                 WHERE l.project_id = ?1 AND l.scene_id IN {scenes}"
            ),
            params,
        )?;

        let presentations_count = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_event_presentations p
                 WHERE p.project_id = ?1
                   AND p.chapter_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;

        let (entity_refs, entity_refs_character, entity_refs_worldview) = query_triple(
            conn,
            &format!(
                "{cte} SELECT COUNT(*),
                  COALESCE(SUM(CASE WHEN e.entity_type = 'character' THEN 1 ELSE 0 END), 0),
                  COALESCE(SUM(CASE WHEN e.entity_type = 'worldview' THEN 1 ELSE 0 END), 0)
                 FROM novel_entity_refs e
                 WHERE e.project_id = ?1
                   AND e.chapter_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;

        let review_issues = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_review_issues i
                 WHERE i.project_id = ?1 AND (
                   i.chapter_id IN (SELECT chapter_id FROM target_chapters)
                   OR i.revision_id IN (
                     SELECT r.id FROM novel_manuscript_revisions r
                     WHERE r.project_id = ?1
                       AND r.chapter_id IN (SELECT chapter_id FROM target_chapters)
                   )
                 )"
            ),
            params,
        )?;

        // 卷目标：轮次除章节定位外，`scope_volume_id` 也会被 SET NULL。
        let review_rounds_sql = if is_volume {
            format!(
                "{cte} SELECT COUNT(*) FROM novel_review_rounds r
                 WHERE r.project_id = ?1 AND (
                   r.scope_chapter_id IN (SELECT chapter_id FROM target_chapters)
                   OR r.scope_volume_id = ?2
                 )"
            )
        } else {
            format!(
                "{cte} SELECT COUNT(*) FROM novel_review_rounds r
                 WHERE r.project_id = ?1
                   AND r.scope_chapter_id IN (SELECT chapter_id FROM target_chapters)"
            )
        };
        let review_rounds = query_count(conn, &review_rounds_sql, params)?;

        let arc_nodes = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_character_arc_nodes n
                 WHERE n.project_id = ?1
                   AND n.chapter_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;

        let relation_stages = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_relation_stages s
                 WHERE s.project_id = ?1
                   AND s.chapter_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;

        let outline_nodes = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_outline_nodes n
                 WHERE n.project_id = ?1
                   AND n.target_chapter_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;

        let thread_status_history = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_story_thread_status_history h
                 WHERE h.project_id = ?1
                   AND h.chapter_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;

        let continuity_finding_scopes = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_continuity_findings f
                 WHERE f.project_id = ?1 AND (
                   f.scope_chapter_id IN (SELECT chapter_id FROM target_chapters)
                   OR f.scope_scene_id IN {scenes}
                 )"
            ),
            params,
        )?;

        let story_thread_link_chapters = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_story_thread_links l
                 WHERE l.project_id = ?1 AND l.target_type = 'chapter'
                   AND l.target_id IN (SELECT chapter_id FROM target_chapters)"
            ),
            params,
        )?;
        let story_thread_link_scenes = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_story_thread_links l
                 WHERE l.project_id = ?1 AND l.target_type = 'scene'
                   AND l.target_id IN {scenes}"
            ),
            params,
        )?;
        let story_thread_links = story_thread_link_chapters + story_thread_link_scenes;

        let continuity_finding_targets = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_continuity_findings f
                 WHERE f.project_id = ?1 AND (
                   (f.target_type = 'chapter'
                     AND f.target_id IN (SELECT chapter_id FROM target_chapters))
                   OR (f.target_type = 'scene' AND f.target_id IN {scenes})
                   OR (f.target_type = 'presentation' AND f.target_id IN {presentations})
                 )"
            ),
            params,
        )?;

        let continuity_evidence = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_continuity_finding_evidence e
                 WHERE e.project_id = ?1 AND (
                   (e.ref_type = 'chapter'
                     AND e.ref_id IN (SELECT chapter_id FROM target_chapters))
                   OR (e.ref_type = 'scene' AND e.ref_id IN {scenes})
                   OR (e.ref_type = 'presentation' AND e.ref_id IN {presentations})
                 )"
            ),
            params,
        )?;

        let continuity_runs = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_continuity_runs r
                 WHERE r.project_id = ?1 AND (
                   (r.scope_kind = 'chapter'
                     AND r.scope_id IN (SELECT chapter_id FROM target_chapters))
                   OR (r.scope_kind = 'scene' AND r.scope_id IN {scenes})
                 )"
            ),
            params,
        )?;

        // 失去全部呈现的事件：在目标章节/卷内有呈现，且在目标范围外没有任何呈现。
        let lost_events = format!(
            "SELECT DISTINCT p.event_id FROM novel_event_presentations p
             WHERE p.project_id = ?1
               AND p.chapter_id IN (SELECT chapter_id FROM target_chapters)
               AND NOT EXISTS (
                 SELECT 1 FROM novel_event_presentations q
                 WHERE q.project_id = ?1 AND q.event_id = p.event_id
                   AND q.chapter_id NOT IN (SELECT chapter_id FROM target_chapters)
               )"
        );
        let timeline_events = query_count(
            conn,
            &format!("{cte} SELECT COUNT(*) FROM ({lost_events})"),
            params,
        )?;
        let timeline_event_links = query_count(
            conn,
            &format!(
                "{cte} SELECT COUNT(*) FROM novel_timeline_event_links l
                 WHERE l.project_id = ?1 AND l.event_id IN ({lost_events})"
            ),
            params,
        )?;

        Ok(NovelDeleteImpact {
            target_kind: target_kind.to_string(),
            chapter_count,
            word_count,
            cascade: NovelDeleteImpactCascade {
                revisions,
                revision_word_count,
                scenes: scenes_count,
                scene_links,
                presentations: presentations_count,
                entity_refs,
                entity_refs_character,
                entity_refs_worldview,
            },
            nulled: NovelDeleteImpactNulled {
                review_issues,
                review_rounds,
                arc_nodes,
                relation_stages,
                outline_nodes,
                thread_status_history,
                continuity_finding_scopes,
            },
            weak_invalid: NovelDeleteImpactWeakInvalid {
                story_thread_links,
                story_thread_link_chapters,
                story_thread_link_scenes,
                continuity_finding_targets,
                continuity_evidence,
                continuity_runs,
            },
            preserved: NovelDeleteImpactPreserved {
                timeline_events,
                timeline_event_links,
            },
        })
    })
}

// ── 命令层实现 ────────────────────────────────────────────────────────

/// 章节删除影响只读快照。
pub fn novel_chapter_delete_impact_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
) -> AppResult<NovelDeleteImpact> {
    compute_impact(db, project_id, ImpactTarget::Chapter(chapter_id))
}

/// 卷删除影响只读快照。
pub fn novel_volume_delete_impact_impl(
    db: &Db,
    project_id: &str,
    volume_id: &str,
) -> AppResult<NovelDeleteImpact> {
    compute_impact(db, project_id, ImpactTarget::Volume(volume_id))
}

// ── Tauri 薄包装 ──────────────────────────────────────────────────────

#[tauri::command]
pub fn novel_chapter_delete_impact(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: String,
) -> AppResult<NovelDeleteImpact> {
    novel_chapter_delete_impact_impl(&db, &project_id, &chapter_id)
}

#[tauri::command]
pub fn novel_volume_delete_impact(
    db: State<'_, Arc<Db>>,
    project_id: String,
    volume_id: String,
) -> AppResult<NovelDeleteImpact> {
    novel_volume_delete_impact_impl(&db, &project_id, &volume_id)
}

// ── 自测 ──────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::now_iso;
    use crate::commands::project_workspace::{
        novel_chapter_delete_impl, novel_chapter_save_content_impl, novel_chapter_save_impl,
        novel_volume_delete_impl, novel_volume_save_impl, workspace_project_save_impl,
        workspace_project_set_status_impl, WorkspaceProject,
    };
    use crate::commands::novel_revisions::{
        revision_create_impl, NovelManuscriptRevisionDraft,
    };
    use crate::commands::novel_timeline_scene::{
        event_presentation_save_impl, scene_save_impl, timeline_event_save_impl,
        NovelEventPresentationDraft, NovelScenePlanDraft, NovelTimelineEventDraft,
    };

    fn memdb() -> Db {
        Db::open_in_memory().unwrap()
    }

    fn novel_project(db: &Db, name: &str) -> WorkspaceProject {
        workspace_project_save_impl(
            db,
            None,
            name.to_string(),
            "novel".to_string(),
            None,
            None,
            None,
        )
        .expect("创建小说项目")
    }

    fn make_volume(db: &Db, project_id: &str, title: &str) -> String {
        novel_volume_save_impl(db, None, project_id.to_string(), title.to_string(), Some(0))
            .unwrap()
            .id
    }

    fn make_chapter(db: &Db, project_id: &str, volume_id: &str, title: &str, content: &str) -> String {
        let chapter = novel_chapter_save_impl(
            db,
            None,
            project_id.to_string(),
            Some(volume_id.to_string()),
            title.to_string(),
            Some(0),
        )
        .unwrap();
        if !content.is_empty() {
            novel_chapter_save_content_impl(db, &chapter.id, content.to_string()).unwrap();
        }
        chapter.id
    }

    fn event_draft(title: &str) -> NovelTimelineEventDraft {
        NovelTimelineEventDraft {
            title: title.to_string(),
            summary: String::new(),
            time_kind: "unknown".into(),
            start_value: String::new(),
            end_value: String::new(),
            time_precision: "unknown".into(),
            calendar_ref: String::new(),
            relative_anchor_event_id: None,
            relative_offset: String::new(),
            location_id: None,
            status: "planned".into(),
        }
    }

    fn scene_draft(chapter_id: &str, title: &str, sort: i64) -> NovelScenePlanDraft {
        NovelScenePlanDraft {
            chapter_id: chapter_id.to_string(),
            title: title.to_string(),
            summary: "计划摘要，不是正文".into(),
            sort_order: sort,
            scene_goal: "让主角拿到线索".into(),
            conflict: "守卫盘问".into(),
            outcome: "线索被烧掉一半".into(),
            pov_character_id: None,
            location_id: None,
            story_time_ref: "第三纪元 302 年".into(),
            target_word_count: 1200,
            emotional_start: "警惕".into(),
            emotional_end: "愤怒".into(),
            status: "planned".into(),
        }
    }

    fn insert_presentation(db: &Db, project_id: &str, event_id: &str, chapter_id: &str) {
        event_presentation_save_impl(
            db,
            project_id,
            None,
            NovelEventPresentationDraft {
                event_id: event_id.to_string(),
                chapter_id: chapter_id.to_string(),
                scene_id: None,
                presentation_order: 0,
                presentation_mode: "present".into(),
                disclosure_level: "full".into(),
                note: String::new(),
            },
        )
        .unwrap();
    }

    fn count_table(db: &Db, sql: &str, project_id: &str) -> i64 {
        db.with_conn(|conn| Ok(conn.query_row(sql, params![project_id], |r| r.get(0))?))
            .unwrap()
    }

    /// 原始插入一个人物（夹具用；主链仍走命令层）。
    fn insert_character(db: &Db, project_id: &str, id: &str, name: &str) {
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_characters
                    (id, project_id, name, aliases, intro, appearance, background, motivation,
                     faction, status, notes, tags, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, ?3, '', '', '', '', '', '', 'active', '', '[]', 0, ?4, ?4)",
                params![id, project_id, name, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    fn insert_worldview(db: &Db, project_id: &str, id: &str, name: &str) {
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_worldview_entries
                    (id, project_id, kind, name, description, tags, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, 'location', ?3, '', '[]', 0, ?4, ?4)",
                params![id, project_id, name, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    fn insert_entity_ref(db: &Db, project_id: &str, id: &str, entity_type: &str, entity_id: &str, chapter_id: &str) {
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_entity_refs
                    (id, project_id, entity_type, entity_id, chapter_id, note, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, '', ?6)",
                params![id, project_id, entity_type, entity_id, chapter_id, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    // 1. 章节 2 个版本快照：revisions=2、revisionWordCount 正确；删除后两表归 0。
    #[test]
    fn chapter_revisions_count_and_revision_word_count() {
        let db = memdb();
        let project = novel_project(&db, "版本小说");
        let volume = make_volume(&db, &project.id, "第一卷");
        let chapter = make_chapter(&db, &project.id, &volume, "第一章", "城门");

        revision_create_impl(
            &db,
            &project.id,
            &chapter,
            NovelManuscriptRevisionDraft { source: "manual".into(), note: "初稿".into() },
        )
        .unwrap();
        novel_chapter_save_content_impl(&db, &chapter, "城门\n旧灯".to_string()).unwrap();
        revision_create_impl(
            &db,
            &project.id,
            &chapter,
            NovelManuscriptRevisionDraft { source: "manual".into(), note: "二稿".into() },
        )
        .unwrap();

        // 直接从库内汇总 word_count（非空白字符数），与章节字数同口径。
        let expected_words: i64 = db
            .with_conn(|conn| {
                Ok(conn.query_row(
                    "SELECT COALESCE(SUM(word_count), 0) FROM novel_manuscript_revisions
                     WHERE project_id = ?1 AND chapter_id = ?2",
                    params![project.id, chapter],
                    |r| r.get(0),
                )?)
            })
            .unwrap();

        let impact = novel_chapter_delete_impact_impl(&db, &project.id, &chapter).unwrap();
        assert_eq!(impact.cascade.revisions, 2);
        assert_eq!(impact.cascade.revision_word_count, expected_words);
        // 快照字数与章节同口径（非空白字符数）：2 + 4 = 6；若误用 char_count 会是 2 + 5 = 7。
        assert_eq!(expected_words, 6);
        assert!(expected_words > 0);

        novel_chapter_delete_impl(&db, &chapter).unwrap();
        assert_eq!(
            count_table(&db, "SELECT COUNT(*) FROM novel_manuscript_revisions WHERE project_id = ?1", &project.id),
            0
        );
        assert_eq!(
            count_table(&db, "SELECT COUNT(*) FROM novel_chapters WHERE project_id = ?1", &project.id),
            0
        );
    }

    // 2. 卷 3 章跨章聚合：chapterCount=3、wordCount=三章之和、级联项为跨章总量。
    #[test]
    fn volume_aggregates_across_chapters() {
        let db = memdb();
        let project = novel_project(&db, "卷聚合小说");
        let volume = make_volume(&db, &project.id, "第一卷");
        let c1 = make_chapter(&db, &project.id, &volume, "第一章", "甲");
        let c2 = make_chapter(&db, &project.id, &volume, "第二章", "甲乙");
        let c3 = make_chapter(&db, &project.id, &volume, "第三章", "甲乙丙");

        // 快照：c1 两个（中间改一次正文），c2 一个，c3 无。
        revision_create_impl(
            &db,
            &project.id,
            &c1,
            NovelManuscriptRevisionDraft { source: "manual".into(), note: "s1".into() },
        )
        .unwrap();
        novel_chapter_save_content_impl(&db, &c1, "甲甲".to_string()).unwrap();
        revision_create_impl(
            &db,
            &project.id,
            &c1,
            NovelManuscriptRevisionDraft { source: "manual".into(), note: "s2".into() },
        )
        .unwrap();
        revision_create_impl(
            &db,
            &project.id,
            &c2,
            NovelManuscriptRevisionDraft { source: "manual".into(), note: "s3".into() },
        )
        .unwrap();
        // 场景：c1 1 个，c2 1 个，c3 1 个。
        for (idx, chapter) in [&c1, &c2, &c3].iter().enumerate() {
            scene_save_impl(&db, &project.id, None, scene_draft(chapter, &format!("场景{idx}"), idx as i64))
                .unwrap();
        }
        // 呈现：c1、c2 各 1 个事件呈现。
        for chapter in [&c1, &c2] {
            let event = timeline_event_save_impl(&db, &project.id, None, event_draft("事件")).unwrap();
            insert_presentation(&db, &project.id, &event.id, chapter);
        }
        // 实体引用：c1 人物 1，c3 设定 1。
        insert_character(&db, &project.id, "char-1", "林雷");
        insert_worldview(&db, &project.id, "loc-1", "北门");
        insert_entity_ref(&db, &project.id, "ref-1", "character", "char-1", &c1);
        insert_entity_ref(&db, &project.id, "ref-2", "worldview", "loc-1", &c3);

        let expected_words: i64 = db
            .with_conn(|conn| {
                Ok(conn.query_row(
                    "SELECT COALESCE(SUM(word_count), 0) FROM novel_chapters
                     WHERE project_id = ?1 AND volume_id = ?2",
                    params![project.id, volume],
                    |r| r.get(0),
                )?)
            })
            .unwrap();

        let impact = novel_volume_delete_impact_impl(&db, &project.id, &volume).unwrap();
        assert_eq!(impact.chapter_count, 3);
        assert_eq!(impact.word_count, expected_words);
        assert_eq!(impact.cascade.revisions, 3, "跨章快照总量，不是最后一章");
        assert_eq!(impact.cascade.scenes, 3);
        assert_eq!(impact.cascade.presentations, 2);
        assert_eq!(impact.cascade.entity_refs, 2);
        assert_eq!(impact.cascade.entity_refs_character, 1);
        assert_eq!(impact.cascade.entity_refs_worldview, 1);

        // 卷删除后三章及其级联全部消失。
        novel_volume_delete_impl(&db, &volume).unwrap();
        assert_eq!(
            count_table(&db, "SELECT COUNT(*) FROM novel_chapters WHERE project_id = ?1", &project.id),
            0
        );
        assert_eq!(
            count_table(&db, "SELECT COUNT(*) FROM novel_manuscript_revisions WHERE project_id = ?1", &project.id),
            0
        );
        assert_eq!(
            count_table(&db, "SELECT COUNT(*) FROM novel_scene_plans WHERE project_id = ?1", &project.id),
            0
        );
        assert_eq!(
            count_table(&db, "SELECT COUNT(*) FROM novel_event_presentations WHERE project_id = ?1", &project.id),
            0
        );
    }

    // 3. 删章节后：级联项消失；SET NULL 项行保留、定位置空。
    #[test]
    fn chapter_delete_nulls_locations_and_keeps_rows() {
        let db = memdb();
        let project = novel_project(&db, "定位小说");
        let volume = make_volume(&db, &project.id, "第一卷");
        let chapter = make_chapter(&db, &project.id, &volume, "第一章", "正文");
        let now = now_iso();

        // 审校轮次 + 问题。
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_review_rounds
                    (id, project_id, round_no, name, goal, scope_kind, scope_volume_id,
                     scope_chapter_id, scope_scene_id, dimensions, status,
                     started_at, ended_at, created_at, updated_at)
                 VALUES ('round-1', ?1, 1, '第一轮', '找问题', 'chapter', NULL, ?2, NULL,
                     '[]', 'planned', '', '', ?3, ?3)",
                params![project.id, chapter, now],
            )?;
            conn.execute(
                "INSERT INTO novel_review_issues
                    (id, project_id, round_id, issue_type, severity, title, description,
                     status, chapter_id, scene_id, revision_id, evidence, suggested_action,
                     source, source_detail, created_at, updated_at)
                 VALUES ('issue-1', ?1, 'round-1', 'continuity', 'high', '问题', '描述',
                     'open', ?2, NULL, NULL, '证据', '建议', 'human', '', ?3, ?3)",
                params![project.id, chapter, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        // 弧光节点 / 关系阶段 / 大纲节点 / 线程状态历史 / 连续性 Finding 定位。
        insert_character(&db, &project.id, "char-1", "林雷");
        insert_character(&db, &project.id, "char-2", "凯德");
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_character_arcs
                    (id, project_id, character_id, title, premise, initial_belief, initial_goal,
                     inner_flaw, key_challenge, final_state, status, sort_order, created_at, updated_at)
                 VALUES ('arc-1', ?1, 'char-1', '弧光', '', '', '', '', '', '', 'planned', 0, ?2, ?2)",
                params![project.id, now],
            )?;
            conn.execute(
                "INSERT INTO novel_character_arc_nodes
                    (id, project_id, arc_id, title, node_kind, description, chapter_id, scene_id,
                     timeline_event_id, outline_node_id, sort_order, created_at, updated_at)
                 VALUES ('node-1', ?1, 'arc-1', '节点', 'turn', '', ?2, NULL, NULL, NULL, 0, ?3, ?3)",
                params![project.id, chapter, now],
            )?;
            conn.execute(
                "INSERT INTO novel_character_relations
                    (id, project_id, from_character_id, to_character_id, relation_type, description,
                     created_at, updated_at)
                 VALUES ('rel-1', ?1, 'char-1', 'char-2', 'friend', '', ?2, ?2)",
                params![project.id, now],
            )?;
            conn.execute(
                "INSERT INTO novel_relation_stages
                    (id, project_id, relation_id, label, relation_type, change_reason, chapter_id,
                     scene_id, start_event_id, end_event_id, effective_from, effective_to,
                     is_current, sort_order, created_at, updated_at)
                 VALUES ('stage-1', ?1, 'rel-1', '阶段', 'friend', '', ?2, NULL, NULL, NULL, '', '',
                     1, 0, ?3, ?3)",
                params![project.id, chapter, now],
            )?;
            conn.execute(
                "INSERT INTO novel_outline_nodes
                    (id, project_id, parent_id, node_kind, title, summary, status, target_chapter_id,
                     sort_order, created_at, updated_at)
                 VALUES ('outline-1', ?1, NULL, 'beat', '大纲', '', 'planned', ?2, 0, ?3, ?3)",
                params![project.id, chapter, now],
            )?;
            conn.execute(
                "INSERT INTO novel_story_threads
                    (id, project_id, thread_kind, title, description, status, importance,
                     expected_payoff, actual_payoff, created_at, updated_at)
                 VALUES ('thread-1', ?1, 'foreshadow', '伏笔', '', 'planned', 3, '', '', ?2, ?2)",
                params![project.id, now],
            )?;
            conn.execute(
                "INSERT INTO novel_story_thread_status_history
                    (id, project_id, thread_id, from_status, to_status, reason, chapter_id, scene_id,
                     timeline_event_id, changed_at)
                 VALUES ('hist-1', ?1, 'thread-1', 'planned', 'planted', '', ?2, NULL, NULL, ?3)",
                params![project.id, chapter, now],
            )?;
            conn.execute(
                "INSERT INTO novel_continuity_findings
                    (id, project_id, rule_id, rule_version, rule_title, source, severity, confidence,
                     title, explanation, target_type, target_id, target_label, scope_chapter_id,
                     scope_scene_id, status, fingerprint, first_seen_at, last_seen_at, status_reason,
                     created_at, updated_at)
                 VALUES ('finding-1', ?1, 'rule-1', 1, '规则', 'deterministic', 'medium', 0.5,
                     '发现', '解释', 'chapter', ?2, '', ?2, NULL, 'new', 'fp-1', ?3, ?3, '', ?3, ?3)",
                params![project.id, chapter, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        let impact = novel_chapter_delete_impact_impl(&db, &project.id, &chapter).unwrap();
        assert_eq!(impact.nulled.review_issues, 1);
        assert_eq!(impact.nulled.review_rounds, 1);
        assert_eq!(impact.nulled.arc_nodes, 1);
        assert_eq!(impact.nulled.relation_stages, 1);
        assert_eq!(impact.nulled.outline_nodes, 1);
        assert_eq!(impact.nulled.thread_status_history, 1);
        assert_eq!(impact.nulled.continuity_finding_scopes, 1);

        novel_chapter_delete_impl(&db, &chapter).unwrap();

        // 行保留，但定位列被置空。
        db.with_conn(|conn| {
            let issue_chapter: Option<String> = conn.query_row(
                "SELECT chapter_id FROM novel_review_issues WHERE id = 'issue-1'",
                [],
                |r| r.get(0),
            ).unwrap();
            assert!(issue_chapter.is_none());
            let round_chapter: Option<String> = conn.query_row(
                "SELECT scope_chapter_id FROM novel_review_rounds WHERE id = 'round-1'",
                [],
                |r| r.get(0),
            ).unwrap();
            assert!(round_chapter.is_none());
            let node_chapter: Option<String> = conn.query_row(
                "SELECT chapter_id FROM novel_character_arc_nodes WHERE id = 'node-1'",
                [],
                |r| r.get(0),
            ).unwrap();
            assert!(node_chapter.is_none());
            let stage_chapter: Option<String> = conn.query_row(
                "SELECT chapter_id FROM novel_relation_stages WHERE id = 'stage-1'",
                [],
                |r| r.get(0),
            ).unwrap();
            assert!(stage_chapter.is_none());
            let outline_chapter: Option<String> = conn.query_row(
                "SELECT target_chapter_id FROM novel_outline_nodes WHERE id = 'outline-1'",
                [],
                |r| r.get(0),
            ).unwrap();
            assert!(outline_chapter.is_none());
            let hist_chapter: Option<String> = conn.query_row(
                "SELECT chapter_id FROM novel_story_thread_status_history WHERE id = 'hist-1'",
                [],
                |r| r.get(0),
            ).unwrap();
            assert!(hist_chapter.is_none());
            let finding_scope: Option<String> = conn.query_row(
                "SELECT scope_chapter_id FROM novel_continuity_findings WHERE id = 'finding-1'",
                [],
                |r| r.get(0),
            ).unwrap();
            assert!(finding_scope.is_none());
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    // 4. 删章节后：弱引用行保留且可识别为失效；Finding 目标 / 证据 / 运行记录仍在。
    #[test]
    fn chapter_delete_keeps_weak_references_but_invalid() {
        let db = memdb();
        let project = novel_project(&db, "弱引用小说");
        let volume = make_volume(&db, &project.id, "第一卷");
        let chapter = make_chapter(&db, &project.id, &volume, "第一章", "正文");
        let now = now_iso();

        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_story_threads
                    (id, project_id, thread_kind, title, description, status, importance,
                     expected_payoff, actual_payoff, created_at, updated_at)
                 VALUES ('thread-1', ?1, 'clue', '线索', '', 'planned', 3, '', '', ?2, ?2)",
                params![project.id, now],
            )?;
            // 指向章节的弱关联。
            conn.execute(
                "INSERT INTO novel_story_thread_links
                    (id, project_id, thread_id, role, target_type, target_id, note, created_at)
                 VALUES ('link-1', ?1, 'thread-1', 'setup', 'chapter', ?2, '', ?3)",
                params![project.id, chapter, now],
            )?;
            // 连续性 Finding 指向已删章节；证据引用章节；运行记录按章节范围。
            conn.execute(
                "INSERT INTO novel_continuity_findings
                    (id, project_id, rule_id, rule_version, rule_title, source, severity, confidence,
                     title, explanation, target_type, target_id, target_label, scope_chapter_id,
                     scope_scene_id, status, fingerprint, first_seen_at, last_seen_at, status_reason,
                     created_at, updated_at)
                 VALUES ('finding-1', ?1, 'rule-1', 1, '规则', 'heuristic', 'medium', 0.5,
                     '发现', '解释', 'chapter', ?2, '', NULL, NULL, 'new', 'fp-w1', ?3, ?3, '', ?3, ?3)",
                params![project.id, chapter, now],
            )?;
            conn.execute(
                "INSERT INTO novel_continuity_finding_evidence
                    (id, project_id, finding_id, ref_type, ref_id, role, label, excerpt, created_at)
                 VALUES ('ev-1', ?1, 'finding-1', 'chapter', ?2, 'evidence', '', '', ?3)",
                params![project.id, chapter, now],
            )?;
            conn.execute(
                "INSERT INTO novel_continuity_runs
                    (id, project_id, scope_kind, scope_id, scope_name, rule_ids_json, source,
                     status, findings_total, new_count, stale_count, error, started_at, ended_at,
                     created_at)
                 VALUES ('run-1', ?1, 'chapter', ?2, '第一章', '[]', 'deterministic',
                     'completed', 1, 1, 0, '', ?3, ?3, ?3)",
                params![project.id, chapter, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        let impact = novel_chapter_delete_impact_impl(&db, &project.id, &chapter).unwrap();
        assert_eq!(impact.weak_invalid.story_thread_links, 1);
        assert_eq!(impact.weak_invalid.story_thread_link_chapters, 1);
        assert_eq!(impact.weak_invalid.continuity_finding_targets, 1);
        assert_eq!(impact.weak_invalid.continuity_evidence, 1);
        assert_eq!(impact.weak_invalid.continuity_runs, 1);

        novel_chapter_delete_impl(&db, &chapter).unwrap();

        // 行仍保留，target_id / ref_id / scope_id 仍指向已删章节（失效可识别）。
        db.with_conn(|conn| {
            let link_target: String = conn.query_row(
                "SELECT target_id FROM novel_story_thread_links WHERE id = 'link-1'",
                [],
                |r| r.get(0),
            ).unwrap();
            assert_eq!(link_target, chapter);
            let finding_target: String = conn.query_row(
                "SELECT target_id FROM novel_continuity_findings WHERE id = 'finding-1'",
                [],
                |r| r.get(0),
            ).unwrap();
            assert_eq!(finding_target, chapter);
            let ev_ref: String = conn.query_row(
                "SELECT ref_id FROM novel_continuity_finding_evidence WHERE id = 'ev-1'",
                [],
                |r| r.get(0),
            ).unwrap();
            assert_eq!(ev_ref, chapter);
            let run_scope: String = conn.query_row(
                "SELECT scope_id FROM novel_continuity_runs WHERE id = 'run-1'",
                [],
                |r| r.get(0),
            ).unwrap();
            assert_eq!(run_scope, chapter);
            Ok::<_, AppError>(())
        })
        .unwrap();

        // 线程快照把该关联标记为 invalid。
        let snapshot = crate::commands::novel_arcs_threads::story_thread_snapshot_impl(&db, &project.id).unwrap();
        let link = snapshot.links.iter().find(|l| l.id == "link-1").unwrap();
        assert!(link.invalid);
    }

    // 5. 删章节后：时间线事件本体与事件关联数量不变。
    #[test]
    fn chapter_delete_keeps_timeline_events_and_links() {
        let db = memdb();
        let project = novel_project(&db, "时间线小说");
        let volume = make_volume(&db, &project.id, "第一卷");
        let chapter = make_chapter(&db, &project.id, &volume, "第一章", "正文");
        insert_character(&db, &project.id, "char-1", "林雷");

        let event = timeline_event_save_impl(&db, &project.id, None, event_draft("事件")).unwrap();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_timeline_event_links
                    (id, project_id, event_id, entity_type, entity_id, role, note, created_at)
                 VALUES ('link-1', ?1, ?2, 'character', 'char-1', 'participant', '', ?3)",
                params![project.id, event.id, now_iso()],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        insert_presentation(&db, &project.id, &event.id, &chapter);

        let events_before = count_table(&db, "SELECT COUNT(*) FROM novel_timeline_events WHERE project_id = ?1", &project.id);
        let links_before = count_table(&db, "SELECT COUNT(*) FROM novel_timeline_event_links WHERE project_id = ?1", &project.id);
        assert_eq!(events_before, 1);
        assert_eq!(links_before, 1);

        novel_chapter_delete_impl(&db, &chapter).unwrap();

        let events_after = count_table(&db, "SELECT COUNT(*) FROM novel_timeline_events WHERE project_id = ?1", &project.id);
        let links_after = count_table(&db, "SELECT COUNT(*) FROM novel_timeline_event_links WHERE project_id = ?1", &project.id);
        assert_eq!(events_after, events_before, "事件本体不得被级联删除");
        assert_eq!(links_after, links_before, "事件关联不得被级联删除");
    }

    // 6. preserved.timelineEvents 与删除后「失去全部呈现的事件」一致。
    #[test]
    fn preserved_timeline_events_match_events_losing_all_presentations() {
        let db = memdb();
        let project = novel_project(&db, "呈现小说");
        let volume = make_volume(&db, &project.id, "第一卷");
        let chapter_a = make_chapter(&db, &project.id, &volume, "第一章", "甲");
        let chapter_b = make_chapter(&db, &project.id, &volume, "第二章", "乙");

        // 事件 A：只在第一章呈现 → 删第一章后失去全部呈现。
        let event_a = timeline_event_save_impl(&db, &project.id, None, event_draft("事件 A")).unwrap();
        insert_presentation(&db, &project.id, &event_a.id, &chapter_a);
        // 事件 B：第一章 + 第二章都有呈现 → 删第一章后仍有呈现。
        let event_b = timeline_event_save_impl(&db, &project.id, None, event_draft("事件 B")).unwrap();
        insert_presentation(&db, &project.id, &event_b.id, &chapter_a);
        insert_presentation(&db, &project.id, &event_b.id, &chapter_b);
        // 事件 C：只在第二章呈现 → 不受第一章删除影响。
        let event_c = timeline_event_save_impl(&db, &project.id, None, event_draft("事件 C")).unwrap();
        insert_presentation(&db, &project.id, &event_c.id, &chapter_b);

        let impact = novel_chapter_delete_impact_impl(&db, &project.id, &chapter_a).unwrap();
        assert_eq!(impact.preserved.timeline_events, 1);
        assert_eq!(impact.preserved.timeline_event_links, 0);

        novel_chapter_delete_impl(&db, &chapter_a).unwrap();

        // 删除后按现存呈现分组：A 已无任何现存呈现，B / C 仍各有呈现。
        let present_events: Vec<String> = db
            .with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT DISTINCT event_id FROM novel_event_presentations WHERE project_id = ?1",
                )?;
                let rows = stmt.query_map(params![project.id], |r| r.get::<_, String>(0))?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(row?);
                }
                Ok::<_, AppError>(out)
            })
            .unwrap();
        assert!(!present_events.contains(&event_a.id), "A 已无任何现存呈现");
        assert!(present_events.contains(&event_b.id));
        assert!(present_events.contains(&event_c.id));
        // 事件本体与关联均保留。
        assert_eq!(
            count_table(&db, "SELECT COUNT(*) FROM novel_timeline_events WHERE project_id = ?1", &project.id),
            3
        );
    }

    // 7. 项目隔离：另一项目的数据不计入；卷删除只影响本卷。
    #[test]
    fn project_and_volume_isolation() {
        let db = memdb();
        let project = novel_project(&db, "项目甲");
        let other = novel_project(&db, "项目乙");
        let volume = make_volume(&db, &project.id, "第一卷");
        let other_volume = make_volume(&db, &other.id, "别项目卷");
        let chapter = make_chapter(&db, &project.id, &volume, "第一章", "");
        // 另一项目自有章节（独立 id），其正文/计数不得混入本项目 impact。
        let other_chapter = make_chapter(&db, &other.id, &other_volume, "别项目章", "别项目正文");

        let impact = novel_chapter_delete_impact_impl(&db, &project.id, &chapter).unwrap();
        assert_eq!(impact.chapter_count, 1);
        assert_eq!(impact.word_count, 0, "别项目章节的 word_count 不计入");

        // 项目甲内第二卷：卷删除 impact 不波及另一卷。
        let other_vol = make_volume(&db, &project.id, "第二卷");
        let other_vol_chapter = make_chapter(&db, &project.id, &other_vol, "另一卷章", "另一卷正文");
        let vol_impact = novel_volume_delete_impact_impl(&db, &project.id, &volume).unwrap();
        assert_eq!(vol_impact.chapter_count, 1);
        let other_vol_impact = novel_volume_delete_impact_impl(&db, &project.id, &other_vol).unwrap();
        assert_eq!(other_vol_impact.chapter_count, 1);
        assert_ne!(other_vol_chapter, chapter);

        // 归属校验：把本项目章节拿到别项目查询必须报错，不能静默 0。
        assert!(novel_chapter_delete_impact_impl(&db, &other.id, &chapter).is_err());
        assert!(novel_chapter_delete_impact_impl(&db, &project.id, &other_chapter).is_err());
        assert!(novel_chapter_delete_impact_impl(&db, &project.id, "no-such-chapter").is_err());
    }

    // 8. 归档项目 impact 可读（真实数字），删除仍被既有断言拒绝。
    #[test]
    fn archived_project_impact_readable_but_delete_rejected() {
        let db = memdb();
        let project = novel_project(&db, "归档小说");
        let volume = make_volume(&db, &project.id, "第一卷");
        let chapter = make_chapter(&db, &project.id, &volume, "第一章", "正文");
        let event = timeline_event_save_impl(&db, &project.id, None, event_draft("事件")).unwrap();
        insert_presentation(&db, &project.id, &event.id, &chapter);

        workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();

        let impact = novel_chapter_delete_impact_impl(&db, &project.id, &chapter).unwrap();
        assert_eq!(impact.cascade.presentations, 1, "归档项目 impact 返回真实数字");
        assert!(novel_chapter_delete_impl(&db, &chapter).is_err(), "归档项目删除仍被拒绝");
    }

    // 9. 查询失败 / 目标不存在不改任何行：前后关键表行数快照比对。
    #[test]
    fn query_failure_does_not_modify_rows() {
        let db = memdb();
        let project = novel_project(&db, "隔离小说");
        let volume = make_volume(&db, &project.id, "第一卷");
        let chapter = make_chapter(&db, &project.id, &volume, "第一章", "正文");

        let tables = [
            "novel_chapters",
            "novel_manuscript_revisions",
            "novel_scene_plans",
            "novel_event_presentations",
            "novel_entity_refs",
            "novel_review_rounds",
            "novel_review_issues",
        ];
        let before: Vec<(String, i64)> = tables
            .iter()
            .map(|t| {
                let count = count_table(&db, &format!("SELECT COUNT(*) FROM {t} WHERE project_id = ?1"), &project.id);
                ((*t).to_string(), count)
            })
            .collect();

        // 目标不存在路径：必须报错。
        let missing = novel_chapter_delete_impact_impl(&db, &project.id, "missing-chapter");
        assert!(missing.is_err());
        // 非小说项目路径。
        let other = workspace_project_save_impl(
            &db, None, "普通项目".into(), "general".into(), None, None, None,
        )
        .unwrap();
        assert!(novel_chapter_delete_impact_impl(&db, &other.id, &chapter).is_err());

        let after: Vec<(String, i64)> = tables
            .iter()
            .map(|t| {
                let count = count_table(&db, &format!("SELECT COUNT(*) FROM {t} WHERE project_id = ?1"), &project.id);
                ((*t).to_string(), count)
            })
            .collect();
        assert_eq!(before, after, "查询失败路径不得改动任何业务行");
    }

    // 10. BEFORE DELETE RAISE(ABORT)：章节 / 卷删除失败时关联全部回滚。
    #[test]
    fn delete_failure_trigger_rolls_back_chapter_and_volume() {
        let db = memdb();
        let project = novel_project(&db, "回滚小说");
        let volume = make_volume(&db, &project.id, "第一卷");
        let chapter = make_chapter(&db, &project.id, &volume, "第一章", "正文");
        revision_create_impl(
            &db,
            &project.id,
            &chapter,
            NovelManuscriptRevisionDraft { source: "manual".into(), note: "s".into() },
        )
        .unwrap();
        let scene = scene_save_impl(&db, &project.id, None, scene_draft(&chapter, "场景", 0)).unwrap();
        let event = timeline_event_save_impl(&db, &project.id, None, event_draft("事件")).unwrap();
        insert_presentation(&db, &project.id, &event.id, &chapter);

        // 章节删除失败触发器。
        db.with_conn(|conn| {
            conn.execute(
                "CREATE TRIGGER rollback_chapter BEFORE DELETE ON novel_chapters
                 BEGIN SELECT RAISE(ABORT, 'boom chapter'); END",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        assert!(novel_chapter_delete_impl(&db, &chapter).is_err());

        // 回滚：章节、快照、场景、呈现全部仍在。
        assert_eq!(count_table(&db, "SELECT COUNT(*) FROM novel_chapters WHERE project_id = ?1", &project.id), 1);
        assert_eq!(count_table(&db, "SELECT COUNT(*) FROM novel_manuscript_revisions WHERE project_id = ?1", &project.id), 1);
        assert_eq!(count_table(&db, "SELECT COUNT(*) FROM novel_scene_plans WHERE project_id = ?1", &project.id), 1);
        assert_eq!(count_table(&db, "SELECT COUNT(*) FROM novel_event_presentations WHERE project_id = ?1", &project.id), 1);
        assert!(db.with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT 1 FROM novel_scene_plans WHERE id = ?1",
                params![scene.id],
                |_| Ok(1),
            )?)
        }).is_ok());

        db.with_conn(|conn| {
            conn.execute("DROP TRIGGER rollback_chapter", [])?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        // 卷删除失败触发器：卷内章节与其关联全部回滚。
        db.with_conn(|conn| {
            conn.execute(
                "CREATE TRIGGER rollback_volume BEFORE DELETE ON novel_volumes
                 BEGIN SELECT RAISE(ABORT, 'boom volume'); END",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        assert!(novel_volume_delete_impl(&db, &volume).is_err());
        assert_eq!(count_table(&db, "SELECT COUNT(*) FROM novel_chapters WHERE project_id = ?1", &project.id), 1);
        assert_eq!(count_table(&db, "SELECT COUNT(*) FROM novel_manuscript_revisions WHERE project_id = ?1", &project.id), 1);
        assert_eq!(count_table(&db, "SELECT COUNT(*) FROM novel_scene_plans WHERE project_id = ?1", &project.id), 1);
        assert_eq!(count_table(&db, "SELECT COUNT(*) FROM novel_event_presentations WHERE project_id = ?1", &project.id), 1);
    }

    // 11. scene_chapter_impact_impl 委托后返回值与 impact 的 scenes/presentations 对齐。
    #[test]
    fn scene_chapter_impact_impl_delegates_to_impact() {
        let db = memdb();
        let project = novel_project(&db, "委托小说");
        let volume = make_volume(&db, &project.id, "第一卷");
        let chapter = make_chapter(&db, &project.id, &volume, "第一章", "正文");
        scene_save_impl(&db, &project.id, None, scene_draft(&chapter, "场景 A", 0)).unwrap();
        scene_save_impl(&db, &project.id, None, scene_draft(&chapter, "场景 B", 1)).unwrap();
        let event = timeline_event_save_impl(&db, &project.id, None, event_draft("事件")).unwrap();
        insert_presentation(&db, &project.id, &event.id, &chapter);

        let impact = novel_chapter_delete_impact_impl(&db, &project.id, &chapter).unwrap();
        let (scenes, presentations) =
            crate::commands::novel_timeline_scene::scene_chapter_impact_impl(&db, &project.id, &chapter)
                .unwrap();
        assert_eq!(scenes, impact.cascade.scenes);
        assert_eq!(presentations, impact.cascade.presentations);
        assert_eq!((scenes, presentations), (2, 1));
    }
}
