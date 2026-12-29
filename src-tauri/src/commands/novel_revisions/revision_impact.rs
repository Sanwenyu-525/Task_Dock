//! Read-only candidate impact analysis. Chapter-level relationships are evidence of
//! association, not proof that a changed line mentions or invalidates a fact.
use super::*;

const MAX_CANDIDATES: usize = 200;
const CANDIDATES_SQL: &str = r#"
WITH chapters AS (
 SELECT c.id,c.title,ROW_NUMBER() OVER (
  ORDER BY c.volume_id IS NULL,v.sort_order,v.created_at,v.id,c.sort_order,c.created_at,c.id
 ) AS ordinal
 FROM novel_active_chapters c
 LEFT JOIN novel_volumes v ON v.id=c.volume_id AND v.project_id=c.project_id
 WHERE c.project_id=?1
),
objects(kind,id,title) AS (
 SELECT 'character',id,name FROM novel_characters WHERE project_id=?1
 UNION ALL SELECT 'worldview',id,name FROM novel_worldview_entries WHERE project_id=?1
 UNION ALL SELECT 'timeline_event',id,title FROM novel_timeline_events WHERE project_id=?1
 UNION ALL SELECT 'plotline',id,name FROM novel_plotlines WHERE project_id=?1
 UNION ALL SELECT 'scene',id,title FROM novel_scene_plans WHERE project_id=?1
 UNION ALL SELECT 'thread',id,title FROM novel_story_threads WHERE project_id=?1
 UNION ALL SELECT 'outline_node',id,title FROM novel_outline_nodes WHERE project_id=?1
),
base_edges(chapter_id,kind,entity_id,ref_kind,ref_id,role) AS (
 SELECT chapter_id,entity_type,entity_id,'entity_ref',id,'' FROM novel_entity_refs WHERE project_id=?1
 UNION ALL SELECT chapter_id,'scene',id,'scene',id,'' FROM novel_scene_plans WHERE project_id=?1
 UNION ALL SELECT s.chapter_id,l.entity_type,l.entity_id,'scene_link',l.id,l.role
   FROM novel_scene_links l JOIN novel_scene_plans s ON s.id=l.scene_id AND s.project_id=l.project_id
   WHERE l.project_id=?1
 UNION ALL SELECT chapter_id,'timeline_event',event_id,'event_presentation',id,''
   FROM novel_event_presentations WHERE project_id=?1
 UNION ALL SELECT target_chapter_id,'outline_node',id,'outline_chapter',id,'' FROM novel_outline_nodes WHERE project_id=?1
 UNION ALL SELECT chapter_id,'character',pov_character_id,'scene_pov',id,'' FROM novel_scene_plans WHERE project_id=?1 AND pov_character_id IS NOT NULL
 UNION ALL SELECT chapter_id,'worldview',location_id,'scene_location',id,'' FROM novel_scene_plans WHERE project_id=?1 AND location_id IS NOT NULL
),
raw_edges AS (
 SELECT * FROM base_edges
 UNION ALL SELECT e.chapter_id,'plotline',l.plotline_id,'outline_plotline',l.id,''
 FROM base_edges e JOIN novel_outline_nodes n ON n.id=e.entity_id AND n.project_id=?1
 JOIN novel_outline_node_plotlines l ON l.node_id=n.id AND l.project_id=n.project_id
 WHERE e.kind='outline_node'
 UNION ALL SELECT e.chapter_id,'worldview',t.location_id,
  CASE e.ref_kind WHEN 'event_presentation' THEN 'event_presentation_location' ELSE 'scene_event_location' END,
  e.ref_id,''
 FROM base_edges e JOIN novel_timeline_events t ON t.id=e.entity_id AND t.project_id=?1
 WHERE e.kind='timeline_event' AND t.location_id IS NOT NULL
),
direct_edges AS (
 SELECT e.* FROM raw_edges e JOIN chapters c ON c.id=e.chapter_id
 JOIN objects o ON o.kind=e.kind AND o.id=e.entity_id
),
edges AS (
 SELECT * FROM direct_edges
 UNION ALL
 SELECT l.target_id,'thread',l.thread_id,'thread_link',l.id,l.role
 FROM novel_story_thread_links l JOIN chapters c ON c.id=l.target_id
 JOIN objects o ON o.kind='thread' AND o.id=l.thread_id
 WHERE l.project_id=?1 AND l.target_type='chapter'
 UNION ALL
 SELECT DISTINCT e.chapter_id,'thread',l.thread_id,'thread_link',l.id,l.role
 FROM novel_story_thread_links l JOIN direct_edges e ON e.kind=l.target_type AND e.entity_id=l.target_id
 JOIN objects o ON o.kind='thread' AND o.id=l.thread_id WHERE l.project_id=?1
),
seeds AS (
 SELECT * FROM edges WHERE chapter_id=?2
),
expanded(kind,entity_id,ref_kind,ref_id,role,source_kind,source_id,source_ref_id) AS (
 SELECT kind,entity_id,ref_kind,ref_id,role,kind,entity_id,ref_id FROM seeds
 UNION
 SELECT 'timeline_event',CASE WHEN r.from_event_id=s.entity_id THEN r.to_event_id ELSE r.from_event_id END,
        'timeline_relation',r.id,r.relation_type,s.kind,s.entity_id,s.ref_id
 FROM seeds s JOIN novel_timeline_event_relations r
  ON r.project_id=?1 AND s.kind='timeline_event' AND (r.from_event_id=s.entity_id OR r.to_event_id=s.entity_id)
 UNION
 SELECT 'timeline_event',CASE WHEN t.id=s.entity_id THEN t.relative_anchor_event_id ELSE t.id END,
        'relative_anchor',t.id,'',s.kind,s.entity_id,s.ref_id
 FROM seeds s JOIN novel_timeline_events t ON t.project_id=?1 AND s.kind='timeline_event'
  AND (t.id=s.entity_id OR t.relative_anchor_event_id=s.entity_id) WHERE t.relative_anchor_event_id IS NOT NULL
)
SELECT DISTINCT x.kind,x.entity_id,o.title,x.ref_kind,x.ref_id,x.role,x.source_kind,x.source_id,x.source_ref_id,
 later.id,later.title,e.ref_kind,e.ref_id,e.role,later.ordinal
