//! 确认令牌覆盖两份已保存正文、当前规划、历史影响和资源版本。
use super::*;
use serde_json::{json, Value};

pub(super) struct PreparedMerge {
    pub preview: NovelChapterMergePreview,
    pub target: NovelChapter,
    pub source: NovelChapter,
    pub content: String,
    pub source_scenes: Vec<String>,
    pub next_scene_order: i64,
}

pub(super) fn rows(
    conn: &Connection,
    sql: &str,
    project: &str,
    input: &NovelChapterMergeInput,
) -> AppResult<Vec<Vec<Value>>> {
    let mut stmt = conn.prepare(sql)?;
    let columns = stmt.column_count();
    let mapped = stmt.query_map(
        params![project, input.target_chapter_id, input.source_chapter_id],
        |row| {
            (0..columns)
                .map(|i| {
                    Ok(match row.get_ref(i)? {
                        rusqlite::types::ValueRef::Null => Value::Null,
                        rusqlite::types::ValueRef::Integer(v) => json!(v),
                        rusqlite::types::ValueRef::Real(v) => json!(v),
                        rusqlite::types::ValueRef::Text(v) => json!(String::from_utf8_lossy(v)),
                        rusqlite::types::ValueRef::Blob(_) => {
                            return Err(rusqlite::Error::InvalidQuery)
                        }
                    })
                })
                .collect::<rusqlite::Result<Vec<_>>>()
        },
    )?;
    Ok(mapped.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn chapter_info(
    conn: &Connection,
    project: &str,
    chapter: &NovelChapter,
) -> AppResult<NovelChapterMergeChapter> {
    let volume_title = match chapter.summary.volume_id.as_deref() {
        Some(id) => read_volume_in_project(conn, project, id)?.title,
        None => "未分卷".into(),
    };
    Ok(NovelChapterMergeChapter {
        id: chapter.summary.id.clone(),
        title: chapter.summary.title.clone(),
        volume_title,
        word_count: count_chapter_words(&chapter.content),
    })
}

fn relation_facts(
    conn: &Connection,
    project: &str,
    input: &NovelChapterMergeInput,
) -> AppResult<(NovelChapterMergeImpact, Value, Vec<String>, i64)> {
    let scenes = rows(
        conn,
        "SELECT id,chapter_id,sort_order,updated_at FROM novel_scene_plans
        WHERE project_id=?1 AND chapter_id IN(?2,?3) ORDER BY chapter_id,sort_order,created_at,id",
        project,
        input,
    )?;
    let source_scenes = scenes
        .iter()
        .filter(|r| r[1].as_str() == Some(&input.source_chapter_id))
        .filter_map(|r| r[0].as_str().map(str::to_string))
        .collect::<Vec<_>>();
    let next_order = scenes
        .iter()
        .filter(|r| r[1].as_str() == Some(&input.target_chapter_id))
        .filter_map(|r| r[2].as_i64())
        .max()
        .unwrap_or(-1)
        + 1;
    if scenes.len() > crate::commands::novel_timeline_scene::MAX_SCENES_PER_CHAPTER
        || next_order + source_scenes.len() as i64
            > crate::commands::novel_timeline_scene::MAX_SORT_ORDER + 1
    {
        return Err(AppError::Validation(
            "合章后的场景数量或排序超出上限，请先整理场景".into(),
        ));
    }
    let duplicates: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_event_presentations
        WHERE project_id=?1 AND chapter_id IN(?2,?3)
        GROUP BY event_id,COALESCE(scene_id,'') HAVING COUNT(*)>1)",
        params![project, input.target_chapter_id, input.source_chapter_id],
        |r| r.get(0),
    )?;
    if duplicates {
        return Err(AppError::Validation(
            "两章存在同一事件的重复呈现，请先整理后合章".into(),
        ));
    }
    let outline = rows(
        conn,
        "SELECT id,updated_at FROM novel_outline_nodes
        WHERE project_id=?1 AND target_chapter_id=?3 AND ?2<>?3 ORDER BY id",
        project,
        input,
    )?;
    let issues = rows(conn,"SELECT id,updated_at FROM novel_review_issues WHERE project_id=?1 AND
        (chapter_id IN(?2,?3) OR scene_id IN(SELECT id FROM novel_scene_plans WHERE project_id=?1 AND chapter_id IN(?2,?3))
         OR revision_id IN(SELECT id FROM novel_manuscript_revisions WHERE project_id=?1 AND chapter_id IN(?2,?3))) ORDER BY id",project,input)?;
    let exports = rows(
        conn,
        "SELECT DISTINCT export_id FROM novel_export_chapters
        WHERE project_id=?1 AND chapter_id IN(?2,?3) ORDER BY export_id",
        project,
        input,
    )?;
    let provenance = rows(
        conn,
        "SELECT * FROM novel_chapter_source_provenance
        WHERE project_id=?1 AND chapter_id IN(?2,?3) ORDER BY id",
        project,
        input,
    )?;
    let files = rows(
        conn,
        "SELECT DISTINCT COALESCE(source_file_id,source_label||':'||relative_path)
        FROM novel_chapter_source_provenance WHERE project_id=?1 AND chapter_id IN(?2,?3)",
        project,
        input,
    )?;
    let versions = ["novel.scene", "novel.timeline", "novel.outline"]
        .iter()
        .map(|kind| revision::read_revision_snapshot(conn, kind, project, "").map(|r| r.revision))
        .collect::<AppResult<Vec<_>>>()?;
    let history = rows(
        conn,
        "SELECT id,chapter_id,revision_no,content_sha256 FROM novel_manuscript_revisions
        WHERE project_id=?1 AND chapter_id IN(?2,?3) ORDER BY chapter_id,revision_no",
        project,
        input,
    )?;
    let planning_versions = crate::commands::novel_arcs_threads::scene_reference_versions::capture_location_reference_versions(
        conn, project,
        crate::commands::novel_arcs_threads::scene_reference_versions::LocationReferenceTarget::Chapter(&input.source_chapter_id),
    )?;
    let (entity_refs, thread_links, current_links) =
        current_links::read_current_links(conn, project, input)?;
    let impact = NovelChapterMergeImpact {
        scenes: source_scenes.len(),
        outline_nodes: outline.len(),
        review_issues: issues.len(),
        historical_exports: exports.len(),
        source_files: files.len(),
        entity_refs,
        thread_links,
    };
    Ok((
        impact,
        json!({"scenes":scenes,"outline":outline,"issues":issues,"exports":exports,
        "provenance":provenance,"versions":versions,"history":history,"planningVersions":planning_versions,
        "currentLinks":current_links}),
        source_scenes,
        next_order,
    ))
}

pub(super) fn prepare_merge(
    conn: &Connection,
    project: &str,
    input: &NovelChapterMergeInput,
) -> AppResult<PreparedMerge> {
    ensure_novel_project(conn, project, true)?;
    ensure_active_chapter_in_conn(conn, project, &input.target_chapter_id)?;
    ensure_active_chapter_in_conn(conn, project, &input.source_chapter_id)?;
    let target = read_chapter_in_project(conn, project, &input.target_chapter_id)?;
    let source = read_chapter_in_project(conn, project, &input.source_chapter_id)?;
    let separator = if target.content.is_empty() || source.content.is_empty() {
        ""
    } else {
        "\n\n"
    };
    let size = target
        .content
        .len()
        .saturating_add(separator.len())
        .saturating_add(source.content.len());
    if size > MAX_CHAPTER_CONTENT_BYTES {
        return Err(AppError::Validation("合章正文超过单章 8 MiB 上限".into()));
    }
    let content =
        validate_chapter_body(&format!("{}{separator}{}", target.content, source.content))?;
    let target_info = chapter_info(conn, project, &target)?;
    let source_info = chapter_info(conn, project, &source)?;
    let (impact, facts, source_scenes, next_scene_order) = relation_facts(conn, project, input)?;
    let target_version =
        manuscript::chapter_version(conn, &input.target_chapter_id, &target.summary.updated_at)?;
    let source_version =
        manuscript::chapter_version(conn, &input.source_chapter_id, &source.summary.updated_at)?;
    let preview_hash = idempotency::fingerprint(
        "novel.chapter.merge",
        &json!({
            "projectId":project,"input":input,"target":target.summary,"source":source.summary,
            "targetHash":content_sha256(&target.content),"sourceHash":content_sha256(&source.content),
            "targetVolume":target_info.volume_title,"sourceVolume":source_info.volume_title,
            "targetVersion":target_version,"sourceVersion":source_version,"facts":facts,
        }),
    );
    Ok(PreparedMerge {
        preview: NovelChapterMergePreview {
            preview_hash,
            target: target_info,
            source: source_info,
            result_word_count: count_chapter_words(&content),
            impact,
            separator: separator.into(),
        },
        target,
        source,
        content,
        source_scenes,
        next_scene_order,
    })
}
