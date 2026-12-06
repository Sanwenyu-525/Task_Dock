use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::Connection;

use super::gate;
use super::references::validate_reference;
use super::store::Cursor;
use super::types::{
    GameLifecycleActivity, GameLifecycleEvidence,
    GameLifecycleEvidenceKind::{self, *},
};
use crate::commands::game_workspace::validation::{normalize_optional_id, validate_text};
use crate::error::{AppError, AppResult};

pub(super) struct Input {
    pub kind: GameLifecycleEvidenceKind,
    pub title: String,
    pub details: String,
    pub source: String,
    pub reference_id: Option<String>,
    pub occurred_at: Option<String>,
    pub version: Option<String>,
    pub channel: Option<String>,
    pub rollback_plan: Option<String>,
    pub artifact_ref: Option<String>,
    pub artifact_sha256: Option<String>,
}

pub(super) fn prepare(
    conn: &Connection,
    project_id: &str,
    cursor: &Cursor,
    activity: &GameLifecycleActivity,
    input: Input,
) -> AppResult<GameLifecycleEvidence> {
    if input.kind != Feedback && !gate::requirements_for(cursor.stage).contains(&input.kind) {
        return Err(AppError::Validation(
            "此证据类型不适用于当前研发阶段".into(),
        ));
    }
    let occurred = instant(input.occurred_at.as_deref().unwrap_or(&activity.created_at))?;
    if occurred > instant(&activity.created_at)? {
        return Err(AppError::Validation("证据发生时间不能晚于登记时间".into()));
    }
    let mut row = GameLifecycleEvidence {
        id: uuid::Uuid::new_v4().to_string(),
        stage: cursor.stage,
        iteration: cursor.iteration,
        kind: input.kind,
        title: validate_text(&input.title, "证据标题", 240, false)?,
        details: notes(&input.details, "证据说明", 3000)?,
        source: validate_text(&input.source, "证据来源", 240, false)?,
        reference_id: normalize_optional_id(input.reference_id, "关联记录")?,
        occurred_at: occurred.to_rfc3339_opts(SecondsFormat::AutoSi, true),
        recorded_at: activity.created_at.clone(),
        recorded_by: activity.actor.clone(),
        version: None,
        channel: None,
        rollback_plan: None,
        artifact_ref: None,
        artifact_sha256: None,
        reference_revision: None,
    };
    if row.kind == ReleasePlan {
        row.artifact_ref = Some(validate_text(
            input.artifact_ref.as_deref().unwrap_or_default(),
            "产物引用",
            1024,
            false,
        )?);
        row.version = Some(validate_text(
            input.version.as_deref().unwrap_or_default(),
            "发布版本",
            100,
            false,
        )?);
        row.channel = Some(validate_text(
            input.channel.as_deref().unwrap_or_default(),
            "发布渠道",
            100,
            false,
        )?);
        row.rollback_plan = Some(notes(
            input.rollback_plan.as_deref().unwrap_or_default(),
            "回退方案",
            3000,
        )?);
    } else if input.version.is_some()
        || input.channel.is_some()
        || input.rollback_plan.is_some()
        || input.artifact_ref.is_some()
    {
        return Err(AppError::Validation(
            "版本、渠道、产物引用和回退方案在发布计划中登记".into(),
        ));
    }
    if matches!(row.kind, ReleasePlan | ReleaseReceipt) {
        let digest = input.artifact_sha256.as_deref().unwrap_or_default().trim();
        if digest.len() != 64 || !digest.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(AppError::Validation(
                "产物 SHA-256 必须为 64 位十六进制值".into(),
            ));
        }
        row.artifact_sha256 = Some(digest.to_ascii_lowercase());
    } else if input.artifact_sha256.is_some() {
        return Err(AppError::Validation(
            "产物 SHA-256 仅适用于发布计划或渠道回执".into(),
        ));
    }
    if row.kind == ReleaseReceipt {
        attach_receipt(conn, project_id, cursor, activity, occurred, &mut row)?;
    } else {
        row.reference_revision =
            validate_reference(conn, project_id, row.kind, row.reference_id.as_deref())?;
    }
    Ok(row)
}

fn attach_receipt(
    conn: &Connection,
    project_id: &str,
    cursor: &Cursor,
    activity: &GameLifecycleActivity,
    occurred: DateTime<Utc>,
    receipt: &mut GameLifecycleEvidence,
) -> AppResult<()> {
    let checked = gate::check(conn, project_id, cursor, &activity.created_at)?;
    let (Some(plan), Some(approval)) = (checked.plan, checked.approval) else {
        return Err(AppError::Validation(
            "先完成候选构建和同构建测试的预发审批，再登记发布回执".into(),
        ));
    };
    if receipt.reference_id != plan.reference_id {
        return Err(AppError::Validation(
            "发布回执必须绑定获批计划中的同一个候选构建".into(),
        ));
    }
    if occurred < instant(&approval.created_at)? {
        return Err(AppError::Validation(
            "发布回执的发生时间须在预发审批之后".into(),
        ));
    }
    if receipt.artifact_sha256 != plan.artifact_sha256 {
        return Err(AppError::Validation(
            "渠道包 SHA-256 与已批准的候选包不一致".into(),
        ));
    }
    receipt.artifact_ref = plan.artifact_ref;
    receipt.version = plan.version;
    receipt.channel = plan.channel;
    receipt.reference_revision = Some(approval.revision.to_string());
    Ok(())
}

fn instant(value: &str) -> AppResult<DateTime<Utc>> {
    let value = validate_text(value, "证据时间", 64, false)?;
    DateTime::parse_from_rfc3339(&value)
        .map(|at| at.with_timezone(&Utc))
        .map_err(|_| AppError::Validation("证据时间必须包含时区，使用 RFC3339 格式".into()))
}

pub(super) fn notes(value: &str, field: &str, limit: usize) -> AppResult<String> {
    let value = value.trim();
    if value.is_empty()
        || value.chars().count() > limit
        || value
            .chars()
            .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
    {
        return Err(AppError::Validation(format!(
            "{field}必须包含 1–{limit} 个字符，且不含非法控制字符"
        )));
    }
    Ok(value.into())
}
