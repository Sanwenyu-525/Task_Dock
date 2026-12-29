//! 本机交付区。每次发布写入全新目录，只有事务提交的发布记录才能成为当前版本。
//! 回滚只切换当前版本，已交付的文件和审计记录均保留。
use super::*;
pub mod remote;
use crate::development_lifecycle::artifact_tests::review;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::Manager;

const PUBLISH: &str = "local_publish";
const ROLLBACK: &str = "local_rollback";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub operation_id: String,
    pub release_id: String,
    pub expected_revision: i64,
    pub expected_sequence: i64,
    pub rollback: bool,
    pub confirmed: bool,
    pub approval: Option<artifacts::Approval>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub release_id: String,
    pub version: String,
    pub sequence: i64,
    pub slot: String,
    pub files: Vec<artifacts::File>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    pub sequence: i64,
    pub active: Option<Receipt>,
    pub previous: Option<Receipt>,
    pub directory: Option<String>,
    pub unavailable_reason: Option<String>,
}

fn stale() -> AppError {
    AppError::Conflict("本机交付记录已变化，请刷新后重新核对".into())
}

pub(super) fn managed(conn: &Connection, root: &str, id: &str) -> AppResult<bool> {
    Ok(conn.query_row("SELECT EXISTS(SELECT 1 FROM development_lifecycle_operations
        WHERE workspace_project_id=?1 AND action=?2 AND json_extract(result_json,'$.releaseId')=?3)",
        params![root,PUBLISH,id],|r|r.get(0))?)
}

fn sequence(conn: &Connection, root: &str) -> AppResult<i64> {
    Ok(conn.query_row(
        "SELECT COALESCE(MAX(json_extract(result_json,'$.sequence')),0)
        FROM development_lifecycle_operations WHERE workspace_project_id=?1 AND action IN (?2,?3)",
        params![root, PUBLISH, ROLLBACK],
        |r| r.get(0),
    )?)
}

fn folder(base: &Path, root: &str, slot: &str) -> AppResult<PathBuf> {
    if !base.is_absolute() || uuid::Uuid::parse_str(slot).is_err() || slot.len() != 36 {
        return Err(stale());
    }
    Ok(base
        .join("development-deliveries")
        .join(links::request_digest(&root)?)
        .join(slot))
}

fn state(conn: &Connection, root: &str, base: &Path) -> AppResult<Channel> {
    ensure_development_project(conn, root, false)?;
    let mut stmt = conn.prepare(
        "SELECT o.result_json FROM development_lifecycle_operations o
        JOIN development_releases r ON r.workspace_project_id=o.workspace_project_id
         AND r.id=json_extract(o.result_json,'$.releaseId') AND r.status='published'
        WHERE o.workspace_project_id=?1 AND o.action=?2
        ORDER BY json_extract(o.result_json,'$.sequence') DESC LIMIT 2",
    )?;
    let mut rows = stmt.query(params![root, PUBLISH])?;
    let mut next = || -> AppResult<Option<Receipt>> {
        Ok(match rows.next()? {
            Some(r) => Some(serde_json::from_str(&r.get::<_, String>(0)?)?),
            None => None,
        })
    };
    let active = next()?;
    let previous = next()?;
    let directory = active
        .as_ref()
        .map(|p| folder(base, root, &p.slot).map(|path| path.to_string_lossy().into_owned()))
        .transpose()?;
    Ok(Channel {
        sequence: sequence(conn, root)?,
        active,
        previous,
        directory,
        unavailable_reason: None,
    })
}

