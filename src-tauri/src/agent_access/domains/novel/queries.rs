//! 人物、设定与章节引用的领域列表读取，保持分页与授权位于同一快照。
use super::{
    page_window, read_snapshot, resolve_authorized_project, AppResult, Db, DomainKind, Page,
    Principal,
};
use crate::commands::novel_workspace::{
    novel_character_list_with_faction_page_in_conn, novel_entity_ref_list_page_in_conn,
    novel_worldview_list_page_in_conn, NovelCharacter, NovelEntityRef, NovelWorldviewEntry,
};

pub fn list_characters(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    query: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<NovelCharacter>, Page)> {
    list_characters_filtered(db, principal, project_ref, query, None, limit, offset)
}

pub fn list_characters_filtered(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    query: Option<&str>,
    faction_entry_id: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<NovelCharacter>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Novel, false)?;
        let (rows, total) = novel_character_list_with_faction_page_in_conn(
            conn,
            &project,
            query,
            (limit, offset),
            faction_entry_id,
        )?;
        Ok((rows, Page::new(limit, offset, total)))
    })
}

pub fn list_worldview(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    kind: Option<&str>,
    query: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<NovelWorldviewEntry>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Novel, false)?;
        let (rows, total) =
            novel_worldview_list_page_in_conn(conn, &project, kind, query, (limit, offset))?;
        Ok((rows, Page::new(limit, offset, total)))
    })
}

pub fn list_refs(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    entity_type: Option<&str>,
    entity_id: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<NovelEntityRef>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Novel, false)?;
        let (rows, total) = novel_entity_ref_list_page_in_conn(
            conn,
            &project,
            entity_type,
            entity_id,
            (limit, offset),
        )?;
        Ok((rows, Page::new(limit, offset, total)))
    })
}
