//! Agent 历史查询单元测试

use super::*;
use crate::db::Db;

fn memdb() -> Db {
    Db::open_in_memory().expect("内存库")
}

fn insert_source(conn: &rusqlite::Connection, id: &str, hidden: bool) -> AppResult<()> {
    let now = "2026-01-01T00:00:00+00:00";
    conn.execute(
        "INSERT OR IGNORE INTO agent_sources
           (id, display_name, kind, enabled, verified, homepage, note, config,
            created_at, updated_at, hidden)
         VALUES (?1, ?2, 'manual', 1, 0, '', '', '{}', ?3, ?3, ?4)",
        rusqlite::params![id, id, now, hidden as i64],
    )?;
    Ok(())
}

/// 在调用方事务内插入一个真实来源会话。
fn insert_session(
    conn: &rusqlite::Connection,
    id: &str,
    source_id: &str,
    instance_id: Option<&str>,
    status: &str,
    last_seen_at: &str,
    title: &str,
    external_id: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO agent_sessions
           (id, source_id, external_id, title, status, first_seen_at, last_seen_at,
            last_run_id, instance_id, origin)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, NULL, ?7, 'real')",
        rusqlite::params![
            id,
            source_id,
            external_id,
            title,
            status,
            last_seen_at,
            instance_id
        ],
    )?;
    Ok(())
}

fn insert_instance(
    conn: &rusqlite::Connection,
    id: &str,
    source_id: &str,
    key: &str,
    at: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO agent_instances
           (id, source_id, instance_key, display_name, exe_path, first_seen_at, last_seen_at, origin)
         VALUES (?1, ?2, ?3, ?3, '', ?4, ?4, 'real')",
        rusqlite::params![id, source_id, key, at],
    )?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn insert_run(
    conn: &rusqlite::Connection,
    id: &str,
    session_id: &str,
    source_id: &str,
    task_title: &str,
    status: &str,
    updated_at: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO agent_runs
           (id, session_id, source_id, external_run_id, task_title, status,
            started_at, updated_at, ended_at, pending_items, instance_id, origin)
         VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6, ?6, NULL, '[]', NULL, 'real')",
        rusqlite::params![id, session_id, source_id, task_title, status, updated_at],
    )?;
    Ok(())
}

/// 插入 `count` 个会话（单事务 + 预编译语句，10k 规模也保持毫秒级）。
/// `last_seen_at` 严格递增，保证排序确定；i 越大越新。
fn seed_sessions(db: &Db, count: usize, source_id: &str) -> Vec<String> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let mut stmt = tx.prepare(
            "INSERT INTO agent_sessions
               (id, source_id, external_id, title, status, first_seen_at, last_seen_at,
                last_run_id, instance_id, origin)
             VALUES (?1, ?2, ?3, ?4, 'idle', ?5, ?5, NULL, NULL, 'real')",
        )?;
        let mut ids = Vec::with_capacity(count);
        for i in 0..count {
            let id = format!("sess-{i:06}");
            // 固定 UTC 时区 + 严格递增秒，字符串排序 = 时间排序。
            let ts = chrono::DateTime::<chrono::Utc>::from_timestamp(1_767_225_600 + i as i64, 0)
                .expect("合法时间戳")
                .to_rfc3339();
            stmt.execute(rusqlite::params![
                id,
                source_id,
                format!("ext-{i:06}"),
                format!("会话 {i}"),
                ts
            ])?;
            ids.push(id);
        }
        drop(stmt);
        tx.commit()?;
        Ok::<_, AppError>(ids)
    })
    .unwrap()
}

fn collect_all_sessions(db: &Db, source_id: &str, page: i64) -> (Vec<AgentHistorySession>, i64) {
    let mut all = Vec::new();
    let mut cursor: Option<String> = None;
    let mut pages = 0;
    loop {
        let query = AgentSessionHistoryQuery {
            source_id: Some(source_id.into()),
            cursor: cursor.clone(),
            limit: Some(page),
            ..Default::default()
        };
        let out = query_sessions(db, &query).unwrap();
        assert!(out.total >= out.items.len() as i64);
        all.extend(out.items);
        pages += 1;
        assert!(pages < 10_000, "游标分页不得无限循环");
        match out.next_cursor {
            Some(next) => cursor = Some(next),
            None => break,
        }
    }
    (all, pages)
}

mod part_01;
mod part_02;
mod part_03;
mod part_04;
