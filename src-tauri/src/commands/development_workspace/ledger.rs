//! 构建/验收台账只读解析与上限裁剪。

use super::*;

// ── E3：构建与验收追溯（只读解析集成台账）─────────────────────────────
//
// ## 路径解析原则（多项目隔离）
// 1. 台账**必须能追溯到当前开发项目**：默认取该项目每个关联仓库的
//    `<dev_projects.root_path>/tmp/integration`；
// 2. 绝不使用进程 CWD 向上查找——那正是「不同项目读到同一份台账」的根源；
// 3. 项目 A 没有台账时不会回退去读项目 B 的台账：各自解析、各自为空；
// 4. `TASK_DOCK_INTEGRATION_DIR` 只在「它位于某个已关联仓库根目录之内」时才对
//    该仓库生效，否则忽略，避免环境变量成为跨项目串数据的入口；
// 5. 调用方显式传入的 `ledgerDir` 是本次调用的显式配置，只作用于当前项目。

/// 单个台账 JSON 文件字节上限（超过直接拒绝，不解析半截内容）。
pub const MAX_LEDGER_JSON_BYTES: u64 = 512 * 1024;
/// 单次追溯全部 JSON 读取的字节预算（多仓库累计）。
pub(crate) const MAX_LEDGER_TOTAL_BYTES: u64 = 8 * 1024 * 1024;
/// 单个台账目录最多扫描的条目数（防止超大目录拖住 UI）。
pub const MAX_LEDGER_DIR_ENTRIES: usize = 500;
/// 每类台账记录上限（超出按时间倒序截断并标记 truncated）。
pub const MAX_LEDGER_TASKS: usize = 200;
pub const MAX_LEDGER_SNAPSHOTS: usize = 100;
pub const MAX_LEDGER_BUILDS: usize = 200;

/// 台账记录的归属（哪个仓库的台账读出来的）。
#[derive(Clone, Debug)]
pub struct LedgerOwner {
    pub dev_project_id: Option<String>,
    pub name: String,
    pub root: String,
}

#[derive(Clone, Debug)]
pub struct LedgerLocation {
    pub dir: Option<PathBuf>,
    pub reason: Option<String>,
}

/// 环境变量绑定的台账目录：只有当它位于该仓库根目录之内才生效。
pub fn env_ledger_for(repo_canon: &Path) -> Option<PathBuf> {
    let raw = std::env::var_os("TASK_DOCK_INTEGRATION_DIR")?;
    let p = PathBuf::from(raw);
    let canon = std::fs::canonicalize(&p).ok()?;
    if canon.starts_with(repo_canon) {
        Some(canon)
    } else {
        None
    }
}

/// 解析单个仓库的台账位置；没有可用台账时给出可理解的原因（不伪造空数据）。
pub fn ledger_for_repo(root_path: &str, explicit: Option<&Path>) -> LedgerLocation {
    if let Some(dir) = explicit {
        return LedgerLocation {
            dir: Some(dir.to_path_buf()),
            reason: None,
        };
    }
    let trimmed = root_path.trim();
    if trimmed.is_empty() {
        return LedgerLocation {
            dir: None,
            reason: Some("未关联开发仓库，无法定位仓库内的 tmp/integration 台账".to_string()),
        };
    }
    let root = Path::new(trimmed);
    if !root.is_dir() {
        return LedgerLocation {
            dir: None,
            reason: Some(format!("仓库目录不存在或已失效，未解析台账：{trimmed}")),
        };
    }
    let repo_canon = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    if let Some(dir) = env_ledger_for(&repo_canon) {
        return LedgerLocation {
            dir: Some(dir),
            reason: None,
        };
    }
    let candidate = repo_canon.join("tmp").join("integration");
    if candidate.is_dir() {
        LedgerLocation {
            dir: Some(candidate),
            reason: None,
        }
    } else {
        LedgerLocation {
            dir: None,
            reason: Some("仓库下没有 tmp/integration 台账目录".to_string()),
        }
    }
}

