//! 章节/卷删除影响的公开 DTO；原字段与序列化名称保持兼容。
use serde::Serialize;

// ── 序列化契约（前后端同一份，字段名不可改）────────────────────────────

/// 永久级联删除（既有 FK CASCADE）影响面。
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NovelDeleteImpactCascade {
    /// 被级联删除的 `novel_manuscript_revisions` 行数。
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
    /// 章节删除后保留、原章节定位失效的本章调研记录。
    pub chapter_research: i64,
    /// 随受删场景保留、目标失效的对象调研历史。
    pub object_research_preserved: i64,
    pub pending_beta_feedback: usize,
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
    /// 只参与确认指纹，避免同数量的反馈换了一批后仍执行旧确认。
    #[serde(skip)]
    pub(crate) pending_beta_feedback_ids: Vec<String>,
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
