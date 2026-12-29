//! 固定 Vitest 入口。命令和参数不来自导入的报告或前端输入。
use super::*;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, io::Write, path::Path, process::Stdio, time::Instant};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

const SUITE: &str = "src/artifact.test.ts";
const CLI: &str = "node_modules/vitest/vitest.mjs";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub target: Target,
    pub operation_id: String,
    pub previous_id: Option<String>,
}

pub(super) fn latest(conn: &Connection, t: &Target) -> AppResult<Option<Run>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT result_json FROM development_lifecycle_operations
         WHERE workspace_project_id=?1 AND actor_id=?2 AND action=?3
         AND json_extract(result_json,'$.snapshot.target.devProjectId')=?4
         AND json_extract(result_json,'$.snapshot.target.buildId')=?5
         AND json_extract(result_json,'$.snapshot.target.artifactName')=?6
         AND json_extract(result_json,'$.provenance')='local_vitest'
         ORDER BY rowid DESC LIMIT 1",
            params![
                t.workspace_project_id,
                Actor::ui().id,
                ACTION,
                t.dev_project_id,
                t.build_id,
                t.artifact_name
            ],
            |r| r.get(0),
        )
        .optional()?;
    Ok(raw.map(|s| serde_json::from_str(&s)).transpose()?)
}

fn script_digest(repo: &Path) -> AppResult<String> {
    let mut files = Vec::new();
    for name in [CLI, SUITE] {
        let path = repo.join(name);
        if !path.is_file()
            || path.canonicalize()? != path
            || path.metadata()?.len() > 2 * 1024 * 1024
        {
            return Err(AppError::Validation(format!(
                "找不到安全的测试入口 {name}，请检查仓库和 Vitest 安装"
            )));
        }
        files.push(crate::collab::util::sha256_bytes(&fs::read(path)?));
    }
    request_digest(&files)
}

fn run_node(repo: &Path, file: &Path, report: &Path, current: &Current) -> AppResult<i32> {
    let node = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .filter(|p| p.is_absolute())
        .map(|p| p.join(if cfg!(windows) { "node.exe" } else { "node" }))
        .find(|p| p.is_file())
        .ok_or_else(|| AppError::Unavailable("未找到 Node.js".into()))?;
    let mut child = crate::winproc::hidden(node)
        .current_dir(repo)
        .args([
            CLI,
            "run",
            SUITE,
            "--reporter=json",
            "--maxWorkers=1",
            "--outputFile",
        ])
        // Vitest 将 Windows 扩展绝对路径中的问号视为目录。子进程固定在已核验的仓库运行。
        .arg(report.strip_prefix(repo).map_err(|_| stale())?)
        .env_remove("NODE_OPTIONS")
        .env("CI", "1")
        .env("TASKDOCK_ARTIFACT_PATH", file)
        .env("TASKDOCK_ARTIFACT_SHA256", &current.artifact.sha256)
        .env("TASKDOCK_ARTIFACT_COMMIT", &current.commit)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(status.code().unwrap_or(-1));
        }
        if start.elapsed().as_secs() >= 180 {
            let _ = child.kill();
            let _ = child.wait();
            return Err(AppError::Unavailable(
                "测试超过 180 秒，未登记测试结果".into(),
            ));
        }
        std::thread::sleep(std::time::Duration::from_millis(80));
    }
}

