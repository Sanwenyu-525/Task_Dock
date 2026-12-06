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

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use sha2::{Digest, Sha256};
use tauri::State;

use crate::db::Db;
use crate::error::{AppError, AppResult};

mod rebind;
mod source_annotations;
use rebind::assert_source_scope;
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

/// 真实项目技术栈探测结果；UI 在接入确认前展示，扫描/提交两侧再次校验。
#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FrameworkProbe {
    /// primary：react / vue / svelte / angular / solid / mixed / unknown
    pub framework: String,
    pub frameworks: Vec<String>,
    pub language: String,
    pub confidence: String,
    pub package_json_status: String,
    pub evidence: Vec<String>,
    pub supported: bool,
    pub reason: String,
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
    cancelled: bool,
}

/// 原生扫描任务状态：prepare/parse 可取消；commit 一旦开始不可取消。
struct ScanTask {
    state: AtomicU8,
    source_id: String,
    created_at: Instant,
}

const SCAN_TASK_PREPARING: u8 = 0;
const SCAN_TASK_CANCELLED: u8 = 1;
const SCAN_TASK_COMMITTING: u8 = 2;
const SCAN_TASK_FINISHED: u8 = 3;

/// 异常终止任务的有界清理窗口：超过该时间仍未 finish 的任务视为幽灵任务。
const SCAN_TASK_MAX_AGE: Duration = Duration::from_secs(15 * 60);

static SCAN_TASKS: OnceLock<Mutex<HashMap<String, Arc<ScanTask>>>> = OnceLock::new();

fn scan_tasks() -> &'static Mutex<HashMap<String, Arc<ScanTask>>> {
    SCAN_TASKS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 清理超龄任务；每个入口都调用，保证异常终止不会让任务表无限增长。
fn prune_stale_scan_tasks(tasks: &mut HashMap<String, Arc<ScanTask>>) {
    let now = Instant::now();
    let stale: Vec<String> = tasks
        .iter()
        .filter(|(_, task)| now.duration_since(task.created_at) > SCAN_TASK_MAX_AGE)
        .map(|(id, _)| id.clone())
        .collect();
    for id in stale {
        if let Some(task) = tasks.remove(&id) {
            task.state.store(SCAN_TASK_FINISHED, Ordering::SeqCst);
        }
    }
}

fn register_scan_task(scan_id: &str, source_id: &str) -> AppResult<Arc<ScanTask>> {
    let mut tasks = scan_tasks()
        .lock()
        .map_err(|_| AppError::Agent("扫描任务表被污染".into()))?;
    prune_stale_scan_tasks(&mut tasks);
    if tasks.contains_key(scan_id) {
        return Err(AppError::Validation("扫描任务 ID 已存在".into()));
    }
    let task = Arc::new(ScanTask {
        state: AtomicU8::new(SCAN_TASK_PREPARING),
        source_id: source_id.to_string(),
        created_at: Instant::now(),
    });
    tasks.insert(scan_id.to_string(), Arc::clone(&task));
    Ok(task)
}

fn find_scan_task(scan_id: &str) -> Option<Arc<ScanTask>> {
    let mut tasks = scan_tasks().lock().ok()?;
    prune_stale_scan_tasks(&mut tasks);
    tasks.get(scan_id).cloned()
}

fn finish_scan_task(scan_id: &str) {
    if let Ok(mut tasks) = scan_tasks().lock() {
        if let Some(task) = tasks.remove(scan_id) {
            task.state.store(SCAN_TASK_FINISHED, Ordering::SeqCst);
        }
    }
}

/// 应用退出：终止全部任务，不把内存任务表遗留到下一次进程。
pub fn shutdown_scan_tasks() {
    if let Ok(mut tasks) = scan_tasks().lock() {
        for (_, task) in tasks.drain() {
            task.state.store(SCAN_TASK_FINISHED, Ordering::SeqCst);
        }
    }
}

fn cancel_scan_task(scan_id: &str) -> AppResult<bool> {
    let task = find_scan_task(scan_id);
    let Some(task) = task else {
        return Ok(false);
    };
    let mut current = task.state.load(Ordering::SeqCst);
    loop {
        if current == SCAN_TASK_COMMITTING || current == SCAN_TASK_FINISHED {
            return Ok(false);
        }
        match task.state.compare_exchange(
            current,
            SCAN_TASK_CANCELLED,
            Ordering::SeqCst,
            Ordering::SeqCst,
        ) {
            Ok(_) => return Ok(true),
            Err(next) => current = next,
        }
    }
}

fn task_is_cancelled(task: &ScanTask) -> bool {
    task.state.load(Ordering::SeqCst) == SCAN_TASK_CANCELLED
}

