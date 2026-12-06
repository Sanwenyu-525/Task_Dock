//! v118 Skill 后端 Tauri 命令薄壳。
//!
//! 业务规则、路径解析、作用域与安全校验全部在 `adapters / skill_scan /
//! skill_files` 领域层完成；本文件只做状态注入与参数归一。命令注册由主协调者
//! 统一在应用入口完成，本文件不修改注册清单。

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{Manager, State};

use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::adapters;
use super::skill_files;
use super::skill_scan::{self, SkillScanRequest};

fn data_dir(app: &tauri::AppHandle) -> AppResult<PathBuf> {
    app.path()
        .app_data_dir()
        .map_err(|e| AppError::Validation(format!("无法解析应用数据目录: {e}")))
}

/// 版本化 Agent Skill Adapter 注册表；安装检测与 Task Dock 授权分离。
#[tauri::command]
pub fn capability_skill_adapters(
    db: State<'_, Arc<Db>>,
) -> AppResult<Vec<adapters::SkillAdapterInfo>> {
    adapters::list_adapter_infos(&db)
}

/// 扫描入口：只传筛选条件，路径一律由后端 Adapter 解析。
#[tauri::command]
pub async fn capability_skill_scan(
    app: tauri::AppHandle,
    db: State<'_, Arc<Db>>,
    request: SkillScanRequest,
) -> AppResult<skill_scan::SkillScanReportV2> {
    let db = db.inner().clone();
    let dir = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || skill_scan::run_scan(&db, &dir, &request, None))
        .await
        .map_err(|e| AppError::Agent(format!("后台扫描失败: {e}")))?
}

/// 扫描运行历史（最新在前）。
#[tauri::command]
pub fn capability_skill_scan_runs(
    db: State<'_, Arc<Db>>,
    limit: Option<usize>,
) -> AppResult<Vec<skill_scan::SkillScanRunRecord>> {
    skill_scan::list_scan_runs(&db, limit)
}

/// 完整目录索引分页：不截断前 60 个文件。
#[tauri::command]
pub async fn capability_skill_files(
    db: State<'_, Arc<Db>>,
    query: skill_files::SkillFileQuery,
) -> AppResult<skill_files::SkillFilePage> {
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || skill_files::list_files(&db, &query))
        .await
        .map_err(|e| AppError::Agent(format!("后台文件索引失败: {e}")))?
}

/// 子文件读取：只接受 installationId + 授权范围内相对路径，拒绝绝对路径。
#[tauri::command]
pub fn capability_skill_file_content(
    db: State<'_, Arc<Db>>,
    installation_id: String,
    relative_path: String,
) -> AppResult<skill_files::SkillFileContent> {
    skill_files::read_file_content(&db, &installation_id, &relative_path)
}

/// SKILL.md 文档形态（正文 / Frontmatter 分离）。
#[tauri::command]
pub fn capability_skill_document(
    db: State<'_, Arc<Db>>,
    installation_id: String,
) -> AppResult<skill_files::SkillDocument> {
    skill_files::read_document(&db, &installation_id)
}

/// 保存必须传完整 raw 文本：后端保留原 Frontmatter，不许正文覆盖整文件。
#[tauri::command]
pub fn capability_skill_save_document(
    db: State<'_, Arc<Db>>,
    installation_id: String,
    raw_content: String,
) -> AppResult<super::skills::SkillSummary> {
    skill_files::save_document(&db, &installation_id, &raw_content)
}

// ── 自定义根目录 ───────────────────────────────────────────────────

#[tauri::command]
pub fn capability_skill_custom_roots(
    db: State<'_, Arc<Db>>,
) -> AppResult<Vec<skill_files::SkillCustomRoot>> {
    skill_files::list_custom_roots(&db)
}

#[tauri::command]
pub fn capability_skill_custom_root_add(
    db: State<'_, Arc<Db>>,
    path: String,
) -> AppResult<skill_files::SkillCustomRoot> {
    skill_files::add_custom_root(&db, &path)
}

#[tauri::command]
pub fn capability_skill_custom_root_remove(db: State<'_, Arc<Db>>, id: String) -> AppResult<bool> {
    skill_files::remove_custom_root(&db, &id)
}

#[tauri::command]
pub fn capability_skill_custom_root_set_enabled(
    db: State<'_, Arc<Db>>,
    id: String,
    enabled: bool,
) -> AppResult<skill_files::SkillCustomRoot> {
    skill_files::set_custom_root_enabled(&db, &id, enabled)
}
