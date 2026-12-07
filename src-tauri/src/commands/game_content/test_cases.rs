//! 对象测试用例读取、保存与设计基线校验。

use crate::agents::now_iso;
use crate::commands::game_workspace::ensure_game_project;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::OptionalExtension;
use rusqlite::{params, Connection};

use super::design_versions::design_version_by_id;
use super::object_queries::{ensure_object_exists, ensure_object_linkable};
use super::policy::{
    MAX_TEST_CASES, MAX_TEST_CASE_PLATFORM_CHARS, MAX_TEST_CASE_TEXT_CHARS,
    MAX_TEST_CASE_TITLE_CHARS, MAX_TEST_RUN_NOTE_CHARS,
};
use super::test_types::{GameContentTestCase, GameContentTestCaseInput, GameContentTestCaseList};
use super::validation::{clean_text, optional_id};

const TEST_CASE_SELECT: &str = "SELECT
  c.id, c.project_id, c.object_id, c.design_version_id, dv.version_no, dv.status,
  c.title, c.precondition, c.steps, c.expected, c.platform, c.mandatory,
  c.status, c.revision, c.note, c.created_at, c.updated_at, c.automation_kind
FROM game_test_cases c
LEFT JOIN game_design_versions dv
  ON dv.id = c.design_version_id AND dv.project_id = c.project_id";

fn test_case_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<GameContentTestCase> {
    Ok(GameContentTestCase {
        automation_kind: row.get(17)?,
        id: row.get(0)?,
        project_id: row.get(1)?,
        object_id: row.get(2)?,
        design_version_id: row.get(3)?,
        design_version_no: row.get(4)?,
        design_version_status: row.get(5)?,
        title: row.get(6)?,
        precondition: row.get(7)?,
        steps: row.get(8)?,
        expected: row.get(9)?,
        platform: row.get(10)?,
        mandatory: row.get::<_, i64>(11)? != 0,
        status: row.get(12)?,
        revision: row.get(13)?,
        note: row.get(14)?,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
    })
}

pub(crate) fn load_test_case(
    conn: &Connection,
    project_id: &str,
    case_id: &str,
) -> AppResult<GameContentTestCase> {
    conn.query_row(
        &format!("{TEST_CASE_SELECT} WHERE c.project_id = ?1 AND c.id = ?2"),
        params![project_id, case_id],
        test_case_from_row,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("测试用例不存在: {case_id}")))
}

fn validate_test_case_design_version(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    design_version_id: Option<&str>,
) -> AppResult<()> {
    let Some(version_id) = design_version_id else {
        return Ok(());
    };
    let version = design_version_by_id(conn, version_id)?
        .ok_or_else(|| AppError::NotFound(format!("设计版本不存在: {version_id}")))?;
    if version.project_id != project_id || version.object_id != object_id {
        return Err(AppError::Validation(format!(
            "设计版本 {version_id} 不属于当前对象"
        )));
    }
    if version.status != "approved" {
        return Err(AppError::Validation(
            "测试用例只能绑定已批准的设计版本".into(),
        ));
    }
    Ok(())
}