FROM expanded x JOIN objects o ON o.kind=x.kind AND o.id=x.entity_id
LEFT JOIN (
 SELECT edges.*,c.ordinal FROM edges JOIN chapters c ON c.id=edges.chapter_id
 WHERE c.ordinal > (SELECT ordinal FROM chapters WHERE id=?2)
) e ON e.kind=x.kind AND e.entity_id=x.entity_id
LEFT JOIN chapters later ON later.id=e.chapter_id
ORDER BY COALESCE(later.ordinal,0),x.kind,x.entity_id,x.ref_kind,x.ref_id,x.source_ref_id,e.ref_id
LIMIT 201
"#;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RevisionImpactCandidate {
    pub kind: String,
    pub entity_id: String,
    pub title: String,
    pub reference_kind: String,
    pub reference_id: String,
    pub role: String,
    pub source_kind: String,
    pub source_id: String,
    pub source_reference_id: String,
    pub later_chapter_id: Option<String>,
    pub later_chapter_title: Option<String>,
    pub later_reference_kind: Option<String>,
    pub later_reference_id: Option<String>,
    pub later_role: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelRevisionImpactPreview {
    pub project_id: String,
    pub chapter_id: String,
    pub from: NovelRevisionDiffEndpoint,
    pub to: NovelRevisionDiffEndpoint,
    pub changed_lines: Vec<NovelRevisionDiffLine>,
    pub candidates: Vec<RevisionImpactCandidate>,
    pub truncated: bool,
    pub coverage: String,
    pub uncertainty: String,
}

pub fn revision_impact_preview_impl(
    db: &Db, project_id: &str, chapter_id: &str, from_revision_id: &str,
    to_revision_id: Option<&str>, expected_from_sha256: &str, expected_to_sha256: &str,
) -> AppResult<NovelRevisionImpactPreview> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = revision_impact_preview_in_conn(&tx, project_id, chapter_id, from_revision_id,
            to_revision_id, expected_from_sha256, expected_to_sha256)?;
        tx.commit()?;
        Ok(result)
    })
}

pub fn revision_impact_preview_in_conn(
    conn: &Connection, project_id: &str, chapter_id: &str, from_revision_id: &str,
    to_revision_id: Option<&str>, expected_from_sha256: &str, expected_to_sha256: &str,
) -> AppResult<NovelRevisionImpactPreview> {
    ensure_novel_project(conn, project_id, false)?;
    let active: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_active_chapters WHERE project_id=?1 AND id=?2)",
        params![project_id, chapter_id], |r| r.get(0))?;
    if !active {
        return Err(AppError::Validation("历史或不存在的章节不可用于当前影响分析".into()));
    }
    let diff = revision_diff_in_conn(conn, project_id, chapter_id, from_revision_id, to_revision_id)?;
    if diff.from.content_sha256 != expected_from_sha256 || diff.to.content_sha256 != expected_to_sha256 {
        return Err(AppError::Validation("版本哈希已变化，请重新对比后再分析".into()));
    }
    let changed_lines: Vec<_> = diff.lines.into_iter().filter(|line| line.kind != "equal").collect();
    let mut candidates = Vec::new();
    if !changed_lines.is_empty() {
        let mut stmt = conn.prepare(CANDIDATES_SQL)?;
        candidates = stmt.query_map(params![project_id, chapter_id], |r| {
            Ok(RevisionImpactCandidate {
                kind:r.get(0)?, entity_id:r.get(1)?, title:r.get(2)?,
                reference_kind:r.get(3)?, reference_id:r.get(4)?, role:r.get(5)?,
                source_kind:r.get(6)?, source_id:r.get(7)?, source_reference_id:r.get(8)?,
                later_chapter_id:r.get(9)?, later_chapter_title:r.get(10)?,
                later_reference_kind:r.get(11)?, later_reference_id:r.get(12)?, later_role:r.get(13)?,
            })
        })?.collect::<Result<Vec<_>, _>>()?;
    }
    let truncated = candidates.len() > MAX_CANDIDATES;
    candidates.truncate(MAX_CANDIDATES);
    let coverage = if diff.from.content_sha256 == diff.to.content_sha256 { "unchanged" }
        else if changed_lines.is_empty() { "hash_changed_without_line_diff" }
        else if truncated { "truncated" }
        else if candidates.is_empty() { "no_link_evidence" }
        else { "chapter_links_only" };
    Ok(NovelRevisionImpactPreview {
        project_id: project_id.into(), chapter_id: chapter_id.into(), from: diff.from, to: diff.to,
        changed_lines, candidates, truncated, coverage: coverage.into(),
        uncertainty: "仅基于当前有效章节的已登记关联及一跳时间关系，均为待核对候选；关联不具备逐行锚点，同名、已删除或未登记关联无法证明，未扫描全文，也不判定事实已变化。".into(),
    })
}
