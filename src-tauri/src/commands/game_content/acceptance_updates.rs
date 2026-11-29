//! 验收阻断编辑及限时豁免创建。

use crate::agents::now_iso;
use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::params;

use super::acceptance_queries::{
    load_acceptance_blocker, load_acceptance_waiver, load_acceptance_waivers,
};
use super::acceptance_types::{
    GameAcceptanceBlocker, GameAcceptanceBlockerInput, GameAcceptanceWaiverInput,
    GameAcceptanceWaiverRecord,
};
use super::acceptance_validation::{acceptance_timestamp, ensure_acceptance_item};
use super::object_queries::ensure_object_linkable;
use super::policy::{
    BLOCKER_SEVERITIES, BLOCKER_STATUSES, MAX_ACCEPTANCE_TIME_CHARS, MAX_BLOCKER_DETAIL_CHARS,
    MAX_BLOCKER_RESOLUTION_CHARS, MAX_BLOCKER_TITLE_CHARS, MAX_WAIVER_APPROVED_BY_CHARS,
    MAX_WAIVER_REASON_CHARS, WAIVER_TARGET_TYPES,
};
use super::test_cases::load_test_case;
use super::validation::{clean_enum, clean_text, optional_id};

pub fn game_content_acceptance_blocker_save_impl(
    db: &Db,
    input: GameAcceptanceBlockerInput,
) -> AppResult<GameAcceptanceBlocker> {
    let project_id = clean_text(Some(input.project_id), "项目 ID", 64, true)?;
    let object_id = clean_text(Some(input.object_id), "对象 ID", 64, true)?;
    let severity = clean_enum(
        &input.severity.trim().to_uppercase(),
        "阻断级别",
        BLOCKER_SEVERITIES,
    )?;
    let title = clean_text(Some(input.title), "阻断标题", MAX_BLOCKER_TITLE_CHARS, true)?;
    let detail = clean_text(
        Some(input.detail),
        "阻断说明",
        MAX_BLOCKER_DETAIL_CHARS,
        false,
    )?;
    let status = clean_enum(
        if input.status.trim().is_empty() {
            "open"
        } else {
            input.status.trim()
        },
        "阻断状态",
        BLOCKER_STATUSES,
    )?;
    let resolution = clean_text(
        Some(input.resolution),
        "解决说明",
        MAX_BLOCKER_RESOLUTION_CHARS,
        false,
    )?;
    if status == "resolved" && resolution.is_empty() {
        return Err(AppError::Validation("解决阻断项时必须填写解决说明".into()));
    }
    let item_id = optional_id(input.item_id);

    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        if let Some(id) = item_id.as_deref() {
            ensure_acceptance_item(conn, &project_id, id)?;
        }
        let now = now_iso();
        let resolved_at = if status == "resolved" {
            Some(now.clone())
        } else {
            None
        };

        if let Some(blocker_id) = optional_id(input.blocker_id.clone()) {
            let current = load_acceptance_blocker(conn, &project_id, &blocker_id)?
                .ok_or_else(|| AppError::NotFound(format!("阻断项不存在: {blocker_id}")))?;
            if current.object_id != object_id {
                return Err(AppError::NotFound("阻断项不属于当前对象".into()));
            }
            let expected = input.expected_revision.ok_or_else(|| {
                AppError::Validation("更新阻断项必须携带 expectedRevision".into())
            })?;
            if current.revision != expected {
                return Err(AppError::Conflict(format!(
                    "阻断项已被修改（当前 revision {}，提交 {}），请刷新后重试",
                    current.revision, expected
                )));
            }
            conn.execute(
                "UPDATE game_acceptance_blockers
                 SET severity = ?1, title = ?2, detail = ?3, item_id = ?4,
                     status = ?5, resolution = ?6, resolved_at = ?7,
                     revision = revision + 1, updated_at = ?8
                 WHERE id = ?9 AND project_id = ?10",
                params![
                    severity,
                    title,
                    detail,
                    item_id,
                    status,
                    resolution,
                    resolved_at,
                    now,
                    blocker_id,
                    project_id
                ],
            )?;
            return load_acceptance_blocker(conn, &project_id, &blocker_id)?
                .ok_or_else(|| AppError::Validation("阻断项更新后无法读回（数据不一致）".into()));
        }

        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO game_acceptance_blockers
             (id, project_id, object_id, severity, title, detail, item_id, status,
              resolution, resolved_at, revision, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1, ?11, ?12)",
            params![
                id,
                project_id,
                object_id,
                severity,
                title,
                detail,
                item_id,
                status,
                resolution,
                resolved_at,
                now,
                now
            ],
        )?;
        load_acceptance_blocker(conn, &project_id, &id)?
            .ok_or_else(|| AppError::Validation("阻断项写入后无法读回（数据不一致）".into()))
    })
}

