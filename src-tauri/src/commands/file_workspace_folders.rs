//! 目录注册表：文件工作区的用户级目录与项目级目录绑定。
//!
//! 两张表严格分开，只共享路径规范化：
//! - `file_workspace_folders`：用户级、跨项目；删项目不影响。
//! - `project_folders`：项目级，`project_id` 外键到 `workspace_projects` 并级联删除；
//!   `folder_id` 只是 `file_workspace_folders.id` 的可选软引用，不建外键、不参与权限。
//!
//! 这里只登记「目录存在且未越界」的元数据，不移动/复制磁盘目录；删除只删本表行。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::file_workspace::{self as fw};

/// 与 `src/lib/filesWorkspace/contracts.ts` 的 `FOLDER_ROLES` 保持同一枚举。
pub const FOLDER_ROLES: &[&str] = &[
    "source",
    "assets",
    "documents",
    "build",
    "export",
    "reference",
    "cache",
    "custom",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFolder {
    pub id: String,
    pub path: String,
    pub label: String,
    pub role: String,
    pub sort_order: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFolderBinding {
    pub project_id: String,
    pub folder_id: Option<String>,
    pub path: String,
    pub role: String,
    pub sort_order: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFolderPatch {
    pub label: Option<String>,
    pub role: Option<String>,
    pub sort_order: Option<i64>,
}

fn normalize_role(role: Option<&str>) -> AppResult<String> {
    let role = role.unwrap_or("custom");
    if !FOLDER_ROLES.contains(&role) {
        return Err(AppError::Validation(format!("未知目录角色: {role}")));
    }
    Ok(role.to_string())
}

fn normalize_label(path: &Path, label: Option<String>) -> String {
    label
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            path.file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.to_string())
                .unwrap_or_else(|| path.to_string_lossy().into_owned())
        })
}

fn normalize_folder_path(raw: &str) -> AppResult<String> {
    let path = fw::validate_abs_path(raw)?;
    if !path.is_dir() {
        return Err(AppError::Validation(format!(
            "目录不存在或不是目录: {}",
            path.display()
        )));
    }
    Ok(path.to_string_lossy().into_owned())
}

/// 解绑只做词法规范化，不要求目录仍存在：目录被删/移动后仍必须能取消绑定。
fn normalize_absolute_path(raw: &str) -> AppResult<String> {
    Ok(fw::validate_abs_path(raw)?.to_string_lossy().into_owned())
}

