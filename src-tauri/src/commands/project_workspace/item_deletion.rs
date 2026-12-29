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
    // Older frozen CLI delete receipts did not observe these categories.
    // Missing historical values remain absent, not invented zero counts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue_links_deleted: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visual_links_deleted: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_reviews_deleted: Option<usize>,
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

/// The existing local restore epoch is rotated with portable import/rollback,
/// even for byte-identical data. A pending restore marker must block all new
/// deletion previews and writes until the DB/file replacement has settled.
/// Check presence, not marker validity: malformed markers are unsafe too.
fn deletion_restore_epoch(conn: &Connection) -> AppResult<Option<String>> {
    let pending: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM application_settings WHERE key=?1)",
        [crate::commands::backup::RESTORE_COMMIT_KEY], |row| row.get(0),
    )?;
    if pending {
        return Err(AppError::Conflict("备份恢复尚未完成，请在恢复结束后重新预览事项删除影响".into()));
    }
    let raw: Option<String> = conn.query_row(
        "SELECT value FROM application_settings WHERE key=?1",
        [crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY], |row| row.get(0),
    ).optional()?;
    match raw {
        None => Ok(None),
        Some(value) => {
            let epoch = serde_json::from_str::<String>(&value)
                .map_err(|_| AppError::Conflict("备份恢复代次不可核对，请先检查恢复状态".into()))?;
            if epoch.trim().is_empty() {
                return Err(AppError::Conflict("备份恢复代次不可核对，请先检查恢复状态".into()));
            }
            Ok(Some(epoch))
        }
    }
}

