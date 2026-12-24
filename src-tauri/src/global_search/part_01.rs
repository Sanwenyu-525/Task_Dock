use super::*;

#[derive(Debug, Clone, Serialize)]
pub struct GlobalSearchResult {
    /// 结果自身的稳定 id（跳转定位主键；来源随 kind 而异，见各分类说明）。
    pub id: String,
    /// 所属分类（`CATEGORIES` 之一）。
    pub category: String,
    /// 分类内子类型（如 task/session/run/project/image…）。
    pub kind: String,
    pub title: String,
    pub subtitle: String,
    pub snippet: String,
    pub occurred_at: Option<String>,
    pub status: Option<String>,
    pub priority: Option<i64>,
    /// 跳转目标 id（通常与定位接口的 id 参数对应；无跳转语义时为 null）。
    pub target_id: Option<String>,
    /// 父级 id（如 run 的会话 id、快照的关联任务 id、feature 的项目 id）。
    /// planning 分类的父级/目标是**计划 ID**（planning_projects.id，ADR-0010）。
    pub parent_id: Option<String>,
    /// planning 专用的项目根（`workspace_projects.id`）：前端导航/授权只认它，
    /// 不从 parent_id 猜测身份；其余分类恒为 None（ADR-0010）。
    pub workspace_project_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct GlobalSearchGroup {
    pub category: String,
    pub items: Vec<GlobalSearchResult>,
    /// 后端按 limit+1 探测：还有更多未返回的结果。
    pub has_more: bool,
}

#[derive(Debug, Serialize)]
pub struct GlobalSearchResponse {
    /// 实际用于查询的关键词（trim/截断后）。
    pub query: String,
    /// 仅包含有命中的分组；组顺序固定（tasks → planning）。
    pub groups: Vec<GlobalSearchGroup>,
    pub total_returned: usize,
}

pub use crate::db::like_pattern;

/// 字符边界安全的截断（按 char 计数，超出以 … 收尾；… 计入上限）。
pub fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    if max <= 1 {
        return "…".to_string();
    }
    let keep = max - 1;
    let mut out: String = s.chars().take(keep).collect();
    out.push('…');
    out
}

/// 首行提取（收集箱内容可能是多行）。
pub fn first_line(s: &str) -> &str {
    s.lines().next().unwrap_or("")
}

/// 匹配等级（纯函数，可测试）：
/// 0 = 标题精确匹配，1 = 标题前缀，2 = 标题包含，3 = 摘要/正文/元数据命中，
/// 4 = 其他列命中（如分类/标签/路径），数值越小越靠前。
pub fn rank_match(query: &str, title: &str, body: &str) -> u8 {
    let q = query.to_lowercase();
    if q.is_empty() {
        return 4;
    }
    let t = title.to_lowercase();
    if t == q {
        return 0;
    }
    if t.starts_with(&q) {
        return 1;
    }
    if t.contains(&q) {
        return 2;
    }
    if body.to_lowercase().contains(&q) {
        return 3;
    }
    4
}

/// 候选：匹配等级 + 结果。组内先按等级稳定排序，再截断。
pub type Candidate = (u8, GlobalSearchResult);

pub fn finish_group(
    category: &str,
    mut candidates: Vec<Candidate>,
    limit: usize,
) -> Option<GlobalSearchGroup> {
    if candidates.is_empty() {
        return None;
    }
    // 稳定排序：同级保持调用方给定的业务次序（SQL ORDER BY 已确定）。
    candidates.sort_by_key(|(rank, _)| *rank);
    let has_more = candidates.len() > limit;
    candidates.truncate(limit);
    Some(GlobalSearchGroup {
        category: category.to_string(),
        items: candidates.into_iter().map(|(_, r)| r).collect(),
        has_more,
    })
}

pub fn norm_limit(limit_per_category: u32) -> usize {
    let l = if limit_per_category == 0 {
        DEFAULT_LIMIT_PER_CATEGORY
    } else {
        limit_per_category
    };
    l.clamp(1, MAX_LIMIT_PER_CATEGORY) as usize
}

