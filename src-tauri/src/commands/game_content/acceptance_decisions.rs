//! 验收总览、不可变决定与发布引用创建。

use crate::agents::now_iso;
use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::OptionalExtension;
use rusqlite::{params, Connection};

use super::acceptance_gate::{acceptance_decision_check_in_conn, acceptance_gate_for_conn};
use super::acceptance_queries::{
    latest_approved_design_version, latest_successful_build, load_acceptance_blockers,
    load_acceptance_decision, load_acceptance_decisions, load_acceptance_waivers,
    load_release_refs,
};
use super::acceptance_types::{
    GameAcceptanceDecision, GameAcceptanceDecisionInput, GameAcceptanceOverview, GameReleaseRef,
    GameReleaseRefInput,
};
use super::design_versions::design_version_by_id;
use super::object_queries::{ensure_object_exists, ensure_object_linkable};
use super::policy::{
    ACCEPTANCE_CONCLUSIONS, MAX_ACCEPTANCE_DECIDED_BY_CHARS, MAX_ACCEPTANCE_RATIONALE_CHARS,
    MAX_ACCEPTANCE_SCOPE_CHARS, MAX_ACCEPTANCE_SNAPSHOT_BYTES, MAX_ACCEPTANCE_TIME_CHARS,
    MAX_RELEASE_CHANNEL_CHARS, MAX_RELEASE_NAME_CHARS, MAX_RELEASE_NOTE_CHARS,
    MAX_RELEASE_URL_CHARS,
};
use super::validation::{clean_enum, clean_text};
use super::{
    prepare_artifact_evidence, require_fresh_artifact_evidence_in_conn, ArtifactCheckScope,
};

pub fn game_content_acceptance_overview_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    design_version_id: Option<String>,
    build_id: Option<String>,
) -> AppResult<GameAcceptanceOverview> {
    let _evidence =
        prepare_artifact_evidence(db, project_id, ArtifactCheckScope::Object(object_id), false)?;
    db.with_read(|conn| {
        game_content_acceptance_overview_in_conn(
            conn,
            project_id,
            object_id,
            design_version_id,
            build_id,
        )
    })
}

pub(crate) fn game_content_acceptance_overview_in_conn(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    design_version_id: Option<String>,
    build_id: Option<String>,
) -> AppResult<GameAcceptanceOverview> {
    if conn.is_autocommit() {
        let tx = conn.unchecked_transaction()?;
        let overview = game_content_acceptance_overview_in_conn(
            &tx,
            project_id,
            object_id,
            design_version_id,
            build_id,
        )?;
        tx.commit()?;
        return Ok(overview);
    }
    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目与对象不能为空".into()));
    }
    ensure_game_project(conn, &project_id, false)?;
    ensure_object_exists(conn, &project_id, &object_id)?;

    let explicit_design = design_version_id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let selected_design_version_id = match explicit_design {
        Some(id) => {
            let version = design_version_by_id(conn, &id)?
                .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {id}")))?;
            if version.project_id != project_id || version.object_id != object_id {
                return Err(AppError::NotFound(format!("设计版本不属于当前对象: {id}")));
            }
            if version.status != "approved" {
                return Err(AppError::Validation(
                    "只有已批准的设计版本可以作为验收基线".into(),
                ));
            }
            Some(id)
        }
        None => latest_approved_design_version(conn, &project_id, &object_id)?,
    };

    let explicit_build = build_id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let selected_build_id = match explicit_build {
        Some(id) => {
            let status: Option<String> = conn
                .query_row(
                    "SELECT status FROM game_builds
                     WHERE id = ?1 AND project_id = ?2",
                    params![id, project_id],
                    |row| row.get(0),
                )
                .optional()?;
            let status = status
                .ok_or_else(|| AppError::NotFound(format!("构建不存在或不属于当前项目: {id}")))?;
            if status != "success" {
                return Err(AppError::Validation(
                    "只有成功构建可以作为验收运行载体".into(),
                ));
            }
            Some(id)
        }
        None => latest_successful_build(conn, &project_id)?,
    };

    let gate = match (&selected_design_version_id, &selected_build_id) {
        (Some(design), Some(build)) => Some(acceptance_gate_for_conn(
            conn,
            &project_id,
            &object_id,
            design,
            build,
        )?),
        _ => None,
    };
    let decisions = load_acceptance_decisions(conn, &project_id, &object_id)?;
    let blockers = load_acceptance_blockers(conn, &project_id, &object_id)?;
    let waivers = load_acceptance_waivers(conn, &project_id, &object_id)?;
    let release_refs = load_release_refs(conn, &project_id, &object_id)?;
    Ok(GameAcceptanceOverview {
        selected_design_version_id,
        selected_build_id,
        gate,
        decisions,
        blockers,
        waivers,
        release_refs,
    })
}