/// 事务前原子切换：取消与提交只允许一个赢。
fn begin_commit_task(task: &ScanTask) -> AppResult<()> {
    match task.state.compare_exchange(
        SCAN_TASK_PREPARING,
        SCAN_TASK_COMMITTING,
        Ordering::SeqCst,
        Ordering::SeqCst,
    ) {
        Ok(_) => Ok(()),
        Err(SCAN_TASK_CANCELLED) => Err(AppError::Validation(
            "SCAN_CANCELLED: 扫描已取消，未提交索引".into(),
        )),
        Err(_) => Err(AppError::Validation(
            "SCAN_COMMITTING: 提交已经开始，不能再取消".into(),
        )),
    }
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

fn push_framework(
    frameworks: &mut Vec<String>,
    evidence: &mut Vec<String>,
    name: &str,
    source: &str,
) {
    if !frameworks.iter().any(|item| item == name) {
        frameworks.push(name.to_string());
    }
    let note = format!("{source}: {name}");
    if !evidence.iter().any(|item| item == &note) {
        evidence.push(note);
    }
}

fn package_dependency_names(value: &JsonValue, section: &str) -> Vec<String> {
    value
        .get(section)
        .and_then(|item| item.as_object())
        .map(|map| map.keys().cloned().collect())
        .unwrap_or_default()
}

fn framework_of_dependency(name: &str) -> Option<&'static str> {
    match name {
        "react" | "react-dom" => Some("react"),
        "vue" => Some("vue"),
        "svelte" | "@sveltejs/kit" => Some("svelte"),
        "@angular/core" => Some("angular"),
        "solid-js" => Some("solid"),
        _ => None,
    }
}

fn config_frameworks(root: &Path, frameworks: &mut Vec<String>, evidence: &mut Vec<String>) {
    if root.join("angular.json").is_file() {
        push_framework(frameworks, evidence, "angular", "angular.json");
    }
    for file in [
        "svelte.config.js",
        "svelte.config.ts",
        "svelte.config.mjs",
        "svelte.config.cjs",
    ] {
        if root.join(file).is_file() {
            push_framework(frameworks, evidence, "svelte", file);
            break;
        }
    }
    for file in [
        "vue.config.js",
        "vue.config.ts",
        "vue.config.mjs",
        "vue.config.cjs",
    ] {
        if root.join(file).is_file() {
            push_framework(frameworks, evidence, "vue", file);
            break;
        }
    }
    if root.join("src").join("App.vue").is_file() {
        push_framework(frameworks, evidence, "vue", "src/App.vue");
    }
    if root.join("src").join("App.svelte").is_file() {
        push_framework(frameworks, evidence, "svelte", "src/App.svelte");
    }
}

/// 读取 package.json 并用真实依赖名判断框架；返回 (状态, JSON)。
fn read_package_json(root: &Path, evidence: &mut Vec<String>) -> (String, Option<JsonValue>) {
    let path = root.join("package.json");
    if !path.exists() {
        evidence.push("package.json: 未发现".into());
        return ("missing".into(), None);
    }
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(_) => {
            evidence.push("package.json: 无法读取".into());
            return ("unreadable".into(), None);
        }
    };
    match serde_json::from_str::<JsonValue>(&text) {
        Ok(value) if value.is_object() => ("valid".into(), Some(value)),
        Ok(_) => {
            evidence.push("package.json: 顶层不是对象，无法解析依赖".into());
            ("invalid".into(), None)
        }
        Err(error) => {
            evidence.push(format!("package.json: JSON 解析失败（{error}）"));
            ("invalid".into(), None)
        }
    }
}

