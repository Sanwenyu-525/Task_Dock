//! 角色与场景。

use super::*;

pub(crate) fn character_dto(root_path: &str, character: ComicCharacter) -> AgentComicCharacter {
    AgentComicCharacter {
        id: character.id,
        project_id: character.project_id,
        name: character.name,
        role: character.role,
        description: character.description,
        sort_order: character.sort_order,
        created_at: character.created_at,
        updated_at: character.updated_at,
        reference_image: safe_file_ref(root_path, &character.ref_image_path),
    }
}

pub(crate) fn scene_dto(root_path: &str, scene: ComicScene) -> AgentComicScene {
    AgentComicScene {
        id: scene.id,
        project_id: scene.project_id,
        name: scene.name,
        description: scene.description,
        sort_order: scene.sort_order,
        created_at: scene.created_at,
        updated_at: scene.updated_at,
        reference_image: safe_file_ref(root_path, &scene.ref_image_path),
    }
}

pub fn list_characters(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentComicCharacter>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    let (root, rows, total) = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let root = project_root(conn, &project)?;
        let (rows, total) = comic_character_list_page_in_conn(conn, &project, limit, offset)?;
        Ok((root, rows, total))
    })?;
    let items = rows
        .into_iter()
        .map(|character| character_dto(&root, character))
        .collect();
    Ok((items, Page::new(limit, offset, total)))
}

pub fn get_character(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    character_id: &str,
) -> AppResult<AgentComicCharacter> {
    let id = character_id.trim();
    if id.is_empty() {
        return Err(AppError::Validation("角色 ID 不能为空".into()));
    }
    let (root, character) = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let root = project_root(conn, &project)?;
        let character =
            read_character_in_project(conn, &project, id).map_err(hide_missing_resource)?;
        Ok((root, character))
    })?;
    Ok(character_dto(&root, character))
}

pub fn list_scenes(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentComicScene>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    let (root, rows, total) = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let root = project_root(conn, &project)?;
        let (rows, total) = comic_scene_list_page_in_conn(conn, &project, limit, offset)?;
        Ok((root, rows, total))
    })?;
    let items = rows
        .into_iter()
        .map(|scene| scene_dto(&root, scene))
        .collect();
    Ok((items, Page::new(limit, offset, total)))
}

pub fn get_scene(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    scene_id: &str,
) -> AppResult<AgentComicScene> {
    let id = scene_id.trim();
    if id.is_empty() {
        return Err(AppError::Validation("场景 ID 不能为空".into()));
    }
    let (root, scene) = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let root = project_root(conn, &project)?;
        let scene = read_scene_in_project(conn, &project, id).map_err(hide_missing_resource)?;
        Ok((root, scene))
    })?;
    Ok(scene_dto(&root, scene))
}
