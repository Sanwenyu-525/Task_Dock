//! 出场引用连接内核心；调用方统一持有事务和集合版本。
use super::*;

/// Current chapter references are editable only in the active chapter catalog;
/// the retired manuscript and legacy reference rows remain readable as history.
pub(super) fn ensure_writable_ref_chapter(
    conn: &Connection,
    project: &str,
    chapter: &str,
) -> AppResult<()> {
    if owner_of_chapter(conn, chapter)? != project {
        return Err(AppError::Validation("章节不属于当前项目".into()));
    }
    crate::commands::project_workspace::chapter_merge::ensure_active_chapter_in_conn(conn, project, chapter)
}

#[allow(clippy::too_many_arguments)]
pub fn entity_ref_add_data_in_conn(
    conn: &Connection,
    project_id: String,
    entity_type: String,
    entity_id: String,
    chapter_id: String,
    note: Option<String>,
    appearance_type: Option<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelEntityRef> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let entity_type = validate_enum(&entity_type, "实体类型", ENTITY_TYPES)?;
    let entity_id = entity_id.trim().to_string();
    let chapter_id = chapter_id.trim().to_string();
    if entity_id.is_empty() {
        return Err(AppError::Validation("引用实体不能为空".into()));
    }
    if chapter_id.is_empty() {
        return Err(AppError::Validation("章节不能为空".into()));
    }
    let note = validate_text(
        note.as_deref().unwrap_or(""),
        "引用备注",
        MAX_REF_NOTE_CHARS,
        true,
    )?;
    let appearance_type = normalize_appearance_type(&entity_type, appearance_type.as_deref())?;
    let requested_order = sort_order.map(validate_ref_sort_order).transpose()?;

    let saved_id = (|| -> AppResult<String> {
        ensure_novel_project(conn, &project_id, true)?;
        ensure_writable_ref_chapter(conn, &project_id, &chapter_id)?;
        match entity_type.as_str() {
            "character" => {
                let owner = owner_of_character(conn, &entity_id)?;
                if owner != project_id {
                    return Err(AppError::Validation("人物不属于当前项目".into()));
                }
            }
            "worldview" => {
                let owner = owner_of_worldview(conn, &entity_id)?;
                if owner != project_id {
                    return Err(AppError::Validation("设定不属于当前项目".into()));
                }
            }
            _ => unreachable!("实体类型已由白名单校验"),
        }
        let exists: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM novel_entity_refs
                 WHERE project_id = ?1 AND entity_type = ?2 AND entity_id = ?3 AND chapter_id = ?4",
                params![project_id, entity_type, entity_id, chapter_id],
                |r| r.get(0),
            )
            .optional()?;
        if exists.is_some() {
            return Err(AppError::Conflict("该章节引用已存在".into()));
        }
        // 排序分组必须在写入时就确定：世界观条目按 kind 分组，人物按 entity_type 分组。
        let sort_kind = match entity_type.as_str() {
            "worldview" => Some(kind_of_worldview(conn, &entity_id)?),
            _ => None,
        };
        let order = match requested_order {
            Some(value) => value,
            None => {
                let next =
                    next_ref_sort_order(conn, &chapter_id, &entity_type, sort_kind.as_deref())?;
                if next <= MAX_REF_SORT_ORDER {
                    next
                } else {
                    // 显式最大序号之后仍应能追加；按原相对顺序压实本组，再追加新行。
                    let group = read_ref_group(
                        conn,
                        &project_id,
                        &chapter_id,
                        &entity_type,
                        sort_kind.as_deref(),
                    )?;
                    let order = validate_ref_sort_order(group.len() as i64)?;
                    for (index, row) in group.iter().enumerate() {
                        conn.execute("UPDATE novel_entity_refs SET sort_order=?1 WHERE project_id=?2 AND id=?3",params![index as i64,project_id,row.id])?;
                    }
                    order
                }
            }
        };
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO novel_entity_refs
             (id, project_id, entity_type, entity_id, chapter_id, note,
              appearance_type, sort_order, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                id,
                project_id,
                entity_type,
                entity_id,
                chapter_id,
                note,
                appearance_type,
                order,
                now
            ],
        )?;
        Ok::<String, AppError>(id)
    })();
    let saved_id = saved_id?;

    conn.query_row(
        &format!("{REF_SELECT} WHERE r.id = ?1"),
        params![saved_id],
        row_to_ref,
    )
    .map_err(AppError::from)
}