pub fn game_content_acceptance_waiver_create_impl(
    db: &Db,
    input: GameAcceptanceWaiverInput,
) -> AppResult<GameAcceptanceWaiverRecord> {
    let project_id = clean_text(Some(input.project_id), "项目 ID", 64, true)?;
    let object_id = clean_text(Some(input.object_id), "对象 ID", 64, true)?;
    let target_type = clean_enum(&input.target_type, "豁免对象类型", WAIVER_TARGET_TYPES)?;
    let target_id = clean_text(Some(input.target_id), "豁免对象", 64, true)?;
    let reason = clean_text(
        Some(input.reason),
        "豁免理由",
        MAX_WAIVER_REASON_CHARS,
        true,
    )?;
    let approved_by = clean_text(
        Some(input.approved_by),
        "豁免批准人",
        MAX_WAIVER_APPROVED_BY_CHARS,
        true,
    )?;
    let expires_at = clean_text(
        Some(input.expires_at),
        "豁免到期时间",
        MAX_ACCEPTANCE_TIME_CHARS,
        true,
    )?;
    let now = now_iso();
    let expires = acceptance_timestamp(&expires_at).ok_or_else(|| {
        AppError::Validation(
            "豁免到期时间必须是 RFC3339 时间，例如 2026-12-31T18:00:00+08:00".into(),
        )
    })?;
    let reference = acceptance_timestamp(&now)
        .ok_or_else(|| AppError::Validation("系统时间格式异常".into()))?;
    if expires <= reference {
        return Err(AppError::Validation("豁免到期时间必须晚于当前时间".into()));
    }

    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;

        match target_type.as_str() {
            "test_case" => {
                let case = load_test_case(conn, &project_id, &target_id)?;
                if case.object_id != object_id {
                    return Err(AppError::NotFound("测试用例不属于当前对象".into()));
                }
                if case.status != "active" {
                    return Err(AppError::Validation("只能豁免生效中的测试用例".into()));
                }
                if !case.mandatory {
                    return Err(AppError::Validation("只能豁免强制用例".into()));
                }
            }
            "blocker" => {
                let blocker = load_acceptance_blocker(conn, &project_id, &target_id)?
                    .ok_or_else(|| AppError::NotFound(format!("阻断项不存在: {target_id}")))?;
                if blocker.object_id != object_id {
                    return Err(AppError::NotFound("阻断项不属于当前对象".into()));
                }
                if blocker.status != "open" {
                    return Err(AppError::Validation("只能豁免未解决的阻断项".into()));
                }
                if blocker.severity == "P0" {
                    return Err(AppError::Validation("P0 阻断项不允许豁免".into()));
                }
                if blocker.severity != "P1" {
                    return Err(AppError::Validation(
                        "只有 P1 阻断项需要且允许显式豁免".into(),
                    ));
                }
            }
            _ => return Err(AppError::Validation("未知的豁免对象类型".into())),
        }

        let existing = load_acceptance_waivers(conn, &project_id, &object_id)?;
        if existing.iter().any(|waiver| {
            waiver.active && waiver.target_type == target_type && waiver.target_id == target_id
        }) {
            return Err(AppError::Conflict(
                "该目标已有生效中的豁免，请等其到期或先撤销".into(),
            ));
        }

        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO game_acceptance_waivers
             (id, project_id, object_id, target_type, target_id, reason, approved_by,
              expires_at, revoked_at, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9)",
            params![
                id,
                project_id,
                object_id,
                target_type,
                target_id,
                reason,
                approved_by,
                expires_at,
                now
            ],
        )?;
        load_acceptance_waiver(conn, &project_id, &id)?
            .ok_or_else(|| AppError::Validation("豁免写入后无法读回（数据不一致）".into()))
    })
}
