//! SMB 文件发布。IPC 不接受路径。远端原子替换 current.json，SQLite 保存准备和确认回执。
use super::*;
use std::fs::OpenOptions;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Deployment {
    pub operation_id: String,
    pub expected_token: String,
    pub release_id: String,
    pub rollback: bool,
    pub confirmed: bool,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    pub sequence: i64,
    pub active: Option<Receipt>,
    pub previous: Option<Receipt>,
    pub switched_at: String,
    pub rollback: bool,
    pub operation_id: String,
    pub digest: String,
    pub target_id: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub directory: PathBuf,
    pub token: String,
    pub current: Option<Manifest>,
    pub candidate: Option<Receipt>,
    pub warning: Option<String>,
}

fn conflict() -> AppError {
    AppError::Conflict("远端记录与本机不一致，请刷新并核对共享目录和发布回执".into())
}

fn configured(base: &Path, root: &str) -> AppResult<PathBuf> {
    let file = base.join("development-remote.json");
    let hint = || {
        AppError::Validation(format!(
            "请在 {} 为项目 {} 配置 Windows 共享目录",
            file.display(),
            root
        ))
    };
    let map: std::collections::HashMap<String, PathBuf> =
        serde_json::from_slice(&fs::read(&file).map_err(|_| hint())?).map_err(|_| hint())?;
    let path = map.get(root).ok_or_else(hint)?;
    if !matches!(path.components().next(),Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::UNC(..)))
        || path
            .components()
            .any(|p| matches!(p, std::path::Component::ParentDir))
    {
        return Err(hint());
    }
    Ok(path.clone())
}

fn directory(target: &Path, root: &str) -> AppResult<PathBuf> {
    let path = target
        .join("development-deliveries")
        .join(links::request_digest(&root)?);
    let canonical = target.canonicalize()?;
    if !canonical.is_dir() {
        return Err(conflict());
    }
    for dir in [path.parent().unwrap(), path.as_path()] {
        if dir.try_exists()?
            && dir.canonicalize()?
                != canonical.join(dir.strip_prefix(target).map_err(|_| conflict())?)
        {
            return Err(conflict());
        }
    }
    Ok(path)
}

