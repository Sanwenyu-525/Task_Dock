//! Skill 快照捕获、列表与读取。

use super::*;

pub fn skill_scope_allows_project(
    summary: &crate::capability::skills::SkillSummary,
    project_id: &str,
) -> bool {
    let access = crate::capability::skills::SkillAccessContext {
        project_id: Some(project_id),
        // 工作区级 Skill 复用 workspace_projects.id；当前漫剧项目本身就是该工作区。
        workspace_id: Some(project_id),
        agent_row_id: None,
    };
    crate::capability::skills::is_applicable(
        &summary.scope,
        summary.project_id.as_deref(),
        summary.workspace_id.as_deref(),
        summary.agent_id.as_deref(),
        &access,
    )
}

/// 保存文件清单：路径 + 是否目录 + 大小 + 可读文件的 SHA-256。
///
/// 本轮只有 SKILL.md 正文会被装配进提示词上下文，附属文件不装配；
/// 因此这里保存不可变指纹而不是整包文件内容，避免把 64 MiB 目录塞进数据库。
pub fn build_skill_files_manifest(
    dir: &Path,
    files: &[crate::capability::skills::SkillFile],
) -> String {
    let mut out = Vec::new();
    let mut budget = MAX_SKILL_MANIFEST_TOTAL_BYTES;
    for file in files.iter().take(MAX_SKILL_MANIFEST_FILES) {
        let mut entry = serde_json::Map::new();
        entry.insert("path".into(), serde_json::Value::String(file.path.clone()));
        entry.insert("isDir".into(), serde_json::Value::Bool(file.is_dir));
        entry.insert("sizeBytes".into(), serde_json::Value::from(file.size_bytes));
        if !file.is_dir {
            let size = if file.size_bytes > 0 {
                file.size_bytes as u64
            } else {
                0
            };
            if file.size_bytes < 0 || size > MAX_SKILL_MANIFEST_FILE_BYTES {
                entry.insert("sha256".into(), serde_json::Value::Null);
                entry.insert(
                    "skipped".into(),
                    serde_json::Value::String("too_large".into()),
                );
            } else if size > budget {
                entry.insert("sha256".into(), serde_json::Value::Null);
                entry.insert(
                    "skipped".into(),
                    serde_json::Value::String("budget_exhausted".into()),
                );
            } else {
                match std::fs::read(dir.join(&file.path)) {
                    Ok(bytes) => {
                        budget = budget.saturating_sub(bytes.len() as u64);
                        entry.insert(
                            "sha256".into(),
                            serde_json::Value::String(crate::capability::content_hash(&bytes)),
                        );
                    }
                    Err(_) => {
                        entry.insert("sha256".into(), serde_json::Value::Null);
                        entry.insert(
                            "skipped".into(),
                            serde_json::Value::String("unreadable".into()),
                        );
                    }
                }
            }
        }
        out.push(serde_json::Value::Object(entry));
    }
    serde_json::to_string(&out).unwrap_or_else(|_| "[]".to_string())
}

/// 完整快照指纹（v99）：规范化 JSON 数组 `[来源 Skill, 正文 Hash, 声明版本, 附属清单 Hash]`。
///
/// 用 JSON 数组而不是分隔符拼接，避免字段本身含分隔符时产生歧义；
/// 迁移 v99 对历史行用相同的 `json_array(...)` 口径回填（历史行附属清单 Hash 记空串，
/// 因为没有在旧行上重新计算，也不允许猜测）。
pub fn skill_snapshot_fingerprint(
    source_skill_id: &str,
    content_hash: &str,
    declared_version: &str,
    files_manifest_hash: &str,
) -> AppResult<String> {
    serde_json::to_string(&[
        source_skill_id,
        content_hash,
        declared_version,
        files_manifest_hash,
    ])
    .map_err(|_| AppError::Validation("Skill 快照指纹计算失败".into()))
}

