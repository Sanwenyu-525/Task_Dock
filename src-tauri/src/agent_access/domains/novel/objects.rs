//! 小说人物/世界观写入：复用命令层事务核心，统一授权、版本、幂等与 Operation。
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::super::policy::{hide_missing_resource, read_snapshot, resolve_authorized_project};
use super::super::registry::DomainKind;
use super::super::revision::{bump_revision_from, read_revision_snapshot};
use crate::agent_access::store::WriteGuard;
use crate::agent_access::Principal;
use crate::commands::novel_workspace as business;
use crate::db::Db;
use crate::error::{AppError, AppResult};

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveCharacterInput {
    pub id: Option<String>,
    pub name: Option<String>,
    pub aliases: Option<String>,
    pub intro: Option<String>,
    pub appearance: Option<String>,
    pub background: Option<String>,
    pub motivation: Option<String>,
    pub faction: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faction_binding: Option<business::FactionBinding>,
    pub status: Option<String>,
    pub notes: Option<String>,
    pub tags: Option<Vec<String>>,
    pub sort_order: Option<i64>,
    pub expected_revision: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveWorldviewInput {
    pub id: Option<String>,
    pub kind: Option<String>,
    pub name: Option<String>,
    pub description: Option<String>,
    pub tags: Option<Vec<String>>,
    pub sort_order: Option<i64>,
    pub expected_revision: Option<i64>,
}

pub(super) fn check_revision(
    conn: &Connection,
    kind: &str,
    id: Option<&str>,
    before_at: &str,
    expected: Option<i64>,
) -> AppResult<()> {
    let Some(id) = id else {
        if expected.is_some() {
            return Err(AppError::Validation(
                "创建资源不接受 expectedRevision".into(),
            ));
        }
        return Ok(());
    };
    if id.trim().is_empty() {
        return Err(AppError::Validation("更新资源 ID 不能为空".into()));
    }
    let expected =
        expected.ok_or_else(|| AppError::Validation("更新必须提供 expectedRevision".into()))?;
    if read_revision_snapshot(conn, kind, id, before_at)?.revision != expected {
        return Err(AppError::Conflict("版本冲突，请重新读取后提交".into()));
    }
    Ok(())
}

pub(super) fn character_value(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    let row = business::novel_character_get_in_project(conn, project, id)
        .map_err(hide_missing_resource)?;
    let revision = read_revision_snapshot(conn, "novel.character", id, &row.updated_at)?.revision;
    let mut value = json!(row);
    value["revision"] = json!(revision);
    Ok(value)
}

pub(super) fn worldview_value(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    let row = business::novel_worldview_get_in_project(conn, project, id)
        .map_err(hide_missing_resource)?;
    let revision = read_revision_snapshot(conn, "novel.worldview", id, &row.updated_at)?.revision;
    let mut value = json!(row);
    value["revision"] = json!(revision);
    Ok(value)
}

pub fn save_character(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: SaveCharacterInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({ "projectId": project_ref, "input": input });
    super::super::idempotency::execute(
        db,
        principal,
        "novel.character.save",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, kind, id| {
            if kind != "novel.character" {
                return Err(super::super::policy::resource_access_error());
            }
            let project =
                resolve_authorized_project(conn, principal, project_ref, DomainKind::Novel, false)?;
            character_value(conn, &project, id)
        },
        |conn, stacked| {
            let project =
                resolve_authorized_project(conn, principal, project_ref, DomainKind::Novel, true)?;
            let before = input
                .id
                .as_deref()
                .map(|id| {
                    business::novel_character_get_in_project(conn, &project, id)
                        .map_err(hide_missing_resource)
                })
                .transpose()?;
            let before_at = before.as_ref().map_or("", |row| row.updated_at.as_str());
            check_revision(
                conn,
                "novel.character",
                input.id.as_deref(),
                before_at,
                input.expected_revision,
            )?;
            let name = input
                .name
                .or_else(|| before.as_ref().map(|r| r.name.clone()))
                .ok_or_else(|| AppError::Validation("创建人物必须提供 name".into()))?;
            let saved = business::novel_character_save_with_faction_in_conn(
                conn,
                input.id,
                project.clone(),
                name,
                input
                    .aliases
                    .or_else(|| before.as_ref().map(|r| r.aliases.clone()))
                    .unwrap_or_default(),
                input
                    .intro
                    .or_else(|| before.as_ref().map(|r| r.intro.clone()))
                    .unwrap_or_default(),
                input
                    .appearance
                    .or_else(|| before.as_ref().map(|r| r.appearance.clone()))
                    .unwrap_or_default(),
                input
                    .background
                    .or_else(|| before.as_ref().map(|r| r.background.clone()))
                    .unwrap_or_default(),
                input
                    .motivation
                    .or_else(|| before.as_ref().map(|r| r.motivation.clone()))
                    .unwrap_or_default(),
                input
                    .faction
                    .or_else(|| before.as_ref().map(|r| r.faction.clone()))
                    .unwrap_or_default(),
                input
                    .status
                    .or_else(|| before.as_ref().map(|r| r.status.clone()))
                    .unwrap_or_else(|| "unknown".into()),
                input
                    .notes
                    .or_else(|| before.as_ref().map(|r| r.notes.clone()))
                    .unwrap_or_default(),
                input
                    .tags
                    .or_else(|| before.as_ref().map(|r| r.tags.clone()))
                    .unwrap_or_default(),
                input.sort_order,
                input.faction_binding,
            )?;
            let revision = bump_revision_from(
                conn,
                "novel.character",
                &saved.id,
                input.expected_revision,
                principal,
                before_at,
                &saved.updated_at,
                "",
            )?;
            stacked.record_operation(conn, "novel.character", &saved.id)?;
            let mut value = json!(saved);
            value["revision"] = json!(revision);
            Ok(value)
        },
    )
}

pub fn save_worldview(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: SaveWorldviewInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({ "projectId": project_ref, "input": input });
    super::super::idempotency::execute(
        db,
        principal,
        "novel.worldview.save",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, kind, id| {
            if kind != "novel.worldview" {
                return Err(super::super::policy::resource_access_error());
            }
            let project =
                resolve_authorized_project(conn, principal, project_ref, DomainKind::Novel, false)?;
            worldview_value(conn, &project, id)
        },
        |conn, stacked| {
            let project =
                resolve_authorized_project(conn, principal, project_ref, DomainKind::Novel, true)?;
            let before = input
                .id
                .as_deref()
                .map(|id| {
                    business::novel_worldview_get_in_project(conn, &project, id)
                        .map_err(hide_missing_resource)
                })
                .transpose()?;
            let before_at = before.as_ref().map_or("", |row| row.updated_at.as_str());
            check_revision(
                conn,
                "novel.worldview",
                input.id.as_deref(),
                before_at,
                input.expected_revision,
            )?;
            let name = input
                .name
                .or_else(|| before.as_ref().map(|r| r.name.clone()))
                .ok_or_else(|| AppError::Validation("创建设定必须提供 name".into()))?;
            let kind = input
                .kind
                .or_else(|| before.as_ref().map(|r| r.kind.clone()))
                .ok_or_else(|| AppError::Validation("创建设定必须提供 kind".into()))?;
            let saved = business::novel_worldview_save_with_actor_in_conn(
                conn,
                input.id,
                project.clone(),
                kind,
                name,
                input
                    .description
                    .or_else(|| before.as_ref().map(|r| r.description.clone()))
                    .unwrap_or_default(),
                input
                    .tags
                    .or_else(|| before.as_ref().map(|r| r.tags.clone()))
                    .unwrap_or_default(),
                input.sort_order,
                principal,
            )?;
            let revision = bump_revision_from(
                conn,
                "novel.worldview",
                &saved.id,
                input.expected_revision,
                principal,
                before_at,
                &saved.updated_at,
                "",
            )?;
            stacked.record_operation(conn, "novel.worldview", &saved.id)?;
            let mut value = json!(saved);
            value["revision"] = json!(revision);
            Ok(value)
        },
    )
}

pub fn get_character(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    id: &str,
) -> AppResult<serde_json::Value> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Novel, false)?;
        character_value(conn, &project, id)
    })
}

