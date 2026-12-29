//! 通用事项读写。

use super::*;

// ── 通用事项 ────────────────────────────────────────────────────────

/// `workspace_items` 的 Agent revision 命名空间。所有读写入口必须复用，
/// 不能把小说/漫剧等领域的 revision 类型套到事项上。
pub const ITEM_REVISION_KIND: &str = "development.item";

#[derive(Clone, Debug, Default)]
pub struct WorkspaceItemListFilter {
    pub parent_id: Option<String>,
    pub stage: Option<String>,
    pub status: Option<String>,
}

pub const ITEM_COLUMNS: &str = "id, project_id, parent_id, title, stage, status, sort_order, \
     metadata_json, created_at, updated_at";

pub const ITEM_FILTER_SQL: &str = "project_id = ?1 AND (?2 IS NULL OR parent_id = ?2) \
     AND (?3 IS NULL OR stage = ?3) AND (?4 IS NULL OR status = ?4)";

pub fn apply_item_revision(conn: &Connection, item: &mut WorkspaceItem) -> AppResult<()> {
    item.revision = crate::agent_access::domains::revision::read_revision_snapshot(
        conn,
        ITEM_REVISION_KIND,
        &item.id,
        &item.updated_at,
    )?
    .revision;
    Ok(())
}

/// 按项目 + 归属读取单个事项；不存在或跨项目统一返回 NotFound，
/// 领域层再用 `hide_missing_resource` 收敛为「资源不可访问」。
pub fn workspace_item_get_in_conn(
    conn: &Connection,
    project_id: &str,
    item_id: &str,
) -> AppResult<WorkspaceItem> {
    let mut item = conn
        .query_row(
            &format!(
                "SELECT {ITEM_COLUMNS} FROM workspace_items WHERE id = ?1 AND project_id = ?2"
            ),
            params![item_id, project_id],
            row_to_item,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("事项不存在: {item_id}")))?;
    apply_item_revision(conn, &mut item)?;
    Ok(item)
}

/// 桌面端全量列表：保持既有行为（不分页、不筛选）。
pub fn workspace_item_list_impl(db: &Db, project_id: &str) -> AppResult<Vec<WorkspaceItem>> {
    db.with_read(|conn| {
        ensure_project_exists(conn, project_id)?;
        let mut stmt = conn.prepare(&format!(
            "SELECT {ITEM_COLUMNS} FROM workspace_items
             WHERE project_id = ?1
             ORDER BY sort_order, created_at, id"
        ))?;
        let rows = stmt.query_map(params![project_id], row_to_item)?;
        let mut out = Vec::new();
        for row in rows {
            let mut item = row.map_err(AppError::from)?;
            apply_item_revision(conn, &mut item)?;
            out.push(item);
        }
        Ok(out)
    })
}

/// Agent 分页列表：过滤条件与总数在同一 SQLite 快照内读取。
pub fn workspace_item_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    filter: &WorkspaceItemListFilter,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<WorkspaceItem>, i64)> {
    ensure_project_exists(conn, project_id)?;
    let total: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM workspace_items WHERE {ITEM_FILTER_SQL}"),
        params![
            project_id,
            filter.parent_id.as_deref(),
            filter.stage.as_deref(),
            filter.status.as_deref()
        ],
        |row| row.get(0),
    )?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {ITEM_COLUMNS} FROM workspace_items
         WHERE {ITEM_FILTER_SQL}
         ORDER BY sort_order, created_at, id
         LIMIT ?5 OFFSET ?6"
    ))?;
    let rows = stmt.query_map(
        params![
            project_id,
            filter.parent_id.as_deref(),
            filter.stage.as_deref(),
            filter.status.as_deref(),
            i64::from(limit),
            i64::from(offset)
        ],
        row_to_item,
    )?;
    let mut out = Vec::new();
    for row in rows {
        let mut item = row.map_err(AppError::from)?;
        apply_item_revision(conn, &mut item)?;
        out.push(item);
    }
    Ok((out, total))
}

/// 父事项校验：必须同项目，且沿 parent 链上溯不得回到自身（防环）。
pub fn validate_parent(
    conn: &Connection,
    project_id: &str,
    item_id: Option<&str>,
    parent_id: Option<&str>,
) -> AppResult<()> {
    let Some(parent_id) = parent_id else {
        return Ok(());
    };
    if item_id == Some(parent_id) {
        return Err(AppError::Validation("事项不能以自身为父级".into()));
    }
    let mut cursor = Some(parent_id.to_string());
    // 防御性上限：数据被外部改坏形成环时也不能无限循环。
    for _ in 0..128 {
        let Some(current) = cursor else {
            return Ok(());
        };
        let row: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT project_id, parent_id FROM workspace_items WHERE id = ?1",
                params![current],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((parent_project, next)) = row else {
            return Err(AppError::Validation("父级事项不存在".into()));
        };
        if parent_project != project_id {
            return Err(AppError::Validation("父级事项不属于当前项目".into()));
        }
        if item_id == Some(current.as_str()) {
            return Err(AppError::Validation("事项层级不能形成循环".into()));
        }
        cursor = next;
    }
    Err(AppError::Validation("事项层级过深或存在循环".into()))
}

