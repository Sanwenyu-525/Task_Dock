//! 项目与实例 CRUD。

use super::*;

// ── 项目 CRUD ────────────────────────────────────────────────────────

/// 项目列表：默认先 active 后 archived，同状态按更新时间倒序。
/// `status` 可筛选；非法值直接报校验错误，不静默忽略。
pub fn workspace_project_list_impl(
    db: &Db,
    status: Option<String>,
) -> AppResult<Vec<WorkspaceProject>> {
    let status = match status
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        None => None,
        Some(value) => Some(validate_enum(&value, "status", PROJECT_STATUSES)?),
    };
    db.with_read(|conn| {
        let sql = "SELECT p.id, p.name, p.kind, p.status, p.root_path, p.dev_project_id,
                          p.note, p.created_at, p.updated_at, p.revision,
                          d.name AS dev_project_name,
                          (SELECT COUNT(*) FROM workspace_items i WHERE i.project_id = p.id) AS item_count,
                          (SELECT COUNT(*) FROM workspace_task_links l WHERE l.project_id = p.id) AS task_link_count
                   FROM workspace_projects p
                   LEFT JOIN dev_projects d ON d.id = p.dev_project_id
                   WHERE (?1 IS NULL OR p.status = ?1)
                   ORDER BY CASE p.status WHEN 'active' THEN 0 ELSE 1 END,
                            p.updated_at DESC, p.name";
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(params![status], row_to_project)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok(out)
    })
}

/// 保存项目：id 为空 = 新建；`root_path` 允许为空（未设置）或必须是绝对路径。
/// 目录不存在不阻止保存（移动硬盘/网络盘可能暂时离线），读侧返回 rootExists=false。
///
/// 收敛后：项目名称/类型与初始计划统一交给 `ProjectService`（项目根 + 计划同一事务）；
/// 根目录、开发仓库引用与备注仍由工作空间专属接口写入。
pub fn workspace_project_save_impl(
    db: &Db,
    id: Option<String>,
    name: String,
    kind: String,
    root_path: Option<String>,
    dev_project_id: Option<String>,
    note: Option<String>,
) -> AppResult<WorkspaceProject> {
    workspace_project_save_checked_impl(db, id, name, kind, root_path, dev_project_id, note, None)
}

#[allow(clippy::too_many_arguments)]
pub fn workspace_project_save_checked_impl(
    db: &Db,
    id: Option<String>,
    name: String,
    kind: String,
    root_path: Option<String>,
    dev_project_id: Option<String>,
    note: Option<String>,
    expected_project_revision: Option<i64>,
) -> AppResult<WorkspaceProject> {
    let name = validate_text(&name, "项目名称", MAX_NAME_CHARS, false)?;
    let kind = validate_enum(&kind, "项目类型", PROJECT_KINDS)?;
    let root_path = validate_root_path(root_path)?;
    let dev_project_id = normalize_optional_id(dev_project_id, "关联开发项目")?;
    let note = match note {
        None => String::new(),
        Some(value) => validate_text(&value, "备注", MAX_NOTE_CHARS, true)?,
    };
    let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    if id.is_none() && expected_project_revision.is_some() {
        return Err(AppError::Validation("新建项目不能携带起始版本".into()));
    }

    match id {
        None => {
            let summary = crate::project_hub::service::create_project_root(
                db,
                crate::project_hub::service::CreateProjectRootInput {
                    name,
                    kind,
                    description: String::new(),
                    goal: String::new(),
                    target_date: None,
                    root_path: Some(root_path),
                    dev_project_id,
                    note: Some(note),
                    template_id: None,
                    plan_name: None,
                    plan_description: None,
                    plan_status: None,
                    plan_sort_order: None,
                },
            )?;
            db.with_read(|conn| read_project(conn, &summary.id))
        }
        Some(id) => {
            db.with_transaction(|conn| {
                // 项目根版本比对和工作空间字段写入共用事务，旧调用方仍可省略版本。
                crate::project_hub::service::apply_project_root_fields_tx(
                    conn,
                    &id,
                    crate::project_hub::service::ProjectRootPatch {
                        name: Some(name),
                        kind: Some(kind),
                        ..Default::default()
                    },
                    expected_project_revision,
                )?;
                conn.execute(
                    "UPDATE workspace_projects
                     SET root_path = ?1, dev_project_id = ?2, note = ?3, updated_at = ?4
                     WHERE id = ?5",
                    params![root_path, dev_project_id, note, now_iso(), id],
                )?;
                // 旧数据修复：编辑即收敛，保证项目始终有合法 active 计划。
                crate::project_hub::service::ensure_project_plan_tx(conn, &id)?;
                // Read the saved snapshot before releasing the writer transaction.
                read_project(conn, &id)
            })
        }
    }
}

