//! 已发布外部索引的事务与只读查询；partial 不覆盖已有完整快照。
use super::*;

pub(super) fn commit_scan_inner(
    db: &Db,
    payload: ScanCommitPayload,
) -> AppResult<ScanCommitResult> {
    if !matches!(payload.status.as_str(), "succeeded" | "partial") {
        return Err(AppError::Validation(
            "扫描状态只能是 succeeded 或 partial".into(),
        ));
    }
    let source = load_source(db, &payload.source_id)?;
    if source.source_kind != "local_project" {
        return Err(AppError::Validation(
            "只有本地项目源可以提交扫描结果".into(),
        ));
    }
    assert_source_scope(&source, payload.project_id.as_deref())?;

    let status = if payload.truncated
        || !payload.errors.is_empty()
        || payload
            .report
            .get("budgetExceeded")
            .and_then(JsonValue::as_bool)
            == Some(true)
    {
        "partial".to_string()
    } else {
        payload.status.clone()
    };
    let full_replace = status == "succeeded";
    let component_total = payload.components.len() as i64;
    let token_total = payload.tokens.len() as i64;
    // 提交阶段再次探测，不能信任前端“仍然是 React”的旧状态；目录内技术栈变了就拒绝。
    let root_path = source
        .root_path
        .clone()
        .ok_or_else(|| AppError::Validation("该组件源没有本地目录".into()))?;
    let root = PathBuf::from(root_path)
        .canonicalize()
        .map_err(|_| AppError::Validation("源目录已不可访问".into()))?;
    if !root.is_dir() {
        return Err(AppError::Validation("源目录已不存在".into()));
    }
    let probe = detect_framework_probe(&root);
    if !probe.supported {
        return Err(AppError::Validation(format!(
            "扫描提交被拒绝：{}",
            probe.reason
        )));
    }
    let framework = probe.framework;
    let timestamp = now();
    let scan_id = payload.scan_id.clone();
    let source_id = payload.source_id.clone();
    let error_summary = if payload.errors.is_empty() {
        None
    } else {
        Some(
            payload
                .errors
                .join("\n")
                .chars()
                .take(2000)
                .collect::<String>(),
        )
    };
    let files_seen = payload.files_seen;
    let files_parsed = payload.files_parsed;

    // 取消与提交的竞态：事务开始前原子切换；提交开始后取消请求返回 false。
    // 生产入口必须存在已注册任务，且任务必须属于当前 source；不允许跳过状态机。
    let scan_task = find_scan_task(&payload.scan_id).ok_or_else(|| {
        AppError::Validation("SCAN_TASK_NOT_FOUND: 扫描任务不存在或已释放，拒绝提交".into())
    })?;
    if scan_task.source_id != payload.source_id {
        finish_scan_task(&payload.scan_id);
        return Err(AppError::Validation(
            "SCAN_TASK_SCOPE: 扫描任务不属于该组件源，拒绝提交".into(),
        ));
    }
    if let Err(error) = begin_commit_task(&scan_task) {
        finish_scan_task(&payload.scan_id);
        return Err(error);
    }

    let transaction_result = db.with_transaction(|conn| {
        let user_categories = source_annotations::user_categories(conn, &source_id)?;
        // BEGIN IMMEDIATE 已持有 SQLite 写锁；不能根据事务外的旧源摘要决定覆盖。
        let published_status: Option<String> = conn.query_row(
            "SELECT published_status FROM component_sources WHERE id = ?1",
            [&source_id],
            |row| row.get(0),
        )?;
        let publish = full_replace || published_status.as_deref() != Some("complete");
        if publish {
            conn.execute(
                "DELETE FROM component_entries WHERE source_id = ?1",
                [&source_id],
            )?;
            conn.execute(
                "DELETE FROM component_tokens WHERE source_id = ?1",
                [&source_id],
            )?;
        for component in &payload.components {
            let key = component
                .id
                .clone()
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| {
                    stable_component_key(&component.relative_file_path, &component.export_name)
                });
            let (category, category_origin) = user_categories.get(&key)
                .map(|category| (category.as_str(), "user"))
                .unwrap_or((component.category.as_str(), component.category_origin.as_str()));
            let props_json = serde_json::to_string(&component.props)?;
            conn.execute(
                "INSERT INTO component_entries
                   (id, source_id, stable_key, name, export_name, export_kind, relative_file_path,
                    line_start, category, category_origin, description, props_type_name, props_json,
                    parse_status, preview_mode, content_hash, updated_at, asset_metadata_json, line_end)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
                 ON CONFLICT(source_id, stable_key) DO UPDATE SET
                   name = excluded.name,
                   export_kind = excluded.export_kind,
                   relative_file_path = excluded.relative_file_path,
                   line_start = excluded.line_start,
                   category = excluded.category,
                   category_origin = excluded.category_origin,
                   description = excluded.description,
                   props_type_name = excluded.props_type_name,
                   props_json = excluded.props_json,
                   parse_status = excluded.parse_status,
                   preview_mode = excluded.preview_mode,
                   content_hash = excluded.content_hash,
                   asset_metadata_json = excluded.asset_metadata_json,
                   line_end = excluded.line_end,
                   updated_at = excluded.updated_at",
                rusqlite::params![
                    format!("{source_id}:{key}"),
                    source_id,
                    key,
                    component.name,
                    component.export_name,
                    component.export_kind,
                    component.relative_file_path,
                    component.line_start,
                    category,
                    category_origin,
                    component.description.clone().unwrap_or_default(),
                    component.props_type_name,
                    props_json,
                    component.parse_status,
                    component.preview_mode,
                    component.content_hash,
                    timestamp,
                    serde_json::to_string(&component.metadata)?,
                    component.metadata.line_end,
                ],
            )?;
        }
        for token in &payload.tokens {
            let selector = if token.selector.is_empty() { token.theme_name.as_deref().unwrap_or("<legacy-unresolved>") } else { &token.selector };
            let definition_key = if token.definition_key.is_empty() {
                format!("{}#{}#{}#{}#{}", token.relative_file_path, selector, token.token_name, token.line.unwrap_or(-1), token.content_hash)
            } else { token.definition_key.clone() };
            conn.execute(
                "INSERT INTO component_tokens
                   (id, source_id, token_name, category, raw_value, theme_name, relative_file_path,
                    line, content_hash, updated_at, selector, definition_key)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                 ON CONFLICT(source_id, definition_key) DO UPDATE SET
                   category = excluded.category,
                   raw_value = excluded.raw_value,
                   relative_file_path = excluded.relative_file_path,
                   line = excluded.line,
                   content_hash = excluded.content_hash,
                   updated_at = excluded.updated_at",
                rusqlite::params![
                    format!("ckt_{}", uuid::Uuid::new_v4()),
                    source_id,
                    token.token_name,
                    token.category,
                    token.raw_value,
                    token.theme_name,
                    token.relative_file_path,
                    token.line,
                    token.content_hash,
                    timestamp,
                    selector,
                    definition_key,
                ],
            )?;
        }
        }
        conn.execute(
            "INSERT INTO component_scan_runs
               (id, source_id, status, started_at, finished_at, files_seen, files_parsed,
                components_found, errors_text, scanner_version, report_json)
             VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6, ?7, ?8, 'ts-assets/3', ?9)",
            rusqlite::params![
                scan_id,
                source_id,
                status,
                timestamp,
                files_seen,
                files_parsed,
                component_total,
                error_summary,
                serde_json::to_string(&payload.report)?,
            ],
        )?;
        conn.execute(
            "UPDATE component_sources
                SET scan_status = ?2, last_scan_id = ?3, last_scan_at = ?4,
                    last_error = ?5, framework = ?6, updated_at = ?4,
                    published_scan_id = CASE WHEN ?7 THEN ?3 ELSE published_scan_id END,
                    published_scan_at = CASE WHEN ?7 THEN ?4 ELSE published_scan_at END,
                    published_status = CASE WHEN ?7 THEN ?8 ELSE published_status END
              WHERE id = ?1",
            rusqlite::params![
                source_id,
                status,
                scan_id,
                timestamp,
                error_summary,
                framework,
                publish,
                if full_replace { "complete" } else { "partial" }
            ],
        )?;
        Ok(publish)
    });
    finish_scan_task(&payload.scan_id);
    let publish = transaction_result?;

    Ok(ScanCommitResult {
        scan_id: payload.scan_id,
        status,
        components: component_total,
        tokens: token_total,
        preserved_previous_index: !publish,
    })
}