/// 保存事项：id 为空 = 新建；更新时项目不可变（防止跨项目搬移绕过校验）。
///
/// 仅测试夹具使用的旧签名：生产路径必须走 `workspace_item_save_checked_impl`，
/// 避免任何无 `expectedRevision` 的桌面写入绕过版本校验。
#[cfg(test)]
pub fn workspace_item_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    parent_id: Option<String>,
    title: String,
    stage: Option<String>,
    status: Option<String>,
    sort_order: Option<i64>,
    metadata_json: Option<String>,
) -> AppResult<WorkspaceItem> {
    workspace_item_save_checked_impl(
        db,
        id,
        project_id,
        parent_id,
        title,
        stage,
        status,
        sort_order,
        metadata_json,
        None,
    )
}

/// 桌面端事项保存：可选 expectedRevision；创建时禁止传入版本。
///
/// 版本推进与业务写入在同一个 `BEGIN IMMEDIATE` 事务内完成。旧调用方不传
/// expectedRevision 时仍会推进版本，避免 Agent 读不到 UI 的后续修改。
#[allow(clippy::too_many_arguments)]
pub fn workspace_item_save_checked_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    parent_id: Option<String>,
    title: String,
    stage: Option<String>,
    status: Option<String>,
    sort_order: Option<i64>,
    metadata_json: Option<String>,
    expected_revision: Option<i64>,
) -> AppResult<WorkspaceItem> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let requested_id = id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if requested_id.is_none() && expected_revision.is_some() {
        return Err(AppError::Validation(
            "创建事项不能传入 expectedRevision".into(),
        ));
    }
    if expected_revision.is_some_and(|value| value < 0) {
        return Err(AppError::Validation("expectedRevision 不能为负数".into()));
    }

    db.with_transaction(|conn| {
        // 项目归档仅推进项目自身版本，可能仍有旧页面持有合法的事项版本。
        // 在写事务内独立检查项目状态，避免归档后迟到的创建/更新仍然成功。
        let project_status: String = conn
            .query_row(
                "SELECT status FROM workspace_projects WHERE id = ?1",
                params![project_id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("工作空间项目不存在: {project_id}")))?;
        if project_status != "active" {
            return Err(AppError::Validation(
                "项目已归档，恢复为进行中后才能修改事项".into(),
            ));
        }
        let before = match requested_id.as_deref() {
            Some(item_id) => {
                Some(workspace_item_get_in_conn(conn, &project_id, item_id)?.updated_at)
            }
            None => None,
        };
        let saved = workspace_item_save_in_conn(
            conn,
            requested_id.clone(),
            &project_id,
            parent_id,
            title,
            stage,
            status,
            sort_order,
            metadata_json,
        )?;
        let next = crate::agent_access::domains::revision::bump_revision_from(
            conn,
            ITEM_REVISION_KIND,
            &saved.id,
            expected_revision,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
            before.as_deref().unwrap_or(""),
            &saved.updated_at,
            "",
        )?;
        let mut saved = saved;
        saved.revision = next;
        Ok(saved)
    })
}