pub fn invalid_category(c: &str) -> AppError {
    AppError::Validation(format!(
        "global_search.categories 非法: {c}（允许: {}）",
        CATEGORIES.join("|")
    ))
}

pub fn search_tasks(
    conn: &Connection,
    q: &str,
    pat: &str,
    limit: i64,
    scope: Option<&str>,
) -> AppResult<Vec<Candidate>> {
    let mut stmt = conn.prepare(
        "SELECT t.id, t.title, t.description, t.status, t.priority, t.category, t.tags, \
                t.due_at, t.completed_at, t.updated_at \
         FROM tasks t \
         WHERE (t.title LIKE ?1 ESCAPE '\\' OR t.description LIKE ?1 ESCAPE '\\' \
            OR t.category LIKE ?1 ESCAPE '\\' OR t.tags LIKE ?1 ESCAPE '\\') \
           AND (?3 IS NULL OR EXISTS ( \
                SELECT 1 FROM workspace_task_links l \
                WHERE l.task_id = t.id AND l.project_id = ?3)) \
         ORDER BY (t.status = 'pending') DESC, t.updated_at DESC, t.id DESC \
         LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![pat, limit, scope], |r| {
        let id: String = r.get(0)?;
        let title: String = r.get(1)?;
        let description: Option<String> = r.get(2)?;
        let status: String = r.get(3)?;
        let priority: i64 = r.get(4)?;
        let category: Option<String> = r.get(5)?;
        let tags_json: String = r.get(6)?;
        let due_at: Option<String> = r.get(7)?;
        let completed_at: Option<String> = r.get(8)?;
        let updated_at: String = r.get(9)?;
        Ok((
            id,
            title,
            description,
            status,
            priority,
            category,
            tags_json,
            due_at,
            completed_at,
            updated_at,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (
            id,
            title,
            description,
            status,
            priority,
            category,
            tags_json,
            due_at,
            completed_at,
            updated_at,
        ) = row?;
        let body = description.clone().unwrap_or_default();
        let rank = rank_match(q, &title, &body);
        let subtitle = match category.as_deref() {
            Some(c) if !c.trim().is_empty() => c.to_string(),
            _ => {
                // tags 为 JSON 数组字符串；仅在分类为空时取第一个标签做副标题。
                serde_json::from_str::<Vec<String>>(&tags_json)
                    .ok()
                    .and_then(|tags| tags.first().cloned())
                    .unwrap_or_default()
            }
        };
        out.push((
            rank,
            GlobalSearchResult {
                id: id.clone(),
                category: "tasks".into(),
                kind: "task".into(),
                title: truncate(&title, TITLE_MAX_CHARS),
                subtitle,
                snippet: truncate(body.trim(), SNIPPET_MAX_CHARS),
                occurred_at: due_at.or(completed_at).or(Some(updated_at)),
                status: Some(status),
                priority: Some(priority),
                target_id: Some(id),
                parent_id: None,
                workspace_project_id: scope.map(str::to_string),
            },
        ));
    }
    Ok(out)
}

pub fn search_clipboard(
    conn: &Connection,
    q: &str,
    _pat: &str,
    limit: i64,
) -> AppResult<Vec<Candidate>> {
    // preview/title/source_*/file_paths 已静态加密（ADR-0012），不能再由 SQL LIKE 命中。
    // 只读连接内取最近 5000 条的页字段，按条目 AAD 解密后匹配；大正文 text/html 不加载，
    // 因此全局搜索对剪贴板只覆盖标题/预览/来源/路径，不覆盖整段正文（与剪贴板页一致）。
    let mut stmt = conn.prepare(
        "SELECT i.id, i.kind, i.title, i.preview, i.source_app, i.source_title, i.file_paths, \
                i.favorite, i.pinned, i.last_seen_at, i.byte_size \
         FROM clipboard_items i \
         ORDER BY i.pinned DESC, i.favorite DESC, i.last_seen_at DESC, i.id DESC \
         LIMIT 5000",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
            r.get::<_, String>(5)?,
            r.get::<_, String>(6)?,
            r.get::<_, i64>(7)?,
            r.get::<_, i64>(8)?,
            r.get::<_, String>(9)?,
            r.get::<_, i64>(10)?,
        ))
    })?;
    let needle = q.to_lowercase();
    let mut out = Vec::new();
    for row in rows {
        let (
            id,
            kind,
            raw_title,
            raw_preview,
            raw_source_app,
            raw_source_title,
            raw_paths,
            favorite,
            pinned,
            last_seen_at,
            _byte_size,
        ) = row?;
        let decrypt = |field: &str, raw: &str| {
            crate::clipboard::secure::decrypt_if_encrypted(
                &crate::clipboard::secure::item_field_aad(&id, field),
                raw,
            )
        };
        let title = decrypt("title", &raw_title)?;
        let preview = decrypt("preview", &raw_preview)?;
        let source_app = decrypt("source_app", &raw_source_app)?;
        let source_title = decrypt("source_title", &raw_source_title)?;
        let file_paths = decrypt("file_paths", &raw_paths)?;
        let file_paths: Vec<String> = serde_json::from_str(&file_paths).unwrap_or_default();
        let hit = [&title, &preview, &source_app, &source_title]
            .into_iter()
            .any(|v| v.to_lowercase().contains(&needle))
            || file_paths
                .iter()
                .any(|p| p.to_lowercase().contains(&needle));
        if !hit {
            continue;
        }
        // 展示标题：title 优先，其次 preview 首行；正文 text / html 不返回。
        let title = if title.trim().is_empty() {
            first_line(&preview).to_string()
        } else {
            title
        };
        let rank = rank_match(q, &title, &preview);
        let mut subtitle = source_app;
        if favorite != 0 {
            if !subtitle.is_empty() {
                subtitle.push_str(" · ");
            }
            subtitle.push_str("已收藏");
        }
        if pinned != 0 {
            if !subtitle.is_empty() {
                subtitle.push_str(" · ");
            }
            subtitle.push_str("已置顶");
        }
        out.push((
            rank,
            GlobalSearchResult {
                id: id.clone(),
                category: "clipboard".into(),
                kind,
                title: truncate(&title, TITLE_MAX_CHARS),
                subtitle,
                snippet: truncate(preview.trim(), SNIPPET_MAX_CHARS),
                occurred_at: Some(last_seen_at),
                status: None,
                priority: None,
                target_id: Some(id),
                parent_id: None,
                workspace_project_id: None,
            },
        ));
    }
    out.truncate(limit.max(0) as usize);
    Ok(out)
}