pub(crate) fn list_impl(db: &Db) -> AppResult<Vec<WorkspaceFolder>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, path, label, role, sort_order, created_at
             FROM file_workspace_folders
             ORDER BY sort_order ASC, created_at ASC, path ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(WorkspaceFolder {
                id: r.get(0)?,
                path: r.get(1)?,
                label: r.get(2)?,
                role: r.get(3)?,
                sort_order: r.get(4)?,
                created_at: r.get(5)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
}

pub(crate) fn add_impl(
    db: &Db,
    raw_path: &str,
    label: Option<String>,
    role: Option<String>,
    protected: &[PathBuf],
) -> AppResult<WorkspaceFolder> {
    let path = normalize_folder_path(raw_path)?;
    let path_buf = PathBuf::from(&path);
    fw::ensure_not_protected(&path_buf, protected)?;
    let role = normalize_role(role.as_deref())?;
    let label = normalize_label(&path_buf, label);

    db.with_transaction(|conn| {
        let exists: Option<String> = conn
            .query_row(
                "SELECT id FROM file_workspace_folders WHERE path = ?1",
                params![path],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = exists {
            return Err(AppError::Validation(format!("目录已注册: {id}")));
        }
        let next_sort: i64 = conn.query_row(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM file_workspace_folders",
            [],
            |r| r.get(0),
        )?;
        let id = uuid::Uuid::new_v4().to_string();
        let created_at = crate::agents::now_iso();
        conn.execute(
            "INSERT INTO file_workspace_folders (id, path, label, role, sort_order, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, path, label, role, next_sort, created_at],
        )
        .map_err(|e| AppError::Validation(format!("目录登记失败: {e}")))?;
        Ok(WorkspaceFolder {
            id,
            path,
            label,
            role,
            sort_order: next_sort,
            created_at,
        })
    })
}

pub(crate) fn update_impl(
    db: &Db,
    id: &str,
    patch: WorkspaceFolderPatch,
) -> AppResult<WorkspaceFolder> {
    db.with_transaction(|conn| {
        let mut current: WorkspaceFolder = conn
            .query_row(
                "SELECT id, path, label, role, sort_order, created_at
                 FROM file_workspace_folders WHERE id = ?1",
                params![id],
                |r| {
                    Ok(WorkspaceFolder {
                        id: r.get(0)?,
                        path: r.get(1)?,
                        label: r.get(2)?,
                        role: r.get(3)?,
                        sort_order: r.get(4)?,
                        created_at: r.get(5)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("目录不存在: {id}")))?;

        if let Some(label) = patch.label {
            let label = label.trim();
            if label.is_empty() {
                return Err(AppError::Validation("目录名称不能为空".into()));
            }
            current.label = label.to_string();
        }
        if let Some(role) = patch.role {
            current.role = normalize_role(Some(&role))?;
        }
        if let Some(sort_order) = patch.sort_order {
            current.sort_order = sort_order;
        }

        conn.execute(
            "UPDATE file_workspace_folders
             SET label = ?1, role = ?2, sort_order = ?3
             WHERE id = ?4",
            params![current.label, current.role, current.sort_order, id],
        )?;
        Ok(current)
    })
}

pub(crate) fn remove_impl(db: &Db, id: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM file_workspace_folders WHERE id = ?1",
            params![id],
        )?;
        Ok(())
    })
}

pub(crate) fn project_list_impl(db: &Db, project_id: &str) -> AppResult<Vec<ProjectFolderBinding>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT project_id, folder_id, path, role, sort_order, created_at
             FROM project_folders
             WHERE project_id = ?1
             ORDER BY sort_order ASC, created_at ASC, path ASC",
        )?;
        let rows = stmt.query_map(params![project_id], |r| {
            Ok(ProjectFolderBinding {
                project_id: r.get(0)?,
                folder_id: r.get(1)?,
                path: r.get(2)?,
                role: r.get(3)?,
                sort_order: r.get(4)?,
                created_at: r.get(5)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
}

pub(crate) fn project_bind_impl(
    db: &Db,
    project_id: &str,
    raw_path: &str,
    role: Option<String>,
    folder_id: Option<String>,
    protected: &[PathBuf],
) -> AppResult<ProjectFolderBinding> {
    if project_id.trim().is_empty() {
        return Err(AppError::Validation("项目 ID 为空".into()));
    }
    let path = normalize_folder_path(raw_path)?;
    fw::ensure_not_protected(Path::new(&path), protected)?;
    let role = normalize_role(role.as_deref())?;

    db.with_transaction(|conn| {
        let project_exists: Option<String> = conn
            .query_row(
                "SELECT id FROM workspace_projects WHERE id = ?1",
                params![project_id],
                |r| r.get(0),
            )
            .optional()?;
        if project_exists.is_none() {
            return Err(AppError::NotFound(format!("项目不存在: {project_id}")));
        }

        let existing: Option<(Option<String>, i64, String)> = conn
            .query_row(
                "SELECT folder_id, sort_order, created_at FROM project_folders
                 WHERE project_id = ?1 AND path = ?2",
                params![project_id, path],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;

        let (next_sort, created_at) = match existing {
            Some((old_folder_id, sort_order, created_at)) => {
                // 重新绑定只更新角色/软引用，保留原排序与首次创建时间；
                // 未显式给 folder_id 时不清掉已有软引用。
                let folder_id = folder_id.or(old_folder_id);
                conn.execute(
                    "UPDATE project_folders
                     SET role = ?1, folder_id = ?2
                     WHERE project_id = ?3 AND path = ?4",
                    params![role, folder_id, project_id, path],
                )?;
                (sort_order, created_at)
            }
            None => {
                let next_sort: i64 = conn.query_row(
                    "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM project_folders
                     WHERE project_id = ?1",
                    params![project_id],
                    |r| r.get(0),
                )?;
                let created_at = crate::agents::now_iso();
                conn.execute(
                    "INSERT INTO project_folders
                     (project_id, folder_id, path, role, sort_order, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![project_id, folder_id, path, role, next_sort, created_at],
                )?;
                (next_sort, created_at)
            }
        };

        let folder_id: Option<String> = conn.query_row(
            "SELECT folder_id FROM project_folders WHERE project_id = ?1 AND path = ?2",
            params![project_id, path],
            |r| r.get(0),
        )?;
        Ok(ProjectFolderBinding {
            project_id: project_id.to_string(),
            folder_id,
            path,
            role,
            sort_order: next_sort,
            created_at,
        })
    })
}

pub(crate) fn project_unbind_impl(db: &Db, project_id: &str, raw_path: &str) -> AppResult<()> {
    let path = normalize_absolute_path(raw_path)?;
    db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM project_folders WHERE project_id = ?1 AND path = ?2",
            params![project_id, path],
        )?;
        Ok(())
    })
}

#[tauri::command]
pub fn file_workspace_folders_list(db: State<'_, Arc<Db>>) -> AppResult<Vec<WorkspaceFolder>> {
    list_impl(&db)
}

#[tauri::command]
pub fn file_workspace_folder_add(
    app: AppHandle,
    db: State<'_, Arc<Db>>,
    path: String,
    label: Option<String>,
    role: Option<String>,
) -> AppResult<WorkspaceFolder> {
    add_impl(
        &db,
        &path,
        label,
        role,
        &crate::commands::file_workspace::protected_dirs(&app),
    )
}

#[tauri::command]
pub fn file_workspace_folder_update(
    db: State<'_, Arc<Db>>,
    id: String,
    patch: WorkspaceFolderPatch,
) -> AppResult<WorkspaceFolder> {
    update_impl(&db, &id, patch)
}

#[tauri::command]
pub fn file_workspace_folder_remove(db: State<'_, Arc<Db>>, id: String) -> AppResult<()> {
    remove_impl(&db, &id)
}

#[tauri::command]
pub fn project_folders_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<Vec<ProjectFolderBinding>> {
    project_list_impl(&db, &project_id)
}

#[tauri::command]
pub fn project_folder_bind(
    app: AppHandle,
    db: State<'_, Arc<Db>>,
    project_id: String,
    path: String,
    role: Option<String>,
    folder_id: Option<String>,
) -> AppResult<ProjectFolderBinding> {
    project_bind_impl(
        &db,
        &project_id,
        &path,
        role,
        folder_id,
        &crate::commands::file_workspace::protected_dirs(&app),
    )
}

#[tauri::command]
pub fn project_folder_unbind(
    db: State<'_, Arc<Db>>,
    project_id: String,
    path: String,
) -> AppResult<()> {
    project_unbind_impl(&db, &project_id, &path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "taskdock-fw-folders-{tag}-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn workspace_folder_roundtrip_and_duplicate_guard() {
        let db = Db::open_in_memory().unwrap();
        let dir = temp_dir("ws");
        let folder = add_impl(&db, dir.to_str().unwrap(), None, None, &[]).unwrap();
        assert_eq!(folder.label, dir.file_name().unwrap().to_string_lossy());
        assert_eq!(folder.role, "custom");

        assert!(list_impl(&db).unwrap().len() == 1);
        let err = add_impl(&db, dir.to_str().unwrap(), None, None, &[]).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        // path 列 COLLATE NOCASE：仅大小写不同也必须判重。
        let upper = dir.to_string_lossy().to_uppercase();
        assert!(matches!(
            add_impl(&db, &upper, None, None, &[]),
            Err(AppError::Validation(_))
        ));

        let updated = update_impl(
            &db,
            &folder.id,
            WorkspaceFolderPatch {
                label: Some("素材".into()),
                role: Some("assets".into()),
                sort_order: Some(3),
            },
        )
        .unwrap();
        assert_eq!(updated.label, "素材");
        assert_eq!(updated.role, "assets");
        assert_eq!(updated.sort_order, 3);

        remove_impl(&db, &folder.id).unwrap();
        assert!(list_impl(&db).unwrap().is_empty());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn workspace_folder_rejects_invalid_role_and_missing_dir() {
        let db = Db::open_in_memory().unwrap();
        let missing =
            std::env::temp_dir().join(format!("taskdock-fw-missing-{}", uuid::Uuid::new_v4()));
        assert!(matches!(
            add_impl(&db, missing.to_str().unwrap(), None, None, &[]),
            Err(AppError::Validation(_))
        ));

        let dir = temp_dir("role");
        assert!(matches!(
            add_impl(&db, dir.to_str().unwrap(), None, Some("root".into()), &[]),
            Err(AppError::Validation(_))
        ));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn workspace_folder_rejects_protected_dir() {
        let db = Db::open_in_memory().unwrap();
        let dir = temp_dir("protected");
        let protected = vec![dir.clone()];
        assert!(matches!(
            add_impl(&db, dir.to_str().unwrap(), None, None, &protected),
            Err(AppError::Validation(_)) | Err(AppError::Agent(_))
        ));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn project_folder_bind_requires_project_and_is_idempotent() {
        let db = Db::open_in_memory().unwrap();
        let dir = temp_dir("project");
        let path = dir.to_str().unwrap();

        assert!(matches!(
            project_bind_impl(&db, "missing", path, None, None, &[]),
            Err(AppError::NotFound(_))
        ));

        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO workspace_projects
                 (id, name, kind, status, root_path, created_at, updated_at)
                 VALUES ('p1', '项目', 'general', 'active', '', '2026-01-01', '2026-01-01')",
                [],
            )?;
            Ok(())
        })
        .unwrap();

        let first = project_bind_impl(&db, "p1", path, Some("source".into()), None, &[]).unwrap();
        assert_eq!(first.role, "source");
        assert_eq!(first.sort_order, 0);

        let second = project_bind_impl(&db, "p1", path, Some("assets".into()), None, &[]).unwrap();
        assert_eq!(second.role, "assets");
        assert_eq!(second.sort_order, first.sort_order);
        assert_eq!(second.created_at, first.created_at);

        assert_eq!(project_list_impl(&db, "p1").unwrap().len(), 1);

        // 目录被删后仍必须能解绑：解绑只做词法规范化，不要求路径存在。
        std::fs::remove_dir_all(&dir).unwrap();
        project_unbind_impl(&db, "p1", path).unwrap();
        assert!(project_list_impl(&db, "p1").unwrap().is_empty());

        // 项目删除级联清理绑定，不触碰全局目录表。
        let workspace_dir = temp_dir("cascade");
        let global = add_impl(&db, workspace_dir.to_str().unwrap(), None, None, &[]).unwrap();
        project_bind_impl(
            &db,
            "p1",
            workspace_dir.to_str().unwrap(),
            None,
            Some(global.id.clone()),
            &[],
        )
        .unwrap();
        db.with_conn(|conn| {
            conn.execute("DELETE FROM workspace_projects WHERE id = 'p1'", [])?;
            Ok(())
        })
        .unwrap();
        assert!(project_list_impl(&db, "p1").unwrap().is_empty());
        assert_eq!(list_impl(&db).unwrap().len(), 1);
        std::fs::remove_dir_all(workspace_dir).ok();
    }
}