pub fn game_content_test_case_list_impl(
    db: &Db,
    project_id: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentTestCaseList> {
    db.with_read(|conn| {
        game_content_test_case_list_in_conn(conn, project_id, object_id, limit, offset)
    })
}

pub(crate) fn game_content_test_case_list_in_conn(
    conn: &Connection,
    project_id: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<GameContentTestCaseList> {
    let project_id = project_id.trim().to_string();
    let object_id = object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
    }
    let limit = limit.unwrap_or(50).clamp(1, MAX_TEST_CASES);
    let offset = offset.unwrap_or(0).max(0);
    {
        ensure_game_project(conn, &project_id, false)?;
        ensure_object_exists(conn, &project_id, &object_id)?;
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM game_test_cases
             WHERE project_id = ?1 AND object_id = ?2",
            params![project_id, object_id],
            |row| row.get(0),
        )?;
        let mut stmt = conn.prepare(&format!(
            "{TEST_CASE_SELECT}
             WHERE c.project_id = ?1 AND c.object_id = ?2
             ORDER BY CASE c.status WHEN 'active' THEN 0 ELSE 1 END,
                      c.created_at, c.id
             LIMIT ?3 OFFSET ?4"
        ))?;
        let cases = stmt
            .query_map(
                params![project_id, object_id, limit, offset],
                test_case_from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(GameContentTestCaseList { cases, total })
    }
}

pub fn game_content_test_case_save_impl(
    db: &Db,
    input: GameContentTestCaseInput,
) -> AppResult<GameContentTestCase> {
    db.with_transaction(|conn| game_content_test_case_save_in_conn(conn, input))
}

pub(crate) fn game_content_test_case_save_in_conn(
    conn: &Connection,
    input: GameContentTestCaseInput,
) -> AppResult<GameContentTestCase> {
    let project_id = input.project_id.trim().to_string();
    let object_id = input.object_id.trim().to_string();
    if project_id.is_empty() || object_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和对象 ID 不能为空".into()));
    }
    let title = clean_text(
        Some(input.title),
        "用例标题",
        MAX_TEST_CASE_TITLE_CHARS,
        true,
    )?;
    let precondition = clean_text(
        Some(input.precondition),
        "前置条件",
        MAX_TEST_CASE_TEXT_CHARS,
        false,
    )?;
    let steps = clean_text(
        Some(input.steps),
        "执行步骤",
        MAX_TEST_CASE_TEXT_CHARS,
        true,
    )?;
    let expected = clean_text(
        Some(input.expected),
        "预期结果",
        MAX_TEST_CASE_TEXT_CHARS,
        true,
    )?;
    let platform = clean_text(
        Some(input.platform),
        "平台/环境",
        MAX_TEST_CASE_PLATFORM_CHARS,
        false,
    )?;
    let note = clean_text(Some(input.note), "用例备注", MAX_TEST_RUN_NOTE_CHARS, false)?;
    let mandatory = input.mandatory.unwrap_or(true);
    let design_version_id = optional_id(input.design_version_id);
    let case_id = optional_id(input.case_id);

    {
        ensure_game_project(conn, &project_id, true)?;
        ensure_object_linkable(conn, &project_id, &object_id)?;
        validate_test_case_design_version(
            conn,
            &project_id,
            &object_id,
            design_version_id.as_deref(),
        )?;
        let now = now_iso();
        if let Some(case_id) = case_id {
            let expected_revision = input.expected_revision.ok_or_else(|| {
                AppError::Validation("缺少 expectedRevision，无法安全更新测试用例".into())
            })?;
            let current = load_test_case(conn, &project_id, &case_id)?;
            if current.object_id != object_id {
                return Err(AppError::Validation("测试用例不属于当前对象".into()));
            }
            if current.revision != expected_revision {
                return Err(AppError::Conflict(format!(
                    "测试用例已被修改（当前 revision {}，提交 {}），请刷新后重试",
                    current.revision, expected_revision
                )));
            }
            if current.status != "active" {
                return Err(AppError::Validation("测试用例已归档，不能继续编辑".into()));
            }
            let changed = conn.execute(
                "UPDATE game_test_cases
                 SET design_version_id = ?1, title = ?2, precondition = ?3, steps = ?4,
                     expected = ?5, platform = ?6, mandatory = ?7, note = ?8,
                     automation_kind = 'manual', revision = revision + 1, updated_at = ?9
                 WHERE id = ?10 AND project_id = ?11 AND revision = ?12",
                params![
                    design_version_id,
                    title,
                    precondition,
                    steps,
                    expected,
                    platform,
                    i64::from(mandatory),
                    note,
                    now,
                    case_id,
                    project_id,
                    expected_revision
                ],
            )?;
            if changed == 0 {
                return Err(AppError::Conflict(
                    "测试用例已被其他操作修改，请刷新后重试".into(),
                ));
            }
            return load_test_case(conn, &project_id, &case_id);
        }

        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO game_test_cases
             (id, project_id, object_id, design_version_id, title, precondition, steps,
              expected, platform, mandatory, status, revision, note, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'active', 1, ?11, ?12, ?12)",
            params![
                id,
                project_id,
                object_id,
                design_version_id,
                title,
                precondition,
                steps,
                expected,
                platform,
                i64::from(mandatory),
                note,
                now
            ],
        )?;
        load_test_case(conn, &project_id, &id)
    }
}

pub fn game_content_test_case_automation_set_impl(
    db: &Db,
    input: &super::test_types::GameTestCaseAutomationInput,
) -> AppResult<GameContentTestCase> {
    if !matches!(input.automation_kind.as_str(), "manual" | "artifact_sha256") {
        return Err(AppError::Validation("不支持的受控测试类型".into()));
    }
    db.with_transaction(|conn| {
        ensure_game_project(conn, &input.project_id, true)?;
        ensure_object_linkable(conn, &input.project_id, &input.object_id)?;
        let case = load_test_case(conn, &input.project_id, &input.case_id)?;
        if case.object_id != input.object_id || case.status != "active" {
            return Err(AppError::Validation("用例不属于当前对象或已归档".into()));
        }
        if case.revision != input.expected_revision {
            return Err(AppError::Conflict("用例已修改，请刷新后重新授权".into()));
        }
        if case.automation_kind == input.automation_kind {
            return Ok(case);
        }
        conn.execute(
            "UPDATE game_test_cases SET automation_kind=?1, revision=revision+1, updated_at=?2
             WHERE project_id=?3 AND id=?4 AND revision=?5",
            params![
                input.automation_kind,
                now_iso(),
                input.project_id,
                input.case_id,
                input.expected_revision
            ],
        )?;
        load_test_case(conn, &input.project_id, &input.case_id)
    })
}
