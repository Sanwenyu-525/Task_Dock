//! 项目创建单元测试

use super::*;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

fn temp_dir(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!(
        "taskdock-creation-{tag}-{}-{nanos}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).expect("创建临时目录失败");
    dir
}

fn request(name: &str, client_request_id: &str) -> CreateProjectRequest {
    CreateProjectRequest {
        client_request_id: client_request_id.into(),
        name: name.into(),
        kind: "general".into(),
        description: "描述".into(),
        goal: String::new(),
        target_date: None,
        template_id: None,
        root_path: None,
        directory_mode: DirectoryMode::MetadataOnly,
        dev_project_id: None,
        note: None,
        plan_name: None,
        plan_description: None,
        plan_status: None,
        draft: InitialPlanDraft::default(),
        agent_access_policy: AgentAccessPolicy::None,
        principal: RequestPrincipal::local_human(),
    }
}

/// 构造一条「本进程已放弃」的恢复日志（pid = 本进程、不在 ACTIVE_OPS、无租约）。
fn test_entry(path: &str, state: &str) -> JournalEntry {
    JournalEntry {
        op_id: uuid::Uuid::new_v4().to_string(),
        path: path.to_string(),
        state: state.to_string(),
        pid: std::process::id(),
        lease_until_ms: 0,
        client_request_id: String::new(),
        created_at: now_iso(),
    }
}

fn journal(db: &Db) -> Vec<JournalEntry> {
    db.with_read(journal_read).unwrap()
}

mod feature_phase;
mod part_01;
mod part_02;
