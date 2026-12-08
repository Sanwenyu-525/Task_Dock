//! 测试运行追加及用例快照保留。

use crate::agents::now_iso;
use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::OptionalExtension;
use rusqlite::{params, Connection};
use std::path::Path;

use super::object_queries::{ensure_object_exists, ensure_object_linkable};
use super::policy::{
    MAX_TEST_CASE_SNAPSHOT_BYTES, MAX_TEST_RUNS, MAX_TEST_RUN_ACTUAL_CHARS,
    MAX_TEST_RUN_ENVIRONMENT_CHARS, MAX_TEST_RUN_EXECUTED_BY_CHARS, MAX_TEST_RUN_NOTE_CHARS,
    MAX_TEST_RUN_TIMECODE_CHARS, MAX_TEST_RUN_TIME_CHARS, TEST_RUN_RESULTS, TEST_RUN_SOURCES,
};
use super::test_cases::load_test_case;
use super::test_types::{
    GameContentTestCaseSnapshot, GameContentTestRun, GameContentTestRunInput,
    GameContentTestRunList,
};
use super::validation::{clean_enum, clean_text, optional_id};

const TEST_RUN_SELECT: &str = "SELECT
  r.id, r.project_id, c.object_id, r.case_id, r.case_revision,
  r.design_version_id, dv.version_no, dv.status, r.case_snapshot_json,
  r.build_id, b.id, b.target, b.status, r.result, r.actual_result,
  r.evidence_asset_id, a.name, a.path, r.evidence_timecode, r.source,
  r.executed_by, r.executed_at, r.environment, r.item_id, i.id, i.title, i.status,
  r.note, r.created_at,
  CASE WHEN r.source = 'manual' THEN 'manual'
       WHEN r.source = 'automated' AND er.execution_id IS NOT NULL THEN 'controlled'
       WHEN r.source = 'imported' AND origin.run_id IS NOT NULL THEN 'imported'
       ELSE 'legacy_unverified' END,
  req.request_id, er.executor_id, origin.external_source, origin.external_record_id
FROM game_test_runs r
JOIN game_test_cases c
  ON c.id = r.case_id AND c.project_id = r.project_id
LEFT JOIN game_design_versions dv
  ON dv.id = r.design_version_id AND dv.project_id = r.project_id
LEFT JOIN game_builds b
  ON b.id = r.build_id AND b.project_id = r.project_id
LEFT JOIN game_assets a
  ON a.id = r.evidence_asset_id AND a.project_id = r.project_id
LEFT JOIN workspace_items i
  ON i.id = r.item_id AND i.project_id = r.project_id
LEFT JOIN game_test_run_origins origin ON origin.run_id=r.id AND origin.project_id=r.project_id
LEFT JOIN game_test_execution_receipts er ON er.run_id=r.id AND er.project_id=r.project_id
LEFT JOIN game_test_execution_requests req ON req.id=er.execution_id AND req.project_id=r.project_id";

fn test_run_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<GameContentTestRun> {
    let snapshot_json: String = row.get(8)?;
    let snapshot: GameContentTestCaseSnapshot =
        serde_json::from_str(&snapshot_json).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                8,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })?;
    let build_row_id: Option<String> = row.get(10)?;
    let item_row_id: Option<String> = row.get(24)?;
    let evidence_path: Option<String> = row.get(17)?;
    let evidence_asset_status = evidence_path.as_deref().map(|path| {
        if Path::new(path).exists() {
            "available".to_string()
        } else {
            "missing".to_string()
        }
    });
    Ok(GameContentTestRun {
        artifact_check: None,
        trust: row.get(29)?,
        execution_request_id: row.get(30)?,
        executor_id: row.get(31)?,
        external_source: row.get(32)?,
        external_record_id: row.get(33)?,
        id: row.get(0)?,
        project_id: row.get(1)?,
        object_id: row.get(2)?,
        case_id: row.get(3)?,
        case_title: snapshot.title,
        case_revision: row.get(4)?,
        case_mandatory: snapshot.mandatory,
        design_version_id: row.get(5)?,
        design_version_no: row.get(6)?,
        design_version_status: row.get(7)?,
        build_id: row.get(9)?,
        build_exists: build_row_id.is_some(),
        build_target: row.get(11)?,
        build_status: row.get(12)?,
        result: row.get(13)?,
        actual_result: row.get(14)?,
        evidence_asset_id: row.get(15)?,
        evidence_asset_name: row.get(16)?,
        evidence_asset_path: evidence_path,
        evidence_asset_status,
        evidence_timecode: row.get(18)?,
        source: row.get(19)?,
        executed_by: row.get(20)?,
        executed_at: row.get(21)?,
        environment: row.get(22)?,
        item_id: row.get(23)?,
        item_title: row.get(25)?,
        item_status: row.get(26)?,
        item_exists: item_row_id.is_some(),
        note: row.get(27)?,
        created_at: row.get(28)?,
    })
}

