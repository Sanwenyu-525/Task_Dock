//! Git / Worktree 风险探测（只读）。

use super::*;

// ── E4：Git / Worktree 风险探测（只读）─────────────────────────────────

/// 风险码 → 稳定严重程度。level 保留为兼容字段，不参与新排序。
pub fn risk_severity_for_code(code: &str) -> &'static str {
    match code {
        "merge_conflict" => "blocker",
        "public_file_touch" => "high",
        "task_path_overlap" | "detached_head" => "medium",
        "dirty_tree" | "not_a_repo" | "linked_worktree" | "probe_history_unreadable" => "info",
        "path_missing"
        | "git_unavailable"
        | "git_status_timeout"
        | "git_status_unavailable"
        | "git_status_failed"
        | "ledger_scope_unverified" => "unknown",
        _ => "unknown",
    }
}

/// 与 `DevGitStatus` 的 serde snake_case 序列化口径一致的状态码（落库留痕用）。
pub fn git_status_code(status: DevGitStatus) -> &'static str {
    match status {
        DevGitStatus::Ok => "ok",
        DevGitStatus::NotARepo => "not_a_repo",
        DevGitStatus::GitUnavailable => "git_unavailable",
        DevGitStatus::PathMissing => "path_missing",
    }
}

/// status 读取失败的风险码：失败形态必须能被用户看见，不能表现为「零改动」。
pub fn git_read_error_code(err: git::GitReadError) -> &'static str {
    match err {
        git::GitReadError::Timeout => "git_status_timeout",
        git::GitReadError::SpawnNotFound => "git_status_unavailable",
        git::GitReadError::CommandFailed => "git_status_failed",
        git::GitReadError::Io => "git_status_failed",
    }
}

pub fn git_read_error_message(err: git::GitReadError) -> &'static str {
    match err {
        git::GitReadError::Timeout => {
            "本次 git status 读取超时（2s），改动文件清单未读取完成——这不代表没有改动，请重试或稍后人工核对。"
        }
        git::GitReadError::SpawnNotFound => {
            "git 不可用，未能读取改动文件清单；这不代表没有改动。"
        }
        git::GitReadError::CommandFailed | git::GitReadError::Io => {
            "git status 执行失败，未能读取改动文件清单；这不代表没有改动。"
        }
    }
}

/// 判定 porcelain XY 状态是否为未合并冲突：任一列为 `U`，或双方同改/同删（AA/DD）。
pub fn is_conflict_status(status: &str) -> bool {
    let mut chars = status.chars();
    let first = chars.next();
    let second = chars.next();
    matches!((first, second), (Some('U'), _) | (Some(_), Some('U')))
        || status == "AA"
        || status == "DD"
}

pub fn top_group(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    match normalized.split('/').next() {
        Some(g) if !g.is_empty() => g.to_string(),
        _ => "/".to_string(),
    }
}

pub fn matches_public_file(path: &str) -> bool {
    let key = normalize_path_key(path);
    PUBLIC_FILE_PATHS
        .iter()
        .any(|pub_path| key == *pub_path || key.starts_with(&format!("{pub_path}/")))
}

// Renames withdraw the original path and introduce the destination. A copy's
// source alone is not changed. Either XY column may report a rename.
fn affected_paths(entry: &git::GitStatusEntry) -> impl Iterator<Item = &str> {
    let original = entry
        .orig_path
        .as_deref()
        .filter(|_| entry.status.as_bytes().contains(&b'R'));
    std::iter::once(entry.path.as_str()).chain(original)
}

/// 台账任务声明路径与当前改动文件的重叠判定（双向前缀匹配）。
pub fn path_overlaps(declared: &str, changed: &str) -> bool {
    let key = |raw: &str| normalize_path_key(raw).trim_end_matches('/').to_string();
    let d = key(declared);
    let c = key(changed);
    d == c || c.starts_with(&format!("{d}/")) || d.starts_with(&format!("{c}/"))
}