/// 真实技术栈探测：package.json 依赖为事实源，配置与入口文件补充；禁止仅做字符串 contains。
pub fn detect_framework_probe(root: &Path) -> FrameworkProbe {
    let mut evidence = Vec::new();
    let mut frameworks = Vec::new();
    let (package_json_status, package) = read_package_json(root, &mut evidence);

    let mut has_typescript = root.join("tsconfig.json").is_file();
    if let Some(value) = package.as_ref() {
        for section in [
            "dependencies",
            "devDependencies",
            "peerDependencies",
            "optionalDependencies",
        ] {
            for name in package_dependency_names(value, section) {
                if name == "typescript" {
                    has_typescript = true;
                }
                if let Some(framework) = framework_of_dependency(&name) {
                    push_framework(
                        &mut frameworks,
                        &mut evidence,
                        framework,
                        &format!("package.json {section}.{name}"),
                    );
                }
            }
        }
    }

    // package.json 无法解析时不能用扩展名/入口文件“猜”成 React；保持 unknown。
    if package_json_status != "invalid" && package_json_status != "unreadable" {
        config_frameworks(root, &mut frameworks, &mut evidence);
    }

    let language = if has_typescript {
        "typescript".to_string()
    } else if package_json_status == "valid" {
        "javascript".to_string()
    } else {
        "unknown".to_string()
    };

    let framework = match frameworks.len() {
        0 => "unknown".to_string(),
        1 => frameworks[0].clone(),
        _ => "mixed".to_string(),
    };
    let confidence = if framework == "unknown" {
        "low"
    } else if package_json_status == "valid"
        && evidence.iter().any(|item| item.starts_with("package.json"))
    {
        "high"
    } else {
        "medium"
    };
    let supported = framework == "react";
    let reason = match framework.as_str() {
        "react" => {
            "检测到 React + TypeScript/JavaScript 项目；当前仅开放 React 扫描适配器。".into()
        }
        "mixed" => format!(
            "检测到混合框架（{}）；本轮不允许接入混合框架项目，请先拆分或明确单一框架。",
            frameworks.join(" + ")
        ),
        "unknown" => {
            if package_json_status == "invalid" || package_json_status == "unreadable" {
                "package.json 无法解析，无法确认技术栈；为避免误标为 React，已拒绝继续。".into()
            } else {
                "没有发现可确认的框架依赖或入口；无法确认技术栈，已拒绝冒充 React。".into()
            }
        }
        other => format!(
            "检测到 {}，当前扫描适配器仅支持 React + TypeScript；不支持 {}，不会写入 React 标记。",
            other, other
        ),
    };

    FrameworkProbe {
        framework,
        frameworks,
        language,
        confidence: confidence.into(),
        package_json_status,
        evidence,
        supported,
        reason,
    }
}

fn walk_dir(root: &Path, dir: &Path, depth: usize, out: &mut WalkOutcome) {
    walk_dir_cancellable(root, dir, depth, out, None);
}

fn walk_dir_cancellable(
    root: &Path,
    dir: &Path,
    depth: usize,
    out: &mut WalkOutcome,
    task: Option<&ScanTask>,
) {
    if let Some(task) = task {
        if task_is_cancelled(task) {
            out.cancelled = true;
            return;
        }
    }
    if depth > MAX_DEPTH {
        out.truncated = true;
        return;
    }
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => {
            out.errors
                .push(format!("{}: 目录不可读", relative_display(root, dir)));
            return;
        }
    };

    for entry in entries.flatten() {
        if let Some(task) = task {
            if task_is_cancelled(task) {
                out.cancelled = true;
                return;
            }
        }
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
            walk_dir_cancellable(root, &path, depth + 1, out, task);
            if out.cancelled {
                return;
            }
            continue;
        }
        if !metadata.is_file() || !is_supported(&name) || is_sensitive(&name) {
            continue;
        }
        if metadata.len() > MAX_FILE_BYTES {
            out.errors.push(format!(
                "{}: 超过单文件大小上限",
                relative_display(root, &path)
            ));
            continue;
        }
        match path.canonicalize() {
            Ok(canonical) if canonical.starts_with(root) => out.files.push(canonical),
            _ => out.errors.push(format!(
                "{}: 路径越界，已拒绝",
                relative_display(root, &path)
            )),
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
        return Err(AppError::Validation(
            "组件源作用域只能是 global 或 project".into(),
        ));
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
    let probe = detect_framework_probe(&canonical);
    if !probe.supported {
        return Err(AppError::Validation(format!(
            "不支持接入该组件源：{}",
            probe.reason
        )));
    }
    let framework = probe.framework;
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
                "SELECT id FROM component_sources
                 WHERE root_path = ?1 AND scope = ?2 AND project_id IS ?3",
                rusqlite::params![normalized, scope, project_id],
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
        conn.execute(
            "DELETE FROM component_entries WHERE source_id = ?1",
            [source_id],
        )?;
        conn.execute(
            "DELETE FROM component_tokens WHERE source_id = ?1",
            [source_id],
        )?;
        conn.execute(
            "DELETE FROM component_scan_runs WHERE source_id = ?1",
            [source_id],
        )?;
        Ok(())
    })
}

pub fn prepare_scan_impl(
    db: &Db,
    source_id: &str,
    project_id: Option<&str>,
) -> AppResult<ScanPrepareResult> {
    prepare_scan_impl_with_task(
        db,
        source_id,
        project_id,
        &format!("scr_{}", uuid::Uuid::new_v4()),
        None,
    )
}