pub fn get_worldview(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    id: &str,
) -> AppResult<serde_json::Value> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Novel, false)?;
        worldview_value(conn, &project, id)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_access::{store::NoGuard, Source};

    fn setup() -> (Db, Principal) {
        let db = Db::open_in_memory().unwrap();
        db.with_conn(|conn| {
            for id in ["a", "b"] {
                conn.execute("INSERT INTO workspace_projects (id,name,kind,status,created_at,updated_at) VALUES (?1,?1,'novel','active','2026-01-01','2026-01-01')", [id])?;
            }
            Ok(())
        }).unwrap();
        (db, Principal::local(Source::Cli))
    }

    #[test]
    fn character_create_patch_and_ui_edit_conflict() {
        let (db, p) = setup();
        let created = save_character(
            &db,
            &p,
            "a",
            serde_json::from_value(json!({
                "name": "角色", "aliases": "旧称", "intro": "简介"
            }))
            .unwrap(),
            "create",
            &NoGuard,
        )
        .unwrap();
        let id = created["id"].as_str().unwrap();
        let revision = created["revision"].as_i64().unwrap();
        let changed = save_character(
            &db,
            &p,
            "a",
            serde_json::from_value(json!({
                "id": id, "name": "改名", "expectedRevision": revision
            }))
            .unwrap(),
            "patch",
            &NoGuard,
        )
        .unwrap();
        assert_eq!(changed["aliases"], "旧称");
        assert_eq!(changed["intro"], "简介");
        assert_eq!(changed["revision"], revision + 1);
        let row = business::novel_character_get_impl(&db, id).unwrap();
        business::novel_character_save_impl(
            &db,
            Some(row.id),
            row.project_id,
            "UI 修改".into(),
            row.aliases,
            row.intro,
            row.appearance,
            row.background,
            row.motivation,
            row.faction,
            row.status,
            row.notes,
            row.tags,
            None,
        )
        .unwrap();
        let err = save_character(
            &db,
            &p,
            "a",
            serde_json::from_value(json!({
                "id": id, "name": "过期 Agent", "expectedRevision": revision + 1
            }))
            .unwrap(),
            "stale",
            &NoGuard,
        )
        .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)));
        assert_eq!(
            business::novel_character_get_impl(&db, id).unwrap().name,
            "UI 修改"
        );
    }

    #[test]
    fn worldview_scope_archived_and_revision_guards() {
        let (db, p) = setup();
        let created = save_worldview(
            &db,
            &p,
            "a",
            serde_json::from_value(json!({
                "kind": "location", "name": "地点", "description": "原设定"
            }))
            .unwrap(),
            "create",
            &NoGuard,
        )
        .unwrap();
        let id = created["id"].as_str().unwrap();
        let revision = created["revision"].as_i64().unwrap();
        let input = || {
            serde_json::from_value(
                json!({ "id": id, "name": "修改", "expectedRevision": revision }),
            )
            .unwrap()
        };
        assert!(matches!(
            save_worldview(&db, &p, "b", input(), "foreign", &NoGuard),
            Err(AppError::Forbidden(_))
        ));
        assert!(save_worldview(
            &db,
            &p,
            "a",
            serde_json::from_value(json!({"id": id, "name": "无版本"})).unwrap(),
            "no-version",
            &NoGuard
        )
        .is_err());
        let changed = save_worldview(&db, &p, "a", input(), "patch", &NoGuard).unwrap();
        assert_eq!(changed["description"], "原设定");
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE workspace_projects SET status='archived' WHERE id='a'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
        assert!(save_worldview(&db, &p, "a", input(), "archived", &NoGuard).is_err());
    }

    #[test]
    fn completion_guard_failure_rolls_back_object_and_revision() {
        struct RejectComplete;
        impl WriteGuard for RejectComplete {
            fn check(&self, _: &Connection) -> AppResult<()> {
                Ok(())
            }
            fn record_operation(&self, _: &Connection, _: &str, _: &str) -> AppResult<()> {
                Ok(())
            }
            fn complete(&self, _: &Connection) -> AppResult<()> {
                Err(AppError::Conflict("执行权已失效".into()))
            }
        }
        let (db, p) = setup();
        assert!(save_character(
            &db,
            &p,
            "a",
            serde_json::from_value(json!({"name":"不应提交"})).unwrap(),
            "rollback",
            &RejectComplete
        )
        .is_err());
        db.with_read(|conn| {
            let rows: i64 = conn.query_row("SELECT COUNT(*) FROM novel_characters", [], |row| row.get(0))?;
            let revisions: i64 = conn.query_row("SELECT COUNT(*) FROM agent_resource_revisions WHERE resource_kind='novel.character'", [], |row| row.get(0))?;
            assert_eq!((rows, revisions), (0, 0));
            Ok(())
        }).unwrap();
    }
}