pub fn workspace_project_get_impl(db: &Db, id: &str) -> AppResult<WorkspaceProject> {
    db.with_read(|conn| read_project(conn, id))
}

pub fn workspace_project_progress_impl(
    db: &Db,
    project_id: &str,
) -> AppResult<WorkspaceProjectProgress> {
    db.with_read(|conn| {
        ensure_project_exists(conn, project_id)?;
        // 单条 SQL 给出一致快照，任务计数与事项计数分开，避免关联任务被重复计入同一百分比。
        conn.query_row(
            "SELECT COUNT(*),
                COALESCE(SUM(status = 'todo'), 0), COALESCE(SUM(status = 'doing'), 0),
                COALESCE(SUM(status = 'blocked'), 0), COALESCE(SUM(status = 'done'), 0),
                COALESCE(SUM(status = 'archived'), 0),
                (SELECT COUNT(*) FROM workspace_task_links l JOIN tasks t ON t.id = l.task_id WHERE l.project_id = ?1),
                (SELECT COUNT(*) FROM workspace_task_links l JOIN tasks t ON t.id = l.task_id
                 WHERE l.project_id = ?1 AND t.status = 'completed')
             FROM workspace_items WHERE project_id = ?1",
            params![project_id],
            |row| {
                let total: i64 = row.get(0)?;
                let done: i64 = row.get(4)?;
                let archived: i64 = row.get(5)?;
                let task_total: i64 = row.get(6)?;
                let task_completed: i64 = row.get(7)?;
                Ok(WorkspaceProjectProgress {
                    project_id: project_id.to_string(), items_total: total,
                    items_todo: row.get(1)?, items_doing: row.get(2)?, items_blocked: row.get(3)?,
                    items_done: done, items_archived: archived,
                    items_percent: (total > archived).then(|| done * 100 / (total - archived)),
                    linked_tasks_total: task_total, linked_tasks_completed: task_completed,
                    linked_tasks_percent: (task_total > 0).then(|| task_completed * 100 / task_total),
                })
            },
        ).map_err(AppError::from)
    })
}

/// 归档/恢复项目：只改项目生命周期状态，不删除项目、事项、任务关联或外部文件，
/// 也不改写计划执行状态（两个轴互不覆盖）。
pub fn workspace_project_set_status_impl(
    db: &Db,
    id: &str,
    status: String,
) -> AppResult<WorkspaceProject> {
    let status = validate_enum(&status, "项目状态", PROJECT_STATUSES)?;
    crate::project_hub::service::set_project_status(db, id, &status)?;
    workspace_project_get_impl(db, id)
}

/// 删除项目：统一走 `ProjectService::delete_project`。
/// 级联删除项目根下的计划容器、项目域数据与工作空间登记；任务、知识库、Skill、
/// MCP 与共享能力只解除关联，不删除本体；外部目录与开发项目登记不受影响。
pub fn workspace_project_delete_impl(db: &Db, id: &str) -> AppResult<()> {
    crate::project_hub::service::delete_project(db, id)?;
    Ok(())
}

/// 显式设置活跃项目（空 = 清除）；只接受已存在项目。
pub fn workspace_set_active_project_impl(db: &Db, project_id: Option<String>) -> AppResult<String> {
    let project_id = project_id.unwrap_or_default().trim().to_string();
    db.with_conn(|conn| {
        set_active_project(conn, &project_id)?;
        Ok(())
    })?;
    Ok(project_id)
}

// ── 实例状态 ────────────────────────────────────────────────────────