/// 探测快照里一个仓库的完整事实（v63 新写入格式）。
///
/// 旧格式（`changed_files_json` 存裸数组）没有仓库归属：多仓库时代只能看到
/// 「合并后的改动」，无法判断来自哪个仓库——这正是本次修复的动机。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DwsProbeRepoSnapshot {
    dev_project_id: Option<String>,
    name: String,
    root_path: String,
    exists: bool,
    git_status: String,
    branch: Option<String>,
    detached: bool,
    head_sha: Option<String>,
    dirty_count: Option<i64>,
    is_worktree: bool,
    main_repo_path: Option<String>,
    changed_files: Vec<DwsChangedFile>,
    truncated: bool,
    changed_files_known: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DwsProbePayload {
    /// 1 = 仓库级快照（本次起写入）；旧行是裸数组，读取时按未知处理。
    version: u32,
    repos: Vec<DwsProbeRepoSnapshot>,
}

impl DwsProbeRepoSnapshot {
    fn from_risk(repo: &DwsRepoRisk) -> Self {
        DwsProbeRepoSnapshot {
            dev_project_id: repo.dev_project_id.clone(),
            name: repo.name.clone(),
            root_path: repo.root_path.clone(),
            exists: repo.exists,
            git_status: git_status_code(repo.git.status).to_string(),
            branch: repo.git.branch.clone(),
            detached: repo.git.detached,
            head_sha: repo.git.head_sha.clone(),
            dirty_count: repo.git.dirty_count,
            is_worktree: repo.git.is_worktree,
            main_repo_path: repo.git.main_repo_path.clone(),
            changed_files: repo.changed_files.clone(),
            truncated: repo.truncated,
            changed_files_known: repo.changed_files_known,
        }
    }
}

/// 从快照 JSON 里提取 (仓库数, 是否有截断)。旧格式没有仓库归属，返回 0（未知）。
pub fn summarize_probe_payload(raw: &str) -> (usize, bool) {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(raw) else {
        return (0, false);
    };
    if let Some(repos) = v.get("repos").and_then(|x| x.as_array()) {
        let truncated = repos
            .iter()
            .any(|r| json_bool(r, "truncated").unwrap_or(false));
        return (repos.len(), truncated);
    }
    (0, false)
}

/// 读取本项目最近的本机探测快照（只读、限量）。
///
/// 定位说明：这是**本机瞬时观测留痕**，最多保留 20 条，不跨机同步、不参与验收。
/// 之所以补这个读取：快照表此前只写不读，多仓库时又只存第一个仓库的 Git 元数据，
/// 用户无法核对「上次探测到底看到了什么」。
pub fn probe_history_impl(
    db: &Db,
    project_id: &str,
    limit: i64,
) -> AppResult<Vec<DwsProbeSnapshot>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, probed_at, git_status, branch, head_sha, dirty_count, changed_files_json
             FROM dws_workspace_probes
             WHERE project_id = ?1
             ORDER BY probed_at DESC, rowid DESC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(
            params![project_id, limit.clamp(1, PROBE_SNAPSHOT_KEEP)],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<i64>>(5)?,
                    r.get::<_, String>(6)?,
                ))
            },
        )?;
        let mut out = Vec::new();
        for row in rows {
            let (id, probed_at, git_status, branch, head_sha, dirty_count, payload) =
                row.map_err(AppError::from)?;
            let (repo_count, truncated) = summarize_probe_payload(&payload);
            out.push(DwsProbeSnapshot {
                id,
                probed_at,
                git_status,
                branch,
                head_sha,
                dirty_count,
                repo_count,
                truncated,
            });
        }
        Ok(out)
    })
}