pub fn channel(db: &Db, root: &str, base: &Path) -> AppResult<Channel> {
    let mut channel = db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let current = state(&tx, root, base)?;
        tx.commit()?;
        Ok(current)
    })?;
    // 数据库备份保留回执，交付文件仅在发布设备上。不能把历史路径当作可用文件。
    if let Some(active) = &channel.active {
        if let Err(err) = verify(base, root, active) {
            channel.directory = None;
            channel.unavailable_reason =
                Some(format!("当前交付副本不可用，请核对原设备的文件。{err}"));
        }
    }
    Ok(channel)
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !name.ends_with(['.', ' '])
        && !name.chars().any(|c| {
            c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
}

fn verify(base: &Path, root: &str, receipt: &Receipt) -> AppResult<()> {
    let path = folder(base, root, &receipt.slot)?;
    if path.canonicalize()? != folder(&base.canonicalize()?, root, &receipt.slot)? {
        return Err(AppError::Conflict("本机交付目录已重定向".into()));
    }
    if receipt.files.is_empty()
        || fs::symlink_metadata(&path)?.file_type().is_symlink()
        || fs::read_dir(&path)?.count() != receipt.files.len()
    {
        return Err(AppError::Conflict(
            "交付目录缺失、被替换或包含额外文件".into(),
        ));
    }
    for file in &receipt.files {
        if !valid_name(&file.name) {
            return Err(stale());
        }
        let item = path.join(&file.name);
        let meta = fs::symlink_metadata(&item)?;
        if !meta.is_file() || meta.len() != file.bytes {
            return Err(stale());
        }
        let mut hasher = Sha256::new();
        let bytes = std::io::copy(
            &mut fs::File::open(&item)?.take(file.bytes.saturating_add(1)),
            &mut hasher,
        )?;
        if bytes != file.bytes || format!("{:x}", hasher.finalize()) != file.sha256 {
            return Err(AppError::Conflict(format!(
                "交付副本校验失败：{}",
                file.name
            )));
        }
    }
    Ok(())
}

// 只清理本次创建、尚未提交的目录；历史目录从不覆盖或删除。
struct Staging {
    path: PathBuf,
    created: Vec<PathBuf>,
    committed: bool,
}
impl Drop for Staging {
    fn drop(&mut self) {
        if !self.committed {
            for file in &self.created {
                let _ = fs::remove_file(file);
            }
            let _ = fs::remove_dir(&self.path);
        }
    }
}

fn stage(
    db: &Db,
    base: &Path,
    root: &str,
    items: &[ManifestItem],
    receipt: &Receipt,
) -> AppResult<Staging> {
    let path = folder(base, root, &receipt.slot)?;
    fs::create_dir_all(path.parent().ok_or_else(stale)?)?;
    if path.parent().ok_or_else(stale)?.canonicalize()?
        != folder(&base.canonicalize()?, root, &receipt.slot)?
            .parent()
            .ok_or_else(stale)?
    {
        return Err(AppError::Conflict("本机交付目录已重定向".into()));
    }
    fs::create_dir(&path)?;
    let mut staged = Staging {
        path,
        created: vec![],
        committed: false,
    };
    for file in &receipt.files {
        if !valid_name(&file.name) {
            return Err(stale());
        }
        let (feature, a) = items
            .iter()
            .find_map(|item| {
                let a = &item.review.as_ref()?.artifact;
                (a.artifact_name == file.name
                    && a.bytes == file.bytes
                    && a.artifact_sha256 == file.sha256)
                    .then_some((&item.id, a))
            })
            .ok_or_else(stale)?;
        let run = db.with_read(|conn| review::selected(conn, root, feature, &a.choice))?;
        let mut input = run.delivery_file(db)?.take(file.bytes.saturating_add(1));
        let dest = staged.path.join(&file.name);
        let mut output = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&dest)?;
        staged.created.push(dest);
        if std::io::copy(&mut input, &mut output)? != file.bytes {
            return Err(stale());
        }
        output.flush()?;
        output.sync_all()?;
    }
    verify(base, root, receipt)?;
    Ok(staged)
}

