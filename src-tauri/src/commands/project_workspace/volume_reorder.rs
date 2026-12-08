//! 整卷排序：预览确认完整目录快照，仅原子改写卷的排序字段。
use super::*;
use crate::agent_access::domains::{idempotency, revision};
use serde_json::json;

mod snapshot;
use snapshot::*;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NovelVolumeReorderInput {
    pub volume_id: String,
    pub anchor_volume_id: String,
    pub placement: NovelVolumeReorderPlacement,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NovelVolumeReorderPlacement {
    Before,
    After,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelVolumeReorderLocation {
    pub position: usize,
    pub previous_title: Option<String>,
    pub next_title: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelVolumeReorderPreview {
    pub preview_hash: String,
    pub volume_title: String,
    pub from: NovelVolumeReorderLocation,
    pub to: NovelVolumeReorderLocation,
    pub affected_volumes: usize,
    pub affected_chapters: usize,
    pub historical_exports: usize,
    pub changed: bool,
}

struct PreparedReorder {
    preview: NovelVolumeReorderPreview,
    target: Vec<NovelVolume>,
}

fn checked_id(raw: &str) -> AppResult<String> {
    let id = raw.trim();
    if id.is_empty() || id.len() > 200 || id.chars().any(char::is_control) {
        return Err(AppError::Validation("整卷排序的资源 ID 非法".into()));
    }
    Ok(id.into())
}

fn normalize_input(mut input: NovelVolumeReorderInput) -> AppResult<NovelVolumeReorderInput> {
    input.volume_id = checked_id(&input.volume_id)?;
    input.anchor_volume_id = checked_id(&input.anchor_volume_id)?;
    if input.volume_id == input.anchor_volume_id {
        return Err(AppError::Validation("目标位置不能引用正在移动的卷".into()));
    }
    Ok(input)
}

fn location(rows: &[NovelVolume], index: usize) -> NovelVolumeReorderLocation {
    NovelVolumeReorderLocation {
        position: index + 1,
        previous_title: index.checked_sub(1).map(|i| rows[i].title.clone()),
        next_title: rows.get(index + 1).map(|row| row.title.clone()),
    }
}

fn prepare_reorder(
    conn: &Connection,
    project: &str,
    input: &NovelVolumeReorderInput,
) -> AppResult<PreparedReorder> {
    ensure_novel_project(conn, project, true)?;
    // 先按项目校验两个稳定 ID，跨项目与不存在使用相同的 NotFound。
    read_volume_in_project(conn, project, &input.volume_id)?;
    read_volume_in_project(conn, project, &input.anchor_volume_id)?;
    let original = novel_volume_list_page_in_conn(conn, project, u32::MAX, 0)?.0;
    let old_index = original
        .iter()
        .position(|v| v.id == input.volume_id)
        .ok_or_else(|| AppError::NotFound("卷已不在当前目录中".into()))?;
    let mut target = original
        .iter()
        .filter(|v| v.id != input.volume_id)
        .cloned()
        .collect::<Vec<_>>();
    let anchor = target
        .iter()
        .position(|v| v.id == input.anchor_volume_id)
        .ok_or_else(|| AppError::NotFound("参照卷已不在当前目录中".into()))?;
    let new_index = anchor
        + usize::from(matches!(
            input.placement,
            NovelVolumeReorderPlacement::After
        ));
    target.insert(new_index, original[old_index].clone());
    let facts = read_facts(conn, project)?;
    let (affected_volumes, affected_chapters) = impact(&original, &target, &facts.chapters);
    let hash = idempotency::fingerprint(
        "novel.volume.reorder",
        &json!({
            "projectId": project, "input": input, "volumes": original, "facts": facts,
        }),
    );
    let preview = NovelVolumeReorderPreview {
        preview_hash: hash,
        volume_title: original[old_index].title.clone(),
        from: location(&original, old_index),
        to: location(&target, new_index),
        affected_volumes,
        affected_chapters,
        historical_exports: facts.exports.len(),
        changed: affected_volumes > 0,
    };
    Ok(PreparedReorder { preview, target })
}

pub fn novel_volume_reorder_preview_impl(
    db: &Db,
    project_id: &str,
    input: NovelVolumeReorderInput,
) -> AppResult<NovelVolumeReorderPreview> {
    let project = checked_id(project_id)?;
    let input = normalize_input(input)?;
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let preview = prepare_reorder(&tx, &project, &input)?.preview;
        tx.commit()?;
        Ok(preview)
    })
}

pub fn novel_volume_reorder_apply_impl(
    db: &Db,
    project_id: &str,
    input: NovelVolumeReorderInput,
    preview_hash: &str,
) -> AppResult<NovelVolumeList> {
    let project = checked_id(project_id)?;
    let input = normalize_input(input)?;
    db.with_transaction(|conn| {
        let prepared = prepare_reorder(conn, &project, &input)?;
        if preview_hash != prepared.preview.preview_hash {
            return Err(AppError::Conflict(
                "卷章目录或历史交付已变化，请重新预览后确认排序".into(),
            ));
        }
        if prepared.preview.changed {
            apply_order(conn, &project, &prepared)?;
        }
        Ok(NovelVolumeList {
            volumes: novel_volume_list_page_in_conn(conn, &project, u32::MAX, 0)?.0,
            truncated: false,
        })
    })
}

fn apply_order(conn: &Connection, project: &str, prepared: &PreparedReorder) -> AppResult<()> {
    for (index, volume) in prepared.target.iter().enumerate() {
        let order = index as i64;
        if volume.sort_order == order {
            continue;
        }
        // 与章节目录移动一致，结构变化不伪造作者保存时间。
        conn.execute(
            "UPDATE novel_volumes SET sort_order=?1 WHERE project_id=?2 AND id=?3",
            params![order, project, volume.id],
        )?;
        revision::note_ui_write(
            conn,
            "novel.volume",
            &volume.id,
            &volume.updated_at,
            &volume.updated_at,
        )?;
    }
    Ok(())
}

#[tauri::command]
pub fn novel_volume_reorder_preview(
    db: State<'_, Arc<Db>>,
    project_id: String,
    input: NovelVolumeReorderInput,
) -> AppResult<NovelVolumeReorderPreview> {
    novel_volume_reorder_preview_impl(&db, &project_id, input)
}

#[tauri::command]
pub fn novel_volume_reorder_apply(
    db: State<'_, Arc<Db>>,
    project_id: String,
    input: NovelVolumeReorderInput,
    preview_hash: String,
) -> AppResult<NovelVolumeList> {
    novel_volume_reorder_apply_impl(&db, &project_id, input, &preview_hash)
}

#[cfg(test)]
mod tests;
