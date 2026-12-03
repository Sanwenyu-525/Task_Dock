//! 开发工作空间测试夹具：临时目录、Git 初始化与种子数据。

use super::*;

pub(crate) fn temp_dir(name: &str) -> std::path::PathBuf {
    let dir =
        std::env::temp_dir().join(format!("td-dws-{}-{}", name, uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).expect("创建临时目录");
    dir
}

pub(crate) fn require_git() -> bool {
    match Command::new("git").arg("--version").output() {
        Ok(out) if out.status.success() => true,
        _ => {
            println!("SKIPPED: git 不可用，跳过真实 Git 夹具测试");
            false
        }
    }
}

pub(crate) fn git_in(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_AUTHOR_NAME", "test")
        .env("GIT_AUTHOR_EMAIL", "test@example.com")
        .env("GIT_COMMITTER_NAME", "test")
        .env("GIT_COMMITTER_EMAIL", "test@example.com")
        .output()
        .expect("spawn git");
    assert!(
        out.status.success(),
        "git {:?} 失败: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
}

/// 种子：一个 active 开发项目 + 一个归档开发项目 + 一个非开发项目 + 任务 + 仓库。
pub(crate) fn seed_projects(db: &Db, now: &str) -> (String, String, String, String) {
    db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO workspace_projects (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
                 VALUES ('proj-a', '开发 A', 'development', 'active', '', NULL, '', ?1, ?1)",
                [now],
            ).map_err(AppError::from)?;
            conn.execute(
                "INSERT INTO workspace_projects (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
                 VALUES ('proj-arch', '归档开发', 'development', 'archived', '', NULL, '', ?1, ?1)",
                [now],
            ).map_err(AppError::from)?;
            conn.execute(
                "INSERT INTO workspace_projects (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
                 VALUES ('proj-game', '游戏 B', 'game', 'active', '', NULL, '', ?1, ?1)",
                [now],
            ).map_err(AppError::from)?;
            conn.execute(
                "INSERT INTO dev_projects (id, name, root_path, note, created_at, updated_at)
                 VALUES ('dev-1', '主仓库', '', '', ?1, ?1)",
                [now],
            ).map_err(AppError::from)?;
            conn.execute(
                "INSERT INTO tasks (id, title, status, priority, created_at, updated_at)
                 VALUES ('task-1', '实现接续链路', 'pending', 2, ?1, ?1)",
                [now],
            ).map_err(AppError::from)?;
            conn.execute(
                "INSERT INTO workspace_task_links (project_id, task_id, created_at)
                 VALUES ('proj-a', 'task-1', ?1)",
                [now],
            ).map_err(AppError::from)?;
            Ok::<_, AppError>(())
        }).unwrap();
    (
        "proj-a".into(),
        "proj-arch".into(),
        "proj-game".into(),
        "dev-1".into(),
    )
}

pub(crate) fn insert_project(db: &Db, id: &str, name: &str, status: &str, now: &str) {
    db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO workspace_projects (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
                 VALUES (?1, ?2, 'development', ?3, '', NULL, '', ?4, ?4)",
                rusqlite::params![id, name, status, now],
            )
            .map_err(AppError::from)?;
            Ok::<_, AppError>(())
        })
        .unwrap();
}

pub(crate) fn insert_dev_project(db: &Db, id: &str, name: &str, root: &str, now: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO dev_projects (id, name, root_path, note, created_at, updated_at)
                 VALUES (?1, ?2, ?3, '', ?4, ?4)",
            rusqlite::params![id, name, root, now],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

pub(crate) fn insert_task(db: &Db, id: &str, title: &str, now: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO tasks (id, title, status, priority, created_at, updated_at)
                 VALUES (?1, ?2, 'pending', 1, ?3, ?3)",
            rusqlite::params![id, title, now],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

pub(crate) fn link_workspace_task(db: &Db, project_id: &str, task_id: &str, now: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_task_links (project_id, task_id, created_at)
                 VALUES (?1, ?2, ?3)",
            rusqlite::params![project_id, task_id, now],
        )
        .map_err(AppError::from)?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

/// 在仓库根下写一份项目级台账：`<root>/tmp/integration/{tasks,builds}`。
pub(crate) fn write_ledger(
    root: &Path,
    task_id: &str,
    build_id: &str,
    declared: &[&str],
) -> std::path::PathBuf {
    let ledger = root.join("tmp").join("integration");
    std::fs::create_dir_all(ledger.join("tasks")).unwrap();
    std::fs::create_dir_all(ledger.join("builds").join(build_id)).unwrap();
    let task = serde_json::json!({
        "id": task_id,
        "module": "src/x",
        "owner": "agent",
        "status": "developing",
        "paths": declared,
        "updatedAt": "2026-11-16T00:00:00Z",
        "checks": []
    });
    std::fs::write(
        ledger.join("tasks").join(format!("{task_id}.json")),
        serde_json::to_vec(&task).unwrap(),
    )
    .unwrap();
    let build = serde_json::json!({
        "id": build_id,
        "status": "succeeded",
        "exitCode": 0,
        "platform": "windows",
        "config": "release",
        "startedAt": "2026-11-16T01:00:00Z"
    });
    std::fs::write(
        ledger.join("builds").join(build_id).join("build.json"),
        serde_json::to_vec(&build).unwrap(),
    )
    .unwrap();
    ledger
}