pub fn workspace_instance_get_impl(db: &Db, project_id: &str) -> AppResult<WorkspaceInstance> {
    db.with_read(|conn| {
        ensure_project_exists(conn, project_id)?;
        let instance = conn
            .query_row(
                "SELECT project_id, active_module, layout_json, last_opened_at
                 FROM workspace_instances WHERE project_id = ?1",
                params![project_id],
                |row| {
                    let raw_layout: String = row.get("layout_json")?;
                    let layout_json = match serde_json::from_str::<serde_json::Value>(&raw_layout) {
                        Ok(value) if value.is_object() => raw_layout,
                        _ => "{}".to_string(),
                    };
                    Ok(WorkspaceInstance {
                        project_id: row.get("project_id")?,
                        active_module: row.get("active_module")?,
                        layout_json,
                        last_opened_at: row.get("last_opened_at")?,
                    })
                },
            )
            .optional()?;
        Ok(instance.unwrap_or_else(|| WorkspaceInstance {
            project_id: project_id.to_string(),
            active_module: "overview".to_string(),
            layout_json: "{}".to_string(),
            last_opened_at: None,
        }))
    })
}

/// 保存实例状态（upsert）：**只更新该项目自己的模块与布局**。
///
/// 不写 `workspace_active_project`：活跃项目属于「用户的项目选择」，
/// 由 `workspace_set_active_project` / 打开项目这些显式意图维护。旧实现在这里
/// 顺手写活跃键，导致「切到 B 之后，A 的延迟模块保存把活跃项目改回 A」。
pub fn workspace_instance_save_impl(
    db: &Db,
    project_id: &str,
    active_module: String,
    layout_json: Option<String>,
) -> AppResult<WorkspaceInstance> {
    let active_module = {
        let module = validate_text(&active_module, "活动模块", MAX_MODULE_CHARS, false)?;
        module
    };
    // 省略布局表示只切换模块；显式传 {} 才清空布局。
    let layout_json = layout_json
        .map(|value| normalize_json_object(Some(value), "布局", MAX_LAYOUT_BYTES))
        .transpose()?;
    let now = now_iso();
    db.with_conn(|conn| {
        ensure_project_exists(conn, project_id)?;
        conn.execute(
            "INSERT INTO workspace_instances (project_id, active_module, layout_json, last_opened_at)
             VALUES (?1, ?2, COALESCE(?3, '{}'), ?4)
             ON CONFLICT(project_id) DO UPDATE SET
               active_module = excluded.active_module,
               layout_json = COALESCE(?3, workspace_instances.layout_json),
               last_opened_at = excluded.last_opened_at",
            params![project_id, active_module, layout_json, now],
        )?;
        Ok(())
    })?;
    workspace_instance_get_impl(db, project_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project_hub::service::{update_project, ProjectRootPatch};

    #[test]
    fn checked_project_save_rejects_stale_workspace_fields_as_one_transaction() {
        let db = Db::open_in_memory().unwrap();
        let original = workspace_project_save_impl(
            &db,
            None,
            "旧标题".into(),
            "novel".into(),
            None,
            None,
            Some("原备注".into()),
        )
        .unwrap();
        let changed = update_project(
            &db,
            &original.id,
            ProjectRootPatch {
                name: Some("CLI 改名".into()),
                description: Some("CLI 描述".into()),
                expected_project_revision: Some(original.revision),
                ..Default::default()
            },
        )
        .unwrap();
        let desktop_save = |name: &str, revision| {
            workspace_project_save_checked_impl(
                &db,
                Some(original.id.clone()),
                name.into(),
                "novel".into(),
                None,
                None,
                Some("桌面草稿备注".into()),
                Some(revision),
            )
        };
        assert!(matches!(
            desktop_save("旧标题", original.revision),
            Err(AppError::Conflict(_))
        ));
        let read_back = workspace_project_get_impl(&db, &original.id).unwrap();
        assert_eq!(
            (read_back.name.as_str(), read_back.note.as_str()),
            ("CLI 改名", "原备注")
        );
        assert_eq!(read_back.revision, changed.revision);
        let saved = desktop_save(&read_back.name, read_back.revision).unwrap();
        assert_eq!(
            (saved.name.as_str(), saved.note.as_str()),
            ("CLI 改名", "桌面草稿备注")
        );
        assert_eq!(saved.revision, changed.revision + 1);
        let listed = workspace_project_list_impl(&db, None).unwrap();
        assert_eq!(listed[0].revision, saved.revision);
    }
}
