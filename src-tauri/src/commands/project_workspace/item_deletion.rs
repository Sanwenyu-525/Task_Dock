//! 桌面与外部入口共用的事项级联删除校验。
use super::*;
use crate::agent_access::{domains::revision::bump_revision_from, Principal};

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ItemDeleteInput {
    pub id: String,
    pub expected_revision: i64,
    pub preview_hash: String,
    pub confirm: bool,
    #[serde(default)]
    pub cascade_children: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemDeleteTarget {
    pub id: String,
    pub title: String,
    pub revision: i64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemDeleteImpact {
    pub descendants_deleted: usize,
    pub game_links_deleted: usize,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemDeletePreview {
    pub project_id: String,
    pub target: ItemDeleteTarget,
    pub impact: ItemDeleteImpact,
    pub preview_hash: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemDeleteResult {
    pub id: String,
    pub project_id: String,
    pub deleted: bool,
    pub revision: i64,
    pub impact: ItemDeleteImpact,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ItemDeleteRequest {
    Preview {
        project_id: String,
    },
    Confirm {
        project_id: String,
        expected_revision: i64,
        preview_hash: String,
        cascade_children: bool,
    },
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum ItemDeleteResponse {
    Preview(ItemDeletePreview),
    Confirmed(ItemDeleteResult),
}

#[tauri::command]
pub fn workspace_item_delete_checked(
    db: State<'_, Arc<Db>>,
    id: String,
    request: ItemDeleteRequest,
) -> AppResult<ItemDeleteResponse> {
    checked_item_delete_ipc(&db, id, request)
}

fn checked_item_delete_ipc(
    db: &Db,
    id: String,
    request: ItemDeleteRequest,
) -> AppResult<ItemDeleteResponse> {
    let actor = Principal::local(crate::agent_access::Source::Ui);
    match request {
        ItemDeleteRequest::Preview { project_id } => {
            let result = crate::agent_access::service::workspace_items::preview_deletion(
                db,
                &actor,
                &project_id,
                &id,
            )?;
            Ok(ItemDeleteResponse::Preview(result))
        }
        ItemDeleteRequest::Confirm {
            project_id,
            expected_revision,
            preview_hash,
            cascade_children,
        } => db.with_transaction(|conn| {
            let project = crate::agent_access::domains::policy::resolve_workspace_project(
                conn,
                &actor,
                &project_id,
                None,
                true,
            )?;
            let input = ItemDeleteInput {
                id,
                expected_revision,
                preview_hash,
                confirm: true,
                cascade_children,
            };
            item_delete_in_conn(conn, &project, &input, &actor).map(ItemDeleteResponse::Confirmed)
        }),
    }
}

struct AffectedItemVersion {
    id: String,
    revision: i64,
    updated_at: String,
}

const ITEM_SUBTREE: &str = "WITH RECURSIVE subtree(item_id) AS (
    SELECT ?1 UNION SELECT w.id FROM workspace_items w JOIN subtree s ON w.parent_id=s.item_id
)";

fn collect_impact(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<(ItemDeletePreview, Vec<AffectedItemVersion>)> {
    let target = workspace_item_get_in_conn(conn, project_id, id)?;
    // 遍历实际外键级联范围。旧数据若存在跨项目父子关系，拒绝继续并避免披露影响详情。
    let mut statement = conn.prepare(&format!(
        "{ITEM_SUBTREE} SELECT {ITEM_COLUMNS} FROM workspace_items WHERE id IN (SELECT item_id FROM subtree)
         ORDER BY id"
    ))?;
    let rows = statement.query_map([id], |row| {
        let mut item = row_to_item(row)?;
        // 指纹包含原始元数据，旧异常值发生变化时也会使确认失效。
        item.metadata_json = row.get("metadata_json")?;
        Ok(item)
    })?;
    let mut digest = Sha256::new();
    digest.update(b"workspace.item.delete/v2\n");
    digest.update(serde_json::to_vec(&(project_id, id))?);
    let mut subtree = Vec::new();
    for row in rows {
        let mut row = row?;
        if row.project_id != project_id {
            return Err(AppError::Conflict(
                "事项包含跨项目子项，无法安全删除".into(),
            ));
        }
        apply_item_revision(conn, &mut row)?;
        digest.update(b"\n");
        digest.update(serde_json::to_vec(&row)?);
        subtree.push(AffectedItemVersion {
            id: row.id,
            revision: row.revision,
            updated_at: row.updated_at,
        });
    }
    let game_links_deleted = hash_game_item_links(conn, project_id, id, &mut digest)?;
    Ok((
        ItemDeletePreview {
            project_id: project_id.to_string(),
            target: ItemDeleteTarget {
                id: target.id,
                title: target.title,
                revision: target.revision,
            },
            impact: ItemDeleteImpact {
                descendants_deleted: subtree.len() - 1,
                game_links_deleted,
            },
            preview_hash: format!("{:x}", digest.finalize()),
        },
        subtree,
    ))
}

fn hash_game_item_links(
    conn: &Connection,
    project_id: &str,
    id: &str,
    digest: &mut Sha256,
) -> AppResult<usize> {
    let mut statement = conn.prepare(&format!(
        "{ITEM_SUBTREE} SELECT id, object_id, item_id, role, note, created_at, updated_at
         FROM game_content_item_links WHERE project_id=?2 AND item_id IN (SELECT item_id FROM subtree)
         ORDER BY id"
    ))?;
    let mut rows = statement.query(params![id, project_id])?;
    let mut count = 0;
    digest.update(b"\ngame_content_item_links");
    while let Some(row) = rows.next()? {
        let fields = [
            row.get::<_, String>(0)?,
            row.get(1)?,
            row.get(2)?,
            row.get(3)?,
            row.get(4)?,
            row.get(5)?,
            row.get(6)?,
        ];
        digest.update(b"\n");
        digest.update(serde_json::to_vec(&fields)?);
        count += 1;
    }
    Ok(count)
}

pub(crate) fn item_delete_preview_in_conn(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<ItemDeletePreview> {
    collect_impact(conn, project_id, id).map(|(preview, _)| preview)
}

pub(crate) fn item_delete_in_conn(
    conn: &Connection,
    project_id: &str,
    input: &ItemDeleteInput,
    actor: &Principal,
) -> AppResult<ItemDeleteResult> {
    if !input.confirm || input.expected_revision < 0 || input.preview_hash.is_empty() {
        return Err(AppError::Validation(
            "删除事项需要确认及有效的预览版本与指纹".into(),
        ));
    }
    let (preview, subtree) = collect_impact(conn, project_id, input.id.trim())?;
    if input.expected_revision != preview.target.revision
        || input.preview_hash != preview.preview_hash
    {
        return Err(AppError::Conflict(
            "事项或其子项已变化，请重新预览后确认删除".into(),
        ));
    }
    if preview.impact.descendants_deleted > 0 && !input.cascade_children {
        return Err(AppError::Validation(
            "存在子事项，必须明确 cascadeChildren=true".into(),
        ));
    }
    conn.execute(
        "DELETE FROM workspace_items WHERE id=?1 AND project_id=?2",
        params![preview.target.id, project_id],
    )?;
    let now = now_iso();
    let mut root_revision = preview.target.revision;
    for item in subtree {
        let revision = bump_revision_from(
            conn,
            ITEM_REVISION_KIND,
            &item.id,
            Some(item.revision),
            actor,
            &item.updated_at,
            &now,
            "",
        )?;
        if item.id == preview.target.id {
            root_revision = revision;
        }
    }
    Ok(ItemDeleteResult {
        id: preview.target.id,
        project_id: project_id.to_string(),
        deleted: true,
        revision: root_revision,
        impact: preview.impact,
    })
}