pub fn prepare_scan_impl_with_task(
    db: &Db,
    source_id: &str,
    project_id: Option<&str>,
    scan_id: &str,
    task: Option<&ScanTask>,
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

    if let Some(task) = task {
        if task_is_cancelled(task) {
            return Err(AppError::Validation(
                "SCAN_CANCELLED: 扫描已取消，未读取目录".into(),
            ));
        }
    }

    let probe = detect_framework_probe(&root);
    if !probe.supported {
        return Err(AppError::Validation(format!(
            "扫描被拒绝：{}",
            probe.reason
        )));
    }

    let mut outcome = WalkOutcome {
        files: Vec::new(),
        skipped: 0,
        truncated: false,
        errors: Vec::new(),
        cancelled: false,
    };
    walk_dir_cancellable(&root, &root, 0, &mut outcome, task);
    if outcome.cancelled {
        return Err(AppError::Validation(
            "SCAN_CANCELLED: 扫描已取消，未生成索引".into(),
        ));
    }
    outcome.files.sort();

    let mut files = Vec::new();
    let mut total_bytes = 0u64;
    let mut truncated = outcome.truncated;
    for path in &outcome.files {
        if let Some(task) = task {
            if task_is_cancelled(task) {
                return Err(AppError::Validation(
                    "SCAN_CANCELLED: 扫描已取消，未生成索引".into(),
                ));
            }
        }
        let bytes = match std::fs::read(path) {
            Ok(bytes) => bytes,
            Err(_) => {
                outcome
                    .errors
                    .push(format!("{}: 读取失败", relative_display(&root, path)));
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
                outcome.errors.push(format!(
                    "{}: 非 UTF-8 文本，已跳过",
                    relative_display(&root, path)
                ));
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
        scan_id: scan_id.to_string(),
        source_id: source_id.to_string(),
        root_path,
        framework: probe.framework,
        files_seen: files.len() as i64,
        skipped: outcome.skipped,
        truncated,
        errors: outcome.errors,
        files,
    })
}

pub fn commit_scan_impl(db: &Db, payload: ScanCommitPayload) -> AppResult<ScanCommitResult> {
    let scan_id = payload.scan_id.clone();
    let result = commit_scan_inner(db, payload);
    if result.is_err() {
        // 任何前置校验/数据库失败都释放任务，不能只依赖调用方记得 finish。
        finish_scan_task(&scan_id);
    }
    result
}

fn commit_scan_inner(db: &Db, payload: ScanCommitPayload) -> AppResult<ScanCommitResult> {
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

    let full_replace = payload.status == "succeeded" && !payload.truncated;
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
    let status = payload.status.clone();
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
        if full_replace {
            conn.execute(
                "DELETE FROM component_entries WHERE source_id = ?1",
                [&source_id],
            )?;
            conn.execute(
                "DELETE FROM component_tokens WHERE source_id = ?1",
                [&source_id],
            )?;
        }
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
                    category,
                    category_origin,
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
            let selector = token.theme_name.as_deref().unwrap_or("<legacy-unresolved>");
            let definition_key = format!(
                "{}#{}#{}#{}#{}",
                token.relative_file_path,
                selector,
                token.token_name,
                token.line.unwrap_or(-1),
                token.content_hash
            );
            // A partial legacy scan can update a named definition without replacing the full index.
            // Keep its ID when the file hash changes, and keep other definitions of the same token.
            conn.execute(
                "INSERT INTO component_tokens
                   (id, source_id, token_name, category, raw_value, theme_name, relative_file_path,
                    line, content_hash, updated_at, selector, definition_key)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, COALESCE(
                   (SELECT definition_key FROM component_tokens
                    WHERE source_id = ?2 AND definition_key = ?12),
                   (SELECT definition_key FROM component_tokens
                    WHERE ?13 AND source_id = ?2 AND token_name = ?3 AND theme_name = ?6
                      AND relative_file_path = ?7 AND line IS ?8 AND selector = ?11
                    ORDER BY updated_at DESC, rowid DESC LIMIT 1),
                   ?12))
                 ON CONFLICT(source_id, definition_key) DO UPDATE SET
                   category = excluded.category,
                   raw_value = excluded.raw_value,
                   relative_file_path = excluded.relative_file_path,
                   line = excluded.line,
                   content_hash = excluded.content_hash,
                   definition_key = ?12,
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
                    !full_replace,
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
                    last_error = ?5, framework = ?6, updated_at = ?4
              WHERE id = ?1",
            rusqlite::params![
                source_id,
                status,
                scan_id,
                timestamp,
                error_summary,
                framework
            ],
        )?;
        Ok(())
    });
    finish_scan_task(&payload.scan_id);
    transaction_result?;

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
pub fn component_library_probe_framework(path: String) -> AppResult<FrameworkProbe> {
    let canonical = PathBuf::from(path)
        .canonicalize()
        .map_err(|_| AppError::Validation("目录不存在或不可访问".into()))?;
    if !canonical.is_dir() {
        return Err(AppError::Validation("所选路径不是目录".into()));
    }
    Ok(detect_framework_probe(&canonical))
}

