//! 组件库域：本地项目组件源、受限只读扫描与 SQLite 索引。
//!
//! 分工：
//! - Rust 负责**授权与边界**：目录 canonicalize、符号链接跳过、规模/大小/深度限制、
//!   敏感文件排除、事务提交与作用域过滤；
//! - TypeScript 侧负责 AST 解析（TypeScript Compiler API），只回传元数据；
//!   正文不落库、不写日志。
//!
//! 取消语义：`scan_prepare` 不写任何索引；前端取消即不调用 `scan_commit`，
//! 上一次成功索引保持不变。提交遇到 `truncated` 只做 upsert，不删除旧条目。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;

use crate::db::Db;
use crate::error::{AppError, AppResult};

pub mod storybook;

/// 单次扫描的上限：宁可少扫并如实报告，也不让 UI 卡死。
pub const MAX_FILES: usize = 1200;
pub const MAX_DEPTH: usize = 12;
pub const MAX_FILE_BYTES: u64 = 256 * 1024;
pub const MAX_TOTAL_BYTES: u64 = 8 * 1024 * 1024;

const SUPPORTED_EXTENSIONS: &[&str] = &["ts", "tsx", "js", "jsx", "css", "json"];
const EXCLUDED_DIRS: &[&str] = &[
    "node_modules",
    "dist",
    "build",
    "coverage",
    "target",
    "out",
    ".output",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".turbo",
    ".cache",
    ".git",
    ".svn",
    ".hg",
    ".venv",
    "venv",
    "__pycache__",
];

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ComponentSource {
    pub id: String,
    pub name: String,
    pub source_kind: String,
    pub scope: String,
    pub project_id: Option<String>,
    pub root_path: Option<String>,
    pub framework: String,
    pub scan_status: String,
    pub component_count: i64,
    pub last_scan_at: Option<String>,
    pub last_error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanFile {
    pub relative_path: String,
    pub content: String,
    pub content_hash: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanPrepareResult {
    pub scan_id: String,
    pub source_id: String,
    pub root_path: String,
    pub framework: String,
    pub files: Vec<ScanFile>,
    pub files_seen: i64,
    pub skipped: i64,
    pub truncated: bool,
    pub errors: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PropPayload {
    pub name: String,
    #[serde(rename = "type")]
    pub type_text: String,
    pub required: bool,
    pub default_value: Option<String>,
    pub description: Option<String>,
    pub values: Option<Vec<String>>,
    pub control: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedComponent {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub export_name: String,
    pub export_kind: String,
    pub relative_file_path: String,
    pub line_start: Option<i64>,
    pub category: String,
    pub category_origin: String,
    pub description: Option<String>,
    pub props_type_name: Option<String>,
    pub props: Vec<PropPayload>,
    pub parse_status: String,
    pub content_hash: String,
    pub preview_mode: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedToken {
    pub token_name: String,
    pub category: String,
    pub raw_value: String,
    pub theme_name: Option<String>,
    pub relative_file_path: String,
    pub line: Option<i64>,
    pub content_hash: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanCommitPayload {
    pub source_id: String,
    #[serde(default)]
    pub project_id: Option<String>,
    pub scan_id: String,
    pub status: String,
    pub files_seen: i64,
    pub files_parsed: i64,
    pub truncated: bool,
    pub errors: Vec<String>,
    pub components: Vec<ScannedComponent>,
    pub tokens: Vec<ScannedToken>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanCommitResult {
    pub scan_id: String,
    pub status: String,
    pub components: i64,
    pub tokens: i64,
    pub preserved_previous_index: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentEntry {
    pub id: String,
    pub source_id: String,
    pub name: String,
    pub export_name: String,
    pub export_kind: String,
    pub relative_file_path: String,
    pub line_start: Option<i64>,
    pub category: String,
    pub category_origin: String,
    pub description: String,
    pub props_type_name: Option<String>,
    pub props: Vec<PropPayloadView>,
    pub parse_status: String,
    pub preview_mode: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PropPayloadView {
    pub name: String,
    #[serde(rename = "type")]
    pub type_text: String,
    pub required: bool,
    pub default_value: Option<String>,
    pub description: String,
    pub values: Option<Vec<String>>,
    pub control: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenEntry {
    pub id: String,
    pub token_name: String,
    pub category: String,
    pub raw_value: String,
    pub theme_name: Option<String>,
    pub relative_file_path: String,
    pub line: Option<i64>,
}

struct WalkOutcome {
    files: Vec<PathBuf>,
    skipped: i64,
    truncated: bool,
    errors: Vec<String>,
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

fn stable_component_key(relative_path: &str, export_name: &str) -> String {
    let digest = sha256_hex(format!("{relative_path}\u{1}{export_name}").as_bytes());
    digest[..32].to_string()
}

fn is_sensitive(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with(".env")
        || lower.starts_with("id_rsa")
        || lower.starts_with("id_ed25519")
        || lower.ends_with(".pem")
        || lower.ends_with(".key")
        || lower.ends_with(".p12")
        || lower.ends_with(".pfx")
        || lower.ends_with(".crt")
        || lower.contains("credential")
        || lower.contains("secret")
}

fn is_supported(name: &str) -> bool {
    match Path::new(name).extension().and_then(|ext| ext.to_str()) {
        Some(ext) => SUPPORTED_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()),
        None => false,
    }
}

fn excluded_dir(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    name.starts_with('.') || EXCLUDED_DIRS.contains(&lower.as_str())
}

fn relative_display(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn detect_framework(root: &Path) -> String {
    let package = root.join("package.json");
    if let Ok(text) = fs::read_to_string(package) {
        let lower = text.to_ascii_lowercase();
        if lower.contains("\"react\"") || lower.contains("react-dom") {
            return "react".into();
        }
        if lower.contains("\"vue\"") {
            return "vue".into();
        }
        if lower.contains("\"svelte\"") {
            return "svelte".into();
        }
        if lower.contains("\"@angular/core\"") {
            return "angular".into();
        }
        if lower.contains("\"solid-js\"") {
            return "solid".into();
        }
    }
    if root.join("src-tauri").is_dir() {
        return "tauri".into();
    }
    if root.join("src").join("App.vue").exists() {
        return "vue".into();
    }
    "unknown".into()
}

fn walk_dir(root: &Path, dir: &Path, depth: usize, out: &mut WalkOutcome) {
    if depth > MAX_DEPTH {
        out.truncated = true;
        return;
    }
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => {
            out.errors.push(format!("{}: 目录不可读", relative_display(root, dir)));
            return;
        }
    };

    for entry in entries.flatten() {
        if out.files.len() >= MAX_FILES {
            out.truncated = true;
            return;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let metadata = match std::fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(_) => continue,
        };
        if metadata.file_type().is_symlink() {
            // 默认不跟随符号链接：避免逃逸到授权根目录之外。
            out.skipped += 1;
            continue;
        }
        if metadata.is_dir() {
            if excluded_dir(&name) {
                continue;
            }
            walk_dir(root, &path, depth + 1, out);
            continue;
        }
        if !metadata.is_file() || !is_supported(&name) || is_sensitive(&name) {
            continue;
        }
        if metadata.len() > MAX_FILE_BYTES {
            out.errors.push(format!("{}: 超过单文件大小上限", relative_display(root, &path)));
            continue;
        }
        match path.canonicalize() {
            Ok(canonical) if canonical.starts_with(root) => out.files.push(canonical),
            _ => out.errors.push(format!("{}: 路径越界，已拒绝", relative_display(root, &path))),
        }
    }
}

fn load_source(db: &Db, source_id: &str) -> AppResult<ComponentSource> {
    db.with_conn(|conn| {
        conn.query_row(
            "SELECT id, name, source_kind, scope, project_id, root_path, framework, scan_status,
                    last_scan_at, last_error,
                    (SELECT COUNT(*) FROM component_entries e WHERE e.source_id = s.id)
             FROM component_sources s WHERE s.id = ?1",
            [source_id],
            |row| {
                Ok(ComponentSource {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    source_kind: row.get(2)?,
                    scope: row.get(3)?,
                    project_id: row.get(4)?,
                    root_path: row.get(5)?,
                    framework: row.get(6)?,
                    scan_status: row.get(7)?,
                    component_count: row.get(10)?,
                    last_scan_at: row.get(8)?,
                    last_error: row.get(9)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("组件源不存在".into()))
    })
}

/// 项目作用域校验：project source 必须携带与记录一致的项目 ID；
/// 仅传 projectId 不能越权读取其他项目的私有源。
fn assert_source_scope(source: &ComponentSource, project_id: Option<&str>) -> AppResult<()> {
    if source.scope == "project" {
        let required = source.project_id.as_deref().unwrap_or("");
        if required.is_empty() {
            return Err(AppError::Validation("项目级组件源缺少 projectId".into()));
        }
        if project_id != Some(required) {
            return Err(AppError::Validation(
                "projectId 与组件源作用域不一致，拒绝访问".into(),
            ));
        }
    }
    Ok(())
}

pub fn list_sources_impl(db: &Db, project_id: Option<&str>) -> AppResult<Vec<ComponentSource>> {
    db.with_conn(|conn| {
        let sql = if project_id.is_some() {
            "SELECT id, name, source_kind, scope, project_id, root_path, framework, scan_status,
                    last_scan_at, last_error,
                    (SELECT COUNT(*) FROM component_entries e WHERE e.source_id = s.id)
             FROM component_sources s
             WHERE s.scope = 'global' OR (s.scope = 'project' AND s.project_id = ?1)
             ORDER BY created_at ASC"
        } else {
            "SELECT id, name, source_kind, scope, project_id, root_path, framework, scan_status,
                    last_scan_at, last_error,
                    (SELECT COUNT(*) FROM component_entries e WHERE e.source_id = s.id)
             FROM component_sources s
             WHERE s.scope = 'global'
             ORDER BY created_at ASC"
        };
        let mut statement = conn.prepare(sql)?;
        let map_row = |row: &rusqlite::Row<'_>| {
            Ok(ComponentSource {
                id: row.get(0)?,
                name: row.get(1)?,
                source_kind: row.get(2)?,
                scope: row.get(3)?,
                project_id: row.get(4)?,
                root_path: row.get(5)?,
                framework: row.get(6)?,
                scan_status: row.get(7)?,
                component_count: row.get(10)?,
                last_scan_at: row.get(8)?,
                last_error: row.get(9)?,
            })
        };
        let rows = if let Some(project_id) = project_id {
            statement.query_map([project_id], map_row)?
        } else {
            statement.query_map([], map_row)?
        };
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    })
}

pub fn add_source_impl(
    db: &Db,
    root_path: &str,
    scope: &str,
    project_id: Option<&str>,
    name: Option<&str>,
) -> AppResult<ComponentSource> {
    if !matches!(scope, "global" | "project") {
        return Err(AppError::Validation("组件源作用域只能是 global 或 project".into()));
    }
    if scope == "project" && project_id.unwrap_or("").trim().is_empty() {
        return Err(AppError::Validation("项目作用域必须指定 projectId".into()));
    }
    let canonical = PathBuf::from(root_path)
        .canonicalize()
        .map_err(|_| AppError::Validation("目录不存在或不可访问".into()))?;
    if !canonical.is_dir() {
        return Err(AppError::Validation("所选路径不是目录".into()));
    }
    let normalized = canonical.to_string_lossy().to_string();
    let framework = detect_framework(&canonical);
    let display_name = name
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| {
            canonical
                .file_name()
                .map(|value| value.to_string_lossy().to_string())
        })
        .unwrap_or_else(|| "本地项目".into());

    let id = db.with_transaction(|conn| {
        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM component_sources WHERE root_path = ?1",
                [&normalized],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(existing) = existing {
            return Ok(existing);
        }
        let id = format!("cls_{}", uuid::Uuid::new_v4());
        let timestamp = now();
        conn.execute(
            "INSERT INTO component_sources
               (id, name, source_kind, scope, project_id, root_path, framework, scan_status, created_at, updated_at)
             VALUES (?1, ?2, 'local_project', ?3, ?4, ?5, ?6, 'idle', ?7, ?7)",
            rusqlite::params![id, display_name, scope, project_id, normalized, framework, timestamp],
        )?;
        Ok(id)
    })?;
    load_source(db, &id)
}

pub fn remove_source_impl(db: &Db, source_id: &str, project_id: Option<&str>) -> AppResult<()> {
    let source = load_source(db, source_id)?;
    assert_source_scope(&source, project_id)?;
    // 只删除 Task Dock 自己的索引与配置；源目录一律不碰。
    db.with_transaction(|conn| {
        let affected = conn.execute("DELETE FROM component_sources WHERE id = ?1", [source_id])?;
        if affected == 0 {
            return Err(AppError::NotFound("组件源不存在".into()));
        }
        conn.execute("DELETE FROM component_entries WHERE source_id = ?1", [source_id])?;
        conn.execute("DELETE FROM component_tokens WHERE source_id = ?1", [source_id])?;
        conn.execute("DELETE FROM component_scan_runs WHERE source_id = ?1", [source_id])?;
        Ok(())
    })
}

pub fn prepare_scan_impl(
    db: &Db,
    source_id: &str,
    project_id: Option<&str>,
) -> AppResult<ScanPrepareResult> {
    let source = load_source(db, source_id)?;
    assert_source_scope(&source, project_id)?;
    let root_path = source
        .root_path
        .clone()
        .ok_or_else(|| AppError::Validation("该组件源没有本地目录".into()))?;
    let root = PathBuf::from(&root_path)
        .canonicalize()
        .map_err(|_| AppError::Validation("源目录已不可访问".into()))?;
    if !root.is_dir() {
        return Err(AppError::Validation("源目录已不存在".into()));
    }

    let mut outcome = WalkOutcome {
        files: Vec::new(),
        skipped: 0,
        truncated: false,
        errors: Vec::new(),
    };
    walk_dir(&root, &root, 0, &mut outcome);
    outcome.files.sort();

    let mut files = Vec::new();
    let mut total_bytes = 0u64;
    let mut truncated = outcome.truncated;
    for path in &outcome.files {
        let bytes = match std::fs::read(path) {
            Ok(bytes) => bytes,
            Err(_) => {
                outcome.errors.push(format!("{}: 读取失败", relative_display(&root, path)));
                continue;
            }
        };
        total_bytes += bytes.len() as u64;
        if total_bytes > MAX_TOTAL_BYTES {
            truncated = true;
            break;
        }
        let content = match String::from_utf8(bytes) {
            Ok(content) => content,
            Err(_) => {
                outcome.errors.push(format!("{}: 非 UTF-8 文本，已跳过", relative_display(&root, path)));
                continue;
            }
        };
        files.push(ScanFile {
            relative_path: relative_display(&root, path),
            content_hash: sha256_hex(content.as_bytes()),
            content,
        });
    }

    Ok(ScanPrepareResult {
        scan_id: format!("scr_{}", uuid::Uuid::new_v4()),
        source_id: source_id.to_string(),
        root_path,
        framework: source.framework.clone(),
        files_seen: files.len() as i64,
        skipped: outcome.skipped,
        truncated,
        errors: outcome.errors,
        files,
    })
}

pub fn commit_scan_impl(db: &Db, payload: ScanCommitPayload) -> AppResult<ScanCommitResult> {
    if !matches!(payload.status.as_str(), "succeeded" | "partial") {
        return Err(AppError::Validation("扫描状态只能是 succeeded 或 partial".into()));
    }
    let source = load_source(db, &payload.source_id)?;
    if source.source_kind != "local_project" {
        return Err(AppError::Validation("只有本地项目源可以提交扫描结果".into()));
    }
    assert_source_scope(&source, payload.project_id.as_deref())?;

    let full_replace = payload.status == "succeeded" && !payload.truncated;
    let component_total = payload.components.len() as i64;
    let token_total = payload.tokens.len() as i64;
    let timestamp = now();
    let scan_id = payload.scan_id.clone();
    let source_id = payload.source_id.clone();
    let status = payload.status.clone();
    let error_summary = if payload.errors.is_empty() {
        None
    } else {
        Some(payload.errors.join("\n").chars().take(2000).collect::<String>())
    };
    let files_seen = payload.files_seen;
    let files_parsed = payload.files_parsed;

    db.with_transaction(|conn| {
        if full_replace {
            conn.execute("DELETE FROM component_entries WHERE source_id = ?1", [&source_id])?;
            conn.execute("DELETE FROM component_tokens WHERE source_id = ?1", [&source_id])?;
        }
        for component in &payload.components {
            let key = component
                .id
                .clone()
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| stable_component_key(&component.relative_file_path, &component.export_name));
            let props_json = serde_json::to_string(&component.props)?;
            conn.execute(
                "INSERT INTO component_entries
                   (id, source_id, stable_key, name, export_name, export_kind, relative_file_path,
                    line_start, category, category_origin, description, props_type_name, props_json,
                    parse_status, preview_mode, content_hash, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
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
                    component.category,
                    component.category_origin,
                    component.description.clone().unwrap_or_default(),
                    component.props_type_name,
                    props_json,
                    component.parse_status,
                    component.preview_mode,
                    component.content_hash,
                    timestamp,
                ],
            )?;
        }
        for token in &payload.tokens {
            conn.execute(
                "INSERT INTO component_tokens
                   (id, source_id, token_name, category, raw_value, theme_name, relative_file_path,
                    line, content_hash, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(source_id, token_name, theme_name) DO UPDATE SET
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
                ],
            )?;
        }
        conn.execute(
            "INSERT INTO component_scan_runs
               (id, source_id, status, started_at, finished_at, files_seen, files_parsed,
                components_found, errors_text, scanner_version)
             VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6, ?7, ?8, 'ts-ast/1')",
            rusqlite::params![
                scan_id,
                source_id,
                status,
                timestamp,
                files_seen,
                files_parsed,
                component_total,
                error_summary,
            ],
        )?;
        conn.execute(
            "UPDATE component_sources
                SET scan_status = ?2, last_scan_id = ?3, last_scan_at = ?4,
                    last_error = ?5, framework = 'react', updated_at = ?4
              WHERE id = ?1",
            rusqlite::params![source_id, status, scan_id, timestamp, error_summary],
        )?;
        Ok(())
    })?;

    Ok(ScanCommitResult {
        scan_id: payload.scan_id,
        status: payload.status,
        components: component_total,
        tokens: token_total,
        preserved_previous_index: !full_replace,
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
                    parse_status, preview_mode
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
            "SELECT id, token_name, category, raw_value, theme_name, relative_file_path, line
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
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    })
}

// ── Tauri commands ────────────────────────────────────────────────────────

#[tauri::command]
pub fn component_library_source_list(
    db: State<'_, Arc<Db>>,
    project_id: Option<String>,
) -> AppResult<Vec<ComponentSource>> {
    list_sources_impl(&db, project_id.as_deref())
}

#[tauri::command]
pub fn component_library_source_add(
    db: State<'_, Arc<Db>>,
    root_path: String,
    scope: String,
    project_id: Option<String>,
    name: Option<String>,
) -> AppResult<ComponentSource> {
    add_source_impl(&db, &root_path, &scope, project_id.as_deref(), name.as_deref())
}

#[tauri::command]
pub fn component_library_source_remove(
    db: State<'_, Arc<Db>>,
    source_id: String,
    project_id: Option<String>,
) -> AppResult<()> {
    remove_source_impl(&db, &source_id, project_id.as_deref())
}

#[tauri::command]
pub async fn component_library_scan_prepare(
    db: State<'_, Arc<Db>>,
    source_id: String,
    project_id: Option<String>,
) -> AppResult<ScanPrepareResult> {
    let db = Arc::clone(&db);
    tauri::async_runtime::spawn_blocking(move || {
        prepare_scan_impl(&db, &source_id, project_id.as_deref())
    })
    .await
    .map_err(|error| AppError::Agent(format!("扫描任务失败: {error}")))?
}

#[tauri::command]
pub async fn component_library_scan_commit(
    db: State<'_, Arc<Db>>,
    payload: ScanCommitPayload,
) -> AppResult<ScanCommitResult> {
    let db = Arc::clone(&db);
    tauri::async_runtime::spawn_blocking(move || commit_scan_impl(&db, payload))
        .await
        .map_err(|error| AppError::Agent(format!("索引提交失败: {error}")))?
}

#[tauri::command]
pub fn component_library_component_list(
    db: State<'_, Arc<Db>>,
    source_id: String,
    project_id: Option<String>,
) -> AppResult<Vec<ComponentEntry>> {
    list_components_impl(&db, &source_id, project_id.as_deref())
}

#[tauri::command]
pub fn component_library_token_list(
    db: State<'_, Arc<Db>>,
    source_id: String,
    project_id: Option<String>,
) -> AppResult<Vec<TokenEntry>> {
    list_tokens_impl(&db, &source_id, project_id.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(label: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("taskdock-cl-{label}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        // 与生产路径一致：root 必须先 canonicalize，否则 Windows 短路径/大小写差异
        // 会让「文件仍在根目录内」的边界判断误判。
        path.canonicalize().unwrap()
    }

    #[test]
    fn walk_skips_excluded_sensitive_and_symlinks() {
        let root = temp_root("walk");
        fs::create_dir_all(root.join("src/components")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join("src/components/Button.tsx"), "export const Button = () => null;").unwrap();
        fs::write(root.join("src/components/secret.pem"), "PRIVATE").unwrap();
        fs::write(root.join("src/components/.env.local"), "TOKEN=1").unwrap();
        fs::write(root.join("node_modules/pkg/Dep.tsx"), "export const Dep = () => null;").unwrap();
        fs::write(root.join(".git/config"), "[core]").unwrap();

        let mut outcome = WalkOutcome { files: Vec::new(), skipped: 0, truncated: false, errors: Vec::new() };
        walk_dir(&root, &root, 0, &mut outcome);
        let names: Vec<String> = outcome
            .files
            .iter()
            .map(|path| relative_display(&root, path))
            .collect();
        assert_eq!(names, vec!["src/components/Button.tsx".to_string()]);

        #[cfg(windows)]
        {
            let outside = temp_root("outside");
            fs::write(outside.join("Leak.tsx"), "export const Leak = () => null;").unwrap();
            let link = root.join("src/components/Link.tsx");
            let _ = std::os::windows::fs::symlink_file(outside.join("Leak.tsx"), &link);
            if link.exists() {
                let mut linked = WalkOutcome { files: Vec::new(), skipped: 0, truncated: false, errors: Vec::new() };
                walk_dir(&root, &root, 0, &mut linked);
                assert!(linked.skipped >= 1);
                assert!(linked.files.iter().all(|path| !path.ends_with("Link.tsx")));
            }
            let _ = fs::remove_dir_all(outside);
        }
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn add_source_rejects_missing_and_file_paths() {
        let db = Db::open_in_memory().unwrap();
        let missing = add_source_impl(&db, "Z:\\definitely-missing-dir", "global", None, None);
        assert!(matches!(missing, Err(AppError::Validation(_))));

        let root = temp_root("file");
        let file = root.join("Button.tsx");
        fs::write(&file, "export const Button = () => null;").unwrap();
        let result = add_source_impl(&db, &file.to_string_lossy(), "global", None, None);
        assert!(matches!(result, Err(AppError::Validation(_))));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn commit_is_transactional_and_preserves_index_on_partial() {
        let db = Db::open_in_memory().unwrap();
        let root = temp_root("commit");
        let source = add_source_impl(&db, &root.to_string_lossy(), "global", None, Some("示例")).unwrap();
        let component = ScannedComponent {
            id: Some("src/components/Button.tsx#Button".into()),
            name: "Button".into(),
            export_name: "Button".into(),
            export_kind: "named".into(),
            relative_file_path: "src/components/Button.tsx".into(),
            line_start: Some(3),
            category: "basic".into(),
            category_origin: "configured".into(),
            description: Some("按钮".into()),
            props_type_name: Some("ButtonProps".into()),
            props: vec![PropPayload {
                name: "disabled".into(),
                type_text: "boolean".into(),
                required: false,
                default_value: Some("false".into()),
                description: None,
                values: None,
                control: "switch".into(),
            }],
            parse_status: "complete".into(),
            content_hash: "abc".into(),
            preview_mode: "metadata_only".into(),
        };
        let first = commit_scan_impl(
            &db,
            ScanCommitPayload {
                source_id: source.id.clone(),
                project_id: None,
                scan_id: "scan-1".into(),
                status: "succeeded".into(),
                files_seen: 1,
                files_parsed: 1,
                truncated: false,
                errors: vec![],
                components: vec![component],
                tokens: vec![],
            },
        )
        .unwrap();
        assert_eq!(first.components, 1);
        assert!(!first.preserved_previous_index);

        let partial = commit_scan_impl(
            &db,
            ScanCommitPayload {
                source_id: source.id.clone(),
                project_id: None,
                scan_id: "scan-2".into(),
                status: "partial".into(),
                files_seen: 1,
                files_parsed: 0,
                truncated: true,
                errors: vec!["SCAN_LIMIT_REACHED".into()],
                components: vec![],
                tokens: vec![],
            },
        )
        .unwrap();
        assert!(partial.preserved_previous_index);
        let entries = list_components_impl(&db, &source.id, None).unwrap();
        assert_eq!(entries.len(), 1, "部分扫描不得清空上一次成功索引");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn project_scope_requires_project_id() {
        let db = Db::open_in_memory().unwrap();
        let root = temp_root("scope");
        let result = add_source_impl(&db, &root.to_string_lossy(), "project", None, None);
        assert!(matches!(result, Err(AppError::Validation(_))));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn project_scope_filters_sources_and_rejects_cross_project_access() {
        let db = Db::open_in_memory().unwrap();
        let root_a = temp_root("scope-a");
        let root_b = temp_root("scope-b");
        let source_a = add_source_impl(&db, &root_a.to_string_lossy(), "project", Some("project-a"), Some("A")).unwrap();
        let _source_b = add_source_impl(&db, &root_b.to_string_lossy(), "project", Some("project-b"), Some("B")).unwrap();

        let visible_a = list_sources_impl(&db, Some("project-a")).unwrap();
        assert!(visible_a.iter().any(|source| source.id == source_a.id));
        assert!(visible_a.iter().all(|source| source.project_id.as_deref() != Some("project-b")));
        assert!(prepare_scan_impl(&db, &source_a.id, Some("project-b")).is_err());
        assert!(prepare_scan_impl(&db, &source_a.id, Some("project-a")).is_ok());

        let _ = fs::remove_dir_all(root_a);
        let _ = fs::remove_dir_all(root_b);
    }
}
