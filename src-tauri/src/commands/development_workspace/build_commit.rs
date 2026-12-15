//! 按选中构建读取原始快照与本地提交。列表读取不执行 Git，历史核对不依赖当前 HEAD。
use super::*;
use crate::collab::{
    actor::{assert_workspace_scope, Actor},
    util::sha256_bytes,
};
use serde_json::Value;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DwsBuildCommit {
    project_id: String,
    dev_project_id: String,
    build_id: String,
    ledger_digest: String,
    verification: BuildCommitVerification,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildCommitVerification {
    pub(crate) state: &'static str,
    pub(crate) reason: &'static str,
    declared_commit: Option<String>,
    snapshot_id: Option<String>,
    snapshot_commit: Option<String>,
    git_commit: Option<Commit>,
    observed_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Commit {
    sha: String,
    subject: String,
    committed_at: String,
}

/// 同一编号的运行中骨架、完成记录或重新登记的仓库不可共用上次核对。
pub(super) fn digest(dev_id: &str, root: &str, build: &Value) -> String {
    sha256_bytes(&serde_json::to_vec(&(dev_id, root, build)).expect("JSON ledger value"))
}

fn repository(db: &Db, project: &str, dev: &str) -> AppResult<String> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        assert_workspace_scope(&tx, &Actor::ui(), project)?;
        ensure_development_project(&tx, project, false)?;
        let repo = dev_project_bases(&tx, project)?
            .into_iter()
            .find(|row| row.dev_project_id == dev && !row.root_path.is_empty())
            .ok_or_else(|| AppError::Forbidden("仓库不属于该开发项目或已失效".into()))?;
        tx.commit()?;
        Ok(repo.root_path)
    })
}

pub fn dws_build_commit_impl(
    db: &Db,
    project_id: &str,
    dev_project_id: &str,
    build_id: &str,
    ledger_digest: &str,
) -> AppResult<DwsBuildCommit> {
    let repo = repository(db, project_id, dev_project_id)?;
    let (ledger, build) = selected_build(&repo, dev_project_id, build_id, ledger_digest)?;
    let verification = verify_build_commit(&repo, &ledger, &build, true);
    if repository(db, project_id, dev_project_id)? != repo {
        return Err(AppError::Conflict(
            "核对期间仓库登记已变化，请刷新构建记录".into(),
        ));
    }
    Ok(DwsBuildCommit {
        project_id: project_id.into(),
        dev_project_id: dev_project_id.into(),
        build_id: build_id.into(),
        ledger_digest: ledger_digest.into(),
        verification,
    })
}

pub(crate) fn selected_build(
    repo: &str,
    dev_id: &str,
    build_id: &str,
    expected: &str,
) -> AppResult<(PathBuf, Value)> {
    let (ledger, build) = load_build_record(repo, build_id)
        .map_err(|message| AppError::Unavailable(message.into()))?;
    if digest(dev_id, repo, &build) != expected {
        return Err(AppError::Conflict(
            "台账或登记仓库已变化，请刷新构建记录".into(),
        ));
    }
    Ok((ledger, build))
}

