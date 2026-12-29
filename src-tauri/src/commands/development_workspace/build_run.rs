//! 本机确认后调用仓库的固定集成命令。调度、互斥、缓存及构建台账仍归集成 CLI。
use super::*;
use crate::collab::{
    actor::{assert_workspace_scope, Actor},
    util::sha256_bytes,
};
use serde::Deserialize;
use std::{fs, process::Stdio};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BuildRequest {
    pub project_id: String,
    pub dev_project_id: String,
    pub snapshot: String,
    pub commit: String,
    pub platform: String,
}

#[derive(PartialEq)]
struct Plan {
    repo: PathBuf,
    script: PathBuf,
    digest: String,
    node: PathBuf,
}

fn plan(db: &Db, input: &BuildRequest) -> AppResult<Plan> {
    if !matches!(input.platform.as_str(), "desktop" | "web" | "android")
        || !input.snapshot.strip_prefix("snap-").is_some_and(|s| {
            !s.is_empty() && s.len() <= 20 && s.bytes().all(|b| b.is_ascii_digit())
        })
        || !matches!(input.commit.len(), 40 | 64)
        || !input.commit.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(AppError::Validation(
            "请选择有效的平台、集成快照和完整提交".into(),
        ));
    }
    let repo = db
        .with_read(|conn| {
            assert_workspace_scope(conn, &Actor::ui(), &input.project_id)?;
            ensure_development_project(conn, &input.project_id, true)?;
            dev_project_bases(conn, &input.project_id)?
                .into_iter()
                .find(|d| {
                    d.dev_project_id == input.dev_project_id
                        && Path::new(&d.root_path).is_absolute()
                })
                .map(|d| PathBuf::from(d.root_path))
                .ok_or_else(|| AppError::Forbidden("仓库已离开当前项目".into()))
        })?
        .canonicalize()?;
    let ledger = repo.join("tmp/integration");
    if !repo.join(".git").is_dir()
        || ledger.canonicalize()? != ledger
        || ledger_for_repo(&repo.to_string_lossy(), None).dir.as_ref() != Some(&ledger)
    {
        return Err(AppError::Validation(
            "请使用主仓库内的 tmp/integration 台账构建".into(),
        ));
    }
    let mut budget = MAX_LEDGER_JSON_BYTES;
    let snapshot = read_json_entry(
        &ledger
            .join("snapshots")
            .join(format!("{}.json", input.snapshot)),
        &ledger,
        &mut budget,
    )
    .map_err(|_| AppError::Conflict("无法读取原始快照，请刷新台账".into()))?;
    if snapshot["id"] != input.snapshot || snapshot["commit"] != input.commit {
        return Err(AppError::Conflict("快照或提交已变化，请刷新台账".into()));
    }
    let script = repo.join("scripts/taskdock-integration.mjs");
    if !script.is_file()
        || script.canonicalize()? != script
        || script.metadata()?.len() > 2 * 1024 * 1024
    {
        return Err(AppError::Unavailable(
            "仓库缺少可用的 scripts/taskdock-integration.mjs".into(),
        ));
    }
    let source = fs::read_to_string(&script)?;
    if !source.contains("TASKDOCK_BUILD_ID=") || !source.contains("expectedCommit") {
        return Err(AppError::Unavailable(
            "集成脚本不支持快照锁定和桌面构建回执，请更新仓库脚本".into(),
        ));
    }
    let node = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .filter(|p| p.is_absolute())
        .map(|p| p.join(if cfg!(windows) { "node.exe" } else { "node" }))
        .find(|p| p.is_file())
        .ok_or_else(|| AppError::Unavailable("找不到 Node.js，请检查系统 PATH".into()))?
        .canonicalize()?;
    Ok(Plan {
        repo,
        script,
        digest: sha256_bytes(source.as_bytes()),
        node,
    })
}

fn tail(mut stream: impl Read) -> std::io::Result<String> {
    let mut bytes = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        let n = stream.read(&mut buf)?;
        if n == 0 {
            break;
        }
        bytes.extend_from_slice(&buf[..n]);
        if bytes.len() > 32768 {
            bytes.drain(..bytes.len() - 16384);
        }
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

pub fn run(
    db: &Db,
    input: &BuildRequest,
    confirm: impl FnOnce(String) -> bool,
) -> AppResult<String> {
    let p = plan(db, input)?;
    if !confirm(format!("将在以下仓库运行集成脚本及项目构建代码。仅在信任该仓库时继续。\n\n仓库：{}\n快照：{}\n提交：{}\n平台：{}\n脚本：{}\nNode：{}\n\n可能创建构建工作树、写入台账并复用已有制品。不会发布。",p.repo.display(),input.snapshot,input.commit,input.platform,p.script.display(),p.node.display())){
        return Err(AppError::Validation("已取消，未启动构建".into()));
    }
    if plan(db, input)? != p {
        return Err(AppError::Conflict("仓库或脚本已变化，请重新确认".into()));
    }
    let mut child = crate::winproc::hidden(&p.node)
        .current_dir(&p.repo)
        .args([
            "scripts/taskdock-integration.mjs",
            "build",
            "--snapshot",
            &input.snapshot,
            "--platform",
            &input.platform,
            "--expected-commit",
            &input.commit,
            "--desktop-receipt",
        ])
        .env_remove("NODE_OPTIONS")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let err = child.stderr.take().expect("piped stderr");
    let stderr = std::thread::spawn(move || tail(err));
    let stdout = tail(child.stdout.take().expect("piped stdout"));
    let status = child.wait()?;
    let errors = stderr.join().unwrap_or_else(|_| Ok(String::new()))?;
    let output = stdout?;
    if !status.success() {
        let detail = errors
            .lines()
            .rev()
            .find(|s| !s.trim().is_empty())
            .unwrap_or("请核对构建日志");
        return Err(AppError::Unavailable(format!(
            "构建失败（{status}）：{}",
            detail.chars().take(400).collect::<String>()
        )));
    }
    let id = output
        .lines()
        .rev()
        .find_map(|s| s.strip_prefix("TASKDOCK_BUILD_ID="))
        .filter(|s| valid_linked_build_id(s))
        .ok_or_else(|| AppError::Conflict("未取得构建回执，请先核对台账".into()))?;
    let repo = p.repo.to_string_lossy();
    let (ledger, build) = load_build_record(&repo, id).map_err(|e| AppError::Conflict(e.into()))?;
    if build["snapshot"] != input.snapshot
        || build["commit"] != input.commit
        || build["platform"] != input.platform
        || build["status"] != "succeeded"
        || build["exitCode"].as_i64() != Some(0)
        || build["experimental"] == true
        || !build["artifacts"].as_array().is_some_and(|a| !a.is_empty())
        || verify_build_commit(&repo, &ledger, &build, true).state != "verified"
    {
        return Err(AppError::Conflict(
            "构建回执与台账、快照或提交不一致，请核对构建详情".into(),
        ));
    }
    Ok(id.into())
}

#[tauri::command]
pub async fn dws_build_run<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    input: BuildRequest,
) -> AppResult<String> {
    let handle = window.clone();
    crate::development_lifecycle::artifact_tests::desktop(window, db, move |db| {
        run(db, &input, |message| {
            handle
                .dialog()
                .message(message)
                .title("确认执行仓库构建")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancel)
                .blocking_show()
        })
    })
    .await
}