#[allow(clippy::too_many_arguments)]
pub fn entity_ref_update_data_in_conn(
    conn: &Connection,
    id: &str,
    project_id: &str,
    note: Option<String>,
    appearance_type: Option<String>,
    sort_order: Option<i64>,
) -> AppResult<NovelEntityRef> {
    let id = id.trim();
    if id.is_empty() {
        return Err(AppError::Validation("引用 ID 不能为空".into()));
    }
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    if note.is_none() && appearance_type.is_none() && sort_order.is_none() {
        return Err(AppError::Validation("没有需要更新的字段".into()));
    }

    (|| -> AppResult<()> {
        let (owner, entity_type, entity_id, chapter_id) = ref_scope(conn, id)?;
        if owner != project_id {
            return Err(AppError::Validation("引用不属于当前项目".into()));
        }
        ensure_novel_project(conn, &project_id, true)?;
        // 归属复检：章节/实体被移动到别的项目（理论不可达）时不允许继续写入。
        ensure_writable_ref_chapter(conn, &project_id, &chapter_id)?;
        match entity_type.as_str() {
            "character" => {
                if owner_of_character(conn, &entity_id)? != project_id {
                    return Err(AppError::Validation("人物不属于当前项目".into()));
                }
            }
            "worldview" => {
                if owner_of_worldview(conn, &entity_id)? != project_id {
                    return Err(AppError::Validation("设定不属于当前项目".into()));
                }
            }
            _ => {
                return Err(AppError::Validation("引用实体类型非法".into()));
            }
        }

        let current: (String, String, i64) = conn.query_row(
            "SELECT note, appearance_type, sort_order FROM novel_entity_refs WHERE id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        let (current_note, current_appearance, current_order) = current;
        let next_note = match note {
            Some(value) => validate_text(&value, "引用备注", MAX_REF_NOTE_CHARS, true)?,
            None => current_note,
        };
        let next_appearance = match appearance_type {
            Some(value) => normalize_appearance_type(&entity_type, Some(&value))?,
            None => current_appearance,
        };
        let next_order = match sort_order {
            Some(value) => validate_ref_sort_order(value)?,
            None => current_order,
        };
        conn.execute(
            "UPDATE novel_entity_refs
             SET note = ?2, appearance_type = ?3, sort_order = ?4
             WHERE id = ?1 AND project_id = ?5",
            params![id, next_note, next_appearance, next_order, project_id],
        )?;
        Ok::<(), AppError>(())
    })()?;

    conn.query_row(
        &format!("{REF_SELECT} WHERE r.id = ?1"),
        params![id],
        row_to_ref,
    )
    .map_err(AppError::from)
}

#[allow(clippy::too_many_arguments)]
pub fn entity_ref_delete_data_in_conn(conn: &Connection, id: &str) -> AppResult<()> {
    let (project_id, _, _, chapter_id) = ref_scope(conn, id)?;
    ensure_novel_project(conn, &project_id, true)?;
    ensure_writable_ref_chapter(conn, &project_id, &chapter_id)?;
    // 解绑：只删除引用行，人物/设定/章节全部保留。
    conn.execute("DELETE FROM novel_entity_refs WHERE id = ?1", params![id])?;
    Ok(())
}

#[cfg(test)]
mod merged_chapter_reference_tests {
    use super::*;
    use crate::agent_access::{Principal, Source};
    use crate::commands::project_workspace::{
        novel_chapter_save_impl, novel_chapter_save_content_impl, workspace_project_save_impl,
        chapter_merge::{novel_chapter_merge_preview_impl, novel_chapter_merge_apply_impl, NovelChapterMergeInput},
    };

    #[test]
    fn retired_chapter_references_remain_readable_but_no_current_writes_are_allowed() {
        let db = Db::open_in_memory().unwrap();
        let project = workspace_project_save_impl(&db, None, "Reference merge".into(), "novel".into(), None, None, None).unwrap().id;
        let chapter = |name: &str| novel_chapter_save_impl(&db, None, project.clone(), None, name.into(), None).unwrap().id;
        let target = chapter("Current chapter");
        let source = chapter("Retiring chapter");
        novel_chapter_save_content_impl(&db, &target, "first manuscript".into()).unwrap();
        novel_chapter_save_content_impl(&db, &source, "second manuscript".into()).unwrap();
        let worldview = |name: &str| novel_worldview_save_impl(&db, None, project.clone(), "location".into(), name.into(), String::new(), vec![], None).unwrap().id;
        let location = worldview("Original location");
        let stale_location = worldview("Historical location");
        let actor = Principal::local(Source::Ui);
        let add = |chapter: &str, entity: &str| db.with_transaction(|conn| entity_ref_add_in_conn(
            conn, project.clone(), "worldview".into(), entity.into(), chapter.into(), Some("author evidence".into()), None, None, None, &actor,
        ));
        let original = add(&source, &location).unwrap();
        let merge = NovelChapterMergeInput { target_chapter_id: target.clone(), source_chapter_id: source.clone() };
        let preview = novel_chapter_merge_preview_impl(&db, &project, merge.clone()).unwrap();
        novel_chapter_merge_apply_impl(&db, &project, merge, &preview.preview_hash).unwrap();
        let migrated = db.with_read(|conn| read_entity_ref_in_project(conn, &project, &original.id)).unwrap();
        assert_eq!(migrated.chapter_id, target);
        assert_eq!(migrated.note, "author evidence");
        assert!(add(&source, &stale_location).is_err());
        // Reproduce a legacy incorrect row without changing the production
        // data or weakening merge triggers; old evidence should remain inspectable.
        db.with_transaction(|conn| {
            conn.execute("INSERT INTO novel_entity_refs(id,project_id,entity_type,entity_id,chapter_id,note,appearance_type,sort_order,created_at) VALUES('legacy-ref',?1,'worldview',?2,?3,'historic evidence','',0,'t')", params![project,stale_location,source])?;
            Ok(())
        }).unwrap();
        let state = || db.with_read(|conn| entity_refs_snapshot_in_conn(conn, &project, None, None, None)).unwrap();
        let before = state();
        let legacy = db.with_read(|conn| read_entity_ref_in_project(conn, &project, "legacy-ref")).unwrap();
        assert_eq!(legacy.note, "historic evidence");
        assert!(db.with_transaction(|conn| entity_ref_update_in_conn(conn, "legacy-ref", &project, Some("changed".into()), None, None, None, &actor)).is_err());
        assert!(db.with_transaction(|conn| entity_ref_reorder_in_conn(conn, &project, &source, "worldview", Some("location"), &["legacy-ref".into()], None, &actor)).is_err());
        assert!(db.with_transaction(|conn| entity_ref_delete_in_conn(conn, &project, "legacy-ref", None, &actor)).is_err());
        assert_eq!(state(), before);
        let updated = db.with_transaction(|conn| entity_ref_update_in_conn(conn, &original.id, &project, Some("edited current fact".into()), None, None, None, &actor)).unwrap();
        assert_eq!(updated.note, "edited current fact");
        db.with_transaction(|conn| entity_ref_delete_in_conn(conn, &project, &original.id, None, &actor)).unwrap();
        assert_eq!(db.with_read(|conn| entity_ref_list_in_conn(conn, &project, None, None, Some(&source))).unwrap()[0].id, "legacy-ref");
    }
}