pub(super) fn load_test_run(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
) -> AppResult<GameContentTestRun> {
    conn.query_row(
        &format!("{TEST_RUN_SELECT} WHERE r.project_id = ?1 AND r.id = ?2"),
        params![project_id, run_id],
        test_run_from_row,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("测试运行不存在: {run_id}")))
}

pub fn game_content_test_run_list_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentTestRunList> {
    let mut page = db.with_read(|conn| {
        game_content_test_run_list_in_conn(conn, project_id, object_id, limit, offset)
    })?;
    let ids: Vec<_> = page
        .runs
        .iter()
        .filter(|run| run.trust == "controlled")
        .map(|run| run.id.clone())
        .collect();
    let project_id = project_id.trim();
    let _proof = super::test_execution::prepare_artifact_evidence(
        db,
        project_id,
        super::test_execution::ArtifactCheckScope::Runs(&ids),
        false,
    )?;
    db.with_read(|conn| {
        for run in &mut page.runs {
            if run.trust == "controlled" {
                run.artifact_check = super::test_execution::artifact_evidence_check_in_conn(
                    conn, project_id, &run.id,
                )?;
            }
        }
        Ok(page)
    })
}

pub(crate) fn game_content_test_run_list_in_conn(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentTestRunList> {
    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
    }
    let limit = limit.unwrap_or(100).clamp(1, MAX_TEST_RUNS);
    let offset = offset.unwrap_or(0).max(0);
    {
        ensure_game_project(conn, &project_id, false)?;
        ensure_object_exists(conn, &project_id, &object_id)?;
        let total: i64 = conn.query_row(
            "SELECT COUNT(*)
             FROM game_test_runs r
             JOIN game_test_cases c
               ON c.id = r.case_id AND c.project_id = r.project_id
             WHERE r.project_id = ?1 AND c.object_id = ?2",
            params![project_id, object_id],
            |row| row.get(0),
        )?;
        let mut stmt = conn.prepare(&format!(
            "{TEST_RUN_SELECT}
             WHERE r.project_id = ?1 AND c.object_id = ?2
             ORDER BY r.executed_at DESC, r.created_at DESC, r.id
             LIMIT ?3 OFFSET ?4"
        ))?;
        let runs = stmt
            .query_map(
                params![project_id, object_id, limit, offset],
                test_run_from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(GameContentTestRunList { runs, total })
    }
}

fn ensure_test_item(conn: &Connection, project_id: &str, item_id: &str) -> AppResult<()> {
    let status: Option<String> = conn
        .query_row(
            "SELECT status FROM workspace_items
             WHERE id = ?1 AND project_id = ?2",
            params![item_id, project_id],
            |row| row.get(0),
        )
        .optional()?;
    match status.as_deref() {
        None => Err(AppError::NotFound(format!(
            "事项不存在或不属于当前项目: {item_id}"
        ))),
        Some("archived") => Err(AppError::Validation("事项已归档，不能关联测试运行".into())),
        Some(_) => Ok(()),
    }
}

pub fn game_content_test_run_create_impl(
    db: &Db,
    input: GameContentTestRunInput,
) -> AppResult<GameContentTestRun> {
    db.with_transaction(|conn| game_content_test_run_create_in_conn(conn, input))
}

pub(crate) fn game_content_test_run_create_in_conn(
    conn: &Connection,
    input: GameContentTestRunInput,
) -> AppResult<GameContentTestRun> {
    let source = input.source.as_deref().unwrap_or("manual");
    if source != "manual" {
        return Err(AppError::Validation(
            "普通登记仅支持人工运行；外部导入需来源标识，自动运行须由受控执行器生成".into(),
        ));
    }
    create_run_in_conn(conn, input)
}

pub(super) fn create_run_in_conn(
    conn: &Connection,
    input: GameContentTestRunInput,
) -> AppResult<GameContentTestRun> {
    let project_id = input.project_id.trim().to_string();
    let object_id = input.object_id.trim().to_string();
    let case_id = input.case_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() || case_id.is_empty() {
        return Err(AppError::Validation("项目、对象和用例 ID 不能为空".into()));
    }
    let expected_case_revision = input.expected_case_revision.ok_or_else(|| {
        AppError::Validation("缺少 expectedCaseRevision，无法安全记录测试运行".into())
    })?;
    let build_id = input.build_id.trim().to_string();
    if build_id.is_empty() {
        return Err(AppError::Validation("测试运行必须关联构建".into()));
    }
    let result = clean_enum(&input.result, "运行结果", TEST_RUN_RESULTS)?;
    let actual_result = clean_text(
        Some(input.actual_result),
        "实际结果",
        MAX_TEST_RUN_ACTUAL_CHARS,
        matches!(result.as_str(), "failed" | "blocked" | "skipped"),
    )?;
    let evidence_asset_id = optional_id(input.evidence_asset_id);
    let evidence_timecode = clean_text(
        Some(input.evidence_timecode),
        "证据时间点",
        MAX_TEST_RUN_TIMECODE_CHARS,
        false,
    )?;
    let source = clean_enum(
        input.source.as_deref().unwrap_or("manual"),
        "运行来源",
        TEST_RUN_SOURCES,
    )?;
    let executed_by = clean_text(
        Some(input.executed_by),
        "执行人",
        MAX_TEST_RUN_EXECUTED_BY_CHARS,
        false,
    )?;
    let executed_at = clean_text(
        Some(input.executed_at),
        "执行时间",
        MAX_TEST_RUN_TIME_CHARS,
        true,
    )?;
    let environment = clean_text(
        Some(input.environment),
        "运行环境",
        MAX_TEST_RUN_ENVIRONMENT_CHARS,
        false,
    )?;
    let item_id = optional_id(input.item_id);
    let note = clean_text(Some(input.note), "运行备注", MAX_TEST_RUN_NOTE_CHARS, false)?;

    {
        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        let current = load_test_case(conn, &project_id, &case_id)?;
        if current.object_id != object_id {
            return Err(AppError::Validation("测试用例不属于当前对象".into()));
        }
        if current.status != "active" {
            return Err(AppError::Validation(
                "测试用例已归档，不能记录新运行".into(),
            ));
        }
        if current.revision != expected_case_revision {
            return Err(AppError::Conflict(format!(
                "测试用例已被修改（当前 revision {}，提交 {}），请刷新后重试",
                current.revision, expected_case_revision
            )));
        }
        let build_exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM game_builds
             WHERE id = ?1 AND project_id = ?2)",
            params![build_id, project_id],
            |row| row.get(0),
        )?;
        if !build_exists {
            return Err(AppError::NotFound(format!(
                "构建不存在或不属于当前项目: {build_id}"
            )));
        }
        if let Some(id) = evidence_asset_id.as_deref() {
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM game_assets
                 WHERE id = ?1 AND project_id = ?2)",
                params![id, project_id],
                |row| row.get(0),
            )?;
            if !exists {
                return Err(AppError::NotFound(format!(
                    "证据资源不存在或不属于当前项目: {id}"
                )));
            }
        }
        if let Some(id) = item_id.as_deref() {
            ensure_test_item(conn, &project_id, id)?;
        }

        let snapshot = GameContentTestCaseSnapshot {
            schema_version: 2,
            automation_kind: current.automation_kind.clone(),
            object_id: object_id.clone(),
            case_revision: current.revision,
            design_version_id: current.design_version_id.clone(),
            title: current.title.clone(),
            precondition: current.precondition.clone(),
            steps: current.steps.clone(),
            expected: current.expected.clone(),
            platform: current.platform.clone(),
            mandatory: current.mandatory,
            note: current.note.clone(),
        };
        let snapshot_json = serde_json::to_string(&snapshot)?;
        if snapshot_json.len() > MAX_TEST_CASE_SNAPSHOT_BYTES {
            return Err(AppError::Validation(
                "用例快照超过大小上限，无法记录运行".into(),
            ));
        }

        let run_id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        conn.execute(
            "INSERT INTO game_test_runs
             (id, project_id, case_id, case_revision, design_version_id,
              case_snapshot_json, build_id, result, actual_result, evidence_asset_id,
              evidence_timecode, source, executed_by, executed_at, environment,
              item_id, note, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15,
                     ?16, ?17, ?18)",
            params![
                run_id,
                project_id,
                case_id,
                current.revision,
                current.design_version_id,
                snapshot_json,
                build_id,
                result,
                actual_result,
                evidence_asset_id,
                evidence_timecode,
                source,
                executed_by,
                executed_at,
                environment,
                item_id,
                note,
                now
            ],
        )?;
        load_test_run(conn, &project_id, &run_id)
    }
}