/// 规范化显式指定的台账目录：必须存在且为目录，返回规范化路径或原因。
pub fn normalize_explicit_ledger(explicit: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(explicit);
    if !p.exists() {
        return Err(format!("指定的台账目录不存在: {explicit}"));
    }
    if !p.is_dir() {
        return Err(format!("指定的台账路径不是目录: {explicit}"));
    }
    std::fs::canonicalize(&p).map_err(|e| format!("台账目录无法规范化: {e}"))
}

/// 台账读取的跳过 / 损坏统计：既用于提示，也用于「不伪造空数据」。
#[derive(Default, Clone, Debug)]
pub struct LedgerIssues {
    scanned: usize,
    invalid: usize,
    skipped: usize,
    scan_failures: usize,
    truncated: bool,
    first_reason: Option<String>,
}

impl LedgerIssues {
    fn skip(&mut self, reason: String) {
        self.skipped += 1;
        if self.first_reason.is_none() {
            self.first_reason = Some(reason);
        }
    }

    fn invalid(&mut self, reason: String) {
        self.invalid += 1;
        if self.first_reason.is_none() {
            self.first_reason = Some(reason);
        }
    }

    fn scan_failure(&mut self, reason: String) {
        self.scan_failures += 1;
        if self.first_reason.is_none() {
            self.first_reason = Some(reason);
        }
    }

    fn reason(&self) -> Option<String> {
        let mut parts: Vec<String> = Vec::new();
        if self.invalid > 0 {
            parts.push(format!("{} 个台账文件 JSON 无法解析", self.invalid));
        }
        if self.skipped > 0 {
            parts.push(format!(
                "{} 个文件因类型/体积/路径/预算限制被跳过",
                self.skipped
            ));
        }
        if self.scan_failures > 0 {
            parts.push(format!("{} 处目录枚举失败，结果不完整", self.scan_failures));
        }
        if self.truncated {
            parts.push("记录数超过上限，已截断".to_string());
        }
        if parts.is_empty() {
            None
        } else {
            let mut s = parts.join("；");
            if let Some(first) = &self.first_reason {
                s.push_str(&format!("（首个原因：{first}）"));
            }
            Some(s)
        }
    }
}

pub enum LedgerReadError {
    /// 主动跳过：符号链接 / 非普通文件 / 超出体积 / 越界 / 预算不足。
    Skipped(String),
    /// 内容损坏：JSON 解析失败。
    Invalid(String),
}