pub fn execute(db: &Db, input: &Request, confirm: impl FnOnce(String) -> bool) -> AppResult<Run> {
    let t = &input.target;
    let digest = request_digest(&("local_vitest", input))?;
    let replay = |conn: &Connection| -> AppResult<Option<Run>> {
        if storage::scope(conn, t)?.read_only {
            return Err(AppError::Forbidden("归档项目不能运行测试".into()));
        }
        operation_replay(
            conn,
            &Actor::ui(),
            &t.workspace_project_id,
            &input.operation_id,
            ACTION,
            &digest,
        )
    };
    if let Some(saved) = db.with_read(replay)? {
        return Ok(saved);
    }
    let initial = scope(db, t)?;
    let repo = Path::new(&initial.repo).canonicalize()?;
    let (dir, current) = inspect(&initial, t)?;
    let previous = db.with_read(|c| latest(c, t))?;
    if previous.as_ref().map(|r| &r.operation_id) != input.previous_id.as_ref() {
        return Err(stale());
    }
    let script = script_digest(&repo)?;
    let file = dir.join("artifacts").join(&t.artifact_name);
    if !confirm(format!("仅在信任此仓库时运行。将执行当前工作区的 Vitest 配置、依赖和 {SUITE}，并保存报告。\n仓库：{}\n制品：{}\n提交：{}\nSHA-256：{}\n不会自动关闭 Bug 或通过验收。",repo.display(),file.display(),current.commit,current.artifact.sha256)){
        return Err(AppError::Validation("已取消测试".into()));
    }
    if initial != scope(db, t)?
        || script_digest(&repo)? != script
        || request_digest(&inspect(&initial, t)?.1)? != request_digest(&current)?
    {
        return Err(stale());
    }
    let reports = dir.join("test-reports");
    if !reports.exists() {
        fs::create_dir(&reports)?;
    }
    if reports.canonicalize()? != reports {
        return Err(stale());
    }
    let name = format!("auto-{}", uuid::Uuid::new_v4());
    let dest = reports.join(&name);
    fs::create_dir(&dest)?;
    let exit = run_node(&repo, &file, &dest.join("vitest.json"), &current)?;
    if dest.canonicalize()? != dest || script_digest(&repo)? != script {
        return Err(stale());
    }
    let folder = safe_file::Directory::open(&dest)?;
    let (raw, hash, _handle) = folder.json::<Value>("vitest.json").map_err(|_| {
        AppError::Unavailable(format!(
            "Vitest 退出码 {exit}，未取得有效报告，请检查测试配置和依赖"
        ))
    })?;
    let mut names = Vec::new();
    for suite in raw["testResults"].as_array().ok_or_else(stale)? {
        let suite_path = Path::new(suite["name"].as_str().ok_or_else(stale)?);
        if !suite_path.is_absolute() || suite_path.canonicalize()? != repo.join(SUITE) {
            return Err(AppError::Validation(
                "报告包含指定测试文件之外的结果".into(),
            ));
        }
        for case in suite["assertionResults"].as_array().ok_or_else(stale)? {
            names.push(case["fullName"].as_str().ok_or_else(stale)?);
        }
    }
    if names.is_empty() || names.len() > 100 {
        return Err(AppError::Validation(
            "制品测试须执行 1 至 100 条具名断言，请核对测试文件".into(),
        ));
    }
    let manifest = json!({"format":"taskdock-artifact-test/v1","buildId":t.build_id,"commit":current.commit,
        "artifact":current.artifact,"command":format!("node {CLI} run {SUITE} --reporter=json --maxWorkers=1 --outputFile {}",dest.join("vitest.json").strip_prefix(&repo).map_err(|_|stale())?.display()),
        "exitCode":exit,"channel":"automated","observedAt":Utc::now().to_rfc3339(),"reportFile":"vitest.json","artifactAssertions":names});
    fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(dest.join("manifest.json"))?
        .write_all(&serde_json::to_vec(&manifest)?)?;
    let (observed, snapshot) = observe(
        db,
        &Selection {
            target: t.clone(),
            source_name: name,
        },
    )?;
    if observed != initial
        || snapshot.report.report_sha256 != hash
        || request_digest(&snapshot.current)? != request_digest(&current)?
    {
        return Err(stale());
    }
    if let Some(prior) = &previous {
        if prior
            .snapshot
            .report
            .assertions
            .iter()
            .any(|a| !names.contains(&a.name.as_str()))
        {
            return Err(AppError::Validation(
                "复测报告缺少上次执行的断言，不能替代原结果".into(),
            ));
        }
    }
    db.with_transaction(|conn| {
        if let Some(saved) = replay(conn)? {
            return Ok(saved);
        }
        if storage::scope(conn, t)? != initial
            || latest(conn, t)?.map(|r| r.operation_id) != input.previous_id
        {
            return Err(stale());
        }
        let run = Run {
            operation_id: input.operation_id.clone(),
            received_at: Utc::now().to_rfc3339(),
            snapshot,
            target_binding: "runner_argument".into(),
            provenance: "local_vitest".into(),
            retest_of: input.previous_id.clone(),
        };
        storage::record(conn, &run, &digest)?;
        Ok(run)
    })
}

#[tauri::command]
pub async fn development_artifact_test_run<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    input: Request,
) -> AppResult<Run> {
    let handle = window.clone();
    desktop(window, db, move |db| {
        execute(db, &input, |message| {
            handle
                .dialog()
                .message(message)
                .title("确认运行制品测试")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancel)
                .blocking_show()
        })
    })
    .await
}
