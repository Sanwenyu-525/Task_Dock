//! 连续性规则定义、返回模型与数据容器。

use super::*;

pub const CONTINUITY_STATUSES: &[&str] = &["new", "accepted", "dismissed", "fixed", "stale"];
pub const CONTINUITY_SOURCES: &[&str] = &["deterministic", "heuristic", "ai_suggestion"];
pub const CONTINUITY_SEVERITIES: &[&str] = &["high", "medium", "low"];
pub const CONTINUITY_SCOPES: &[&str] = &["book", "chapter", "scene"];
pub const CONTINUITY_TARGET_TYPES: &[&str] = &[
    "thread",
    "timeline_event",
    "scene",
    "presentation",
    "chapter",
];
pub const CONTINUITY_EVIDENCE_TYPES: &[&str] = &[
    "thread",
    "thread_link",
    "chapter",
    "scene",
    "timeline_event",
    "timeline_relation",
    "presentation",
    "worldview",
];
pub(crate) const AI_RULE_ID: &str = "ai.continuity_suggestion";
pub(crate) const AI_RULE_VERSION: i64 = 1;
pub(crate) const MAX_FINDINGS: i64 = 500;
pub(crate) const MAX_EVIDENCE: usize = 10;
pub(crate) const MAX_RUNS: i64 = 200;
pub(crate) const MAX_TEXT: usize = 2000;
pub(crate) const MAX_TITLE: usize = 200;
pub(crate) const MAX_REASON: usize = 500;
pub(crate) const MAX_EXCERPT: usize = 500;

pub(crate) struct RuleDef {
    pub(crate) id: &'static str,
    pub(crate) version: i64,
    pub(crate) title: &'static str,
    pub(crate) source: &'static str,
    pub(crate) severity: &'static str,
    pub(crate) confidence: f64,
    pub(crate) description: &'static str,
}

pub(crate) const RULE_DEFS: &[RuleDef] = &[
    RuleDef {
        id: "thread.resolved_without_actual",
        version: 1,
        title: "已回收线索缺少实际位置",
        source: "deterministic",
        severity: "high",
        confidence: 0.95,
        description: "线索状态为「已回收」，但没有有效的实际回收位置。",
    },
    RuleDef {
        id: "thread.expected_position_reached",
        version: 1,
        title: "预期回收位置已有正文",
        source: "heuristic",
        severity: "medium",
        confidence: 0.55,
        description: "线索仍为未回收状态，但预期章节已有正文或预期场景已写出。",
    },
    RuleDef {
        id: "thread.no_setup_position",
        version: 1,
        title: "线索没有设置位置",
        source: "heuristic",
        severity: "low",
        confidence: 0.4,
        description: "未回收线索没有任何有效的设置位置关联，来源位置不可定位。",
    },
    RuleDef {
        id: "timeline.interval_end_before_start",
        version: 2,
        title: "时间区间结束早于开始",
        source: "deterministic",
        severity: "high",
        confidence: 0.95,
        description: "按登记精度比较公历起止时间。只有结束确定早于开始才报告；带偏移的时刻换算后比较。",
    },
    RuleDef {
        id: interval_time::ORDER_RULE,
        version: 2,
        title: "硬约束顺序与绝对时间冲突",
        source: "deterministic",
        severity: "high",
        confidence: 0.95,
        description: "按登记精度核对早于、晚于硬约束。仅在公历起始时间明确反向或指向同一精确时刻时报告。",
    },
    RuleDef {
        id: "scene.event_location_conflict",
        version: 1,
        title: "场景地点与事件地点不一致",
        source: "heuristic",
        severity: "medium",
        confidence: 0.55,
        description: "场景和其关联事件都填写了地点，但地点不同；需要作者确认是否为有意跨地点。",
    },
    RuleDef {
        id: "presentation.scene_event_not_linked",
        version: 1,
        title: "叙事呈现场景未关联该事件",
        source: "heuristic",
        severity: "low",
        confidence: 0.45,
        description: "事件呈现挂在某场景，但该场景的关联列表没有这个事件。",
    },
    RuleDef {
        id: "event.relative_anchor_missing",
        version: 2,
        title: "相对时间缺少锚点事件",
        source: "deterministic",
        severity: "medium",
        confidence: 0.85,
        description: "time_kind=relative，但没有当前作品中可用且非自身的锚点事件。",
    },
];