pub(crate) fn game_content_test_run_import_in_conn(
    conn: &Connection,
    mut input: super::test_types::GameTestRunImportInput,
) -> AppResult<GameContentTestRun> {
    use sha2::{Digest, Sha256};
    let external_source = clean_text(Some(input.external_source), "外部系统", 200, true)?;
    let external_record_id = clean_text(Some(input.external_record_id), "外部记录 ID", 200, true)?;
    input.run.source = Some("imported".into());
    let payload = serde_json::json!({"projectId": input.run.project_id, "objectId": input.run.object_id,
        "caseId": input.run.case_id, "revision": input.run.expected_case_revision,
        "buildId": input.run.build_id, "result": input.run.result, "actualResult": input.run.actual_result,
        "evidence": input.run.evidence_asset_id, "timecode": input.run.evidence_timecode,
        "executedBy": input.run.executed_by, "executedAt": input.run.executed_at,
        "environment": input.run.environment, "itemId": input.run.item_id, "note": input.run.note});
    let fingerprint = format!("{:x}", Sha256::digest(payload.to_string().as_bytes()));
    ensure_game_project(conn, &input.run.project_id, true)?;
    let existing: Option<(String, String)> = conn
        .query_row(
            "SELECT run_id, payload_hash FROM game_test_run_origins
         WHERE project_id=?1 AND external_source=?2 AND external_record_id=?3",
            params![input.run.project_id, external_source, external_record_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    if let Some((id, hash)) = existing {
        if hash != fingerprint {
            return Err(AppError::Conflict("外部记录 ID 已用于不同测试内容".into()));
        }
        return load_test_run(conn, &input.run.project_id, &id);
    }
    let run = create_run_in_conn(conn, input.run)?;
    conn.execute(
        "INSERT INTO game_test_run_origins
         (run_id,project_id,external_source,external_record_id,payload_hash)
         VALUES (?1,?2,?3,?4,?5)",
        params![
            run.id,
            run.project_id,
            external_source,
            external_record_id,
            fingerprint
        ],
    )?;
    load_test_run(conn, &run.project_id, &run.id)
}