pub fn row_to_skill_snapshot(row: &rusqlite::Row<'_>) -> rusqlite::Result<ComicSkillSnapshot> {
    let manifest: String = row.get("files_manifest_json")?;
    let file_count = serde_json::from_str::<serde_json::Value>(&manifest)
        .ok()
        .and_then(|value| {
            value.as_array().map(|items| {
                items
                    .iter()
                    .filter(|item| item.get("isDir").and_then(|flag| flag.as_bool()) != Some(true))
                    .count() as i64
            })
        })
        .unwrap_or(0);
    Ok(ComicSkillSnapshot {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        source_skill_id: row.get("source_skill_id")?,
        skill_name: row.get("skill_name")?,
        declared_version: row.get("declared_version")?,
        content_hash: row.get("content_hash")?,
        content_snapshot: row.get("content_snapshot")?,
        files_manifest_json: manifest,
        files_manifest_hash: row.get("files_manifest_hash")?,
        snapshot_fingerprint: row.get("snapshot_fingerprint")?,
        file_count,
        created_at: row.get("created_at")?,
    })
}

pub const SKILL_SNAPSHOT_COLUMNS: &str =
    "id, project_id, source_skill_id, skill_name, declared_version, \
    content_hash, content_snapshot, files_manifest_json, files_manifest_hash, \
    snapshot_fingerprint, created_at";

pub fn read_skill_snapshot(conn: &Connection, id: &str) -> AppResult<ComicSkillSnapshot> {
    let sql = format!("SELECT {SKILL_SNAPSHOT_COLUMNS} FROM comic_skill_snapshots WHERE id = ?1");
    conn.query_row(&sql, params![id], row_to_skill_snapshot)
        .optional()?
        .ok_or_else(|| AppError::NotFound("Skill 快照不存在或已被删除".into()))
}

/// 捕获 Skill 当前内容为不可变快照。
///
/// 身份判定（v99）不再只看正文 Hash：`snapshot_fingerprint` 由
/// 「来源 Skill + 正文 Hash + SKILL.md 声明版本 + 附属文件清单 Hash」规范化组成。
/// 因此只改声明版本、或只改附属文件，也会产出新的快照行，不会复用带着旧元数据的记录；
/// 四项都相同才复用（幂等）。历史快照只追加、不更新。
///
/// 注意：本轮只有 SKILL.md 正文装配进上下文；附属文件只保存清单指纹，不保存正文，
/// 也不参与模型调用——不要在文案或记录里宣称附件正文已被快照。
pub fn comic_skill_snapshot_capture_impl(
    db: &Db,
    project_id: &str,
    skill_id: &str,
) -> AppResult<ComicSkillSnapshot> {
    let project_id = project_id.trim().to_string();
    let skill_id = skill_id.trim().to_string();
    if project_id.is_empty() || skill_id.is_empty() {
        return Err(AppError::Validation("项目与 Skill ID 不能为空".into()));
    }
    db.with_read(|conn| ensure_comic_project(conn, &project_id, true))?;
    let detail = crate::capability::skills::get_impl(db, &skill_id)?;
    let summary = detail.summary;
    if !summary.enabled {
        return Err(AppError::Validation(
            "Skill 已禁用，不能捕获为可用版本；请先在能力中心启用".into(),
        ));
    }
    if summary.missing {
        return Err(AppError::Validation(
            "Skill 文件已丢失，不能捕获；请先在能力中心重新扫描或重新导入".into(),
        ));
    }
    if !skill_scope_allows_project(&summary, &project_id) {
        return Err(AppError::Validation(
            "该 Skill 的作用域不允许当前项目使用".into(),
        ));
    }
    // 来源目录必须是绝对路径：否则 `get_impl` 会把进程当前目录当 Skill 目录扫描，
    // 文件清单可能混入无关文件名。内容已在库内，缺失目录只影响附属文件指纹。
    if summary.source_path.trim().is_empty() || !Path::new(&summary.source_path).is_absolute() {
        return Err(AppError::Validation(
            "Skill 来源目录无效（必须是绝对路径），不能捕获快照".into(),
        ));
    }
    if detail.content.len() > MAX_SKILL_SNAPSHOT_BYTES {
        return Err(AppError::Validation(format!(
            "Skill 正文超过 {} KiB，无法保存快照",
            MAX_SKILL_SNAPSHOT_BYTES / 1024
        )));
    }
    let content_hash = crate::capability::content_hash(detail.content.as_bytes());
    let manifest = build_skill_files_manifest(Path::new(&summary.source_path), &detail.files);
    let files_manifest_hash = crate::capability::content_hash(manifest.as_bytes());
    let source_skill_id = summary.id.clone();
    let skill_name = summary.name.clone();
    let declared_version = summary.version.clone();
    let snapshot_fingerprint = skill_snapshot_fingerprint(
        &source_skill_id,
        &content_hash,
        &declared_version,
        &files_manifest_hash,
    )?;

    db.with_transaction(|conn| {
        ensure_comic_project(conn, &project_id, true)?;
        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM comic_skill_snapshots
                 WHERE project_id = ?1 AND source_skill_id = ?2 AND snapshot_fingerprint = ?3",
                params![project_id, source_skill_id, snapshot_fingerprint],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(id) = existing {
            return read_skill_snapshot(conn, &id);
        }
        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO comic_skill_snapshots
             (id, project_id, source_skill_id, skill_name, declared_version, content_hash,
              content_snapshot, files_manifest_json, files_manifest_hash, snapshot_fingerprint,
              created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                id,
                project_id,
                source_skill_id,
                skill_name,
                declared_version,
                content_hash,
                detail.content,
                manifest,
                files_manifest_hash,
                snapshot_fingerprint,
                now_iso()
            ],
        )?;
        read_skill_snapshot(conn, &id)
    })
}