pub(crate) fn rule_def(id: &str) -> Option<&'static RuleDef> {
    RULE_DEFS.iter().find(|rule| rule.id == id)
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityRuleInfo {
    pub id: String,
    pub version: i64,
    pub title: String,
    pub source: String,
    pub severity: String,
    pub confidence: f64,
    pub description: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityEvidence {
    pub id: String,
    pub project_id: String,
    pub finding_id: String,
    pub ref_type: String,
    pub ref_id: String,
    pub role: String,
    pub label: String,
    pub excerpt: String,
    pub created_at: String,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityEvidenceDraft {
    pub ref_type: String,
    pub ref_id: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub excerpt: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityHistoryEntry {
    pub id: String,
    pub project_id: String,
    pub finding_id: String,
    pub from_status: String,
    pub to_status: String,
    pub reason: String,
    pub changed_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityFinding {
    pub id: String,
    pub project_id: String,
    pub rule_id: String,
    pub rule_version: i64,
    pub rule_title: String,
    pub source: String,
    pub severity: String,
    pub confidence: f64,
    pub title: String,
    pub explanation: String,
    pub target_type: String,
    pub target_id: String,
    pub target_label: String,
    pub scope_chapter_id: Option<String>,
    pub scope_scene_id: Option<String>,
    pub scope_chapter_title: String,
    pub scope_scene_title: String,
    pub scope_valid: bool,
    pub status: String,
    pub fingerprint: String,
    pub first_seen_at: String,
    pub last_seen_at: String,
    pub status_reason: String,
    pub created_at: String,
    pub updated_at: String,
    pub evidence: Vec<NovelContinuityEvidence>,
    pub history: Vec<NovelContinuityHistoryEntry>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityRun {
    pub id: String,
    pub project_id: String,
    pub scope_kind: String,
    pub scope_id: Option<String>,
    pub scope_name: String,
    pub rule_ids: Vec<String>,
    pub source: String,
    pub status: String,
    pub findings_total: i64,
    pub new_count: i64,
    pub stale_count: i64,
    pub error: String,
    pub started_at: String,
    pub ended_at: String,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuitySummary {
    pub total: i64,
    pub new_count: i64,
    pub accepted: i64,
    pub dismissed: i64,
    pub fixed: i64,
    pub stale: i64,
    pub high: i64,
    pub medium: i64,
    pub low: i64,
    pub last_run_at: String,
    pub last_run_scope: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuitySnapshot {
    pub findings: Vec<NovelContinuityFinding>,
    pub runs: Vec<NovelContinuityRun>,
    pub summary: NovelContinuitySummary,
    pub rules: Vec<NovelContinuityRuleInfo>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityRunResult {
    pub run: NovelContinuityRun,
    pub created_count: i64,
    pub refreshed_count: i64,
    pub stale_count: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityOk {
    pub ok: bool,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelContinuityAiCandidate {
    pub title: String,
    pub explanation: String,
    pub severity: String,
    pub confidence: f64,
    pub target_type: String,
    pub target_id: String,
    #[serde(default)]
    pub scope_chapter_id: Option<String>,
    #[serde(default)]
    pub scope_scene_id: Option<String>,
    #[serde(default)]
    pub evidence: Vec<NovelContinuityEvidenceDraft>,
}

#[derive(Serialize, Clone, Debug)]
pub(crate) struct ChapterInfo {
    pub(crate) title: String,
    pub(crate) words: i64,
}

#[derive(Serialize, Clone, Debug)]
pub(crate) struct SceneInfo {
    pub(crate) title: String,
    pub(crate) chapter_id: String,
    pub(crate) location_id: Option<String>,
    pub(crate) status: String,
}

#[derive(Serialize, Clone, Debug)]
pub(crate) struct EventInfo {
    #[serde(skip_serializing)]
    pub(crate) time_precision: String,
    #[serde(skip_serializing)]
    pub(crate) calendar_ref: String,
    pub(crate) title: String,
    pub(crate) time_kind: String,
    pub(crate) start_value: String,
    pub(crate) end_value: String,
    pub(crate) relative_anchor_event_id: Option<String>,
    pub(crate) location_id: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
pub(crate) struct ThreadInfo {
    pub(crate) title: String,
    pub(crate) status: String,
}

#[derive(Serialize, Clone, Debug)]
pub(crate) struct LinkInfo {
    pub(crate) id: String,
    pub(crate) thread_id: String,
    pub(crate) role: String,
    pub(crate) target_type: String,
    pub(crate) target_id: String,
}

#[derive(Serialize, Clone, Debug)]
pub(crate) struct RelationInfo {
    pub(crate) id: String,
    pub(crate) from_event_id: String,
    pub(crate) to_event_id: String,
    pub(crate) relation_type: String,
    pub(crate) hard_constraint: bool,
}

#[derive(Serialize, Clone, Debug)]
pub(crate) struct PresentationInfo {
    pub(crate) id: String,
    pub(crate) event_id: String,
    pub(crate) chapter_id: String,
    pub(crate) scene_id: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct ContinuityData {
    pub(crate) chapters: HashMap<String, ChapterInfo>,
    pub(crate) scenes: HashMap<String, SceneInfo>,
    pub(crate) events: HashMap<String, EventInfo>,
    pub(crate) threads: HashMap<String, ThreadInfo>,
    pub(crate) links: Vec<LinkInfo>,
    pub(crate) relations: Vec<RelationInfo>,
    pub(crate) presentations: Vec<PresentationInfo>,
    pub(crate) scene_event_links: HashSet<(String, String)>,
    /// Derived live projection; historical structure hash already contains its source relations.
    #[serde(skip_serializing)]
    pub(crate) event_positions: HashMap<String, Vec<(String, Option<String>)>>,
    pub(crate) locations: HashMap<String, String>,
    pub(crate) characters: HashSet<String>,
    pub(crate) plotlines: HashSet<String>,
}

impl ContinuityData {
    pub(crate) fn target_label(&self, target_type: &str, target_id: &str) -> String {
        match target_type {
            "thread" => self
                .threads
                .get(target_id)
                .map(|value| value.title.clone())
                .unwrap_or_else(|| target_id.to_string()),
            "timeline_event" => self
                .events
                .get(target_id)
                .map(|value| value.title.clone())
                .unwrap_or_else(|| target_id.to_string()),
            "scene" => self
                .scenes
                .get(target_id)
                .map(|value| value.title.clone())
                .unwrap_or_else(|| target_id.to_string()),
            "chapter" => self
                .chapters
                .get(target_id)
                .map(|value| value.title.clone())
                .unwrap_or_else(|| target_id.to_string()),
            "presentation" => self
                .presentations
                .iter()
                .find(|value| value.id == target_id)
                .map(|value| {
                    format!(
                        "事件《{}》在章节的呈现",
                        self.events
                            .get(&value.event_id)
                            .map(|event| event.title.as_str())
                            .unwrap_or("未知事件")
                    )
                })
                .unwrap_or_else(|| target_id.to_string()),
            _ => target_id.to_string(),
        }
    }

    pub(crate) fn chapter_scope_for_event(&self, event_id: &str) -> Option<String> {
        self.event_positions.get(event_id)
            .and_then(|positions| positions.first())
            .map(|(chapter_id,_)| chapter_id.clone())
    }

    pub(crate) fn thread_link_valid(&self, link: &LinkInfo) -> bool {
        match link.target_type.as_str() {
            "chapter" => self.chapters.contains_key(&link.target_id),
            "scene" => self.scenes.contains_key(&link.target_id),
            "timeline_event" => self.events.contains_key(&link.target_id),
            "character" => self.characters.contains(&link.target_id),
            "plotline" => self.plotlines.contains(&link.target_id),
            _ => false,
        }
    }

    pub(crate) fn target_exists(&self, target_type: &str, target_id: &str) -> bool {
        match target_type {
            "thread" => self.threads.contains_key(target_id),
            "timeline_event" => self.events.contains_key(target_id),
            "scene" => self.scenes.contains_key(target_id),
            "chapter" => self.chapters.contains_key(target_id),
            "presentation" => self.presentations.iter().any(|item| item.id == target_id),
            _ => false,
        }
    }

    pub(crate) fn evidence_ref_exists(&self, ref_type: &str, ref_id: &str) -> bool {
        match ref_type {
            "thread" => self.threads.contains_key(ref_id),
            "thread_link" => self.links.iter().any(|link| link.id == ref_id),
            "chapter" => self.chapters.contains_key(ref_id),
            "scene" => self.scenes.contains_key(ref_id),
            "timeline_event" => self.events.contains_key(ref_id),
            "timeline_relation" => self.relations.iter().any(|relation| relation.id == ref_id),
            "presentation" => self.presentations.iter().any(|item| item.id == ref_id),
            "worldview" => self.locations.contains_key(ref_id),
            _ => false,
        }
    }
}
