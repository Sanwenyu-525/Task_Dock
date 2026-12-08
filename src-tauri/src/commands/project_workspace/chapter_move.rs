//! 正文目录移动：以源/目标目录快照确认，同一事务完成移卷和完整排序。
use super::*;
use crate::agent_access::{
    domains::{idempotency, revision},
    Principal, Source,
};
use crate::commands::novel_revisions as review;
use serde_json::json;

mod directory;
mod impact;
use directory::*;
use std::collections::HashMap;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NovelChapterMoveInput {
    pub chapter_id: String,
    #[serde(deserialize_with = "required_nullable_id")]
    pub destination_volume_id: Option<String>,
    pub placement: NovelChapterMovePlacement,
}

fn required_nullable_id<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<String>, D::Error> {
    Option::<String>::deserialize(d)
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum NovelChapterMovePlacement {
    Start {},
    End {},
    Before {
        #[serde(rename = "chapterId")]
        chapter_id: String,
    },
    After {
        #[serde(rename = "chapterId")]
        chapter_id: String,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelChapterMoveLocation {
    pub volume_id: Option<String>,
    pub volume_title: String,
    pub position: usize,
    pub previous_title: Option<String>,
    pub next_title: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelChapterMoveImpact {
    pub outline_nodes: usize,
    pub scenes: usize,
    pub review_issues_leaving_scope: usize,
    pub review_issues_returning_to_scope: usize,
    pub historical_exports: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelChapterMovePreview {
    pub preview_hash: String,
    pub chapter_title: String,
    pub from: NovelChapterMoveLocation,
    pub to: NovelChapterMoveLocation,
    pub impact: NovelChapterMoveImpact,
    pub changed: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelChapterPlacement {
    pub id: String,
    pub volume_id: Option<String>,
    pub sort_order: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelChapterMoveResult {
    pub chapter: NovelChapterSummary,
    pub placements: Vec<NovelChapterPlacement>,
}

struct PreparedMove {
    preview: NovelChapterMovePreview,
    original: Vec<NovelChapterSummary>,
    placements: Vec<NovelChapterPlacement>,
}

fn checked_id(raw: &str) -> AppResult<String> {
    let id = raw.trim();
    if id.is_empty() || id.len() > 200 || id.chars().any(char::is_control) {
        return Err(AppError::Validation("目录移动的资源 ID 非法".into()));
    }
    Ok(id.into())
}

fn normalize_input(mut input: NovelChapterMoveInput) -> AppResult<NovelChapterMoveInput> {
    input.chapter_id = checked_id(&input.chapter_id)?;
    input.destination_volume_id = input
        .destination_volume_id
        .as_deref()
        .map(checked_id)
        .transpose()?;
    match &mut input.placement {
        NovelChapterMovePlacement::Before { chapter_id }
        | NovelChapterMovePlacement::After { chapter_id } => {
            *chapter_id = checked_id(chapter_id)?;
            if *chapter_id == input.chapter_id {
                return Err(AppError::Validation(
                    "目标位置不能引用正在移动的章节".into(),
                ));
            }
        }
        _ => {}
    }
    Ok(input)
}

fn prepare_move(
    conn: &Connection,
    project: &str,
    input: &NovelChapterMoveInput,
) -> AppResult<PreparedMove> {
    ensure_novel_project(conn, project, true)?;
    let chapter = read_chapter_summary_in_project(conn, project, &input.chapter_id)?;
    let from_title = volume_title(conn, project, chapter.volume_id.as_deref())?;
    let to_title = volume_title(conn, project, input.destination_volume_id.as_deref())?;
    let source = read_bucket(conn, project, chapter.volume_id.as_deref())?;
    let same_bucket = chapter.volume_id == input.destination_volume_id;
    let destination = if same_bucket {
        source.clone()
    } else {
        read_bucket(conn, project, input.destination_volume_id.as_deref())?
    };
    let old_index = source
        .iter()
        .position(|row| row.id == chapter.id)
        .ok_or_else(|| AppError::NotFound("章节已不在原目录中".into()))?;
    let mut target = destination
        .iter()
        .filter(|row| row.id != chapter.id)
        .cloned()
        .collect::<Vec<_>>();
    let new_index = insertion_index(&target, &input.placement)?;
    target.insert(new_index, chapter.clone());
    let changed = !same_bucket
        || source
            .iter()
            .map(|row| &row.id)
            .ne(target.iter().map(|row| &row.id));
    let mut result = Vec::new();
    if !same_bucket {
        let remaining = source
            .iter()
            .filter(|row| row.id != chapter.id)
            .cloned()
            .collect::<Vec<_>>();
        result.extend(placements(&remaining, chapter.volume_id.as_deref(), true));
    }
    result.extend(placements(
        &target,
        input.destination_volume_id.as_deref(),
        changed,
    ));
    let (impact, facts) = impact::read_impact(
        conn,
        project,
        &chapter,
        input.destination_volume_id.as_deref(),
    )?;
    let mut original = source.clone();
    if !same_bucket {
        original.extend(destination.clone());
    }
    let versions = directory::read_versions(
        conn,
        project,
        chapter.volume_id.as_deref(),
        input.destination_volume_id.as_deref(),
    )?;
    let hash = idempotency::fingerprint(
        "novel.chapter.move",
        &json!({
            "projectId":project,"input":input,"source":source,"destination":destination,
            "fromVolumeTitle":from_title,"toVolumeTitle":to_title,"facts":facts,"versions":versions,
        }),
    );
    Ok(PreparedMove {
        preview: NovelChapterMovePreview {
            preview_hash: hash,
            chapter_title: chapter.title,
            from: location(&source, old_index, chapter.volume_id, from_title),
            to: location(
                &target,
                new_index,
                input.destination_volume_id.clone(),
                to_title,
            ),
            impact,
            changed,
        },
        original,
        placements: result,
    })
}

pub fn novel_chapter_move_preview_impl(
    db: &Db,
    project_id: &str,
    input: NovelChapterMoveInput,
) -> AppResult<NovelChapterMovePreview> {
    let project = checked_id(project_id)?;
    let input = normalize_input(input)?;
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = prepare_move(&tx, &project, &input)?.preview;
        tx.commit()?;
        Ok(result)
    })
}

pub fn novel_chapter_move_apply_impl(
    db: &Db,
    project_id: &str,
    input: NovelChapterMoveInput,
    preview_hash: &str,
) -> AppResult<NovelChapterMoveResult> {
    let project = checked_id(project_id)?;
    let input = normalize_input(input)?;
    db.with_transaction(|conn| {
        let prepared = prepare_move(conn, &project, &input)?;
        if preview_hash != prepared.preview.preview_hash {
            return Err(AppError::Conflict(
                "章节目录或关联影响已变化，请重新预览后确认移动".into(),
            ));
        }
        if prepared.preview.changed {
            apply_placements(conn, &project, &input, &prepared)?;
        }
        Ok(NovelChapterMoveResult {
            chapter: read_chapter_summary_in_project(conn, &project, &input.chapter_id)?,
            placements: prepared.placements,
        })
    })
}

fn apply_placements(
    conn: &Connection,
    project: &str,
    input: &NovelChapterMoveInput,
    prepared: &PreparedMove,
) -> AppResult<()> {
    let actor = Principal::local(Source::Ui);
    let moved_volume = prepared.preview.from.volume_id != prepared.preview.to.volume_id;
    let reviews = if moved_volume {
        Some(review::capture_review_references(
            conn,
            project,
            review::ReviewReferenceTarget::Chapter(&input.chapter_id),
        )?)
    } else {
        None
    };
    let original = prepared
        .original
        .iter()
        .map(|row| (row.id.as_str(), row))
        .collect::<HashMap<_, _>>();
    for row in &prepared.placements {
        let before = original
            .get(row.id.as_str())
            .ok_or_else(|| AppError::Conflict("章节目录已变化".into()))?;
        if before.volume_id == row.volume_id
            && before.sort_order == row.sort_order
            && row.id != input.chapter_id
        {
            continue;
        }
        // updated_at 是作者所见保存时间；结构变化显式推进资源版本，不伪造正文保存。
        conn.execute(
            "UPDATE novel_chapters SET volume_id=?1,sort_order=?2 WHERE project_id=?3 AND id=?4",
            params![row.volume_id, row.sort_order, project, row.id],
        )?;
        revision::note_ui_write(
            conn,
            "novel.chapter",
            &row.id,
            &before.updated_at,
            &before.updated_at,
        )?;
    }
    if let Some(before) = reviews {
        review::finish_review_chapter_volume_change(conn, before, &actor)?;
    }
    Ok(())
}

#[tauri::command]
pub fn novel_chapter_move_preview(
    db: State<'_, Arc<Db>>,
    project_id: String,
    input: NovelChapterMoveInput,
) -> AppResult<NovelChapterMovePreview> {
    novel_chapter_move_preview_impl(&db, &project_id, input)
}

#[tauri::command]
pub fn novel_chapter_move_apply(
    db: State<'_, Arc<Db>>,
    project_id: String,
    input: NovelChapterMoveInput,
    preview_hash: String,
) -> AppResult<NovelChapterMoveResult> {
    novel_chapter_move_apply_impl(&db, &project_id, input, &preview_hash)
}

#[cfg(test)]
mod tests;