#[tauri::command]
pub fn component_library_source_add(
    db: State<'_, Arc<Db>>,
    root_path: String,
    scope: String,
    project_id: Option<String>,
    name: Option<String>,
    source_id: Option<String>,
) -> AppResult<ComponentSource> {
    if let Some(source_id) = source_id {
        return rebind::rebind_source_impl(&db, &source_id, &root_path, &scope, project_id.as_deref());
    }
    add_source_impl(
        &db,
        &root_path,
        &scope,
        project_id.as_deref(),
        name.as_deref(),
    )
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
    scan_id: String,
) -> AppResult<ScanPrepareResult> {
    let task = register_scan_task(&scan_id, &source_id)?;
    let task_for_prepare = Arc::clone(&task);
    let task_id = scan_id.clone();
    let cleanup_id = scan_id.clone();
    let db = Arc::clone(&db);
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let result = prepare_scan_impl_with_task(
            &db,
            &source_id,
            project_id.as_deref(),
            &task_id,
            Some(&task_for_prepare),
        );
        if result.is_err() {
            finish_scan_task(&task_id);
        }
        result
    })
    .await;
    match outcome {
        Ok(result) => result,
        Err(error) => {
            // 线程 panic/取消：任务不能留在表里等超龄清理。
            finish_scan_task(&cleanup_id);
            Err(AppError::Agent(format!("扫描任务失败: {error}")))
        }
    }
}

#[tauri::command]
pub fn component_library_scan_cancel(scan_id: String) -> AppResult<bool> {
    cancel_scan_task(&scan_id)
}

