//! v118 Skill 扫描引擎：多 Agent / 用户级 / 项目级 / 自定义根发现。
//!
//! 语义（与 00 基线 §5、07 契约 §3 对齐）：
//! - 只有根目录 `complete` 才允许把该根下未出现的既有安装标 `missing`；
//!   `partial / permission_denied / cancelled / incomplete` 一律不标丢失；
//! - 单 Skill 解析失败保留原始目录索引与错误，不生成伪有效 Skill；
//! - 扫描只读：不执行脚本、不跟随根外符号链接、不自动安装依赖；
//! - 不设项目数上限；支持中途取消，已扫描结果保留。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::adapters::{self, ResolvedRoot};
use super::skill_files::{self, IndexOutcome};
use super::skills;
use super::{now_iso, skills_root};

// ── 契约类型 ──────────────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillScanRequest {
    pub agent_ids: Option<Vec<String>>,
    pub project_ids: Option<Vec<String>>,
    pub scan_all_projects: bool,
    pub include_user_roots: bool,
    pub custom_root_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillScanStats {
    pub discovered: i64,
    pub updated: i64,
    pub unchanged: i64,
    pub missing_root: i64,
    pub permission_denied: i64,
    pub parse_failed: i64,
    pub file_lost: i64,
    pub cancelled: i64,
    pub incomplete: i64,
    pub marked_missing: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillScanRootResult {
    pub source_root_id: String,
    pub agent_id: String,
    pub scope: String,
    pub path: String,
    pub resolved: bool,
    pub exists: bool,
    pub readable: bool,
    pub scan_status: String,
    pub diagnostic: String,
    pub discovered: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillScanReportV2 {
    pub scan_id: String,
    pub status: String,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub stats: SkillScanStats,
    pub roots: Vec<SkillScanRootResult>,
    pub diagnostics: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillScanRunRecord {
    pub id: String,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub status: String,
    pub root_count: i64,
    pub stats: SkillScanStats,
    pub diagnostics: Vec<String>,
}

/// 取消标志：扫描可在中途被置 cancelled，已扫描结果保留。
#[derive(Default, Clone)]
pub struct ScanCancel(Arc<AtomicBool>);

impl ScanCancel {
    pub fn new() -> Self {
        Self(Arc::new(AtomicBool::new(false)))
    }
    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

// ── 根枚举 ──────────────────────────────────────────────────────────

struct EnumeratedRoots {
    roots: Vec<ResolvedRoot>,
    diagnostics: Vec<String>,
}

fn enumerate_roots(db: &Db, request: &SkillScanRequest) -> AppResult<EnumeratedRoots> {
    let mut roots: Vec<ResolvedRoot> = Vec::new();
    let mut diagnostics: Vec<String> = Vec::new();
    let specs = adapters::specs_filtered(&request.agent_ids);

    // 用户级根。
    if request.include_user_roots {
        for spec in &specs {
            roots.extend(adapters::resolve_user_roots(spec));
        }
    }

    // 项目级根：scan_all_projects 扫描全部活跃项目，不设数量上限。
    let project_ids: Vec<(String, String)> = db.with_read(|conn| {
        if request.scan_all_projects {
            let mut stmt = conn.prepare(
                "SELECT id, root_path FROM workspace_projects WHERE status='active' ORDER BY name",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
        } else if let Some(ids) = &request.project_ids {
            if ids.is_empty() {
                Ok(Vec::new())
            } else {
                let mut out = Vec::new();
                for id in ids {
                    let row = conn
                        .query_row(
                            "SELECT id, root_path FROM workspace_projects WHERE id=?1 AND status='active'",
                            [id],
                            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                        )
                        .optional()?;
                    match row {
                        Some(pair) => out.push(pair),
                        None => diagnostics.push(format!("指定项目不存在或已归档: {id}")),
                    }
                }
                Ok(out)
            }
        } else {
            Ok(Vec::new())
        }
    })?;

    for (project_id, project_root) in &project_ids {
        if project_root.trim().is_empty() {
            diagnostics.push(format!("项目 {project_id} 未登记目录，跳过项目级 Skill 根"));
            continue;
        }
        let project_path = PathBuf::from(project_root);
        for spec in &specs {
            roots.extend(adapters::resolve_project_roots(
                spec,
                project_id,
                &project_path,
            ));
        }
    }

    // 自定义根（持久化；可按 ID 过滤）。
    let custom: Vec<(String, String, i64)> = db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, path, enabled FROM capability_skill_custom_roots ORDER BY created_at",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })?;
    for (id, path, enabled) in custom {
        if enabled == 0 {
            continue;
        }
        if let Some(filter) = &request.custom_root_ids {
            if !filter.iter().any(|f| f == &id) {
                continue;
            }
        }
        roots.push(ResolvedRoot {
            source_root_id: format!("custom:{id}"),
            agent_id: "custom".to_string(),
            scope: "custom".to_string(),
            project_id: None,
            path: PathBuf::from(&path),
            project_scoped: false,
        });
    }

    Ok(EnumeratedRoots { roots, diagnostics })
}

// ── 单候选安装 upsert ──────────────────────────────────────────────

enum CandidateState {
    Discovered,
    Updated,
    Unchanged,
    ParseFailed,
}

#[allow(clippy::too_many_arguments)]
fn upsert_candidate(
    conn: &rusqlite::Connection,
    root: &ResolvedRoot,
    dir: &Path,
    scan_id: &str,
    managed_root: &Path,
    stats: &mut SkillScanStats,
) -> CandidateState {
    let dir_name = dir
        .file_name()
        .map(|v| v.to_string_lossy().to_string())
        .unwrap_or_else(|| "skill".into());
    let source_path = dir.to_string_lossy().to_string();
    let now = now_iso();

    // 读取 SKILL.md 原始字节；失败属于解析失败，保留目录索引与错误。
    let raw =
        match skill_files::read_limited_file(&dir.join("SKILL.md"), skill_files::MAX_TEXT_BYTES)
            .and_then(|bytes| {
                if bytes.len() > skill_files::MAX_TEXT_BYTES {
                    Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        "SKILL.md 超过 512 KiB",
                    ))
                } else {
                    Ok(bytes)
                }
            }) {
            Ok(bytes) => bytes,
            Err(e) => {
                stats.parse_failed += 1;
                record_parse_failed(
                    conn,
                    root,
                    &dir_name,
                    &source_path,
                    &format!("读取 SKILL.md 失败: {e}"),
                    scan_id,
                    &now,
                );
                return CandidateState::ParseFailed;
            }
        };
    let raw_text = String::from_utf8_lossy(&raw).into_owned();
    let parsed = skill_files::parse_document(&raw_text);
    if !parsed.parse_error.is_empty() {
        stats.parse_failed += 1;
    }
    let manifest_hash = super::content_hash(&raw);

    let existing: Option<(String, String, String)> = conn
        .query_row(
            "SELECT id, manifest_hash, package_hash FROM capability_skills \
             WHERE adapter_id=?1 AND source_path=?2",
            params![root.agent_id, source_path],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .unwrap_or(None);

    let (risk_level, risk_notes) = skills::scan_risk(dir, &raw_text);
    let risk_json = serde_json::to_string(&risk_notes).unwrap_or_else(|_| "[]".into());
    let frontmatter_json = serde_json::to_string(
        &parsed
            .fields
            .iter()
            .map(|f| (f.key.clone(), f.value.clone()))
            .collect::<std::collections::BTreeMap<_, _>>(),
    )
    .unwrap_or_else(|_| "{}".into());

    let name = parsed
        .fields
        .iter()
        .find(|f| f.key == "name")
        .map(|f| f.value.clone())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| dir_name.clone());
    let description = parsed
        .fields
        .iter()
        .find(|f| f.key == "description")
        .map(|f| f.value.clone())
        .unwrap_or_default();
    let version = parsed
        .fields
        .iter()
        .find(|f| f.key == "version")
        .map(|f| f.value.clone())
        .unwrap_or_default();

    let source_kind = if dir.starts_with(managed_root) {
        "imported"
    } else {
        "discovered"
    };
    let (scope, source_scope, project_id) = match root.scope.as_str() {
        "project" => ("project", "project", root.project_id.clone()),
        "custom" => ("global", "custom", None),
        _ => ("global", "user", None),
    };

    let format_ok = i64::from(parsed.has_frontmatter && parsed.parse_error.is_empty());
    let access_status = if parsed.has_frontmatter && parsed.parse_error.is_empty() {
        "ok"
    } else {
        "unreadable"
    };

    // 先确保安装行存在（文件索引表有外键依赖），再写索引、回写内容身份哈希。
    let installation_id = match &existing {
        Some((id, _, _)) => id.clone(),
        None => {
            let new_id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO capability_skills \
                 (id,name,description,source_kind,source_path,scope,project_id,enabled,risk_level,\
                  risk_notes,version,format_ok,content,content_hash,missing,last_seen_at,created_at,\
                  updated_at,adapter_id,source_root_id,source_scope,access_status,\
                  agent_load_state,last_scan_id) \
                 VALUES (?1,?2,?3,?4,?5,?6,?7,1,?8,?9,?10,?11,?12,?13,0,?14,?14,?14,?15,?16,?17,?18,'unknown',?19)",
                params![
                    new_id, name, description, source_kind, source_path, scope, project_id,
                    risk_level, risk_json, version, format_ok, parsed.body, manifest_hash, now,
                    root.agent_id, root.source_root_id, source_scope, access_status, scan_id
                ],
            )
            .ok();
            new_id
        }
    };

    // 文件索引失败计入 file_lost，不中断整根扫描；保留安装行与错误状态。
    let outcome = match skill_files::index_installation(conn, &installation_id, dir) {
        Ok(outcome) => outcome,
        Err(_) => {
            stats.file_lost += 1;
            IndexOutcome {
                file_count: 0,
                manifest_hash: manifest_hash.clone(),
                package_hash: String::new(),
            }
        }
    };

    conn.execute(
        "UPDATE capability_skills SET name=?2, description=?3, version=?4, risk_level=?5, \
         risk_notes=?6, format_ok=?7, content=?8, content_hash=?9, frontmatter_json=?10, \
         parse_error=?11, manifest_hash=?12, package_hash=?13, file_count=?14, package_id=?15, \
         missing=0, last_seen_at=?16, updated_at=?16, last_scan_id=?17 WHERE id=?1",
        params![
            installation_id,
            name,
            description,
            version,
            risk_level,
            risk_json,
            format_ok,
            parsed.body,
            manifest_hash,
            frontmatter_json,
            parsed.parse_error,
            manifest_hash,
            outcome.package_hash,
            outcome.file_count,
            outcome.package_hash,
            now,
            scan_id
        ],
    )
    .ok();

    match &existing {
        Some((_, old_manifest, old_package)) => {
            if old_manifest == &manifest_hash && old_package == &outcome.package_hash {
                stats.unchanged += 1;
                CandidateState::Unchanged
            } else {
                stats.updated += 1;
                CandidateState::Updated
            }
        }
        None => {
            stats.discovered += 1;
            CandidateState::Discovered
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn record_parse_failed(
    conn: &rusqlite::Connection,
    root: &ResolvedRoot,
    dir_name: &str,
    source_path: &str,
    error: &str,
    scan_id: &str,
    now: &str,
) {
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM capability_skills WHERE adapter_id=?1 AND source_path=?2",
            params![root.agent_id, source_path],
            |r| r.get(0),
        )
        .optional()
        .unwrap_or(None);
    match existing {
        Some(id) => {
            conn.execute(
                "UPDATE capability_skills SET parse_error=?2, format_ok=0, access_status='unreadable', \
                 missing=0, last_seen_at=?3, updated_at=?3, last_scan_id=?4 WHERE id=?1",
                params![id, error, now, scan_id],
            )
            .ok();
        }
        None => {
            let (scope, source_scope, project_id) = match root.scope.as_str() {
                "project" => ("project", "project", root.project_id.clone()),
                "custom" => ("global", "custom", None),
                _ => ("global", "user", None),
            };
            let new_id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO capability_skills \
                 (id,name,description,source_kind,source_path,scope,project_id,enabled,risk_level,\
                  risk_notes,version,format_ok,content,content_hash,missing,last_seen_at,created_at,\
                  updated_at,adapter_id,source_root_id,source_scope,parse_error,access_status,\
                  agent_load_state,last_scan_id) \
                 VALUES (?1,?2,'','discovered',?3,?4,?5,1,'low','[]','',0,'','',0,?6,?6,?6,?7,?8,?9,?10,'unreadable','unknown',?11)",
                params![
                    new_id, dir_name, source_path, scope, project_id, now, root.agent_id,
                    root.source_root_id, source_scope, error, scan_id
                ],
            )
            .ok();
        }
    }
}

// ── 根处理 ──────────────────────────────────────────────────────────

struct RootOutcome {
    result: SkillScanRootResult,
    complete: bool,
    seen_paths: Vec<String>,
}

fn process_root(
    conn: &rusqlite::Connection,
    root: &ResolvedRoot,
    scan_id: &str,
    managed_root: &Path,
    stats: &mut SkillScanStats,
) -> RootOutcome {
    let mut result = SkillScanRootResult {
        source_root_id: root.source_root_id.clone(),
        agent_id: root.agent_id.clone(),
        scope: root.scope.clone(),
        path: root.path.to_string_lossy().to_string(),
        resolved: true,
        exists: false,
        readable: false,
        scan_status: "not_scanned".into(),
        diagnostic: String::new(),
        discovered: 0,
    };

    if !root.path.exists() {
        result.scan_status = "missing_root".into();
        result.diagnostic = "目录不存在".into();
        stats.missing_root += 1;
        return RootOutcome {
            result,
            complete: false,
            seen_paths: Vec::new(),
        };
    }
    result.exists = true;

    let entries = match std::fs::read_dir(&root.path) {
        Ok(e) => e,
        Err(e) => {
            result.scan_status = "permission_denied".into();
            result.diagnostic = format!("目录不可访问: {e}");
            stats.permission_denied += 1;
            return RootOutcome {
                result,
                complete: false,
                seen_paths: Vec::new(),
            };
        }
    };
    result.readable = true;

    let mut seen: Vec<String> = Vec::new();
    let mut partial = false;
    let mut candidate_count = 0;

    for entry in entries.flatten() {
        let ft = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => {
                partial = true;
                continue;
            }
        };
        if !ft.is_dir() || ft.is_symlink() {
            continue;
        }
        let dir = entry.path();
        if !dir.join("SKILL.md").is_file() {
            continue;
        }
        candidate_count += 1;
        seen.push(dir.to_string_lossy().to_string());
        upsert_candidate(conn, root, &dir, scan_id, managed_root, stats);
    }

    result.discovered = candidate_count as i64;
    if partial {
        result.scan_status = "partial".into();
        result.diagnostic = "部分子项读取失败".into();
        stats.incomplete += 1;
    } else {
        result.scan_status = "complete".into();
    }

    RootOutcome {
        result,
        complete: !partial,
        seen_paths: seen,
    }
}

// ── 主入口 ──────────────────────────────────────────────────────────

pub fn run_scan(
    db: &Db,
    data_dir: &Path,
    request: &SkillScanRequest,
    cancel: Option<&ScanCancel>,
) -> AppResult<SkillScanReportV2> {
    let started_at = now_iso();
    let scan_id = uuid::Uuid::new_v4().to_string();
    let managed_root = skills_root(data_dir);

    let enumerated = enumerate_roots(db, request)?;
    let diagnostics = enumerated.diagnostics.clone();
    let mut stats = SkillScanStats::default();
    let mut root_results: Vec<SkillScanRootResult> = Vec::new();
    let mut complete_roots: Vec<(ResolvedRoot, Vec<String>)> = Vec::new();
    let mut cancelled = false;

    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO capability_skill_scan_runs(id,started_at,status,scope_json,roots_json,stats_json,diagnostics_json) \
             VALUES (?1,?2,'running','{}','[]','{}','[]')",
            params![scan_id, started_at],
        )?;
        Ok::<_, AppError>(())
    })?;

    for root in &enumerated.roots {
        if let Some(c) = cancel {
            if c.is_cancelled() {
                cancelled = true;
                break;
            }
        }
        let outcome = db.with_conn(|conn| {
            Ok(process_root(
                conn,
                root,
                &scan_id,
                &managed_root,
                &mut stats,
            ))
        })?;
        if outcome.complete {
            complete_roots.push((root.clone(), outcome.seen_paths));
        }
        root_results.push(outcome.result);
    }

    // 仅 complete 根允许把未出现的既有安装标 missing；其余状态一律不动。
    let mut marked_missing = 0i64;
    db.with_conn(|conn| {
        for (root, seen) in &complete_roots {
            let prefix = root.path.to_string_lossy().to_string();
            let existing: Vec<(String, String)> = conn
                .prepare(
                    "SELECT id, source_path FROM capability_skills \
                     WHERE adapter_id=?1 AND missing=0",
                )?
                .query_map([root.agent_id.clone()], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<Result<Vec<_>, _>>()?;
            for (id, path) in existing {
                let in_scope = path == prefix
                    || path.starts_with(&format!("{prefix}\\"))
                    || path.starts_with(&format!("{prefix}/"));
                if in_scope && !seen.contains(&path) {
                    let n = conn.execute(
                        "UPDATE capability_skills SET missing=1, updated_at=?2 WHERE id=?1",
                        params![id, now_iso()],
                    )?;
                    marked_missing += n as i64;
                }
            }
        }
        Ok::<_, AppError>(())
    })?;
    stats.marked_missing = marked_missing;

    let status = if cancelled {
        stats.cancelled = 1;
        "cancelled"
    } else if root_results.iter().any(|r| {
        // 可选根目录不存在不会让整次扫描变成 partial；真正的读取/权限/解析失败才降级。
        !matches!(r.scan_status.as_str(), "complete" | "missing_root")
    }) {
        "partial"
    } else {
        "complete"
    };
    let finished_at = now_iso();

    let stats_json = serde_json::to_string(&stats)?;
    let roots_json = serde_json::to_string(&root_results)?;
    let diagnostics_json = serde_json::to_string(&diagnostics)?;

    db.with_conn(|conn| {
        conn.execute(
            "UPDATE capability_skill_scan_runs SET finished_at=?2, status=?3, roots_json=?4, \
             stats_json=?5, diagnostics_json=?6 WHERE id=?1",
            params![
                scan_id,
                finished_at,
                status,
                roots_json,
                stats_json,
                diagnostics_json
            ],
        )?;
        Ok::<_, AppError>(())
    })?;

    Ok(SkillScanReportV2 {
        scan_id,
        status: status.to_string(),
        started_at,
        finished_at: Some(finished_at),
        stats,
        roots: root_results,
        diagnostics,
    })
}

/// 扫描历史记录（最新在前）。
pub fn list_scan_runs(db: &Db, limit: Option<usize>) -> AppResult<Vec<SkillScanRunRecord>> {
    let limit = limit.unwrap_or(20).clamp(1, 200);
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, started_at, finished_at, status, roots_json, stats_json, diagnostics_json \
             FROM capability_skill_scan_runs ORDER BY started_at DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map([limit], |r| {
            let stats: SkillScanStats = r
                .get::<_, String>(5)
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            let diagnostics: Vec<String> = r
                .get::<_, String>(6)
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            let root_count: i64 = r
                .get::<_, String>(4)
                .ok()
                .and_then(|s| serde_json::from_str::<Vec<serde_json::Value>>(&s).ok())
                .map(|v| v.len() as i64)
                .unwrap_or(0);
            Ok(SkillScanRunRecord {
                id: r.get(0)?,
                started_at: r.get(1)?,
                finished_at: r.get(2)?,
                status: r.get(3)?,
                root_count,
                stats,
                diagnostics,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
}

#[cfg(test)]
mod tests;