fn read_pointer(db: &Db, root: &str, dir: &Path) -> AppResult<Option<Manifest>> {
    let target = links::request_digest(&dir)?;
    let current = match fs::File::open(dir.join("current.json")) {
        Ok(file) => {
            let mut buf = Vec::new();
            file.take(4 * 1024 * 1024 + 1).read_to_end(&mut buf)?;
            if buf.len() > 4 * 1024 * 1024 {
                return Err(conflict());
            }
            Some(serde_json::from_slice::<Manifest>(&buf).map_err(|_| conflict())?)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    db.with_read(|c| {
        let last: Option<String> = c
            .query_row(
                "SELECT result_json FROM development_lifecycle_operations
             WHERE workspace_project_id=?1 AND action='remote_switched'
             AND json_extract(result_json,'$.targetId')=?2
             ORDER BY json_extract(result_json,'$.sequence') DESC LIMIT 1",
                params![root, target],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(json) = last {
            let saved: Manifest = serde_json::from_str(&json)?;
            let m = current.as_ref().ok_or_else(conflict)?;
            if m.sequence < saved.sequence
                || (m.sequence == saved.sequence && m.digest != saved.digest)
            {
                return Err(conflict());
            }
        }
        if let Some(m) = &current {
            let saved = links::operation_replay::<Manifest>(
                c,
                &Actor::ui(),
                root,
                &m.operation_id,
                "remote_prepared",
                &m.digest,
            )?
            .ok_or_else(conflict)?;
            if m.target_id != target || links::request_digest(m)? != links::request_digest(&saved)?
            {
                return Err(conflict());
            }
        }
        Ok(())
    })?;
    Ok(current)
}

fn acknowledge(db: &Db, root: &str, m: &Manifest) -> AppResult<()> {
    let key = format!("remote-{}", links::request_digest(m)?);
    db.with_transaction(|c| {
        let actor = Actor::ui();
        if links::operation_replay::<Manifest>(c, &actor, root, &key, "remote_switched", &m.digest)?
            .is_none()
        {
            links::record_operation(c, &actor, root, &key, "remote_switched", &m.digest, m)?;
        }
        Ok(())
    })
}

pub fn snapshot(db: &Db, root: &str, base: &Path, target: &Path) -> AppResult<Snapshot> {
    let local = channel(db, root, base)?;
    let dir = directory(target, root)?;
    let current = read_pointer(db, root, &dir)?;
    let token = links::request_digest(&(&dir, &current, local.sequence))?;
    let mut warning = local.unavailable_reason;
    let candidate = if warning.is_none() {
        local.active
    } else {
        None
    };
    if let Some(m) = &current {
        // 远端切换后进程退出时，下一次核对补记回执。归档项目保持只读。
        if db.with_read(|c| Ok(ensure_development_project(c, root, false)?.1 == "active"))? {
            acknowledge(db, root, m)?;
        }
        if let Some(active) = &m.active {
            if let Err(e) = verify(target, root, active) {
                warning = Some(format!("远端当前文件校验失败，可回滚或撤下。{e}"));
            }
        }
    }
    Ok(Snapshot {
        directory: dir,
        token,
        current,
        candidate,
        warning,
    })
}

fn transfer(base: &Path, target: &Path, root: &str, source: &Receipt) -> AppResult<Staging> {
    let src = folder(base, root, &source.slot)?;
    let path = folder(target, root, &source.slot)?;
    fs::create_dir(&path)?;
    let mut stage = Staging {
        path,
        created: vec![],
        committed: false,
    };
    for item in &source.files {
        let dest = stage.path.join(&item.name);
        let mut input = fs::File::open(src.join(&item.name))?.take(item.bytes.saturating_add(1));
        let mut output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&dest)?;
        stage.created.push(dest);
        if std::io::copy(&mut input, &mut output)? != item.bytes {
            return Err(conflict());
        }
        output.sync_all()?;
    }
    verify(target, root, source)?;
    Ok(stage)
}

pub fn deploy(
    db: &Db,
    root: &str,
    base: &Path,
    target: &Path,
    req: Deployment,
) -> AppResult<Manifest> {
    if !req.confirmed {
        return Err(AppError::Validation("请确认远端操作".into()));
    }
    let actor = Actor::ui();
    let digest = links::request_digest(&req)?;
    let replay = |c: &Connection| {
        ensure_development_project(c, root, true)?;
        links::operation_replay::<Manifest>(
            c,
            &actor,
            root,
            &req.operation_id,
            "remote_prepared",
            &digest,
        )
    };
    db.with_read(replay)?;
    let dir = directory(target, root)?;
    fs::create_dir_all(&dir)?;
    directory(target, root)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("deployment.lock"))?;
    lock.try_lock()
        .map_err(|_| AppError::Conflict("共享目录正忙或不支持独占锁，请核对后重试".into()))?;
    let state = snapshot(db, root, base, target)?;
    let old = state.current.as_ref();
    if let Some(m) = old {
        acknowledge(db, root, m)?;
        if m.operation_id == req.operation_id && m.digest == digest {
            return Ok(m.clone());
        }
    }
    if req.expected_token != state.token {
        return Err(conflict());
    }
    let active = old.and_then(|m| m.active.clone());
    let mut stage = None;
    let (next, previous) = if req.rollback {
        if active.as_ref().map(|a| &a.release_id) != Some(&req.release_id) {
            return Err(conflict());
        }
        let prev = old.and_then(|m| m.previous.clone());
        if let Some(p) = &prev {
            verify(target, root, p)?
        }
        (prev, None)
    } else {
        let candidate = state.candidate.ok_or_else(conflict)?;
        if candidate.release_id != req.release_id
            || state.warning.is_some()
            || active.as_ref().is_some_and(|a| a.slot == candidate.slot)
        {
            return Err(conflict());
        }
        if folder(target, root, &candidate.slot)?.try_exists()? {
            verify(target, root, &candidate)?
        } else {
            stage = Some(transfer(base, target, root, &candidate)?)
        }
        (Some(candidate), active)
    };
    let mut m = Manifest {
        sequence: old
            .map_or(0, |m| m.sequence)
            .checked_add(1)
            .ok_or_else(conflict)?,
        active: next,
        previous,
        switched_at: now_iso(),
        rollback: req.rollback,
        operation_id: req.operation_id.clone(),
        digest: digest.clone(),
        target_id: links::request_digest(&dir)?,
    };
    db.with_transaction(|c| {
        let local_sequence = sequence(c, root)?;
        if links::request_digest(&(&dir, &state.current, local_sequence))? != req.expected_token {
            return Err(conflict());
        }
        if let Some(saved) = replay(c)? {
            m = saved
        } else {
            links::record_operation(
                c,
                &actor,
                root,
                &req.operation_id,
                "remote_prepared",
                &digest,
                &m,
            )?
        }
        Ok(())
    })?;
    let bytes = serde_json::to_vec(&m)?;
    if bytes.len() > 4 * 1024 * 1024 {
        return Err(conflict());
    }
    let tmp = dir.join(format!("{}.tmp", uuid::Uuid::new_v4()));
    let mut out = OpenOptions::new().create_new(true).write(true).open(&tmp)?;
    let switch = || -> AppResult<()> {
        out.write_all(&bytes)?;
        out.sync_all()?;
        drop(out);
        // SMB 断连时重命名的结果可能未知，保留已校验文件供重新读取。
        if let Some(s) = stage.as_mut() {
            s.committed = true
        }
        fs::rename(&tmp, dir.join("current.json"))?;
        Ok(())
    };
    if let Err(e) = switch() {
        let _ = fs::remove_file(tmp);
        return Err(AppError::Unavailable(format!(
            "切换未确认，请刷新远端状态。{e}"
        )));
    }
    let found = read_pointer(db, root, &dir)?.ok_or_else(conflict)?;
    if found.digest != digest {
        return Err(conflict());
    }
    acknowledge(db, root, &found)
        .map_err(|_| AppError::Unavailable("远端已切换，本机回执未写入，请重试核对".into()))?;
    Ok(found)
}

#[tauri::command]
pub async fn development_remote_channel<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
) -> AppResult<Snapshot> {
    let base = window.path().app_local_data_dir().map_err(|_| conflict())?;
    crate::development_lifecycle::artifact_tests::desktop(window, db, move |db| {
        let target = configured(&base, &workspace_project_id)?;
        snapshot(db, &workspace_project_id, &base, &target)
    })
    .await
}
#[tauri::command]
pub async fn development_remote_delivery<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    workspace_project_id: String,
    request: Deployment,
) -> AppResult<Manifest> {
    let base = window.path().app_local_data_dir().map_err(|_| conflict())?;
    crate::development_lifecycle::artifact_tests::desktop(window, db, move |db| {
        let target = configured(&base, &workspace_project_id)?;
        deploy(db, &workspace_project_id, &base, &target, request)
    })
    .await
}