pub fn execute(db: &Db, root: &str, base: &Path, request: Request) -> AppResult<Receipt> {
    if !request.confirmed {
        return Err(AppError::Validation("请明确确认本机交付操作".into()));
    }
    let actor = Actor::ui();
    let digest = links::request_digest(&request)?;
    let kind = if request.rollback { ROLLBACK } else { PUBLISH };
    let op = validate_text(&request.operation_id, "操作标识", 128, true)?;
    let replay = |conn: &Connection| -> AppResult<Option<Receipt>> {
        ensure_development_project(conn, root, true)?;
        links::operation_replay(conn, &actor, root, &op, kind, &digest)
    };
    if let Some(saved) = db.with_read(replay)? {
        return Ok(saved);
    }
    let current = channel(db, root, base)?;
    if request.expected_sequence != current.sequence {
        return Err(stale());
    }
    let page = read_page(db, root, Some(&request.release_id), None)?;
    let release = page.releases.into_iter().next().ok_or_else(stale)?;
    if release.revision != request.expected_revision {
        return Err(stale());
    }
    let rollback = request.rollback;
    if !rollback && current.unavailable_reason.is_some() {
        return Err(AppError::Conflict(
            "当前交付副本不可用，无法保留可回滚版本，请先恢复或撤下".into(),
        ));
    }
    let mut receipt = Receipt {
        release_id: release.id.clone(),
        version: release.version.clone(),
        sequence: current.sequence.checked_add(1).ok_or_else(stale)?,
        slot: uuid::Uuid::new_v4().to_string(),
        files: vec![],
    };
    let evidence = if rollback {
        if release.status != "published"
            || current.active.as_ref().map(|r| &r.release_id) != Some(&release.id)
            || request.approval.is_some()
        {
            return Err(stale());
        }
        if let Some(previous) = &current.previous {
            verify(base, root, previous)?;
            receipt.slot = previous.slot.clone();
            format!(
                "已复核历史交付文件，恢复版本 {} · {}",
                previous.version, previous.slot
            )
        } else {
            "撤下首个本机版本，交付区恢复为空".into()
        }
    } else {
        let approval = request
            .approval
            .as_ref()
            .filter(|a| a.confirmed && !a.files.is_empty())
            .ok_or_else(|| AppError::Validation("本机发布必须明确确认已验收的制品文件".into()))?;
        if release.status != "draft" {
            return Err(stale());
        }
        receipt.files = approval.files.clone();
        format!(
            "已按验收摘要逐文件复核，交付目录 {}，共 {} 个文件",
            receipt.slot,
            receipt.files.len()
        )
    };
    let event = Transition {
        release_id: release.id,
        expected_revision: request.expected_revision,
        target: "本机交付区".into(),
        method: if rollback {
            "本机版本回滚"
        } else {
            "本机制品发布"
        }
        .into(),
        evidence,
        approval: request.approval,
    };
    let event_op = new_id("local_event");
    let action = if rollback {
        ReleaseAction::Withdraw {
            operation_id: event_op.clone(),
            event,
        }
    } else {
        ReleaseAction::Publish {
            operation_id: event_op.clone(),
            event,
        }
    };
    let event_digest = links::request_digest(&action)?;
    let prepared = artifacts::preflight(db, root, &action, &event_op, &event_digest)?;
    let mut staged = if rollback {
        None
    } else {
        Some(stage(db, base, root, &release.items, &receipt)?)
    };
    let duplicate = db.with_transaction(|conn| {
        if let Some(old) = replay(conn)? {
            return Ok(Some(old));
        }
        if sequence(conn, root)? != current.sequence {
            return Err(stale());
        }
        if !rollback {
            for item in release.items.iter().filter(|r| r.kind == "feature") {
                let completed: bool = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM planning_features f JOIN planning_projects p ON p.id=f.project_id
                    WHERE f.id=?1 AND p.workspace_project_id=?2 AND f.status='completed')",
                    params![item.id, root],
                    |r| r.get(0),
                )?;
                if !completed {
                    return Err(AppError::Validation(format!("请先完成功能「{}」再发布", item.title)));
                }
            }
        }
        write_transaction(conn, root, &action, &actor, &event_op, &event_digest, &prepared, true)?;
        links::record_operation(conn, &actor, root, &op, kind, &digest, &receipt)?;
        Ok(None)
    })?;
    if let Some(old) = duplicate {
        return Ok(old);
    }
    if let Some(stage) = staged.as_mut() {
        stage.committed = true;
    }
    Ok(receipt)
}

#[tauri::command]
pub async fn development_local_channel<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
) -> AppResult<Channel> {
    let base = window
        .path()
        .app_local_data_dir()
        .map_err(|_| AppError::Unavailable("本机交付目录不可用".into()))?;
    crate::development_lifecycle::artifact_tests::desktop(window, db, move |db| {
        channel(db, &workspace_project_id, &base)
    })
    .await
}
#[tauri::command]
pub async fn development_local_delivery<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    request: Request,
) -> AppResult<Receipt> {
    let base = window
        .path()
        .app_local_data_dir()
        .map_err(|_| AppError::Unavailable("本机交付目录不可用".into()))?;
    crate::development_lifecycle::artifact_tests::desktop(window, db, move |db| {
        execute(db, &workspace_project_id, &base, request)
    })
    .await
}
