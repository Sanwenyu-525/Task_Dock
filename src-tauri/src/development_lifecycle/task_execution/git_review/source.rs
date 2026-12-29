//! Bounded ledger and Git reads, always outside a database write transaction.
use super::types::*;
use crate::{
    commands::development_workspace::{
        ledger_for_repo, read_json_entry, MAX_LEDGER_DIR_ENTRIES, MAX_LEDGER_JSON_BYTES,
        MAX_LEDGER_TASKS, MAX_LEDGER_TOTAL_BYTES,
    },
    devwork::git,
    error::{AppError, AppResult},
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

fn valid_slug(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 48
        && id.split('-').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
        })
}

fn full_sha(value: &Value) -> AppResult<String> {
    value
        .as_str()
        .filter(|s| matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| AppError::Validation("台账必须明确记录完整 from/commit 提交 ID".into()))
}

fn repo_root(repository: &Repository) -> AppResult<PathBuf> {
    let path = Path::new(&repository.root_path);
    if !path.is_absolute() {
        return Err(AppError::Validation("登记仓库路径必须是绝对路径".into()));
    }
    let repo = path
        .canonicalize()
        .map_err(|_| AppError::Unavailable("登记仓库目录当前不可读取".into()))?;
    let top = git_read(&repo, &["rev-parse", "--show-toplevel"])?;
    let path = std::str::from_utf8(&top.stdout)
        .map_err(|_| AppError::Validation("Git 仓库路径无法读取".into()))?;
    if top.truncated
        || Path::new(path.trim_end_matches(['\r', '\n']))
            .canonicalize()
            .ok()
            .as_deref()
            != Some(repo.as_path())
    {
        return Err(AppError::Validation(
            "登记目录必须是所选 Git 仓库的根目录".into(),
        ));
    }
    Ok(repo)
}

fn task_directory(repo: &Path) -> AppResult<PathBuf> {
    let root = repo.to_string_lossy();
    let ledger = ledger_for_repo(&root, None)
        .dir
        .ok_or_else(|| AppError::Unavailable("所选仓库没有可读取的集成台账".into()))?
        .canonicalize()
        .map_err(|_| AppError::Unavailable("集成台账目录不可读取".into()))?;
    if ledger == repo || !ledger.starts_with(repo) {
        return Err(AppError::Forbidden("集成台账必须位于所选仓库内".into()));
    }
    let tasks = ledger.join("tasks");
    let canonical = tasks
        .canonicalize()
        .map_err(|_| AppError::Unavailable("集成任务台账目录不可读取".into()))?;
    if canonical != tasks || !canonical.is_dir() {
        return Err(AppError::Forbidden("集成任务台账目录不能重定向".into()));
    }
    Ok(canonical)
}

fn load(path: &Path, directory: &Path, id: &str, budget: &mut u64) -> AppResult<TaskGitCandidate> {
    if !valid_slug(id) {
        return Err(AppError::Validation(
            "集成任务标识必须为不超过 48 字符的小写 slug".into(),
        ));
    }
    let record = read_json_entry(path, directory, budget)
        .map_err(|_| AppError::Unavailable("集成任务台账缺失、损坏或超过读取预算".into()))?;
    if record["id"].as_str() != Some(id) {
        return Err(AppError::Validation(
            "台账内部身份与所选集成任务不一致".into(),
        ));
    }
    Ok(TaskGitCandidate {
        integration_task_id: id.into(),
        module: record["module"].as_str().unwrap_or("").into(),
        owner: record["owner"].as_str().unwrap_or("").into(),
        from_commit: full_sha(&record["from"])?,
        to_commit: full_sha(&record["commit"])?,
        ledger_digest: format!("{:x}", Sha256::digest(serde_json::to_vec(&record)?)),
    })
}

pub(super) fn candidates(
    repository: &Repository,
) -> AppResult<(Vec<TaskGitCandidate>, bool, usize)> {
    let repo = repo_root(repository)?;
    let directory = task_directory(&repo)?;
    let entries = std::fs::read_dir(&directory)
        .map_err(|_| AppError::Unavailable("集成任务台账目录不可枚举".into()))?;
    let mut paths = Vec::new();
    let mut truncated = false;
    let mut skipped = 0;
    // Count every directory entry, including non-JSON files and failures.
    for (index, entry) in entries.enumerate() {
        if index == MAX_LEDGER_DIR_ENTRIES {
            truncated = true;
            break;
        }
        match entry {
            Ok(entry) if entry.path().extension().is_some_and(|ext| ext == "json") => {
                paths.push(entry.path())
            }
            Err(_) => skipped += 1,
            _ => {}
        }
    }
    paths.sort();
    let mut budget = MAX_LEDGER_TOTAL_BYTES;
    let mut rows = Vec::new();
    for path in paths {
        if budget == 0 || rows.len() == MAX_LEDGER_TASKS {
            truncated = true;
            break;
        }
        let id = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        match load(&path, &directory, id, &mut budget) {
            Ok(task) => rows.push(task),
            Err(_) => skipped += 1,
        }
    }
    Ok((rows, truncated, skipped))
}