// An explicit ledger has one owner for a risk comparison, never every repository.
fn resolve_risk_ledger_override(
    ledger_dir: Option<String>,
    repositories: &[(String, String)],
) -> Result<Option<(String, PathBuf)>, String> {
    let Some(requested) = trim_optional(ledger_dir) else {
        return Ok(None);
    };
    let dir = normalize_explicit_ledger(&requested)?;
    // A legacy single-repo call can intentionally point to an external ledger.
    if let [(id, _)] = repositories {
        return Ok(Some((id.clone(), dir)));
    }
    let mut matches = repositories.iter().filter(|(_, root)| {
        let root = Path::new(root);
        root.is_absolute() && root.canonicalize().is_ok_and(|root| dir.starts_with(root))
    });
    let owner = matches.next();
    if let Some((id, _)) = owner {
        if matches.next().is_none() {
            return Ok(Some((id.clone(), dir)));
        }
    }
    Err("显式台账不能唯一归属到已关联仓库（请指定某个仓库自己的台账目录）".into())
}

pub fn dws_git_risk_probe_impl(
    db: &Db,
    project_id: &str,
    ledger_dir: Option<String>,
) -> AppResult<DwsGitRisk> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("project_id 不能为空".into()));
    }

    let (archived, linked, fallback) = db.with_read(|conn| {
        let (_, status) = ensure_development_project(conn, project_id, false)?;
        let linked = dev_project_bases(conn, project_id)?;
        let fallback = if linked.is_empty() {
            Some(conn.query_row(
                "SELECT name, root_path FROM workspace_projects WHERE id = ?1",
                params![project_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )?)
        } else {
            None
        };
        Ok((status != "active", linked, fallback))
    })?;
    // This ephemeral repository has no development-project ID and is not an association.
    let mut bases: Vec<_> = linked
        .into_iter()
        .map(|repo| (Some(repo.dev_project_id), repo.name, repo.root_path, None))
        .collect();
    if let Some((name, root_path)) = fallback {
        let root_path = root_path.trim();
        if let Some(probe) = git::probe_detailed_exact_fast(root_path, CHANGED_FILE_CAP) {
            bases.push((None, name, root_path.to_string(), Some(probe)));
        }
    }

    let repositories: Vec<(String, String)> = bases
        .iter()
        .filter_map(|(id, _, root, _)| id.as_ref().map(|id| (id.clone(), root.clone())))
        .collect();
    let explicit_dir = resolve_risk_ledger_override(ledger_dir, &repositories);
    let mut ledger_budget = MAX_LEDGER_TOTAL_BYTES;

    let mut repos: Vec<DwsRepoRisk> = Vec::new();
    let mut aggregated: Vec<DwsRiskFlag> = Vec::new();
    let scope_warning = explicit_dir.as_ref().err().map(|reason| {
        DwsRiskFlag::new(
            "warn",
            "ledger_scope_unverified",
            format!(
                "{reason}；本次未核对台账任务写入范围，不能据此判断没有重叠。Git 状态独立读取。"
            ),
            vec![],
        )
    });
    if bases.is_empty() {
        aggregated.extend(scope_warning.iter().cloned());
    }

    for (dev_project_id, name, root_path, automatic_probe) in bases {
        let mut risks: Vec<DwsRiskFlag> = scope_warning.iter().cloned().collect();
        let mut changed_files: Vec<DwsChangedFile> = Vec::new();
        let mut risk_paths: Vec<String> = Vec::new();
        let mut truncated = false;
        let mut changed_files_known = false;
        let mut info = DevGitInfo {
            status: DevGitStatus::PathMissing,
            branch: None,
            detached: false,
            is_worktree: false,
            main_repo_path: None,
            head_sha: None,
            dirty_count: None,
            probed_at: now_iso(),
        };

        let exists = !root_path.is_empty() && Path::new(&root_path).is_dir();
        if !exists {
            risks.push(DwsRiskFlag::new(
                "warn",
                "path_missing",
                "仓库目录已失效（被移动或删除），未读取到 Git 状态；请人工核对目录后再关联。",
                vec![],
            ));
        } else {
            // 一次探测同时得到 Git 摘要与改动条目：不再重复执行 `git status`，
            // 也避免两次读取之间工作树已变化导致「计数与清单不一致」。
            let probe = automatic_probe
                .unwrap_or_else(|| git::probe_detailed_fast(&root_path, CHANGED_FILE_CAP));
            info = probe.info;
            truncated = probe.status_truncated;
            let info = &info;
            match info.status {
                DevGitStatus::NotARepo => {
                    risks.push(DwsRiskFlag::new(
                        "info",
                        "not_a_repo",
                        "该目录不是 Git 仓库，无分支 / 提交 / 改动可探测。",
                        vec![],
                    ));
                }
                DevGitStatus::GitUnavailable => {
                    risks.push(DwsRiskFlag::new(
                        "warn",
                        "git_unavailable",
                        "git 不可用或本次探测超时，未能判定仓库状态。",
                        vec![],
                    ));
                }
                DevGitStatus::PathMissing => {
                    risks.push(DwsRiskFlag::new(
                        "warn",
                        "path_missing",
                        "路径不可用，未能读取 Git 状态。",
                        vec![],
                    ));
                }
                DevGitStatus::Ok => {}
            }

            if info.detached {
                risks.push(DwsRiskFlag::new(
                    "warn",
                    "detached_head",
                    "当前处于 detached HEAD，提交不属于任何分支，人工合并前先确认落点。",
                    vec![],
                ));
            }
            if info.is_worktree {
                risks.push(DwsRiskFlag::new(
                    "info",
                    "linked_worktree",
                    format!(
                        "这是 linked worktree，主仓库：{}",
                        info.main_repo_path.as_deref().unwrap_or("未知")
                    ),
                    vec![],
                ));
            }

            // 改动文件清单：与上面的摘要来自同一次 `status -z --untracked-files=normal` 读取
            // （未跟踪目录折叠为目录条目，避免大仓库 `-uall` 输出过大而超时）。
            // 读取失败（超时 / git 缺失 / 退出码异常）必须单独报风险：
            // 「没读到」不等于「没有改动」，不能表现为零改动。
            match probe.status_error {
                Some(err) => {
                    risks.push(DwsRiskFlag::new(
                        "warn",
                        git_read_error_code(err),
                        git_read_error_message(err),
                        vec![],
                    ));
                }
                None => {
                    if let Some(entries) = &probe.status_entries {
                        changed_files_known = true;
                        for e in entries {
                            risk_paths.extend(affected_paths(e).map(str::to_owned));
                            changed_files.push(DwsChangedFile {
                                path: e.path.clone(),
                                status: e.status.clone(),
                                group: top_group(&e.path),
                            });
                        }
                    }
                }
            }

            // 跨任务重叠的对照范围**只限本仓库自己的台账**：多仓库项目里，
            // 绝不能拿 A 项目的任务声明去判定 B 项目的改动是否重叠。
            let ledger_tasks = dev_project_id
                .as_ref()
                .and_then(|id| {
                    let override_dir = match &explicit_dir {
                        Err(_) => return None,
                        Ok(Some((owner, dir))) if owner == id => Some(dir.as_path()),
                        _ => None,
                    };
                    ledger_for_repo(&root_path, override_dir)
                        .dir
                        .map(|dir| (id, dir))
                })
                .map(|(id, dir)| {
                    let owner = LedgerOwner {
                        dev_project_id: Some(id.clone()),
                        name: name.clone(),
                        root: root_path.clone(),
                    };
                    parse_ledger_tasks(&dir, &owner, &mut ledger_budget).0
                })
                .unwrap_or_default();

            // 公共文件触碰风险。
            let mut public_touched: Vec<String> = risk_paths
                .iter()
                .filter(|path| matches_public_file(path))
                .cloned()
                .collect();
            let collapsed: Vec<_> = changed_files
                .iter()
                .filter(|f| f.status == "??" && f.path.ends_with('/'))
                .map(|f| normalize_path_key(&f.path))
                .collect();
            let to_verify: Vec<_> = PUBLIC_FILE_PATHS
                .iter()
                .copied()
                .filter(|shared| collapsed.iter().any(|dir| shared.starts_with(dir.as_str())))
                .collect();
            if !to_verify.is_empty() {
                match git::untracked_at_paths(&root_path, &to_verify) {
                    Ok((paths, cut)) => {
                        public_touched.extend(paths.into_iter().filter(|p| matches_public_file(p)));
                        if cut {
                            risks.push(DwsRiskFlag::new(
                                "info",
                                "public_paths_unverified",
                                "折叠目录中的公共文件检查结果不完整，请人工核对。",
                                vec![],
                            ));
                        }
                    }
                    Err(_) => risks.push(DwsRiskFlag::new(
                        "info",
                        "public_paths_unverified",
                        "未能核对折叠目录内的公共文件；其余已读取的改动仍可查看。",
                        vec![],
                    )),
                }
            }
            public_touched.sort();
            public_touched.dedup();
            if !public_touched.is_empty() {
                risks.push(DwsRiskFlag::new(
                    "warn",
                    "public_file_touch",
                    "改动落在公共文件清单（bridge / 导航注册 / 全局样式 / 迁移与命令登记等），按 §3.2 必须串行协调，禁止并行覆盖。",
                    public_touched,
                ));
            }

            // 未解决的合并冲突（UU/AA/DD/AU/UA/DU/UD）：单独标记，文件清单随附。
            let conflict_files: Vec<String> = changed_files
                .iter()
                .filter(|f| is_conflict_status(&f.status))
                .map(|f| f.path.clone())
                .collect();
            if !conflict_files.is_empty() {
                risks.push(DwsRiskFlag::new(
                    "warn",
                    "merge_conflict",
                    "存在未解决的合并冲突，必须先人工解决冲突并确认文件所有权后再提交。",
                    conflict_files,
                ));
            }

            // 跨任务路径重叠（对照台账任务声明的写入范围）。
            let mut overlap_files: Vec<String> = Vec::new();
            let mut overlap_tasks: Vec<String> = Vec::new();
            for ledger_task in &ledger_tasks {
                let hit: Vec<String> = risk_paths
                    .iter()
                    .filter(|p| ledger_task.paths.iter().any(|decl| path_overlaps(decl, p)))
                    .cloned()
                    .collect();
                if !hit.is_empty() {
                    overlap_tasks.push(ledger_task.id.clone());
                    overlap_files.extend(hit);
                }
            }
            if !overlap_files.is_empty() {
                overlap_files.sort();
                overlap_files.dedup();
                risks.push(DwsRiskFlag::new(
                    "warn",
                    "task_path_overlap",
                    format!(
                        "当前改动与台账任务 [{}] 的声明写入范围重叠，存在并行改同一文件的冲突风险，请按唯一所有者串行处理。",
                        overlap_tasks.join(", ")
                    ),
                    overlap_files,
                ));
            }

            // 没读到 dirty 计数（超时 / git 缺失）时不得声称「0 处改动」，
            // 对应失败已在上面的 git_status_* 风险里如实报出。
            if let Some(dirty) = info.dirty_count {
                if dirty > 0 {
                    risks.push(DwsRiskFlag::new(
                        "info",
                        "dirty_tree",
                        format!("工作区有 {} 处未提交改动。", dirty),
                        vec![],
                    ));
                }
            }
        }

        aggregated.extend(risks.iter().cloned());
        repos.push(DwsRepoRisk {
            dev_project_id,
            name,
            root_path,
            exists,
            git: info.clone(),
            changed_files,
            truncated,
            changed_files_known,
            risks,
        });
    }

    let advice = "以上均为只读探测的事实提示；本工具不会自动执行 reset / stash / clean / checkout / merge / 强制推送。\n存在冲突或公共文件改动时，请人工确认文件所有权后再提交，多任务并行时按集成台账的声明路径串行叠加。"
        .to_string();

    // 本机瞬时快照：仅 active 项目落库；归档项目只当次返回，不写表。
    // `changed_files_json` 存**仓库级快照**（v1：{"version":1,"repos":[...]}），
    // 让多仓库项目也能追溯「这条改动来自哪个仓库」，而不是只留第一仓库的元数据。
    let persisted = if !archived {
        db.with_transaction(|conn| {
            // Recheck after the filesystem/Git probe: the project may have been archived meanwhile.
            ensure_development_project(conn, project_id, true)?;
            let id = uuid::Uuid::new_v4().to_string();
            let payload = DwsProbePayload {
                version: 1,
                repos: repos.iter().map(DwsProbeRepoSnapshot::from_risk).collect(),
            };
            let changed_json = serde_json::to_string(&payload).unwrap_or_else(|_| "{}".into());
            let risks_json = serde_json::to_string(&aggregated).unwrap_or_else(|_| "[]".into());
            let first = repos.first();
            conn.execute(
                "INSERT INTO dws_workspace_probes
                 (id, project_id, probed_at, git_status, branch, detached, head_sha,
                  dirty_count, is_worktree, main_repo_path, changed_files_json, risks_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    id,
                    project_id,
                    now_iso(),
                    first
                        .map(|r| git_status_code(r.git.status).to_string())
                        .unwrap_or_default(),
                    first.and_then(|r| r.git.branch.clone()),
                    first.map(|r| r.git.detached as i64).unwrap_or(0),
                    first.and_then(|r| r.git.head_sha.clone()),
                    first.and_then(|r| r.git.dirty_count),
                    first.map(|r| r.git.is_worktree as i64).unwrap_or(0),
                    first.and_then(|r| r.git.main_repo_path.clone()),
                    changed_json,
                    risks_json
                ],
            )?;
            // 回收旧快照：每个项目只保留最近 PROBE_SNAPSHOT_KEEP 条，避免表无界增长。
            conn.execute(
                "DELETE FROM dws_workspace_probes
                 WHERE project_id = ?1
                   AND id NOT IN (
                     SELECT id FROM dws_workspace_probes
                     WHERE project_id = ?1
                     ORDER BY probed_at DESC, rowid DESC
                     LIMIT ?2
                 )",
                params![project_id, PROBE_SNAPSHOT_KEEP],
            )?;
            Ok::<_, AppError>(())
        })
        .is_ok()
    } else {
        false
    };

    // 历史读取失败不掩盖：加一条事实提示，而不是静默返回空数组。
    let history = match probe_history_impl(db, project_id, PROBE_HISTORY_LIMIT) {
        Ok(h) => h,
        Err(_) => {
            aggregated.push(DwsRiskFlag::new(
                "info",
                "probe_history_unreadable",
                "读取本机探测快照历史失败；本次探测结果不受影响。",
                vec![],
            ));
            Vec::new()
        }
    };

    Ok(DwsGitRisk {
        repos,
        risks: aggregated,
        advice,
        persisted,
        history,
    })
}