pub fn search_capture(
    conn: &Connection,
    q: &str,
    pat: &str,
    limit: i64,
) -> AppResult<Vec<Candidate>> {
    let mut stmt = conn.prepare(
        "SELECT c.id, c.kind, c.content, c.url, c.note, c.status, c.created_at \
         FROM quick_capture_items c \
         WHERE c.content LIKE ?1 ESCAPE '\\' OR c.url LIKE ?1 ESCAPE '\\' \
            OR c.note LIKE ?1 ESCAPE '\\' OR c.kind LIKE ?1 ESCAPE '\\' \
         ORDER BY (c.status = 'inbox') DESC, c.created_at DESC, c.id DESC \
         LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![pat, limit], |r| {
        let id: String = r.get(0)?;
        let kind: String = r.get(1)?;
        let content: String = r.get(2)?;
        let url: Option<String> = r.get(3)?;
        let note: Option<String> = r.get(4)?;
        let status: String = r.get(5)?;
        let created_at: String = r.get(6)?;
        Ok((id, kind, content, url, note, status, created_at))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, kind, content, url, note, status, created_at) = row?;
        let title = first_line(&content).to_string();
        let body = note.clone().unwrap_or_else(|| content.clone());
        let rank = rank_match(q, &title, &body);
        // 未处理/已处理/已转任务的中文状态副标题；链接条目附 url 域名信息。
        let status_label = match status.as_str() {
            "inbox" => "未处理",
            "handled" => "已处理",
            "converted" => "已转任务",
            _ => status.as_str(),
        };
        let mut subtitle = status_label.to_string();
        if let Some(u) = url.as_deref() {
            if !u.is_empty() {
                subtitle.push_str(" · 链接");
            }
        }
        out.push((
            rank,
            GlobalSearchResult {
                id: id.clone(),
                category: "capture".into(),
                kind,
                title: truncate(&title, TITLE_MAX_CHARS),
                subtitle,
                snippet: truncate(body.trim(), SNIPPET_MAX_CHARS),
                occurred_at: Some(created_at),
                status: Some(status),
                priority: None,
                target_id: Some(id),
                parent_id: None,
                workspace_project_id: None,
            },
        ));
    }
    Ok(out)
}

