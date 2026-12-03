//! 引擎识别事实的读写。

use super::*;

// ── 引擎识别事实 ────────────────────────────────────────────────────────

pub(crate) fn row_to_fact(row: &rusqlite::Row<'_>) -> rusqlite::Result<GameProjectFact> {
    Ok(GameProjectFact {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        engine: row.get("engine")?,
        detection_method: row.get("detection_method")?,
        engine_version: row.get("engine_version")?,
        evidence: row.get("evidence")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub(crate) fn game_project_facts_get_in_conn(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Option<GameProjectFact>> {
    ensure_game_project(conn, project_id, false)?;
    let fact = conn
        .query_row(
            "SELECT id, project_id, engine, detection_method, engine_version, evidence,
                        created_at, updated_at
                 FROM game_project_facts WHERE project_id = ?1",
            params![project_id],
            row_to_fact,
        )
        .optional()?;
    Ok(fact)
}

pub(crate) fn fact_get_impl(db: &Db, project_id: &str) -> AppResult<Option<GameProjectFact>> {
    db.with_read(|conn| game_project_facts_get_in_conn(conn, project_id))
}

/// 只读扫描项目根目录的真实文件特征；不写库。归档项目也允许扫描查看。
pub fn game_project_detect_impl(db: &Db, project_id: &str) -> AppResult<GameDetection> {
    // 先在一次读事务内取出项目根与识别结果；读连接释放后再单独查已存事实。
    // 注意：内存库无独立读池，`with_read` 会退化为写连接锁；若在持锁闭包内再次
    // 调用 `with_read`/`fact_get_impl` 会自锁同一把非递归 Mutex 造成死锁。
    let (root_path, root_exists, engine, engine_version, evidence, conflicts) =
        db.with_read(|conn| {
            ensure_game_project(conn, project_id, false)?;
            let root = project_root(conn, project_id)?;
            let root_path = root
                .as_ref()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default();
            let root_exists = root.as_ref().map(|p| p.is_dir()).unwrap_or(false);
            let (engine, engine_version, evidence, conflicts) = match &root {
                Some(root) => detect_engine(root),
                None => ("unknown".into(), String::new(), Vec::new(), Vec::new()),
            };
            Ok((
                root_path,
                root_exists,
                engine,
                engine_version,
                evidence,
                conflicts,
            ))
        })?;
    let facts = fact_get_impl(db, project_id)?;
    Ok(GameDetection {
        detection: GameDetectionReport {
            engine,
            engine_version,
            evidence,
            conflicts,
            root_exists,
            root_path,
        },
        facts,
    })
}

/// 持久化引擎识别事实：自动扫描确认或用户手动指定都走这里；UPSERT 按项目唯一。
pub fn game_project_facts_save_impl(
    db: &Db,
    project_id: String,
    engine: String,
    detection_method: String,
    evidence: Option<String>,
    engine_version: Option<String>,
) -> AppResult<GameProjectFact> {
    let automatic = detection_method.trim() == "auto";
    db.with_transaction(|conn| {
        let before = game_project_facts_get_in_conn(conn, project_id.trim())?;
        let saved = game_project_facts_save_in_conn(
            conn,
            project_id,
            engine,
            detection_method,
            evidence,
            engine_version,
        )?;
        if automatic && saved.detection_method == "manual" {
            return Ok(saved);
        }
        crate::agent_access::domains::revision::note_ui_write(
            conn,
            "game.facts",
            &saved.id,
            before.as_ref().map_or("", |row| row.updated_at.as_str()),
            &saved.updated_at,
        )?;
        Ok(saved)
    })
}

/// 共用事实校验与项目唯一写入；事务和版本推进由入口负责。
pub(crate) fn game_project_facts_save_in_conn(
    conn: &Connection,
    project_id: String,
    engine: String,
    detection_method: String,
    evidence: Option<String>,
    engine_version: Option<String>,
) -> AppResult<GameProjectFact> {
    let project_id = project_id.trim().to_string();
    let engine = validate_enum(&engine, "引擎类型", ENGINES)?;
    let detection_method = validate_enum(&detection_method, "识别方式", DETECTION_METHODS)?;
    let engine_version = validate_text(
        &engine_version.unwrap_or_default(),
        "引擎版本",
        MAX_TEXT_CHARS,
        true,
    )?;
    let evidence = validate_text(
        &evidence.unwrap_or_default(),
        "识别证据",
        MAX_EVIDENCE_CHARS,
        true,
    )?;

    let saved_id = {
        ensure_game_project(conn, &project_id, true)?;
        let now = now_iso();
        match game_project_facts_get_in_conn(conn, &project_id)? {
            // 扫描返回与保存之间可能已有桌面或 Agent 完成人工确认。
            // 以写事务内的当前事实为准。
            Some(facts) if detection_method == "auto" && facts.detection_method == "manual" => {
                return Ok(facts);
            }
            Some(facts) => {
                conn.execute(
                    "UPDATE game_project_facts
                     SET engine = ?1, detection_method = ?2, engine_version = ?3,
                         evidence = ?4, updated_at = ?5
                     WHERE id = ?6",
                    params![
                        engine,
                        detection_method,
                        engine_version,
                        evidence,
                        now,
                        facts.id
                    ],
                )?;
                facts.id
            }
            None => {
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO game_project_facts
                     (id, project_id, engine, detection_method, engine_version, evidence,
                      created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                    params![
                        id,
                        project_id,
                        engine,
                        detection_method,
                        engine_version,
                        evidence,
                        now
                    ],
                )?;
                id
            }
        }
    };

    conn.query_row(
        "SELECT id, project_id, engine, detection_method, engine_version, evidence,
                    created_at, updated_at
             FROM game_project_facts WHERE id = ?1",
        params![saved_id],
        row_to_fact,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("引擎事实不存在: {saved_id}")))
}

pub(crate) fn game_facts_updated_at_in_conn(conn: &Connection, id: &str) -> AppResult<String> {
    conn.query_row(
        "SELECT updated_at FROM game_project_facts WHERE id = ?1",
        [id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(crate::agent_access::domains::policy::resource_access_error)
}

pub fn game_project_facts_get_impl(db: &Db, project_id: &str) -> AppResult<GameFactGot> {
    Ok(GameFactGot {
        facts: fact_get_impl(db, project_id)?,
    })
}