pub fn comic_skill_snapshot_list_impl(
    db: &Db,
    project_id: &str,
    skill_id: Option<&str>,
) -> AppResult<Vec<ComicSkillSnapshot>> {
    db.with_read(|conn| {
        ensure_comic_project(conn, project_id, false)?;
        let skill_id = skill_id.map(str::trim).filter(|value| !value.is_empty());
        let sql = format!(
            "SELECT {SKILL_SNAPSHOT_COLUMNS} FROM comic_skill_snapshots
             WHERE project_id = ?1 AND (?2 IS NULL OR source_skill_id = ?2)
             ORDER BY created_at DESC, id DESC LIMIT ?3"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(
            params![project_id, skill_id, MAX_LIST_ROWS],
            row_to_skill_snapshot,
        )?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok(out)
    })
}

pub fn comic_skill_snapshot_get_impl(db: &Db, snapshot_id: &str) -> AppResult<ComicSkillSnapshot> {
    db.with_read(|conn| {
        let snapshot = read_skill_snapshot(conn, snapshot_id)?;
        ensure_comic_project(conn, &snapshot.project_id, false)?;
        Ok(snapshot)
    })
}

// ── 外部生成记录（v96）────────────────────────────────────────────────

pub const GENERATION_RUN_COLUMNS: &str =
    "r.id, r.project_id, r.episode_id, e.title AS episode_title, \
    r.shot_id, s.shot_no AS shot_no, r.prompt_version_id, t.name AS template_name, \
    v.version_no AS version_no, r.prompt_content_hash_snapshot, r.skill_snapshot_id, \
    k.skill_name AS skill_name, \
    k.declared_version AS skill_declared_version, r.rendered_prompt_snapshot, \
    r.context_snapshot_json, r.skill_content_hash_snapshot, r.model_provider, r.model_name, \
    r.model_version, r.parameters_json, r.seed, r.input_media_ids_json, r.external_job_id, \
    r.note, r.created_at, \
    (SELECT COALESCE(json_group_array(m.id), '[]') FROM comic_media_versions m \
      WHERE m.generation_run_id = r.id) AS output_media_ids_json";

pub const GENERATION_RUN_JOINS: &str = "FROM comic_generation_runs r \
    JOIN comic_episodes e ON e.id = r.episode_id \
    JOIN comic_prompt_versions v ON v.id = r.prompt_version_id \
    JOIN comic_prompt_templates t ON t.id = v.template_id \
    LEFT JOIN comic_shots s ON s.id = r.shot_id \
    LEFT JOIN comic_skill_snapshots k ON k.id = r.skill_snapshot_id";