pub fn list_components_impl(
    db: &Db,
    source_id: &str,
    project_id: Option<&str>,
) -> AppResult<Vec<ComponentEntry>> {
    let source = load_source(db, source_id)?;
    assert_source_scope(&source, project_id)?;
    db.with_conn(|conn| {
        let mut statement = conn.prepare(
            "SELECT id, source_id, name, export_name, export_kind, relative_file_path, line_start,
                    category, category_origin, description, props_type_name, props_json,
                    parse_status, preview_mode, content_hash, asset_metadata_json
             FROM component_entries WHERE source_id = ?1 ORDER BY name COLLATE NOCASE ASC",
        )?;
        let rows = statement.query_map([source_id], |row| {
            let props_json: String = row.get(11)?;
            let props: Vec<PropPayloadView> = serde_json::from_str(&props_json).unwrap_or_default();
            Ok(ComponentEntry {
                id: row.get(0)?,
                source_id: row.get(1)?,
                name: row.get(2)?,
                export_name: row.get(3)?,
                export_kind: row.get(4)?,
                relative_file_path: row.get(5)?,
                line_start: row.get(6)?,
                category: row.get(7)?,
                category_origin: row.get(8)?,
                description: row.get(9)?,
                props_type_name: row.get(10)?,
                props,
                parse_status: row.get(12)?,
                preview_mode: row.get(13)?,
                content_hash: row.get(14)?,
                metadata: serde_json::from_str(&row.get::<_, String>(15)?).unwrap_or_default(),
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    })
}

pub fn list_tokens_impl(
    db: &Db,
    source_id: &str,
    project_id: Option<&str>,
) -> AppResult<Vec<TokenEntry>> {
    let source = load_source(db, source_id)?;
    assert_source_scope(&source, project_id)?;
    db.with_conn(|conn| {
        let mut statement = conn.prepare(
            "SELECT id, token_name, category, raw_value, theme_name, relative_file_path, line, selector, definition_key
             FROM component_tokens WHERE source_id = ?1 ORDER BY category ASC, token_name ASC",
        )?;
        let rows = statement.query_map([source_id], |row| {
            Ok(TokenEntry {
                id: row.get(0)?,
                token_name: row.get(1)?,
                category: row.get(2)?,
                raw_value: row.get(3)?,
                theme_name: row.get(4)?,
                relative_file_path: row.get(5)?,
                line: row.get(6)?,
                selector: row.get(7)?,
                definition_key: row.get(8)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    })
}

// ── Tauri commands ────────────────────────────────────────────────────────