/// 释放扫描任务（幂等）：取消、解析异常、Worker 终止、commit 失败后统一调用。
#[tauri::command]
pub fn component_library_scan_finish(scan_id: String) -> AppResult<bool> {
    let existed = find_scan_task(&scan_id).is_some();
    finish_scan_task(&scan_id);
    Ok(existed)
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
        let path =
            std::env::temp_dir().join(format!("taskdock-cl-{label}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        // 与生产路径一致：root 必须先 canonicalize，否则 Windows 短路径/大小写差异
        // 会让「文件仍在根目录内」的边界判断误判。
        path.canonicalize().unwrap()
    }

    fn write_react_package(root: &Path) {
        fs::write(
            root.join("package.json"),
            r#"{"dependencies":{"react":"^19.0.0","react-dom":"^19.0.0"},"devDependencies":{"typescript":"^5.6.0"}}"#,
        )
        .unwrap();
        fs::write(root.join("tsconfig.json"), "{}").unwrap();
    }

    /// 测试辅助：注册临时任务后走生产提交校验，结束后释放。
    /// 生产命令入口不会被放宽；测试必须显式提供合法任务。
    fn commit_for_test(db: &Db, payload: ScanCommitPayload) -> AppResult<ScanCommitResult> {
        let scan_id = payload.scan_id.clone();
        let source_id = payload.source_id.clone();
        register_scan_task(&scan_id, &source_id)?;
        let result = commit_scan_impl(db, payload);
        finish_scan_task(&scan_id);
        result
    }

    #[test]
    fn walk_skips_excluded_sensitive_and_symlinks() {
        let root = temp_root("walk");
        fs::create_dir_all(root.join("src/components")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(
            root.join("src/components/Button.tsx"),
            "export const Button = () => null;",
        )
        .unwrap();
        fs::write(root.join("src/components/secret.pem"), "PRIVATE").unwrap();
        fs::write(root.join("src/components/.env.local"), "TOKEN=1").unwrap();
        fs::write(
            root.join("node_modules/pkg/Dep.tsx"),
            "export const Dep = () => null;",
        )
        .unwrap();
        fs::write(root.join(".git/config"), "[core]").unwrap();

        let mut outcome = WalkOutcome {
            files: Vec::new(),
            skipped: 0,
            truncated: false,
            errors: Vec::new(),
            cancelled: false,
        };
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
                let mut linked = WalkOutcome {
                    files: Vec::new(),
                    skipped: 0,
                    truncated: false,
                    errors: Vec::new(),
                    cancelled: false,
                };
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
        write_react_package(&root);
        let source =
            add_source_impl(&db, &root.to_string_lossy(), "global", None, Some("示例")).unwrap();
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
        let first = commit_for_test(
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

        let partial = commit_for_test(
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
    fn same_root_is_deduplicated_by_scope_and_project() {
        let db = Db::open_in_memory().unwrap();
        let root = temp_root("scope-dedup");
        write_react_package(&root);
        let project_a = add_source_impl(
            &db,
            &root.to_string_lossy(),
            "project",
            Some("project-a"),
            Some("A"),
        )
        .unwrap();
        let project_b = add_source_impl(
            &db,
            &root.to_string_lossy(),
            "project",
            Some("project-b"),
            Some("B"),
        )
        .unwrap();
        let global =
            add_source_impl(&db, &root.to_string_lossy(), "global", None, Some("G")).unwrap();
        let repeated = add_source_impl(
            &db,
            &root.to_string_lossy(),
            "project",
            Some("project-a"),
            Some("A2"),
        )
        .unwrap();

        assert_ne!(project_a.id, project_b.id);
        assert_ne!(project_a.id, global.id);
        assert_eq!(project_a.id, repeated.id);
        assert_eq!(project_a.project_id.as_deref(), Some("project-a"));
        assert_eq!(project_b.project_id.as_deref(), Some("project-b"));
        assert!(global.project_id.is_none());

        let visible_a = list_sources_impl(&db, Some("project-a")).unwrap();
        assert!(visible_a.iter().any(|source| source.id == global.id));
        assert!(visible_a.iter().all(|source| source.id != project_b.id));

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn project_scope_filters_sources_and_rejects_cross_project_access() {
        let db = Db::open_in_memory().unwrap();
        let root_a = temp_root("scope-a");
        let root_b = temp_root("scope-b");
        write_react_package(&root_a);
        write_react_package(&root_b);
        let source_a = add_source_impl(
            &db,
            &root_a.to_string_lossy(),
            "project",
            Some("project-a"),
            Some("A"),
        )
        .unwrap();
        let _source_b = add_source_impl(
            &db,
            &root_b.to_string_lossy(),
            "project",
            Some("project-b"),
            Some("B"),
        )
        .unwrap();

        let visible_a = list_sources_impl(&db, Some("project-a")).unwrap();
        assert!(visible_a.iter().any(|source| source.id == source_a.id));
        assert!(visible_a
            .iter()
            .all(|source| source.project_id.as_deref() != Some("project-b")));
        assert!(prepare_scan_impl(&db, &source_a.id, Some("project-b")).is_err());
        assert!(prepare_scan_impl(&db, &source_a.id, Some("project-a")).is_ok());

        let _ = fs::remove_dir_all(root_a);
        let _ = fs::remove_dir_all(root_b);
    }

    #[test]
    fn framework_probe_uses_package_dependencies_and_rejects_unsupported() {
        let react = temp_root("probe-react");
        write_react_package(&react);
        let probe = detect_framework_probe(&react);
        assert_eq!(probe.framework, "react");
        assert!(probe.supported);
        assert_eq!(probe.language, "typescript");
        assert_eq!(probe.package_json_status, "valid");

        let vue = temp_root("probe-vue");
        fs::write(
            vue.join("package.json"),
            r#"{"dependencies":{"vue":"^3.5.0"}}"#,
        )
        .unwrap();
        let vue_probe = detect_framework_probe(&vue);
        assert_eq!(vue_probe.framework, "vue");
        assert!(!vue_probe.supported);
        assert!(vue_probe.reason.contains("仅支持 React"));

        let svelte = temp_root("probe-svelte");
        fs::write(
            svelte.join("package.json"),
            r#"{"devDependencies":{"svelte":"^5.0.0"}}"#,
        )
        .unwrap();
        assert_eq!(detect_framework_probe(&svelte).framework, "svelte");

        let mixed = temp_root("probe-mixed");
        fs::write(
            mixed.join("package.json"),
            r#"{"dependencies":{"react":"^19.0.0","vue":"^3.5.0"}}"#,
        )
        .unwrap();
        let mixed_probe = detect_framework_probe(&mixed);
        assert_eq!(mixed_probe.framework, "mixed");
        assert!(!mixed_probe.supported);

        let none = temp_root("probe-none");
        let none_probe = detect_framework_probe(&none);
        assert_eq!(none_probe.framework, "unknown");
        assert_eq!(none_probe.package_json_status, "missing");
        assert!(!none_probe.supported);

        let broken = temp_root("probe-broken");
        fs::write(broken.join("package.json"), "{ not-json").unwrap();
        let broken_probe = detect_framework_probe(&broken);
        assert_eq!(broken_probe.framework, "unknown");
        assert_eq!(broken_probe.package_json_status, "invalid");
        assert!(!broken_probe.supported);

        let db = Db::open_in_memory().unwrap();
        assert!(matches!(
            add_source_impl(&db, &vue.to_string_lossy(), "global", None, None),
            Err(AppError::Validation(_))
        ));
        assert!(matches!(
            add_source_impl(&db, &none.to_string_lossy(), "global", None, None),
            Err(AppError::Validation(_))
        ));

        let _ = fs::remove_dir_all(react);
        let _ = fs::remove_dir_all(vue);
        let _ = fs::remove_dir_all(svelte);
        let _ = fs::remove_dir_all(mixed);
        let _ = fs::remove_dir_all(none);
        let _ = fs::remove_dir_all(broken);
    }

    #[test]
    fn scan_cancel_protocol_and_commit_race_are_explicit() {
        let db = Db::open_in_memory().unwrap();
        let root = temp_root("cancel-protocol");
        write_react_package(&root);
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(
            root.join("src").join("Button.tsx"),
            "export const Button = () => null;",
        )
        .unwrap();
        let source = add_source_impl(&db, &root.to_string_lossy(), "global", None, None).unwrap();

        let scan_id = "scan-cancel-1";
        let task = register_scan_task(scan_id, &source.id).unwrap();
        assert!(cancel_scan_task(scan_id).unwrap());
        assert!(task_is_cancelled(&task));
        let prepare_message =
            match prepare_scan_impl_with_task(&db, &source.id, None, scan_id, Some(&task)) {
                Err(error) => error.to_string(),
                Ok(_) => panic!("取消后的 prepare 必须失败"),
            };
        assert!(prepare_message.contains("SCAN_CANCELLED"));
        finish_scan_task(scan_id);

        // 提交开始后取消必须失败，不能装作仍可取消。
        let commit_id = "scan-commit-race";
        let commit_task = register_scan_task(commit_id, &source.id).unwrap();
        begin_commit_task(&commit_task).unwrap();
        assert!(!cancel_scan_task(commit_id).unwrap());
        finish_scan_task(commit_id);

        // 正常提交由 commit_scan_impl 自己进入 Committing，并允许完成。
        let commit_ok_id = "scan-commit-ok";
        register_scan_task(commit_ok_id, &source.id).unwrap();
        let commit = commit_scan_impl(
            &db,
            ScanCommitPayload {
                source_id: source.id.clone(),
                project_id: None,
                scan_id: commit_ok_id.into(),
                status: "succeeded".into(),
                files_seen: 1,
                files_parsed: 1,
                truncated: false,
                errors: vec![],
                components: vec![],
                tokens: vec![],
            },
        );
        assert!(commit.is_ok(), "提交开始后取消请求不得阻断已开始的提交");
        finish_scan_task(commit_ok_id);

        // 取消先赢：事务前校验必须拒绝，且不触碰索引。
        let cancelled_id = "scan-commit-cancelled";
        let cancelled_task = register_scan_task(cancelled_id, &source.id).unwrap();
        let blocker = std::thread::spawn(move || {
            // 给取消一侧留出先切换状态的窗口，再尝试提交。
            std::thread::sleep(std::time::Duration::from_millis(20));
            begin_commit_task(&cancelled_task)
        });
        assert!(cancel_scan_task(cancelled_id).unwrap());
        assert!(blocker.join().unwrap().is_err());
        let commit = commit_scan_impl(
            &db,
            ScanCommitPayload {
                source_id: source.id.clone(),
                project_id: None,
                scan_id: cancelled_id.into(),
                status: "succeeded".into(),
                files_seen: 1,
                files_parsed: 1,
                truncated: false,
                errors: vec![],
                components: vec![],
                tokens: vec![],
            },
        );
        assert!(matches!(commit, Err(AppError::Validation(_))));
        let entries = list_components_impl(&db, &source.id, None).unwrap();
        assert!(entries.is_empty(), "取消不得清除或写入索引");
        finish_scan_task(cancelled_id);

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn prepare_scan_uses_stable_task_id() {
        let db = Db::open_in_memory().unwrap();
        let root = temp_root("stable-task-id");
        write_react_package(&root);
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(
            root.join("src").join("Button.tsx"),
            "export const Button = () => null;",
        )
        .unwrap();
        let source = add_source_impl(&db, &root.to_string_lossy(), "global", None, None).unwrap();
        let task_id = "scan-stable-42";
        let task = register_scan_task(task_id, &source.id).unwrap();
        let prepared =
            prepare_scan_impl_with_task(&db, &source.id, None, task_id, Some(&task)).unwrap();
        assert_eq!(prepared.scan_id, task_id);
        finish_scan_task(task_id);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn commit_rejects_unknown_cross_source_and_finished_tasks() {
        let db = Db::open_in_memory().unwrap();
        let root = temp_root("strict-commit");
        write_react_package(&root);
        let source = add_source_impl(&db, &root.to_string_lossy(), "global", None, None).unwrap();

        let payload = |scan_id: &str| ScanCommitPayload {
            source_id: source.id.clone(),
            project_id: None,
            scan_id: scan_id.into(),
            status: "succeeded".into(),
            files_seen: 1,
            files_parsed: 1,
            truncated: false,
            errors: vec![],
            components: vec![],
            tokens: vec![],
        };

        // 未注册的 scanId 必须拒绝，不能跳过状态机直接提交。
        let unknown = commit_scan_impl(&db, payload("scan-unknown"));
        assert!(matches!(unknown, Err(AppError::Validation(_))));
        assert!(unknown
            .unwrap_err()
            .to_string()
            .contains("SCAN_TASK_NOT_FOUND"));

        // 任务属于其他 source：拒绝并释放任务。
        let cross_id = "scan-cross-source";
        register_scan_task(cross_id, "another-source").unwrap();
        let cross = commit_scan_impl(&db, payload(cross_id));
        assert!(matches!(cross, Err(AppError::Validation(_))));
        assert!(cross.unwrap_err().to_string().contains("SCAN_TASK_SCOPE"));
        assert!(find_scan_task(cross_id).is_none(), "跨源任务必须释放");

        // 已释放任务不能再提交，也不能再次取消。
        let finished_id = "scan-finished";
        register_scan_task(finished_id, &source.id).unwrap();
        finish_scan_task(finished_id);
        assert!(find_scan_task(finished_id).is_none());
        assert!(!cancel_scan_task(finished_id).unwrap());
        let finished = commit_scan_impl(&db, payload(finished_id));
        assert!(matches!(finished, Err(AppError::Validation(_))));

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn commit_cleans_task_when_source_or_framework_changes() {
        let db = Db::open_in_memory().unwrap();
        let root = temp_root("commit-precheck");
        write_react_package(&root);
        let source = add_source_impl(&db, &root.to_string_lossy(), "global", None, None).unwrap();
        let payload = |scan_id: &str| ScanCommitPayload {
            source_id: source.id.clone(),
            project_id: None,
            scan_id: scan_id.into(),
            status: "succeeded".into(),
            files_seen: 1,
            files_parsed: 1,
            truncated: false,
            errors: vec![],
            components: vec![],
            tokens: vec![],
        };

        // source 在扫描期间被删除：提交拒绝且任务释放。
        let deleted_id = "scan-source-deleted";
        register_scan_task(deleted_id, &source.id).unwrap();
        remove_source_impl(&db, &source.id, None).unwrap();
        let deleted = commit_scan_impl(&db, payload(deleted_id));
        assert!(matches!(deleted, Err(AppError::Validation(_))));
        assert!(find_scan_task(deleted_id).is_none());

        // 重新建源后框架被移除：提交再次探测失败，任务释放。
        let source = add_source_impl(&db, &root.to_string_lossy(), "global", None, None).unwrap();
        let payload = |scan_id: &str| ScanCommitPayload {
            source_id: source.id.clone(),
            project_id: None,
            scan_id: scan_id.into(),
            status: "succeeded".into(),
            files_seen: 1,
            files_parsed: 1,
            truncated: false,
            errors: vec![],
            components: vec![],
            tokens: vec![],
        };
        let changed_id = "scan-framework-changed";
        register_scan_task(changed_id, &source.id).unwrap();
        fs::remove_file(root.join("package.json")).unwrap();
        let changed = commit_scan_impl(&db, payload(changed_id));
        assert!(matches!(changed, Err(AppError::Validation(_))));
        assert!(find_scan_task(changed_id).is_none());

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn stale_scan_tasks_are_pruned_and_marked_finished() {
        let old = Arc::new(ScanTask {
            state: AtomicU8::new(SCAN_TASK_PREPARING),
            source_id: "s".into(),
            created_at: Instant::now()
                .checked_sub(Duration::from_secs(60 * 60))
                .unwrap(),
        });
        let fresh = Arc::new(ScanTask {
            state: AtomicU8::new(SCAN_TASK_PREPARING),
            source_id: "s".into(),
            created_at: Instant::now(),
        });
        let mut tasks = HashMap::new();
        tasks.insert("old".to_string(), Arc::clone(&old));
        tasks.insert("fresh".to_string(), Arc::clone(&fresh));

        prune_stale_scan_tasks(&mut tasks);

        assert!(!tasks.contains_key("old"));
        assert!(tasks.contains_key("fresh"));
        assert_eq!(old.state.load(Ordering::SeqCst), SCAN_TASK_FINISHED);
        assert_eq!(fresh.state.load(Ordering::SeqCst), SCAN_TASK_PREPARING);
    }
}