/// 事务内事项保存核心：桌面 IPC 与 Agent 三入口共用，禁止在入口层重复 SQL。
/// 调用方必须已在事务中，并自行完成权限、项目类型和 revision 校验。
#[allow(clippy::too_many_arguments)]
pub fn workspace_item_save_in_conn(
    conn: &Connection,
    id: Option<String>,
    project_id: &str,
    parent_id: Option<String>,
    title: String,
    stage: Option<String>,
    status: Option<String>,
    sort_order: Option<i64>,
    metadata_json: Option<String>,
) -> AppResult<WorkspaceItem> {
    let title = validate_text(&title, "事项标题", MAX_ITEM_TITLE_CHARS, false)?;
    let stage = match stage {
        None => String::new(),
        Some(value) => validate_text(&value, "阶段", MAX_STAGE_CHARS, true)?,
    };
    let status = match status {
        None => "todo".to_string(),
        Some(value) => validate_enum(&value, "事项状态", ITEM_STATUSES)?,
    };
    let sort_order = sort_order.unwrap_or(0);
    if !(-1_000_000..=1_000_000).contains(&sort_order) {
        return Err(AppError::Validation("排序值超出范围".into()));
    }
    let metadata_json = normalize_json_object(metadata_json, "事项元数据", MAX_METADATA_BYTES)?;
    let parent_id = normalize_optional_id(parent_id, "父级事项")?;
    let project_id = project_id.trim();
    let id = id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    ensure_project_exists(conn, project_id)?;
    let saved_id = match id {
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            validate_parent(conn, project_id, Some(&id), parent_id.as_deref())?;
            let now = now_iso();
            conn.execute(
                "INSERT INTO workspace_items
                 (id, project_id, parent_id, title, stage, status, sort_order,
                  metadata_json, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
                params![
                    id,
                    project_id,
                    parent_id,
                    title,
                    stage,
                    status,
                    sort_order,
                    metadata_json,
                    now
                ],
            )?;
            id
        }
        Some(id) => {
            let existing_project: Option<String> = conn
                .query_row(
                    "SELECT project_id FROM workspace_items WHERE id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(existing_project) = existing_project else {
                return Err(AppError::NotFound(format!("事项不存在: {id}")));
            };
            if existing_project != project_id {
                return Err(AppError::Validation("事项所属项目不可变更".into()));
            }
            validate_parent(conn, project_id, Some(&id), parent_id.as_deref())?;
            let now = now_iso();
            let changed = conn.execute(
                "UPDATE workspace_items
                 SET parent_id = ?1, title = ?2, stage = ?3, status = ?4,
                     sort_order = ?5, metadata_json = ?6, updated_at = ?7
                 WHERE id = ?8 AND project_id = ?9",
                params![
                    parent_id,
                    title,
                    stage,
                    status,
                    sort_order,
                    metadata_json,
                    now,
                    id,
                    project_id
                ],
            )?;
            if changed == 0 {
                return Err(AppError::NotFound(format!("事项不存在: {id}")));
            }
            id
        }
    };

    workspace_item_get_in_conn(conn, project_id, &saved_id)
}

/// 删除事项：级联删除其子事项；任务与外部文件不受影响。
pub fn workspace_item_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    let deleted = db.with_conn(|conn| {
        let deleted = conn.execute("DELETE FROM workspace_items WHERE id = ?1", params![id])?;
        Ok::<usize, AppError>(deleted)
    })?;
    if deleted == 0 {
        return Err(AppError::NotFound(format!("事项不存在: {id}")));
    }
    Ok(())
}

/// Legacy IPC has no user-confirmed subtree snapshot. Preserve harmless leaf
/// compatibility only; never route a potentially cascading delete around the
/// checked service. Internal callers explicitly choosing delete_impl remain
/// separate. The actual owner and writable state are checked in this transaction.
pub fn workspace_item_delete_legacy_ipc_impl(db: &Db, id: &str) -> AppResult<()> {
    let actor = crate::agent_access::Principal::local(crate::agent_access::Source::Ui);
    db.with_transaction(|conn| {
        let project_id: String = conn.query_row(
            "SELECT project_id FROM workspace_items WHERE id=?1",
            params![id], |row| row.get(0),
        ).optional()?.ok_or_else(|| AppError::NotFound("事项不存在".into()))?;
        let project = crate::agent_access::domains::policy::resolve_workspace_project(
            conn, &actor, &project_id, None, true,
        )?;
        let preview = item_delete_preview_in_conn(conn, &project, id)?;
        let impact = &preview.impact;
        if impact.descendants_deleted != 0 || impact.game_links_deleted != 0
            || impact.issue_links_deleted != Some(0) || impact.visual_links_deleted != Some(0)
            || impact.item_reviews_deleted != Some(0) {
            return Err(AppError::Conflict("事项包含关联或子项，请先预览完整影响并确认删除".into()));
        }
        let input = ItemDeleteInput {
            id: id.into(), expected_revision: preview.target.revision,
            preview_hash: preview.preview_hash, confirm: true, cascade_children: false,
        };
        item_delete_in_conn(conn, &project, &input, &actor)?;
        Ok(())
    })
}

// ── 任务关联 ────────────────────────────────────────────────────────

