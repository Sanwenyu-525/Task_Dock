//! 提示词模板与不可变版本。

use super::*;

pub fn row_to_prompt_version(row: &rusqlite::Row<'_>) -> rusqlite::Result<ComicPromptVersion> {
    Ok(ComicPromptVersion {
        id: row.get("id")?,
        template_id: row.get("template_id")?,
        version_no: row.get("version_no")?,
        content: row.get("content")?,
        variables_json: row.get("variables_json")?,
        content_hash: row.get("content_hash")?,
        change_note: row.get("change_note")?,
        is_default: row.get::<_, i64>("is_default")? != 0,
        created_at: row.get("created_at")?,
    })
}

pub fn read_prompt_version(conn: &Connection, id: &str) -> AppResult<ComicPromptVersion> {
    let sql = format!("SELECT {PROMPT_VERSION_COLUMNS} FROM comic_prompt_versions WHERE id = ?1");
    conn.query_row(&sql, params![id], row_to_prompt_version)
        .optional()?
        .ok_or_else(|| AppError::NotFound("提示词版本不存在或已被删除".into()))
}

pub fn read_prompt_template(conn: &Connection, id: &str) -> AppResult<ComicPromptTemplate> {
    conn.query_row(
        "SELECT t.id, t.project_id, t.name, t.category, t.description, t.created_at, t.updated_at,
                (SELECT COUNT(*) FROM comic_prompt_versions v WHERE v.template_id = t.id),
                (SELECT v.id FROM comic_prompt_versions v
                  WHERE v.template_id = t.id AND v.is_default = 1),
                (SELECT v.version_no FROM comic_prompt_versions v
                  WHERE v.template_id = t.id AND v.is_default = 1),
                (SELECT v.content_hash FROM comic_prompt_versions v
                  WHERE v.template_id = t.id AND v.is_default = 1)
         FROM comic_prompt_templates t WHERE t.id = ?1",
        params![id],
        |row| {
            Ok(ComicPromptTemplate {
                id: row.get(0)?,
                project_id: row.get(1)?,
                name: row.get(2)?,
                category: row.get(3)?,
                description: row.get(4)?,
                created_at: row.get(5)?,
                updated_at: row.get(6)?,
                version_count: row.get(7)?,
                default_version_id: row.get(8)?,
                default_version_no: row.get(9)?,
                default_content_hash: row.get(10)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("提示词模板不存在或已被删除".into()))
}

pub fn comic_prompt_template_list_impl(
    db: &Db,
    project_id: &str,
) -> AppResult<Vec<ComicPromptTemplate>> {
    db.with_read(|conn| {
        ensure_comic_project(conn, project_id, false)?;
        let mut stmt = conn.prepare(
            "SELECT t.id, t.project_id, t.name, t.category, t.description,
                    t.created_at, t.updated_at,
                    (SELECT COUNT(*) FROM comic_prompt_versions v WHERE v.template_id = t.id),
                    (SELECT v.id FROM comic_prompt_versions v
                      WHERE v.template_id = t.id AND v.is_default = 1),
                    (SELECT v.version_no FROM comic_prompt_versions v
                      WHERE v.template_id = t.id AND v.is_default = 1),
                    (SELECT v.content_hash FROM comic_prompt_versions v
                      WHERE v.template_id = t.id AND v.is_default = 1)
             FROM comic_prompt_templates t
             WHERE t.project_id = ?1
             ORDER BY t.updated_at DESC, t.name COLLATE NOCASE
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![project_id, MAX_LIST_ROWS], |row| {
            Ok(ComicPromptTemplate {
                id: row.get(0)?,
                project_id: row.get(1)?,
                name: row.get(2)?,
                category: row.get(3)?,
                description: row.get(4)?,
                created_at: row.get(5)?,
                updated_at: row.get(6)?,
                version_count: row.get(7)?,
                default_version_id: row.get(8)?,
                default_version_no: row.get(9)?,
                default_content_hash: row.get(10)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok(out)
    })
}

pub fn comic_prompt_template_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    name: String,
    category: String,
    description: String,
) -> AppResult<ComicPromptTemplate> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let name = validate_text(&name, "模板名称", MAX_PROMPT_NAME_CHARS, false)?;
    let category = validate_enum(&category, "提示词分类", PROMPT_CATEGORIES)?;
    let description = validate_multiline_text(&description, "模板说明", MAX_LONG_TEXT_CHARS, true)?;
    let id = id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    let saved_id = db.with_transaction(|conn| {
        ensure_comic_project(conn, &project_id, true)?;
        let conflict: Option<String> = conn
            .query_row(
                "SELECT id FROM comic_prompt_templates
                 WHERE project_id = ?1 AND lower(name) = lower(?2)",
                params![project_id, name],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(existing) = conflict {
            if Some(&existing) != id.as_ref() {
                return Err(AppError::Validation(format!(
                    "模板名称「{name}」已存在，请换一个名称"
                )));
            }
        }
        let now = now_iso();
        match id {
            None => {
                let new_id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO comic_prompt_templates
                     (id, project_id, name, category, description, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
                    params![new_id, project_id, name, category, description, now],
                )?;
                Ok::<String, AppError>(new_id)
            }
            Some(id) => {
                let owner: Option<String> = conn
                    .query_row(
                        "SELECT project_id FROM comic_prompt_templates WHERE id = ?1",
                        params![id],
                        |row| row.get(0),
                    )
                    .optional()?;
                match owner {
                    Some(owner) if owner == project_id => {}
                    Some(_) => {
                        return Err(AppError::Validation("提示词模板不属于当前项目".into()));
                    }
                    None => return Err(AppError::NotFound("提示词模板不存在或已被删除".into())),
                }
                // 只更新元信息：正文永远在版本表里，改模板不能改历史正文。
                conn.execute(
                    "UPDATE comic_prompt_templates
                     SET name = ?2, category = ?3, description = ?4, updated_at = ?5
                     WHERE id = ?1 AND project_id = ?6",
                    params![id, name, category, description, now, project_id],
                )?;
                Ok::<String, AppError>(id)
            }
        }
    })?;
    db.with_read(|conn| read_prompt_template(conn, &saved_id))
}

pub fn comic_prompt_version_list_impl(
    db: &Db,
    template_id: &str,
) -> AppResult<Vec<ComicPromptVersion>> {
    db.with_read(|conn| {
        let template = read_prompt_template(conn, template_id)?;
        ensure_comic_project(conn, &template.project_id, false)?;
        let sql = format!(
            "SELECT {PROMPT_VERSION_COLUMNS} FROM comic_prompt_versions
             WHERE template_id = ?1 ORDER BY version_no DESC LIMIT ?2"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![template_id, MAX_LIST_ROWS], row_to_prompt_version)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok(out)
    })
}

/// 创建新版本：事务内取下一个版本号、清旧默认、插入新默认。
/// 不提供任何「更新旧版本正文」的入口；`content` 原样保存（仅规范化换行）。
pub fn comic_prompt_version_create_impl(
    db: &Db,
    template_id: &str,
    content: String,
    variables_json: String,
    change_note: String,
) -> AppResult<ComicPromptVersion> {
    let template_id = template_id.trim().to_string();
    if template_id.is_empty() {
        return Err(AppError::Validation("模板 ID 不能为空".into()));
    }
    let content = validate_prompt_body(&content)?;
    // 创建即校验占位符：未知变量/未闭合不能落库，避免历史版本到渲染时才失败。
    parse_comic_prompt_template(&content, &comic_prompt_variable_set())?;
    let variables = parse_prompt_variables(&variables_json)?;
    let variables_json = serde_json::to_string(&variables)?;
    let change_note =
        validate_multiline_text(&change_note, "修改说明", MAX_CHANGE_NOTE_CHARS, true)?;
    let content_hash = crate::capability::content_hash(content.as_bytes());

    let saved_id = db.with_transaction(|conn| {
        let template = read_prompt_template(conn, &template_id)?;
        ensure_comic_project(conn, &template.project_id, true)?;
        let next_no: i64 = conn.query_row(
            "SELECT COALESCE(MAX(version_no), 0) + 1 FROM comic_prompt_versions
             WHERE template_id = ?1",
            params![template_id],
            |row| row.get(0),
        )?;
        let now = now_iso();
        let id = uuid::Uuid::new_v4().to_string();
        // 默认版本唯一：先把同模板其它版本降级，再插入新默认版本（同一事务）。
        conn.execute(
            "UPDATE comic_prompt_versions SET is_default = 0 WHERE template_id = ?1",
            params![template_id],
        )?;
        conn.execute(
            "INSERT INTO comic_prompt_versions
             (id, template_id, version_no, content, variables_json, content_hash,
              change_note, is_default, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8)",
            params![
                id,
                template_id,
                next_no,
                content,
                variables_json,
                content_hash,
                change_note,
                now
            ],
        )?;
        conn.execute(
            "UPDATE comic_prompt_templates SET updated_at = ?2 WHERE id = ?1",
            params![template_id, now],
        )?;
        Ok::<String, AppError>(id)
    })?;
    db.with_read(|conn| read_prompt_version(conn, &saved_id))
}

pub fn comic_prompt_version_set_default_impl(
    db: &Db,
    template_id: &str,
    version_id: &str,
) -> AppResult<ComicPromptVersion> {
    let template_id = template_id.trim().to_string();
    let version_id = version_id.trim().to_string();
    if template_id.is_empty() || version_id.is_empty() {
        return Err(AppError::Validation("模板与版本 ID 不能为空".into()));
    }
    db.with_transaction(|conn| {
        let version = read_prompt_version(conn, &version_id)?;
        if version.template_id != template_id {
            return Err(AppError::Validation("版本不属于该提示词模板".into()));
        }
        let template = read_prompt_template(conn, &template_id)?;
        ensure_comic_project(conn, &template.project_id, true)?;
        conn.execute(
            "UPDATE comic_prompt_versions SET is_default = 0 WHERE template_id = ?1",
            params![template_id],
        )?;
        conn.execute(
            "UPDATE comic_prompt_versions SET is_default = 1 WHERE id = ?1 AND template_id = ?2",
            params![version_id, template_id],
        )?;
        conn.execute(
            "UPDATE comic_prompt_templates SET updated_at = ?2 WHERE id = ?1",
            params![template_id, now_iso()],
        )?;
        read_prompt_version(conn, &version_id)
    })
}

// ── 提示词渲染（纯文本占位符，无模板语言）─────────────────────────────

/// 模板片段：普通文本原样保留，变量按名称替换。
pub enum ComicPromptSegment {
    Text(String),
    Variable(String),
}

/// 解析并校验模板占位符：未知变量、未闭合、空占位符、非法字符都在这里拒绝。
/// 创建版本与渲染共用同一套解析，避免「能存进去但渲染才炸」。
pub fn parse_comic_prompt_template(
    template: &str,
    allowed_variables: &BTreeSet<String>,
) -> AppResult<Vec<ComicPromptSegment>> {
    let mut segments = Vec::new();
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        if start > 0 {
            segments.push(ComicPromptSegment::Text(rest[..start].to_string()));
        }
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else {
            return Err(AppError::Validation(
                "提示词存在未闭合的变量占位符（缺少 }}）".into(),
            ));
        };
        let name = after[..end].trim();
        if name.is_empty() {
            return Err(AppError::Validation("提示词存在空的变量占位符 {{}}".into()));
        }
        if !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_')
        {
            return Err(AppError::Validation(format!(
                "变量名「{name}」含非法字符，只允许字母、数字、下划线和小圆点"
            )));
        }
        if !allowed_variables.contains(name) {
            return Err(AppError::Validation(format!(
                "未知变量 {{{{{name}}}}}：本轮只支持 {}",
                COMIC_PROMPT_VARIABLES.join(" / ")
            )));
        }
        segments.push(ComicPromptSegment::Variable(name.to_string()));
        rest = &after[end + 2..];
    }
    if !rest.is_empty() {
        segments.push(ComicPromptSegment::Text(rest.to_string()));
    }
    Ok(segments)
}

/// 渲染提示词：只做 `{{name}}` 文本替换。
///
/// 安全边界：不 eval、不执行代码、不调用函数、不读文件；未知变量与缺失变量都返回
/// 明确校验错误；占位符之外的文本（中文、换行、缩进、标点）原样保留，不做转义。
pub fn render_comic_prompt_template(
    template: &str,
    variables: &BTreeMap<String, String>,
    allowed_variables: &BTreeSet<String>,
) -> AppResult<String> {
    let segments = parse_comic_prompt_template(template, allowed_variables)?;
    render_comic_prompt_segments(&segments, variables)
}

/// 按已解析片段渲染：与解析共用同一份结果，避免「解析一次、校验一次、渲染再解析」口径漂移。
pub fn render_comic_prompt_segments(
    segments: &[ComicPromptSegment],
    variables: &BTreeMap<String, String>,
) -> AppResult<String> {
    let mut out = String::new();
    for segment in segments {
        match segment {
            ComicPromptSegment::Text(text) => out.push_str(text),
            ComicPromptSegment::Variable(name) => {
                let Some(value) = variables.get(name) else {
                    return Err(AppError::Validation(format!("缺少变量 {name} 的值")));
                };
                out.push_str(value);
            }
        }
    }
    Ok(out)
}

/// 模板**实际用到**的变量集合（来自解析结果，而不是原始字符串匹配）。
///
/// 关键修复（v99）：`{{ shot.dialogue }}` 这类带空格的合法占位符解析后变量名会 trim，
/// 若用 `content.contains("{{shot.dialogue}}")` 判断会被误判为「未使用」，
/// 导致必填校验被绕过、空内容也能渲染。
pub fn prompt_segment_variables(segments: &[ComicPromptSegment]) -> BTreeSet<String> {
    segments
        .iter()
        .filter_map(|segment| match segment {
            ComicPromptSegment::Variable(name) => Some(name.clone()),
            ComicPromptSegment::Text(_) => None,
        })
        .collect()
}