fn collect_impact(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<(ItemDeletePreview, Vec<AffectedItemVersion>)> {
    let restore_epoch = deletion_restore_epoch(conn)?;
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
    digest.update(b"workspace.item.delete/v3\n");
    digest.update(serde_json::to_vec(&restore_epoch)?);
    digest.update(serde_json::to_vec(&(project_id, id))?);
    let root_version: (String, i64) = conn.query_row(
        "SELECT status,revision FROM workspace_projects WHERE id=?1",
        [project_id], |r| Ok((r.get(0)?,r.get(1)?)),
    )?;
    digest.update(b"\nroot");
    digest.update(serde_json::to_vec(&root_version)?);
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
    // Match actual FK/trigger effects, not just rows with a caller-supplied root
    // column. A corrupt cross-project relation must not be silently deleted.
    let issue_links_deleted = hash_scoped_development_rows(conn, project_id, id, &mut digest,
        "collab_issue_item_links", "t.item_id IN (SELECT item_id FROM subtree)",
        "t.workspace_project_id=?2 AND EXISTS(SELECT 1 FROM collab_issues i
           JOIN planning_projects p ON p.id=i.project_id
           WHERE i.id=t.issue_id AND p.workspace_project_id=?2
             AND (i.workspace_project_id='' OR i.workspace_project_id=?2))")?;
    let visual_links_deleted = hash_scoped_development_rows(conn, project_id, id, &mut digest,
        "collab_visual_links", "t.target_kind='workspace_item' AND t.target_id IN (SELECT item_id FROM subtree)",
        "t.workspace_project_id=?2 AND EXISTS(SELECT 1 FROM collab_visual_docs d
           JOIN planning_projects p ON p.id=d.project_id
           WHERE d.id=t.document_id AND p.workspace_project_id=?2
             AND (d.workspace_project_id='' OR d.workspace_project_id=?2))")?;
    let item_reviews_deleted = hash_scoped_development_rows(conn, project_id, id, &mut digest,
        "development_item_reviews", "t.item_id IN (SELECT item_id FROM subtree)",
        "t.workspace_project_id=?2")?;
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
                issue_links_deleted: Some(issue_links_deleted),
                visual_links_deleted: Some(visual_links_deleted),
                item_reviews_deleted: Some(item_reviews_deleted),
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
        "{ITEM_SUBTREE} SELECT id, object_id, item_id, role, note, created_at, updated_at, project_id
         FROM game_content_item_links WHERE item_id IN (SELECT item_id FROM subtree)
         ORDER BY id"
    ))?;
    let mut rows = statement.query(params![id])?;
    let mut count = 0;
    digest.update(b"\ngame_content_item_links");
    while let Some(row) = rows.next()? {
        if row.get::<_, String>(7)? != project_id {
            return Err(AppError::Conflict("事项包含跨项目关联，无法安全删除".into()));
        }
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

/// Static table and predicate pairs from the three known development effects.
/// Hash typed field values with length framing, including non-revisioned link
/// metadata. The result contains counts only, never private review contents.
fn hash_scoped_development_rows(
    conn: &Connection,
    project_id: &str,
    id: &str,
    digest: &mut Sha256,
    table: &str,
    predicate: &str,
    scope: &str,
) -> AppResult<usize> {
    use rusqlite::types::ValueRef;
    let mut statement = conn.prepare(&format!(
        "{ITEM_SUBTREE} SELECT t.*, CASE WHEN {scope} THEN 1 ELSE 0 END
         FROM {table} t WHERE {predicate} ORDER BY t.id"
    ))?;
    let count = statement.column_count() - 1;
    digest.update(b"\n");
    digest.update(table.as_bytes());
    let mut rows = statement.query(params![id, project_id])?;
    let mut total = 0;
    while let Some(row) = rows.next()? {
        if row.get::<_, i64>(count)? != 1 {
            return Err(AppError::Conflict("事项包含跨项目关联，无法安全删除".into()));
        }
        digest.update(b"\nrow");
        for index in 0..count {
            let mut field = |tag: u8, bytes: &[u8]| {
                digest.update([tag]);
                digest.update((bytes.len() as u64).to_le_bytes());
                digest.update(bytes);
            };
            match row.get_ref(index)? {
                ValueRef::Null => field(0, &[]),
                ValueRef::Integer(n) => field(1, &n.to_le_bytes()),
                ValueRef::Real(n) => field(2, &n.to_bits().to_le_bytes()),
                ValueRef::Text(bytes) => field(3, bytes),
                ValueRef::Blob(bytes) => field(4, bytes),
            }
        }
        total += 1;
    }
    Ok(total)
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

#[cfg(test)]
mod development_delete_tests {
    use super::*;
    use rusqlite::types::Value;

    fn fixture() -> Db {
        let db = Db::open_in_memory().unwrap();
        db.with_transaction(|c| {
            c.execute_batch("
              INSERT INTO workspace_projects(id,name,kind,created_at,updated_at) VALUES
                ('item-root','Root','development','t','t'),('item-other','Other','development','t','t');
              INSERT INTO planning_projects(id,name,workspace_project_id,archived,is_active,created_at,updated_at) VALUES
                ('item-plan','Plan','item-root',0,1,'t','t'),('other-plan','Other','item-other',0,1,'t','t');
              UPDATE workspace_projects SET active_plan_id='item-plan' WHERE id='item-root';
              UPDATE workspace_projects SET active_plan_id='other-plan' WHERE id='item-other';
              INSERT INTO workspace_items(id,project_id,parent_id,title,created_at,updated_at) VALUES
                ('item-parent','item-root',NULL,'Parent','t','t'),('item-leaf','item-root',NULL,'Leaf','t','t'),
                ('item-unrelated','item-root',NULL,'Keep','t','t'),('item-out','item-other',NULL,'Outside','t','t');
              INSERT INTO collab_issues(id,project_id,workspace_project_id,kind,title,created_at,updated_at) VALUES
                ('item-issue','item-plan','item-root','bug','Issue','t','t'),
                ('item-foreign-issue','other-plan','item-other','bug','Outside issue','t','t');
              INSERT INTO collab_visual_docs(id,project_id,workspace_project_id,title,kind,source_format,renderer,created_at,updated_at) VALUES
                ('item-visual','item-plan','item-root','Visual','bug_annotation','json','image','t','t');
            ")?;
            Ok(())
        }).unwrap();
        db
    }

    fn sql(db: &Db, text: &str) {
        db.with_transaction(|conn| { conn.execute_batch(text)?; Ok(()) }).unwrap();
    }

    fn preview(db: &Db, id: &str) -> ItemDeletePreview {
        match checked_item_delete_ipc(db, id.into(), ItemDeleteRequest::Preview { project_id:"item-root".into() }).unwrap() {
            ItemDeleteResponse::Preview(value) => value,
            _ => panic!("expected preview"),
        }
    }

    fn confirm(db: &Db, p: &ItemDeletePreview) -> AppResult<ItemDeleteResponse> {
        checked_item_delete_ipc(db, p.target.id.clone(), ItemDeleteRequest::Confirm {
            project_id:p.project_id.clone(), expected_revision:p.target.revision,
            preview_hash:p.preview_hash.clone(), cascade_children:p.impact.descendants_deleted>0,
        })
    }

    fn snapshot(db: &Db) -> Vec<Vec<Vec<Value>>> {
        db.with_read(|conn| {
            let mut result=Vec::new();
            for table in ["workspace_projects","workspace_items","collab_issues","collab_visual_docs",
                "collab_issue_item_links","collab_visual_links","development_item_reviews","game_content_item_links","project_events"] {
                let mut statement=conn.prepare(&format!("SELECT * FROM {table} ORDER BY id"))?;
                let columns=statement.column_count();
                let rows=statement.query_map([],|row| (0..columns).map(|i|row.get(i)).collect::<rusqlite::Result<Vec<Value>>>())?;
                result.push(rows.collect::<rusqlite::Result<Vec<_>>>()?);
            }
            let mut statement=conn.prepare("SELECT * FROM agent_resource_revisions ORDER BY resource_kind,resource_id")?;
            let columns=statement.column_count();
            let rows=statement.query_map([],|row| (0..columns).map(|i|row.get(i)).collect::<rusqlite::Result<Vec<Value>>>())?;
            result.push(rows.collect::<rusqlite::Result<Vec<_>>>()?);
            let mut statement=conn.prepare("SELECT * FROM application_settings ORDER BY key")?;
            let columns=statement.column_count();
            let rows=statement.query_map([],|row| (0..columns).map(|i|row.get(i)).collect::<rusqlite::Result<Vec<Value>>>())?;
            result.push(rows.collect::<rusqlite::Result<Vec<_>>>()?);
            Ok(result)
        }).unwrap()
    }

    #[test]
    fn restore_epoch_invalidates_identical_rows_and_pending_or_malformed_marker_fails_closed() {
        let db=fixture();
        let old=preview(&db,"item-leaf");
        db.with_transaction(|c|{
            c.execute("INSERT INTO application_settings(key,value,updated_at) VALUES (?1,?2,'t')",
                params![crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY,serde_json::to_string("restored-identical")?])?;
            Ok(())
        }).unwrap();
        let fresh=preview(&db,"item-leaf");
        assert_eq!(old.target.revision,fresh.target.revision);
        assert_ne!(old.preview_hash,fresh.preview_hash);
        let before=snapshot(&db);
        assert!(matches!(confirm(&db,&old),Err(AppError::Conflict(_))));
        assert_eq!(snapshot(&db),before);
        for marker in [r#""pending-session""#,"not-json",""] {
            db.with_transaction(|c|{
                c.execute("INSERT INTO application_settings(key,value,updated_at) VALUES (?1,?2,'t')
                    ON CONFLICT(key) DO UPDATE SET value=excluded.value",params![crate::commands::backup::RESTORE_COMMIT_KEY,marker])?;
                Ok(())
            }).unwrap();
            let before=snapshot(&db);
            assert!(matches!(checked_item_delete_ipc(&db,"item-leaf".into(),ItemDeleteRequest::Preview{project_id:"item-root".into()}),Err(AppError::Conflict(_))));
            assert!(matches!(confirm(&db,&fresh),Err(AppError::Conflict(_))));
            assert!(workspace_item_delete_legacy_ipc_impl(&db,"item-leaf").is_err());
            assert_eq!(snapshot(&db),before);
        }
        db.with_transaction(|c|{
            c.execute("DELETE FROM application_settings WHERE key=?1",[crate::commands::backup::RESTORE_COMMIT_KEY])?;
            c.execute("UPDATE application_settings SET value='broken' WHERE key=?1",[crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY])?;
            Ok(())
        }).unwrap();
        let before=snapshot(&db);
        assert!(matches!(checked_item_delete_ipc(&db,"item-leaf".into(),ItemDeleteRequest::Preview{project_id:"item-root".into()}),Err(AppError::Conflict(_))));
        assert!(matches!(confirm(&db,&fresh),Err(AppError::Conflict(_))));
        assert_eq!(snapshot(&db),before);
        db.with_transaction(|c|{
            c.execute("UPDATE application_settings SET value=?1 WHERE key=?2",
                params![serde_json::to_string("settled")?,crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY])?;
            Ok(())
        }).unwrap();
        let settled=preview(&db,"item-leaf");
        assert_ne!(settled.preview_hash,fresh.preview_hash);
        assert!(matches!(confirm(&db,&settled).unwrap(),ItemDeleteResponse::Confirmed(_)));
    }

    #[test]
    fn old_frozen_delete_receipt_does_not_invent_new_impact_counts() {
        let old=serde_json::json!({"id":"historical","projectId":"root","deleted":true,"revision":2,
            "impact":{"descendantsDeleted":1,"gameLinksDeleted":0}});
        let receipt:ItemDeleteResult=serde_json::from_value(old.clone()).unwrap();
        assert_eq!((receipt.impact.issue_links_deleted,receipt.impact.visual_links_deleted,receipt.impact.item_reviews_deleted),(None,None,None));
        assert_eq!(serde_json::to_value(receipt).unwrap(),old);
    }

    #[test]
    fn legacy_leaf_rejects_new_child_and_archived_root_without_writes() {
        let db=fixture();
        let old=preview(&db,"item-parent");
        assert_eq!(old.impact.descendants_deleted,0);
        sql(&db,"INSERT INTO workspace_items(id,project_id,parent_id,title,created_at,updated_at)
          VALUES ('item-child','item-root','item-parent','New child','t','t')");
        let before=snapshot(&db);
        assert!(matches!(workspace_item_delete_legacy_ipc_impl(&db,"item-parent"),Err(AppError::Conflict(_))));
        assert!(matches!(confirm(&db,&old),Err(AppError::Conflict(_))));
        assert_eq!(snapshot(&db),before);
        let leaf=preview(&db,"item-leaf");
        sql(&db,"UPDATE workspace_projects SET status='archived',revision=revision+1 WHERE id='item-root'");
        let before=snapshot(&db);
        assert!(workspace_item_delete_legacy_ipc_impl(&db,"item-leaf").is_err());
        assert!(confirm(&db,&leaf).is_err());
        assert_eq!(snapshot(&db),before);
        sql(&db,"UPDATE workspace_projects SET status='active',revision=revision+1 WHERE id='item-root'");
        let before=snapshot(&db);
        assert!(matches!(confirm(&db,&leaf),Err(AppError::Conflict(_))));
        assert_eq!(snapshot(&db),before);
        workspace_item_delete_legacy_ipc_impl(&db,"item-leaf").unwrap();
        assert!(db.with_read(|c|workspace_item_get_in_conn(c,"item-root","item-leaf")).is_err());
    }

    #[test]
    fn all_three_development_effects_invalidate_preview_and_exact_delete_preserves_sources() {
        let db=fixture();
        for (text,key) in [
            ("INSERT INTO collab_issue_item_links(id,workspace_project_id,issue_id,item_id,relation,created_by,created_at)
              VALUES ('item-issue-link','item-root','item-issue','item-parent','tracked_by','user','t')",1),
            ("INSERT INTO collab_visual_links(id,workspace_project_id,document_id,target_kind,target_id,relation,created_at)
              VALUES ('item-visual-link','item-root','item-visual','workspace_item','item-parent','related','t')",2),
            ("INSERT INTO development_item_reviews(id,workspace_project_id,item_id,item_revision,criteria_version,scope_version,code_snapshot,results_json,actor,created_at)
              VALUES ('item-review','item-root','item-parent','1','1','1','fixture','{}','user','t')",3),
        ] {
            let old=preview(&db,"item-parent");
            sql(&db,text);
            let before=snapshot(&db);
            assert!(matches!(confirm(&db,&old),Err(AppError::Conflict(_))),"{key}");
            assert!(matches!(workspace_item_delete_legacy_ipc_impl(&db,"item-parent"),Err(AppError::Conflict(_))));
            assert_eq!(snapshot(&db),before);
        }
        let old=preview(&db,"item-parent");
        sql(&db,"UPDATE development_item_reviews SET results_json='{\"changed\":true}' WHERE id='item-review'");
        let before=snapshot(&db);
        assert!(matches!(confirm(&db,&old),Err(AppError::Conflict(_))));
        assert_eq!(snapshot(&db),before);
        let exact=preview(&db,"item-parent");
        assert_eq!((exact.impact.issue_links_deleted,exact.impact.visual_links_deleted,exact.impact.item_reviews_deleted),(Some(1),Some(1),Some(1)));
        let ItemDeleteResponse::Confirmed(result)=confirm(&db,&exact).unwrap() else { panic!("expected confirmed") };
        assert_eq!((result.impact.issue_links_deleted,result.impact.visual_links_deleted,result.impact.item_reviews_deleted),(Some(1),Some(1),Some(1)));
        db.with_read(|c|{
            for table in ["collab_issue_item_links","collab_visual_links","development_item_reviews"]{
                assert_eq!(c.query_row(&format!("SELECT count(*) FROM {table}"),[],|r|r.get::<_,i64>(0))?,0);
            }
            assert_eq!(c.query_row("SELECT count(*) FROM collab_issues",[],|r|r.get::<_,i64>(0))?,2);
            assert_eq!(c.query_row("SELECT count(*) FROM collab_visual_docs",[],|r|r.get::<_,i64>(0))?,1);
            assert_eq!(c.query_row("SELECT count(*) FROM workspace_items",[],|r|r.get::<_,i64>(0))?,3);
            Ok(())
        }).unwrap();
    }

    #[test]
    fn cross_root_legacy_link_is_not_disclosed_or_removed() {
        let db=fixture();
        let old=preview(&db,"item-parent");
        // Foreign issue with a forged root claim; actual owner must be checked.
        sql(&db,"INSERT INTO collab_issue_item_links(id,workspace_project_id,issue_id,item_id,relation,created_by,created_at)
          VALUES ('item-cross','item-root','item-foreign-issue','item-parent','tracked_by','user','t')");
        let before=snapshot(&db);
        assert!(matches!(checked_item_delete_ipc(&db,"item-parent".into(),ItemDeleteRequest::Preview{project_id:"item-root".into()}),Err(AppError::Conflict(_))));
        assert!(matches!(confirm(&db,&old),Err(AppError::Conflict(_))));
        assert!(workspace_item_delete_legacy_ipc_impl(&db,"item-parent").is_err());
        assert_eq!(snapshot(&db),before);
    }
}