pub fn search_shelf(
    conn: &Connection,
    q: &str,
    pat: &str,
    limit: i64,
    scope: Option<&str>,
) -> AppResult<Vec<Candidate>> {
    // 项目作用域只认 `shelf_project_links`（用户显式投递到项目的条目）。
    let mut stmt = conn.prepare(
        "SELECT s.id, s.kind, s.display_name, s.note, s.exists_state, s.byte_size, \
                s.storage_mode, s.updated_at \
         FROM shelf_items s \
         WHERE (s.display_name LIKE ?1 ESCAPE '\\' OR s.content LIKE ?1 ESCAPE '\\' \
            OR s.note LIKE ?1 ESCAPE '\\' \
            OR s.original_path LIKE ?1 ESCAPE '\\' OR s.managed_path LIKE ?1 ESCAPE '\\') \
           AND (?3 IS NULL OR EXISTS ( \
                SELECT 1 FROM shelf_project_links pl \
                WHERE pl.item_id = s.id AND pl.project_id = ?3)) \
         ORDER BY s.pinned DESC, s.updated_at DESC, s.id DESC \
         LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![pat, limit, scope], |r| {
        let id: String = r.get(0)?;
        let kind: String = r.get(1)?;
        let display_name: String = r.get(2)?;
        let note: Option<String> = r.get(3)?;
        let exists_state: String = r.get(4)?;
        let byte_size: i64 = r.get(5)?;
        let storage_mode: String = r.get(6)?;
        let updated_at: String = r.get(7)?;
        Ok((
            id,
            kind,
            display_name,
            note,
            exists_state,
            byte_size,
            storage_mode,
            updated_at,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, kind, display_name, note, exists_state, _byte_size, storage_mode, updated_at) =
            row?;
        let rank = rank_match(q, &display_name, &note.clone().unwrap_or_default());
        // 引用文件已失效时如实标注，不伪装成正常文件。
        let missing = exists_state == "missing";
        let mut subtitle = match storage_mode.as_str() {
            "managed" => "托管副本".to_string(),
            "link" => "链接".to_string(),
            _ => "引用".to_string(),
        };
        if missing {
            subtitle.push_str(" · 文件已失效");
        }
        out.push((
            rank,
            GlobalSearchResult {
                id: id.clone(),
                category: "shelf".into(),
                kind,
                title: truncate(&display_name, TITLE_MAX_CHARS),
                subtitle,
                snippet: truncate(note.clone().unwrap_or_default().trim(), SNIPPET_MAX_CHARS),
                occurred_at: Some(updated_at),
                status: Some(if missing {
                    "missing".into()
                } else {
                    exists_state
                }),
                priority: None,
                target_id: Some(id),
                parent_id: None,
                // 项目内搜索命中时直接带上项目根，前端无需再从 shelf 关联反查。
                workspace_project_id: scope.map(str::to_string),
            },
        ));
    }
    Ok(out)
}

/// 导航目标检索（应用 / 网址共用同一条 SQL）。`kind_scope` 只接受本模块传入的字面量片段，
/// 不拼外部输入；命中的 `category` 由调用方指定的分类名决定。
fn search_navigation_targets(
    conn: &Connection,
    q: &str,
    pat: &str,
    limit: i64,
    category: &str,
    kind_scope: &str,
) -> AppResult<Vec<Candidate>> {
    let sql = format!(
        "SELECT n.id, n.display_name, n.target_type, n.category, n.url, n.use_count, n.updated_at \
         FROM navigation_targets n \
         WHERE n.hidden = 0 AND ({kind_scope}) AND (n.display_name LIKE ?1 ESCAPE '\\' OR n.category LIKE ?1 ESCAPE '\\' \
            OR n.url LIKE ?1 ESCAPE '\\' OR n.path LIKE ?1 ESCAPE '\\' \
            OR n.app_key LIKE ?1 ESCAPE '\\' OR n.window_title_hint LIKE ?1 ESCAPE '\\' \
            OR n.exe_path LIKE ?1 ESCAPE '\\') \
         ORDER BY n.favorite DESC, n.use_count DESC, n.display_name COLLATE NOCASE, n.id DESC \
         LIMIT ?2",
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![pat, limit], |r| {
        let id: String = r.get(0)?;
        let display_name: String = r.get(1)?;
        let target_type: String = r.get(2)?;
        let category: Option<String> = r.get(3)?;
        let url: Option<String> = r.get(4)?;
        let use_count: i64 = r.get(5)?;
        let updated_at: String = r.get(6)?;
        Ok((
            id,
            display_name,
            target_type,
            category,
            url,
            use_count,
            updated_at,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, display_name, target_type, nav_category, url, use_count, updated_at) = row?;
        let body = format!(
            "{} {}",
            nav_category.clone().unwrap_or_default(),
            url.clone().unwrap_or_default()
        );
        let rank = rank_match(q, &display_name, &body);
        out.push((
            rank,
            GlobalSearchResult {
                id: id.clone(),
                category: category.into(),
                kind: target_type,
                title: truncate(&display_name, TITLE_MAX_CHARS),
                subtitle: nav_category.unwrap_or_default(),
                snippet: if use_count > 0 {
                    format!("已使用 {use_count} 次")
                } else {
                    String::new()
                },
                occurred_at: Some(updated_at),
                status: None,
                priority: None,
                target_id: Some(id),
                parent_id: None,
                workspace_project_id: None,
            },
        ));
    }
    Ok(out)
}

/// 应用分类：已保存的导航目标中排除网址（网址归 `websites` 分类，两者不能混在一起）。
pub fn search_apps(conn: &Connection, q: &str, pat: &str, limit: i64) -> AppResult<Vec<Candidate>> {
    search_navigation_targets(conn, q, pat, limit, "apps", "n.target_type <> 'url'")
}

/// 网址分类：`target_type = 'url'` 的已保存网址（与「应用与网址」页的网址口径一致）。
pub fn search_websites(conn: &Connection, q: &str, pat: &str, limit: i64) -> AppResult<Vec<Candidate>> {
    search_navigation_targets(conn, q, pat, limit, "websites", "n.target_type = 'url'")
}

/// 会话外部 ID 的可读短键：UUID 首段（8 位十六进制）或原串。
///
/// 真实来源的外部 ID 多是 UUID（`ab333f4b-958c-4c73-…`），联调来源是
/// `agentctl-<uuid>` 这类「前缀 + UUID」。整串当标题等于把主键摊在用户面前
/// （30px 图标位旁边挂 36 个字符），这里只取第一段 8 位十六进制：够区分、够短。
/// 不是 UUID 形态的外部 ID（如 `workbuddy-unknown-session`）本身可读，原样返回。
pub fn short_session_key(external_id: &str) -> String {
    let id = external_id.trim();
    if id.is_empty() {
        return String::new();
    }
    let uuid_head = id
        .split(|c: char| !c.is_ascii_alphanumeric())
        .find(|seg| seg.len() == 8 && seg.chars().all(|c| c.is_ascii_hexdigit()));
    match uuid_head {
        Some(seg) => seg.to_string(),
        None => id.to_string(),
    }
}

/// 会话标题兜底：`{来源} 会话 · 短键`。
///
/// 库里 `title` 为空时（Hook/插件没带 `task_title` 的会话，历史库里有几十条）
/// 不再回退成主键：那会变成一行 uuid，既读不懂也和别的会话分不清。
/// 完整外部 ID 仍由 `snippet` 携带，需要精确 ID 时照样能查。
pub fn session_display_title(
    source_name: &str,
    external_id: Option<&str>,
    fallback_id: &str,
) -> String {
    let raw = match external_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => id,
        None => fallback_id.trim(),
    };
    let key = short_session_key(raw);
    if key.is_empty() {
        format!("{source_name} 会话")
    } else {
        format!("{source_name} 会话 · {key}")
    }
}

/// Agent 会话与执行轮次。强制 `origin = 'real'` 且来源 `hidden = 0`；
/// 只搜标题/外部 ID/来源名/任务标题，不触碰对话内容与 payload。
/// 来源名称命中的时候返回该来源的最近会话（保证每条结果都可精确跳转）。
/// 标题为空时用 [`session_display_title`] 兜底，不把外部 ID（uuid）当标题。
pub fn search_agents(
    conn: &Connection,
    q: &str,
    pat: &str,
    limit: i64,
) -> AppResult<Vec<Candidate>> {
    let mut out = Vec::new();
    // 会话：标题 / 外部 ID / 来源名命中。
    {
        let mut stmt = conn.prepare(
            "SELECT s.id, s.title, s.external_id, s.status, s.source_id, src.display_name, s.last_seen_at \
             FROM agent_sessions s JOIN agent_sources src ON src.id = s.source_id \
             WHERE s.origin = 'real' AND src.hidden = 0 \
               AND (s.title LIKE ?1 ESCAPE '\\' OR s.external_id LIKE ?1 ESCAPE '\\' \
                 OR src.display_name LIKE ?1 ESCAPE '\\') \
             ORDER BY s.last_seen_at DESC, s.id DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![pat, limit], |r| {
            let id: String = r.get(0)?;
            let title: Option<String> = r.get(1)?;
            let external_id: Option<String> = r.get(2)?;
            let status: Option<String> = r.get(3)?;
            let source_id: String = r.get(4)?;
            let source_name: String = r.get(5)?;
            let last_seen_at: String = r.get(6)?;
            Ok((
                id,
                title,
                external_id,
                status,
                source_id,
                source_name,
                last_seen_at,
            ))
        })?;
        for row in rows {
            let (id, title, external_id, status, source_id, source_name, last_seen_at) = row?;
            // 有标题用标题；没标题用「来源 会话 · 短键」，不再把主键当标题显示。
            let title = match title.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()) {
                Some(t) => t,
                None => session_display_title(&source_name, external_id.as_deref(), &id),
            };
            let body = format!("{source_name} {}", external_id.clone().unwrap_or_default());
            let rank = rank_match(q, &title, &body);
            out.push((
                rank,
                GlobalSearchResult {
                    id: id.clone(),
                    category: "agents".into(),
                    kind: "session".into(),
                    title: truncate(&title, TITLE_MAX_CHARS),
                    subtitle: format!("会话 · {source_name}"),
                    snippet: external_id
                        .map(|e| truncate(&e, SNIPPET_MAX_CHARS))
                        .unwrap_or_default(),
                    occurred_at: Some(last_seen_at),
                    status,
                    priority: None,
                    target_id: Some(id),
                    parent_id: Some(source_id),
                    workspace_project_id: None,
                },
            ));
        }
    }
    // 轮次：任务标题命中。
    {
        let mut stmt = conn.prepare(
            "SELECT r.id, r.session_id, r.task_title, r.status, r.source_id, src.display_name, r.updated_at \
             FROM agent_runs r JOIN agent_sources src ON src.id = r.source_id \
             WHERE r.origin = 'real' AND src.hidden = 0 AND r.task_title LIKE ?1 ESCAPE '\\' \
             ORDER BY r.updated_at DESC, r.id DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![pat, limit], |r| {
            let id: String = r.get(0)?;
            let session_id: String = r.get(1)?;
            let task_title: Option<String> = r.get(2)?;
            let status: Option<String> = r.get(3)?;
            let source_id: String = r.get(4)?;
            let source_name: String = r.get(5)?;
            let updated_at: String = r.get(6)?;
            Ok((
                id,
                session_id,
                task_title,
                status,
                source_id,
                source_name,
                updated_at,
            ))
        })?;
        for row in rows {
            let (id, session_id, task_title, status, source_id, source_name, updated_at) = row?;
            let title = task_title
                .filter(|t| !t.trim().is_empty())
                .unwrap_or_else(|| "未命名轮次".into());
            let rank = rank_match(q, &title, &source_name);
            out.push((
                rank,
                GlobalSearchResult {
                    id: id.clone(),
                    category: "agents".into(),
                    kind: "run".into(),
                    title: truncate(&title, TITLE_MAX_CHARS),
                    subtitle: format!("轮次 · {source_name}"),
                    snippet: String::new(),
                    occurred_at: Some(updated_at),
                    status,
                    priority: None,
                    target_id: Some(session_id),
                    parent_id: Some(source_id),
                    workspace_project_id: None,
                },
            ));
        }
    }
    Ok(out)
}