pub fn workspace_task_link_list_impl(
    db: &Db,
    project_id: &str,
) -> AppResult<Vec<WorkspaceTaskLink>> {
    db.with_read(|conn| {
        ensure_project_exists(conn, project_id)?;
        let mut stmt = conn.prepare(
            "SELECT l.project_id, l.task_id, l.created_at,
                    t.title, t.status, t.priority, t.due_at
             FROM workspace_task_links l
             JOIN tasks t ON t.id = l.task_id
             WHERE l.project_id = ?1
             ORDER BY l.created_at, t.id",
        )?;
        let rows = stmt.query_map(params![project_id], |row| {
            Ok(WorkspaceTaskLink {
                project_id: row.get("project_id")?,
                task_id: row.get("task_id")?,
                title: row.get("title")?,
                status: row.get("status")?,
                priority: row.get("priority")?,
                due_at: row.get("due_at")?,
                created_at: row.get("created_at")?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok(out)
    })
}

// Read operations continue to use ensure_project_exists so archived links remain visible.
fn ensure_task_links_project_writable(conn: &rusqlite::Connection, project_id: &str) -> AppResult<()> {
    let status: String = conn
        .query_row("SELECT status FROM workspace_projects WHERE id = ?1", params![project_id], |row| row.get(0))
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("工作空间项目不存在: {project_id}")))?;
    if status == "archived" {
        return Err(AppError::Validation("项目已归档，任务关联只读；请先恢复项目".into()));
    }
    Ok(())
}

/// 关联现有任务：只存关联，不复制任务内容；重复关联幂等。
///
/// 独立写入口必须自己开启 `BEGIN IMMEDIATE` 事务：归档状态检查、任务存在检查与
/// `INSERT OR IGNORE` 必须在同一写事务内完成。否则并发归档可能在「读到 active」
/// 与「写入关联」之间提交，留下归档后新增的关联行。已有事务内的调用者继续复用
/// [`workspace_task_link_add_tx`]，不得在这里重复开启嵌套事务。
pub fn workspace_task_link_add_impl(db: &Db, project_id: &str, task_id: &str) -> AppResult<()> {
    db.with_transaction(|conn| workspace_task_link_add_tx(conn, project_id, task_id))
}

/// 连接级关联（v82）：供文件导入在**带守卫的写事务**内复用。
///
/// 与 [`workspace_task_link_add_impl`] 语义一致，唯一区别是复用调用方提供的连接，
/// 让「建任务 + 关联项目」与「导入租约校验」落在同一个事务边界内：
/// 不会出现「任务已建、关联失败」导致重试时重复建任务。
pub fn workspace_task_link_add_tx(
    conn: &rusqlite::Connection,
    project_id: &str,
    task_id: &str,
) -> AppResult<()> {
    let task_id = task_id.trim();
    if task_id.is_empty() {
        return Err(AppError::Validation("任务 ID 不能为空".into()));
    }
    let now = now_iso();
    ensure_task_links_project_writable(conn, project_id)?;
    let task_exists = conn
        .query_row(
            "SELECT 1 FROM tasks WHERE id = ?1",
            params![task_id],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    if !task_exists {
        return Err(AppError::NotFound(format!("任务不存在: {task_id}")));
    }
    conn.execute(
        "INSERT OR IGNORE INTO workspace_task_links (project_id, task_id, created_at)
         VALUES (?1, ?2, ?3)",
        params![project_id, task_id, now],
    )?;
    Ok(())
}

pub fn workspace_task_unlink_impl(db: &Db, project_id: &str, task_id: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        let removed = workspace_task_unlink_tx(conn, project_id, task_id)?;
        if removed == 0 {
            return Err(AppError::NotFound("任务关联不存在".into()));
        }
        Ok(())
    })
}

/// 复用调用方的写事务，原子守护 v124 的最后一个项目任务来源。
/// 未关联时返回 0，由桌面入口或幂等 API 各自决定对外语义。
pub fn workspace_task_unlink_tx(
    conn: &Connection,
    project_id: &str,
    task_id: &str,
) -> AppResult<usize> {
    ensure_task_links_project_writable(conn, project_id)?;
    let (has_workspace_link, has_plan_link, has_feature_link): (bool, bool, bool) = conn.query_row(
        "SELECT
            EXISTS(SELECT 1 FROM workspace_task_links
                   WHERE project_id = ?1 AND task_id = ?2),
            EXISTS(SELECT 1 FROM task_plan_links
                   WHERE project_id = ?1 AND task_id = ?2),
            EXISTS(SELECT 1 FROM planning_feature_task_links
                   WHERE workspace_project_id = ?1 AND task_id = ?2)",
        params![project_id, task_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    if !has_workspace_link {
        return Ok(0);
    }

    // 与 v124 创建关系的项目归属口径一致：本项目的计划关联可继续提供归属
    // （包括无阶段行），但其他项目或开发面板的手工弱引用不能替代项目关联。
    // 结构化错误码让前端按标识展示「查看阻塞功能」，不再匹配中文文案；文案本身保持
    // 面向用户的原有语义。
    if has_feature_link && !has_plan_link {
        return Err(AppError::TaskLinkBlockedByFeature(
            "此任务仍关联本项目的功能，且没有其他有效项目任务来源；请先解除对应功能关联"
                .into(),
        ));
    }
    if !has_plan_link {
        crate::development_lifecycle::links::ensure_task_unlink_allowed(conn, project_id, task_id)?;
    }

    conn.execute(
        "DELETE FROM workspace_task_links WHERE project_id = ?1 AND task_id = ?2",
        params![project_id, task_id],
    )
    .map_err(AppError::from)
}

// ── 小说卷/章（B1，v58）─────────────────────────────────────────────