#[cfg(test)]
mod tests {
    use super::{affected_paths, path_overlaps};
    use crate::devwork::git::GitStatusEntry;

    #[test]
    fn affected_paths_include_rename_source_but_not_copy_source_in_either_column() {
        let paths = |status: &str| {
            let entry = GitStatusEntry {
                status: status.into(),
                path: "docs/destination.ts".into(),
                orig_path: Some("src/lib/bridge.ts".into()),
            };
            affected_paths(&entry)
                .map(str::to_owned)
                .collect::<Vec<_>>()
        };
        for status in ["R ", " R", "RC", "CR"] {
            assert_eq!(
                paths(status),
                vec!["docs/destination.ts", "src/lib/bridge.ts"]
            );
        }
        for status in ["C ", " C", "MC", "CM", "M "] {
            assert_eq!(paths(status), vec!["docs/destination.ts"]);
        }
    }

    #[test]
    fn path_overlaps_handles_collapsed_untracked_directories() {
        assert!(path_overlaps("src/workbench/a.tsx", "src/workbench/"));
        assert!(path_overlaps("src/workbench/", "src/workbench/a.tsx"));
        assert!(path_overlaps("src/workbench/a.tsx", "src/workbench/a.tsx"));
        assert!(!path_overlaps("src/workbench/a.tsx", "src/workbench-other/"));
    }
}