fn full_commit(value: &Value) -> Option<String> {
    value
        .as_str()
        .filter(|s| matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(str::to_ascii_lowercase)
}

type Check<T> = Result<T, (&'static str, &'static str)>;

fn local_commit(repo: &str, sha: &str) -> Check<Commit> {
    let read = |args: &[&str]| {
        git::read_history(repo, args)
            .ok()
            .filter(|out| out.success && !out.truncated)
            .and_then(|out| String::from_utf8(out.stdout).ok())
    };
    let top = read(&["rev-parse", "--show-toplevel"])
        .ok_or(("unavailable", "无法读取登记仓库的 Git 根目录"))?;
    let top = Path::new(top.trim_end_matches(['\r', '\n']))
        .canonicalize()
        .map_err(|_| ("unavailable", "本地 Git 仓库目录不可访问"))?;
    if Path::new(repo).canonicalize().ok().as_deref() != Some(&top) {
        return Err(("conflict", "登记目录与 Git 仓库根目录不一致"));
    }
    // 校对 %H 可拒绝标签解引用、短 SHA 或同名引用解析到其他对象。
    let log = read(&[
        "log",
        "-1",
        "--no-notes",
        "--no-show-signature",
        "--no-decorate",
        "--format=%H%x00%cI%x00%s",
        "--end-of-options",
        sha,
        "--",
    ])
    .ok_or(("unavailable", "登记仓库无法读取该提交，请检查本地 Git 对象"))?;
    let mut fields = log.trim_end_matches(['\r', '\n']).splitn(3, '\0');
    if fields.next() != Some(sha) {
        return Err(("unavailable", "所登记的完整编号不是可核对的 Git 提交"));
    }
    let committed_at = fields
        .next()
        .filter(|s| chrono::DateTime::parse_from_rfc3339(s).is_ok())
        .ok_or(("unavailable", "无法读取 Git 提交时间"))?;
    Ok(Commit {
        sha: sha.into(),
        committed_at: committed_at.into(),
        subject: fields
            .next()
            .unwrap_or_default()
            .chars()
            .take(240)
            .collect(),
    })
}

fn check(
    repo: &str,
    ledger: &Path,
    build: &Value,
    result: &mut BuildCommitVerification,
) -> Check<()> {
    let (Some(id), Some(sha)) = (&result.snapshot_id, &result.declared_commit) else {
        return Err(("incomplete", "构建记录缺少有效快照编号或完整提交号"));
    };
    if let Some(short) = build["shortCommit"].as_str().filter(|v| !v.is_empty()) {
        if !sha.starts_with(&short.to_ascii_lowercase()) {
            return Err(("conflict", "构建记录的短提交号与完整提交号不一致"));
        }
    }
    let dir = ledger.join("snapshots");
    if dir.canonicalize().ok().as_deref() != Some(&dir) {
        return Err(("unavailable", "原始快照目录不可读取或已重定向"));
    }
    let mut budget = MAX_LEDGER_JSON_BYTES;
    let snapshot = read_json_entry(&dir.join(format!("{id}.json")), &dir, &mut budget)
        .map_err(|_| ("unavailable", "原始快照缺失、损坏或超出读取限制"))?;
    if snapshot["id"].as_str() != Some(id.as_str()) {
        return Err(("conflict", "快照文件中的编号与构建记录不一致"));
    }
    result.snapshot_commit = full_commit(&snapshot["commit"]);
    match &result.snapshot_commit {
        None => return Err(("incomplete", "原始快照缺少完整提交号")),
        Some(actual) if actual != sha => return Err(("conflict", "构建与原始快照指向不同提交")),
        _ => {}
    }
    result.git_commit = Some(local_commit(repo, sha)?);
    if !matches!(build["status"].as_str(), Some("succeeded" | "failed")) {
        return Err(("incomplete", "仅核对到计划提交，台账没有最终构建状态"));
    }
    match build["dirty"].as_bool() {
        Some(true) => Err(("dirty", "构建后工作区有改动，不能仅凭该提交复现产物")),
        None => Err(("incomplete", "提交一致，构建后工作区状态未记录")),
        Some(false) => Ok(()),
    }
}

pub(crate) fn verify_build_commit(
    repo: &str,
    ledger: &Path,
    build: &Value,
    scoped: bool,
) -> BuildCommitVerification {
    let mut result = BuildCommitVerification {
        state: "verified",
        reason: "构建记录、原始快照和本地 Git 提交一致",
        declared_commit: full_commit(&build["commit"]),
        snapshot_id: build["snapshot"]
            .as_str()
            .filter(|id| valid_linked_build_id(id))
            .map(str::to_owned),
        snapshot_commit: None,
        git_commit: None,
        observed_at: now_iso(),
    };
    let check = if scoped {
        check(repo, ledger, build, &mut result)
    } else {
        Err(("incomplete", "原关联没有指定仓库，无法确认构建来源"))
    };
    if let Err((state, reason)) = check {
        result.state = state;
        result.reason = reason;
    }
    result
}

pub(crate) fn load_build_record(repo: &str, id: &str) -> Result<(PathBuf, Value), &'static str> {
    if !valid_linked_build_id(id) || !Path::new(repo).is_absolute() {
        return Err("构建关联的仓库或构建标识已失效");
    }
    let root = Path::new(repo)
        .canonicalize()
        .map_err(|_| "关联仓库已缺失或不可访问")?;
    let ledger = ledger_for_repo(repo, None)
        .dir
        .ok_or("关联仓库没有可读构建台账")?
        .canonicalize()
        .map_err(|_| "构建台账目录不可访问")?;
    if ledger == root || !ledger.starts_with(&root) {
        return Err("构建台账超出关联仓库");
    }
    let dir = ledger.join("builds").join(id);
    let canonical = dir
        .canonicalize()
        .map_err(|_| "该构建原记录已缺失或不可访问")?;
    if canonical != dir {
        return Err("构建记录目录被重定向，已拒绝读取");
    }
    let mut budget = MAX_LEDGER_JSON_BYTES;
    let build = read_json_entry(&canonical.join("build.json"), &canonical, &mut budget)
        .map_err(|_| "构建原记录缺失、损坏、超出体积或安全边界")?;
    if build["id"].as_str() != Some(id) {
        return Err("构建原记录的 ID 与关联不一致");
    }
    Ok((ledger, build))
}