/// 读取单个台账 JSON：类型、体积、越界与总预算全部有硬限制。
///
/// `dir_canon` 是台账目录的规范化路径，用于拒绝目录越界（含被替换成指向外面
/// 的符号链接）。预算按实际读到的字节扣减。
pub fn read_json_entry(
    path: &Path,
    dir_canon: &Path,
    budget: &mut u64,
) -> Result<serde_json::Value, LedgerReadError> {
    let meta = std::fs::symlink_metadata(path)
        .map_err(|e| LedgerReadError::Skipped(format!("无法读取文件元数据: {e}")))?;
    if meta.file_type().is_symlink() {
        return Err(LedgerReadError::Skipped("符号链接不读取".to_string()));
    }
    if !meta.is_file() {
        return Err(LedgerReadError::Skipped("不是普通文件".to_string()));
    }
    if meta.len() > MAX_LEDGER_JSON_BYTES {
        return Err(LedgerReadError::Skipped(format!(
            "单文件超过 {} KiB 上限",
            MAX_LEDGER_JSON_BYTES / 1024
        )));
    }
    let canon = std::fs::canonicalize(path)
        .map_err(|e| LedgerReadError::Skipped(format!("路径无法规范化: {e}")))?;
    if !canon.starts_with(dir_canon) {
        return Err(LedgerReadError::Skipped(
            "路径越出台账目录，拒绝读取".to_string(),
        ));
    }
    if meta.len() > *budget {
        return Err(LedgerReadError::Skipped(
            "本次读取字节预算已用尽".to_string(),
        ));
    }
    let limit = (*budget).min(MAX_LEDGER_JSON_BYTES);
    let mut bytes = Vec::new();
    std::fs::File::open(&canon)
        .and_then(|file| file.take(limit + 1).read_to_end(&mut bytes))
        .map_err(|e| LedgerReadError::Skipped(format!("读取失败: {e}")))?;
    *budget = budget.saturating_sub(bytes.len() as u64);
    if bytes.len() as u64 > limit {
        return Err(LedgerReadError::Skipped(
            "实际内容超过单文件上限或剩余预算".to_string(),
        ));
    }
    serde_json::from_slice(&bytes)
        .map_err(|e| LedgerReadError::Invalid(format!("JSON 无法解析: {e}")))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedBuildRecord {
    status: &'static str,
    platform: Option<&'static str>,
    commit: Option<String>,
    dirty: Option<bool>,
    exit_code: Option<i64>,
    finished_at: Option<String>,
    artifact_count: usize,
}

pub fn valid_linked_build_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        // Versioned build IDs may contain dots, but a trailing dot aliases another
        // directory name on Windows (and also excludes "." and "..").
        && !id.ends_with('.')
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

/// 单个显式关联的构建只读仓库台账元信息。路径、日志和产物内容留在工作台。
pub fn read_linked_build_record(
    repo_root: &str,
    build_id: &str,
    budget: &mut u64,
) -> Option<LinkedBuildRecord> {
    if !valid_linked_build_id(build_id) || *budget == 0 || !Path::new(repo_root).is_absolute() {
        return None;
    }
    let repo = std::fs::canonicalize(repo_root).ok()?;
    let ledger = ledger_for_repo(repo_root, None).dir?.canonicalize().ok()?;
    if ledger == repo || !ledger.starts_with(&repo) {
        return None;
    }
    let build_dir = ledger.join("builds").join(build_id);
    let canonical_dir = build_dir.canonicalize().ok()?;
    if canonical_dir != build_dir {
        return None;
    }
    let record = read_json_entry(&canonical_dir.join("build.json"), &canonical_dir, budget).ok()?;
    if record["id"].as_str() != Some(build_id) {
        return None;
    }
    let status = match record["status"].as_str() {
        Some("succeeded") => "succeeded",
        Some("failed") => "failed",
        Some("running") => "running",
        Some("interrupted") => "interrupted",
        _ => "unknown",
    };
    let platform = match record["platform"].as_str() {
        Some("desktop") => Some("desktop"),
        Some("android") => Some("android"),
        Some("web") => Some("web"),
        _ => None,
    };
    let commit = record["commit"]
        .as_str()
        .filter(|value| {
            matches!(value.len(), 40 | 64) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
        .map(str::to_string);
    let finished_at = record["finishedAt"]
        .as_str()
        .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
        .map(|date| date.to_rfc3339());
    Some(LinkedBuildRecord {
        status,
        platform,
        commit,
        dirty: record["dirty"].as_bool(),
        exit_code: record["exitCode"].as_i64(),
        finished_at,
        artifact_count: record["artifacts"].as_array().map_or(0, Vec::len),
    })
}

// Bound actual directory enumeration, including irrelevant entries and iterator
// errors. Missing optional category directories are empty; other errors are not.
fn scan_ledger_dir(
    dir: &Path,
    mut include: impl FnMut(&Path, &mut LedgerIssues) -> bool,
) -> (Vec<PathBuf>, LedgerIssues) {
    let mut paths = Vec::new();
    let mut issues = LedgerIssues::default();
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return (paths, issues),
        Err(e) => {
            issues.scan_failure(format!("无法读取台账目录 {}：{e}", dir.display()));
            return (paths, issues);
        }
    };
    for (index, entry) in entries.enumerate() {
        if index >= MAX_LEDGER_DIR_ENTRIES {
            issues.truncated = true;
            break;
        }
        match entry {
            Ok(entry) => {
                let path = entry.path();
                if include(&path, &mut issues) {
                    paths.push(path);
                }
            }
            Err(e) => {
                issues.scan_failure(format!("无法枚举台账目录 {}：{e}", dir.display()));
            }
        }
    }
    paths.sort();
    (paths, issues)
}

/// 枚举目录下的 `.json` 文件（按文件名排序，保证已读条目的顺序稳定）。
fn scan_json_files(dir: &Path) -> (Vec<PathBuf>, LedgerIssues) {
    scan_ledger_dir(dir, |path, _| {
        path.extension()
            .and_then(|x| x.to_str())
            .is_some_and(|x| x.eq_ignore_ascii_case("json"))
    })
}

/// 枚举 `builds/` 下的构建目录（每个目录内含 `build.json`）。
fn scan_build_dirs(dir: &Path) -> (Vec<PathBuf>, LedgerIssues) {
    scan_ledger_dir(dir, |path, issues| match std::fs::symlink_metadata(path) {
        Ok(meta) => meta.file_type().is_dir() && !meta.file_type().is_symlink(),
        Err(e) => {
            issues.scan_failure(format!("无法读取台账目录条目 {}：{e}", path.display()));
            false
        }
    })
}

pub fn json_string(v: &serde_json::Value, key: &str) -> Option<String> {
    v.get(key).and_then(|x| x.as_str()).map(|s| s.to_string())
}

pub fn json_i64(v: &serde_json::Value, key: &str) -> Option<i64> {
    v.get(key).and_then(|x| x.as_i64())
}

pub fn json_bool(v: &serde_json::Value, key: &str) -> Option<bool> {
    v.get(key).and_then(|x| x.as_bool())
}

pub fn json_string_array(v: &serde_json::Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(|x| x.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default()
}

// 当前集成工具写入任务对象，旧台账写入字符串。任务的 commit 不是构建提交。
fn task_ids(record: &serde_json::Value) -> Vec<String> {
    record["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| item.as_str().or_else(|| item["id"].as_str()))
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
        .collect()
}

pub fn parse_ledger_tasks(
    root: &Path,
    owner: &LedgerOwner,
    budget: &mut u64,
) -> (Vec<DwsLedgerTask>, LedgerIssues) {
    let dir = root.join("tasks");
    let (files, mut issues) = scan_json_files(&dir);
    let mut out = Vec::new();
    for p in files {
        issues.scanned += 1;
        let v = match read_json_entry(&p, root, budget) {
            Ok(v) => v,
            Err(LedgerReadError::Skipped(r)) => {
                issues.skip(r);
                continue;
            }
            Err(LedgerReadError::Invalid(r)) => {
                issues.invalid(r);
                continue;
            }
        };
        let checks = v
            .get("checks")
            .and_then(|x| x.as_array())
            .map(|arr| {
                arr.iter()
                    .map(|c| DwsLedgerCheck {
                        cmd: json_string(c, "cmd").unwrap_or_default(),
                        exit_code: json_i64(c, "exitCode"),
                        at: json_string(c, "at").unwrap_or_default(),
                        log_path: json_string(c, "logPath"),
                    })
                    .collect()
            })
            .unwrap_or_default();
        out.push(DwsLedgerTask {
            id: json_string(&v, "id").unwrap_or_default(),
            module: json_string(&v, "module").unwrap_or_default(),
            owner: json_string(&v, "owner").unwrap_or_default(),
            status: json_string(&v, "status").unwrap_or_default(),
            paths: json_string_array(&v, "paths"),
            snapshot: json_string(&v, "snapshot"),
            build_id: json_string(&v, "build"),
            acceptance: json_string(&v, "acceptance"),
            notes: json_string(&v, "notes").unwrap_or_default(),
            updated_at: json_string(&v, "updatedAt").unwrap_or_default(),
            checks,
            repo_name: owner.name.clone(),
            repo_root: owner.root.clone(),
        });
    }
    issues.truncated |= retain_latest_tasks(&mut out);
    (out, issues)
}

pub fn parse_ledger_snapshots(
    root: &Path,
    owner: &LedgerOwner,
    budget: &mut u64,
) -> (Vec<DwsLedgerSnapshot>, LedgerIssues) {
    let dir = root.join("snapshots");
    let (files, mut issues) = scan_json_files(&dir);
    let mut out = Vec::new();
    for p in files {
        issues.scanned += 1;
        let v = match read_json_entry(&p, root, budget) {
            Ok(v) => v,
            Err(LedgerReadError::Skipped(r)) => {
                issues.skip(r);
                continue;
            }
            Err(LedgerReadError::Invalid(r)) => {
                issues.invalid(r);
                continue;
            }
        };
        out.push(DwsLedgerSnapshot {
            id: json_string(&v, "id").unwrap_or_default(),
            branch: json_string(&v, "branch"),
            base: json_string(&v, "base"),
            commit: json_string(&v, "commit"),
            tasks: task_ids(&v),
            note: json_string(&v, "note").unwrap_or_default(),
            created_at: json_string(&v, "createdAt"),
            repo_name: owner.name.clone(),
            repo_root: owner.root.clone(),
        });
    }
    // 前端按 createdAt 倒序展示，后端也统一排序，避免依赖文件系统顺序。
    issues.truncated |= retain_latest_snapshots(&mut out);
    (out, issues)
}

pub fn parse_ledger_builds(
    root: &Path,
    owner: &LedgerOwner,
    budget: &mut u64,
) -> (Vec<DwsLedgerBuild>, LedgerIssues) {
    let dir = root.join("builds");
    let (dirs, mut issues) = scan_build_dirs(&dir);
    let mut out = Vec::new();
    for d in dirs {
        issues.scanned += 1;
        let v = match read_json_entry(&d.join("build.json"), root, budget) {
            Ok(v) => v,
            Err(LedgerReadError::Skipped(r)) => {
                issues.skip(r);
                continue;
            }
            Err(LedgerReadError::Invalid(r)) => {
                issues.invalid(r);
                continue;
            }
        };
        let artifacts = v
            .get("artifacts")
            .and_then(|x| x.as_array())
            .map(|arr| {
                arr.iter()
                    .map(|a| DwsLedgerArtifact {
                        name: json_string(a, "name").unwrap_or_default(),
                        kind: json_string(a, "kind").unwrap_or_default(),
                        files: json_i64(a, "files"),
                        bytes: json_i64(a, "bytes"),
                        sha256: json_string(a, "sha256"),
                    })
                    .collect()
            })
            .unwrap_or_default();
        let id = json_string(&v, "id").unwrap_or_default();
        if d.file_name().and_then(|name| name.to_str()) != Some(id.as_str()) || id.is_empty() {
            issues.skip("构建编号与台账目录不一致".into());
            continue;
        }
        out.push(DwsLedgerBuild {
            id,
            ledger_digest: owner
                .dev_project_id
                .as_deref()
                .map(|dev_id| build_commit::digest(dev_id, &owner.root, &v)),
            snapshot: json_string(&v, "snapshot"),
            commit: json_string(&v, "commit"),
            short_commit: json_string(&v, "shortCommit"),
            dirty: json_bool(&v, "dirty"),
            platform: json_string(&v, "platform").unwrap_or_default(),
            config: json_string(&v, "config").unwrap_or_default(),
            status: json_string(&v, "status").unwrap_or_default(),
            exit_code: json_i64(&v, "exitCode"),
            started_at: json_string(&v, "startedAt"),
            finished_at: json_string(&v, "finishedAt"),
            duration_ms: json_i64(&v, "durationMs"),
            tasks: task_ids(&v),
            log_path: json_string(&v, "logPath"),
            artifacts,
            host: json_string(&v, "host").unwrap_or_default(),
            repo_name: owner.name.clone(),
            repo_root: owner.root.clone(),
        });
    }
    issues.truncated |= retain_latest_observed_builds(&mut out, MAX_LEDGER_BUILDS);
    (out, issues)
}

// Rank the records actually read. Per-repository file and byte caps may
// already have omitted other records; this does not expand that read budget.
fn retain_latest_observed<T>(
    rows: &mut Vec<T>,
    limit: usize,
    fields: impl Fn(&T) -> (Option<&str>, &str, &str, &str),
) -> bool {
    rows.sort_by_cached_key(|row| {
        let (raw_time, repo, id, name) = fields(row);
        let time =
            raw_time.and_then(|value| chrono::DateTime::parse_from_rfc3339(value.trim()).ok());
        (
            std::cmp::Reverse(time),
            repo.to_owned(),
            id.to_owned(),
            name.to_owned(),
        )
    });
    let truncated = rows.len() > limit;
    rows.truncate(limit);
    truncated
}

fn retain_latest_tasks(tasks: &mut Vec<DwsLedgerTask>) -> bool {
    retain_latest_observed(tasks, MAX_LEDGER_TASKS, |r| {
        (
            Some(r.updated_at.as_str()),
            r.repo_root.as_str(),
            r.id.as_str(),
            r.repo_name.as_str(),
        )
    })
}

fn retain_latest_snapshots(snapshots: &mut Vec<DwsLedgerSnapshot>) -> bool {
    retain_latest_observed(snapshots, MAX_LEDGER_SNAPSHOTS, |r| {
        (
            r.created_at.as_deref(),
            r.repo_root.as_str(),
            r.id.as_str(),
            r.repo_name.as_str(),
        )
    })
}

fn retain_latest_observed_builds(builds: &mut Vec<DwsLedgerBuild>, limit: usize) -> bool {
    retain_latest_observed(builds, limit, |r| {
        (r.started_at.as_deref(), &r.repo_root, &r.id, &r.repo_name)
    })
}

#[cfg(test)]
mod build_order_tests {
    use super::*;

    #[test]
    fn observed_builds_are_ranked_across_repositories_before_truncation() {
        fn build(repo: &str, id: &str, time: Option<&str>) -> DwsLedgerBuild {
            DwsLedgerBuild {
                id: id.into(),
                repo_root: repo.into(),
                started_at: time.map(str::to_owned),
                ..DwsLedgerBuild::default()
            }
        }
        let mut builds = vec![
            build("a", "older", Some("2026-12-11T14:30:00+02:00")),
            build("a", "unparsed", Some("z")),
            build("a", "same-instant", Some("2026-12-11T13:00:00Z")),
            build("b", "newer", Some("2026-12-11T08:00:00.100-05:00")),
            build("b", "same-instant", Some("2026-12-11T08:00:00-05:00")),
            build("b", "no-time", None),
        ];
        assert!(!retain_latest_observed_builds(&mut builds, 6));
        let ordered: Vec<_> = builds
            .iter()
            .map(|row| (row.repo_root.as_str(), row.id.as_str()))
            .collect();
        assert_eq!(
            ordered,
            [
                ("b", "newer"),
                ("a", "same-instant"),
                ("b", "same-instant"),
                ("a", "older"),
                ("a", "unparsed"),
                ("b", "no-time"),
            ]
        );

        assert!(retain_latest_observed_builds(&mut builds, 2));
        assert_eq!(builds.len(), 2);
        assert_eq!(builds[0].id, "newer");
        assert_eq!(
            builds[0].started_at.as_deref(),
            Some("2026-12-11T08:00:00.100-05:00")
        );
        assert_eq!(builds[1].repo_root, "a");
    }
}

pub fn dws_build_trace_impl(
    db: &Db,
    project_id: &str,
    ledger_dir: Option<String>,
) -> AppResult<DwsBuildTrace> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("project_id 不能为空".into()));
    }

    let mut links: Vec<DwsTaskLink> = Vec::new();
    let mut trace_task_ids: Vec<String> = Vec::new();
    let mut acceptance_tasks_total = 0usize;
    let mut bases: Vec<DwsDevProjectBase> = Vec::new();

    db.with_read(|conn| {
        ensure_development_project(conn, project_id, false)?;
        links = list_links_impl(conn, project_id, None)?;
        bases = dev_project_bases(conn, project_id)?;

        // Match the same three project-owned sources as task_refs / task_in_project_scope.
        // The window count precedes LIMIT, so the coverage denominator stays exact.
        let mut stmt = conn.prepare(
            "WITH project_tasks AS (
               SELECT task_id FROM task_plan_links WHERE project_id = ?1 AND task_id <> ''
               UNION SELECT task_id FROM workspace_task_links WHERE project_id = ?1 AND task_id <> ''
               UNION SELECT task_id FROM dws_task_links WHERE project_id = ?1 AND task_id <> ''
             )
             SELECT task_id, COUNT(*) OVER () FROM project_tasks ORDER BY task_id LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![project_id, TRACE_TASK_CAP as i64], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, usize>(1)?))
        })?;
        for row in rows {
            let (task_id, total) = row?;
            trace_task_ids.push(task_id);
            acceptance_tasks_total = total;
        }
        Ok(())
    })?;

    let mut acceptance_records: Vec<dev::DevAcceptanceRecord> = Vec::new();
    let mut acceptance_tasks_covered = 0usize;
    let mut acceptance_failures: Vec<String> = Vec::new();
    // 单任务也必须读到上限之外的一条，否则 21..=100 条会在全局聚合前被
    // 静默截掉，而全局数量仍未超过 100，截断标志会错误地保持 false。
    let per_task_read_limit = (TRACE_ACCEPTANCE_CAP + 1) as i64;
    let mut per_task_acceptance_truncated = false;
    for tid in &trace_task_ids {
        match dev::dev_acceptance_record_list_impl(
            db,
            Some("task".to_string()),
            Some(tid.clone()),
            Some(per_task_read_limit),
        ) {
            Ok(records) => {
                // 成功读取即视为覆盖；该任务没有记录也属于「已读且为空」。
                acceptance_tasks_covered += 1;
                if records.len() > TRACE_ACCEPTANCE_CAP {
                    per_task_acceptance_truncated = true;
                }
                acceptance_records.extend(records);
            }
            Err(e) => acceptance_failures.push(format!("{tid}：{e}")),
        }
    }
    let global_acceptance_truncated = acceptance_records.len() > TRACE_ACCEPTANCE_CAP;
    let acceptance_records_truncated = per_task_acceptance_truncated || global_acceptance_truncated;
    // 最多 20 个任务 × 101 条（读上限哨兵），聚合规模有界；再按统一键排序后
    // 只保留 100 条。单任务溢出和全局溢出任一发生都必须向前端报告。
    acceptance_records.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    acceptance_records.truncate(TRACE_ACCEPTANCE_CAP);
    let acceptance_error = if acceptance_failures.is_empty() {
        None
    } else {
        let shown = acceptance_failures
            .iter()
            .take(3)
            .cloned()
            .collect::<Vec<_>>()
            .join("；");
        let rest = acceptance_failures.len().saturating_sub(3);
        Some(if rest > 0 {
            format!("{shown}；另有 {rest} 个任务的验收记录读取失败")
        } else {
            format!("{shown}")
        })
    };

    // 台账来源：显式目录（本次调用显式配置）> 每个关联仓库自己的 tmp/integration。
    let mut out_sources: Vec<DwsLedgerSource> = Vec::new();
    let mut tasks: Vec<DwsLedgerTask> = Vec::new();
    let mut snapshots: Vec<DwsLedgerSnapshot> = Vec::new();
    let mut builds: Vec<DwsLedgerBuild> = Vec::new();
    let mut budget = MAX_LEDGER_TOTAL_BYTES;
    let mut first_root: Option<String> = None;
    let mut unavailable_reasons: Vec<String> = Vec::new();

    let explicit = trim_optional(ledger_dir);
    let explicit_dir = match explicit.as_deref().map(normalize_explicit_ledger) {
        Some(Ok(path)) => Some(path),
        Some(Err(reason)) => {
            // 显式配置无效：如实返回不可用，不静默回退到仓库或 CWD 的台账。
            unavailable_reasons.push(reason);
            None
        }
        None => None,
    };

    if explicit.as_deref().is_some() && explicit_dir.is_none() {
        // 显式目录无效：不解析任何来源，避免用「别的台账」冒充本次请求。
    } else if explicit_dir.is_none() && bases.is_empty() {
        unavailable_reasons
            .push("该项目尚未关联开发仓库，无法定位仓库内的 tmp/integration 台账".to_string());
    } else {
        // 目标来源列表：(owner, location)。
        let targets: Vec<(LedgerOwner, LedgerLocation)> = match &explicit_dir {
            Some(dir) => vec![(
                LedgerOwner {
                    dev_project_id: None,
                    name: "手工指定台账".to_string(),
                    root: String::new(),
                },
                LedgerLocation {
                    dir: Some(dir.clone()),
                    reason: None,
                },
            )],
            None => bases
                .iter()
                .map(|b| {
                    (
                        LedgerOwner {
                            dev_project_id: Some(b.dev_project_id.clone()),
                            name: b.name.clone(),
                            root: b.root_path.clone(),
                        },
                        ledger_for_repo(&b.root_path, None),
                    )
                })
                .collect(),
        };

        for (owner, loc) in targets {
            let mut source = DwsLedgerSource {
                dev_project_id: owner.dev_project_id.clone(),
                name: owner.name.clone(),
                repo_root: owner.root.clone(),
                ledger_dir: None,
                available: false,
                reason: None,
                task_count: 0,
                snapshot_count: 0,
                build_count: 0,
                truncated: false,
            };
            match loc.dir {
                Some(dir) => {
                    let dir_text = dir.to_string_lossy().to_string();
                    if first_root.is_none() {
                        first_root = Some(dir_text.clone());
                    }
                    source.available = true;
                    source.ledger_dir = Some(dir_text);
                    let (t, ti) = parse_ledger_tasks(&dir, &owner, &mut budget);
                    let (s, si) = parse_ledger_snapshots(&dir, &owner, &mut budget);
                    let (b, bi) = parse_ledger_builds(&dir, &owner, &mut budget);
                    source.task_count = t.len();
                    source.snapshot_count = s.len();
                    source.build_count = b.len();
                    source.truncated = ti.truncated || si.truncated || bi.truncated;
                    let mut reasons: Vec<String> = Vec::new();
                    for issue in [ti.reason(), si.reason(), bi.reason()] {
                        if let Some(r) = issue {
                            reasons.push(r);
                        }
                    }
                    source.reason = if reasons.is_empty() {
                        None
                    } else {
                        Some(reasons.join("；"))
                    };
                    tasks.extend(t);
                    snapshots.extend(s);
                    builds.extend(b);
                }
                None => {
                    let reason = loc
                        .reason
                        .unwrap_or_else(|| "台账目录不可用（原因未知）".to_string());
                    unavailable_reasons.push(format!("{}：{}", owner.name, reason));
                    source.reason = Some(reason);
                }
            }
            out_sources.push(source);
        }
    }

    // 全局上限：多仓库聚合后总量仍需封顶，并如实标记截断。
    let mut aggregate_truncated = retain_latest_tasks(&mut tasks);
    aggregate_truncated |= retain_latest_snapshots(&mut snapshots);
    aggregate_truncated |= retain_latest_observed_builds(&mut builds, MAX_LEDGER_BUILDS);

    let ledger_available = out_sources.iter().any(|s| s.available);
    let ledger_reason = if ledger_available {
        if aggregate_truncated {
            Some("多仓库台账记录超过上限，部分记录未展示；各类已读取记录已按时间排序".to_string())
        } else {
            None
        }
    } else if unavailable_reasons.is_empty() {
        Some("未找到可用的集成台账目录".to_string())
    } else {
        Some(unavailable_reasons.join("；"))
    };

    Ok(DwsBuildTrace {
        ledger_available,
        ledger_root: first_root,
        ledger_reason,
        tasks,
        snapshots,
        builds,
        links,
        acceptance_records,
        acceptance_error,
        acceptance_records_truncated,
        acceptance_tasks_covered,
        acceptance_tasks_total,
        sources: out_sources,
    })
}