fn git_read(repo: &Path, args: &[&str]) -> AppResult<git::GitRead> {
    let read = git::read_history(&repo.to_string_lossy(), args)
        .map_err(|_| AppError::Unavailable("Git 不可用或核验超时，请检查本地 Git 环境".into()))?;
    if !read.success {
        return Err(AppError::Validation(
            match args[0] {
                "merge-base" => "起始提交必须是结束提交的祖先",
                "rev-parse" if args.len() == 2 => "登记目录不是可读取的 Git 工作区",
                "rev-parse" => "所选仓库缺少可核验的本地 Git 提交",
                _ => "无法读取所选提交范围的文件变更",
            }
            .into(),
        ));
    }
    Ok(read)
}

pub(super) fn verify(
    repository: &Repository,
    id: &str,
) -> AppResult<(TaskGitCandidate, Vec<FileChange>, bool)> {
    if !valid_slug(id) {
        return Err(AppError::Validation("集成任务标识无效".into()));
    }
    let repo = repo_root(repository)?;
    let directory = task_directory(&repo)?;
    let mut budget = MAX_LEDGER_JSON_BYTES;
    let task = load(
        &directory.join(format!("{id}.json")),
        &directory,
        id,
        &mut budget,
    )?;
    let (from, to) = (task.from_commit.as_str(), task.to_commit.as_str());
    if from == to {
        return Err(AppError::Validation("起止提交相同，不能登记空范围".into()));
    }
    for oid in [from, to] {
        // 逐字比较解析结果，拒绝标签和 SHA-256 仓库中恰好可解析的 40 位缩写。
        let result = git_read(
            &repo,
            &[
                "rev-parse",
                "--verify",
                "--end-of-options",
                &format!("{oid}^{{commit}}"),
            ],
        )?;
        if result.truncated || result.stdout.trim_ascii_end() != oid.as_bytes() {
            return Err(AppError::Validation(
                "起止提交必须是完整、真实的 commit 对象 ID".into(),
            ));
        }
    }
    git_read(&repo, &["merge-base", "--is-ancestor", from, to])?;
    let diff = git_read(
        &repo,
        &[
            "diff",
            "--name-status",
            "-z",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            "--ignore-submodules=none",
            from,
            to,
            "--",
        ],
    )?;
    let (files, truncated) = parse_changes(&diff.stdout, diff.truncated)?;
    Ok((task, files, truncated))
}

pub(super) fn patch(snapshot: &GitReviewSnapshot) -> AppResult<String> {
    let repo = repo_root(&snapshot.repository)?;
    let c = &snapshot.candidate;
    let diff = git_read(
        &repo,
        &[
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--ignore-submodules=none",
            &c.from_commit,
            &c.to_commit,
            "--",
        ],
    )?;
    if diff.truncated || snapshot.files_truncated || diff.stdout.is_empty() {
        return Err(AppError::Validation(
            "差异为空或超出完整显示范围，请拆分后重新核对".into(),
        ));
    }
    String::from_utf8(diff.stdout)
        .map_err(|_| AppError::Validation("差异不是有效的 UTF-8 文本，请拆分核对".into()))
}

fn parse_changes(bytes: &[u8], truncated: bool) -> AppResult<(Vec<FileChange>, bool)> {
    let invalid = || AppError::Validation("Git 文件变更输出不完整或路径无法识别".into());
    let mut files = Vec::new();
    let mut fields = bytes.split_inclusive(|b| *b == 0);
    while let Some(status) = fields.next() {
        if files.len() == 60 {
            return Ok((files, true));
        }
        let Some(path) = fields.next().and_then(|v| v.strip_suffix(&[0])) else {
            if truncated && !files.is_empty() {
                return Ok((files, true));
            }
            return Err(invalid());
        };
        if !matches!(status, b"A\0" | b"M\0" | b"D\0" | b"T\0") || path.is_empty() {
            return Err(invalid());
        }
        files.push(FileChange {
            status: char::from(status[0]).to_string(),
            path: std::str::from_utf8(path).map_err(|_| invalid())?.into(),
        });
    }
    if truncated && files.is_empty() {
        return Err(invalid());
    }
    Ok((files, truncated))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_real_names_and_reports_incomplete_output() {
        let (files, cut) =
            parse_changes("A\0 中文 目录/文件\0M\0x\0D\0y\0T\0z\0".as_bytes(), false).unwrap();
        assert!(!cut);
        assert_eq!(files[0].path, " 中文 目录/文件");
        assert_eq!(files[3].status, "T");
        let (files, cut) = parse_changes(b"D\0gone\0M\0half", true).unwrap();
        assert!(cut);
        assert_eq!(files.len(), 1);
        assert!(parse_changes(b"M\0half", true).is_err());
        assert!(parse_changes(b"", true).is_err());
        assert!(parse_changes(b"R100\0old\0new\0", false).is_err());
        assert!(parse_changes(b"", false).unwrap().0.is_empty());
    }

    #[test]
    fn change_limit_only_marks_actual_overflow() {
        for n in [60, 61] {
            let (files, cut) = parse_changes(&b"M\0x\0".repeat(n), false).unwrap();
            assert_eq!(files.len(), 60);
            assert_eq!(cut, n > 60);
        }
    }
}