pub fn game_content_acceptance_decision_create_impl(
    db: &Db,
    input: GameAcceptanceDecisionInput,
) -> AppResult<GameAcceptanceDecision> {
    let project_id = clean_text(Some(input.project_id), "项目 ID", 64, true)?;
    let object_id = clean_text(Some(input.object_id), "对象 ID", 64, true)?;
    let design_version_id = clean_text(Some(input.design_version_id), "设计版本", 64, true)?;
    let build_id = clean_text(Some(input.build_id), "构建", 64, true)?;
    let conclusion = clean_enum(&input.conclusion, "验收结论", ACCEPTANCE_CONCLUSIONS)?;
    let scope = {
        let scope = clean_text(
            Some(input.scope),
            "验收范围",
            MAX_ACCEPTANCE_SCOPE_CHARS,
            false,
        )?;
        if scope.is_empty() {
            "对象级验收".to_string()
        } else {
            scope
        }
    };
    let rationale = clean_text(
        Some(input.rationale),
        "验收理由",
        MAX_ACCEPTANCE_RATIONALE_CHARS,
        true,
    )?;
    let decided_by = clean_text(
        Some(input.decided_by),
        "决策人",
        MAX_ACCEPTANCE_DECIDED_BY_CHARS,
        true,
    )?;
    let decided_at = {
        let value = clean_text(
            Some(input.decided_at),
            "决策时间",
            MAX_ACCEPTANCE_TIME_CHARS,
            false,
        )?;
        if value.is_empty() {
            now_iso()
        } else {
            value
        }
    };

    let _evidence = prepare_artifact_evidence(
        db,
        &project_id,
        ArtifactCheckScope::Object(&object_id),
        conclusion == "approved",
    )?;
    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        let gate =
            acceptance_gate_for_conn(conn, &project_id, &object_id, &design_version_id, &build_id)?;
        if conclusion == "approved" && !gate.approvable {
            let reasons = if gate.reasons.is_empty() {
                "门禁未通过".to_string()
            } else {
                gate.reasons.join("；")
            };
            return Err(AppError::Validation(format!(
                "门禁未通过，不能批准：{reasons}"
            )));
        }
        if conclusion == "approved" {
            let runs: Vec<_> = gate
                .cases
                .iter()
                .filter_map(|case| case.run_id.clone())
                .collect();
            require_fresh_artifact_evidence_in_conn(
                conn,
                &project_id,
                ArtifactCheckScope::Runs(&runs),
            )?;
        }
        let snapshot_json = serde_json::to_string(&gate)?;
        if snapshot_json.len() > MAX_ACCEPTANCE_SNAPSHOT_BYTES {
            return Err(AppError::Validation(
                "门禁快照超过大小上限，无法记录验收决定".into(),
            ));
        }
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO game_acceptance_decisions
             (id, project_id, object_id, design_version_id, build_id, conclusion,
              gate_status, scope, rationale, decided_by, decided_at,
              gate_snapshot_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                id,
                project_id,
                object_id,
                design_version_id,
                build_id,
                conclusion,
                gate.status,
                scope,
                rationale,
                decided_by,
                decided_at,
                snapshot_json,
                now
            ],
        )?;
        load_acceptance_decision(conn, &project_id, &id)?
            .ok_or_else(|| AppError::Validation("验收决定写入后无法读回（数据不一致）".into()))
    })
}

pub fn game_release_ref_create_impl(
    db: &Db,
    input: GameReleaseRefInput,
) -> AppResult<GameReleaseRef> {
    let project_id = clean_text(Some(input.project_id), "项目 ID", 64, true)?;
    let object_id = clean_text(Some(input.object_id), "对象 ID", 64, true)?;
    let decision_id = clean_text(Some(input.decision_id), "验收决定", 64, true)?;
    let release_name = clean_text(
        Some(input.release_name),
        "发布名称",
        MAX_RELEASE_NAME_CHARS,
        true,
    )?;
    let channel = clean_text(
        Some(input.channel),
        "发布渠道",
        MAX_RELEASE_CHANNEL_CHARS,
        false,
    )?;
    let url = clean_text(Some(input.url), "发布地址", MAX_RELEASE_URL_CHARS, false)?;
    let note = clean_text(Some(input.note), "发布备注", MAX_RELEASE_NOTE_CHARS, false)?;

    let _evidence = prepare_artifact_evidence(
        db,
        &project_id,
        ArtifactCheckScope::Object(&object_id),
        true,
    )?;
    db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        let decision = load_acceptance_decision(conn, &project_id, &decision_id)?
            .ok_or_else(|| AppError::NotFound(format!("验收决定不存在: {decision_id}")))?;
        if decision.object_id != object_id {
            return Err(AppError::NotFound("验收决定不属于当前对象".into()));
        }
        if decision.conclusion != "approved" {
            return Err(AppError::Validation(
                "只有已批准的验收决定可以追加发布引用".into(),
            ));
        }
        let (gate, invalid_reasons) = acceptance_decision_check_in_conn(
            conn,
            &project_id,
            &object_id,
            &decision_id,
            &decision.build_id,
        )?;
        if !invalid_reasons.is_empty() {
            return Err(AppError::Validation(invalid_reasons.join("；")));
        }
        if let Some(gate) = gate {
            let runs: Vec<_> = gate
                .cases
                .iter()
                .filter_map(|case| case.run_id.clone())
                .collect();
            require_fresh_artifact_evidence_in_conn(
                conn,
                &project_id,
                ArtifactCheckScope::Runs(&runs),
            )?;
        }
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO game_release_refs
             (id, project_id, object_id, decision_id, release_name, channel, url, note, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                id,
                project_id,
                object_id,
                decision_id,
                release_name,
                channel,
                url,
                note,
                now
            ],
        )?;
        Ok(GameReleaseRef {
            id,
            project_id,
            object_id,
            decision_id,
            release_name,
            channel,
            url,
            note,
            created_at: now,
        })
    })
}