pub fn search_workspace(
    conn: &Connection,
    q: &str,
    pat: &str,
    limit: i64,
    scope: Option<&str>,
) -> AppResult<Vec<Candidate>> {
    // 工作现场（快照）没有项目列：项目作用域经 `workspace_task_links` 收敛到
    // 「关联任务属于该项目」的快照；未关联任务的快照不进入项目内搜索。
    let mut stmt = conn.prepare(
        "SELECT w.id, w.task_id, t.title, w.name, w.note, w.source, w.item_count, w.updated_at \
         FROM workspace_snapshots w LEFT JOIN tasks t ON t.id = w.task_id \
         WHERE (w.name LIKE ?1 ESCAPE '\\' OR w.note LIKE ?1 ESCAPE '\\' \
            OR t.title LIKE ?1 ESCAPE '\\') \
           AND (?3 IS NULL OR EXISTS ( \
                SELECT 1 FROM workspace_task_links l \
                WHERE l.task_id = w.task_id AND l.project_id = ?3)) \
         ORDER BY w.updated_at DESC, w.id DESC LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![pat, limit, scope], |r| {
        let id: String = r.get(0)?;
        let task_id: Option<String> = r.get(1)?;
        let task_title: Option<String> = r.get(2)?;
        let name: String = r.get(3)?;
        let note: Option<String> = r.get(4)?;
        let source: String = r.get(5)?;
        let item_count: i64 = r.get(6)?;
        let updated_at: String = r.get(7)?;
        Ok((
            id, task_id, task_title, name, note, source, item_count, updated_at,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, task_id, task_title, name, note, source, item_count, updated_at) = row?;
        let body = format!(
            "{} {}",
            note.clone().unwrap_or_default(),
            task_title.clone().unwrap_or_default()
        );
        let rank = rank_match(q, &name, &body);
        let subtitle = match task_title.as_deref() {
            Some(t) if !t.trim().is_empty() => format!("关联任务 · {t}"),
            _ => format!("来源 · {source}"),
        };
        out.push((
            rank,
            GlobalSearchResult {
                id: id.clone(),
                category: "workspace".into(),
                kind: "snapshot".into(),
                title: truncate(&name, TITLE_MAX_CHARS),
                subtitle,
                snippet: {
                    let mut s =
                        truncate(note.clone().unwrap_or_default().trim(), SNIPPET_MAX_CHARS);
                    if item_count > 0 {
                        if !s.is_empty() {
                            s.push_str(" · ");
                        }
                        s.push_str(&format!("{item_count} 个条目"));
                    }
                    s
                },
                occurred_at: Some(updated_at),
                status: None,
                priority: None,
                target_id: Some(id),
                parent_id: task_id,
                workspace_project_id: scope.map(str::to_string),
            },
        ));
    }
    Ok(out)
}
