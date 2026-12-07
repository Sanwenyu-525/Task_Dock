//! 扫描任务持久生命周期，供桌面后台线程与独立 CLI 共用。

use std::sync::atomic::AtomicBool;

use rusqlite::{params, Connection, OptionalExtension};

use crate::agents::now_iso;
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::types::{NovelSourceScanList, NovelSourceScanRun};
use super::{gate, read, scan, SCAN_SELECT};

pub(crate) fn queue_scan_in_conn(
    conn: &Connection,
    project_id: &str,
    root_id: &str,
    mode: Option<&str>,
    scan_id: &str,
) -> AppResult<NovelSourceScanRun> {
    let mode = mode.unwrap_or("incremental");
    if !matches!(mode, "full" | "incremental" | "verify") {
        return Err(AppError::Validation("扫描模式取值非法".into()));
    }
    gate::ensure_project_writable(conn, project_id)?;
    gate::ensure_root_exists(conn, project_id, root_id)?;
    let enabled: bool = conn.query_row(
        "SELECT enabled FROM novel_source_root_settings WHERE id = ?1 AND project_id = ?2",
        params![root_id, project_id],
        |row| row.get(0),
    )?;
    if !enabled {
        return Err(AppError::Validation(
            "source_root_disabled: 来源目录已停用".into(),
        ));
    }
    let now = now_iso();
    let cutoff = (chrono::Local::now() - chrono::Duration::minutes(10)).to_rfc3339();
    conn.execute(
        "UPDATE novel_source_scan_runs
         SET status = 'failed', finished_at = ?3, error_code = 'scan_abandoned',
             error_message = '扫描进程中断，已按超时收敛'
         WHERE project_id = ?1 AND root_id = ?2 AND status IN ('queued','running')
           AND julianday(started_at) < julianday(?4)",
        params![project_id, root_id, now, cutoff],
    )?;
    let running: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_source_scan_runs
         WHERE project_id = ?1 AND root_id = ?2 AND status IN ('queued','running'))",
        params![project_id, root_id],
        |row| row.get(0),
    )?;
    if running {
        return Err(AppError::Conflict(
            "scan_running: 该来源目录已有扫描正在进行".into(),
        ));
    }
    conn.execute(
        "INSERT INTO novel_source_scan_runs
         (id,project_id,root_id,mode,status,started_at)
         VALUES (?1,?2,?3,?4,'queued',?5)",
        params![scan_id, project_id, root_id, mode, now],
    )?;
    read_scan_in_conn(conn, project_id, scan_id)
}

pub(crate) fn read_scan_in_conn(
    conn: &Connection,
    project_id: &str,
    scan_id: &str,
) -> AppResult<NovelSourceScanRun> {
    gate::ensure_project_readable(conn, project_id)?;
    conn.query_row(
        &format!("{SCAN_SELECT} WHERE id = ?1 AND project_id = ?2"),
        params![scan_id, project_id],
        read::scan_from_row,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("扫描任务不存在".into()))
}

pub(crate) fn list_scans_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: Option<u32>,
) -> AppResult<NovelSourceScanList> {
    gate::ensure_project_readable(conn, project_id)?;
    let mut stmt = conn.prepare(&format!(
        "{SCAN_SELECT} WHERE project_id = ?1 ORDER BY started_at DESC, id DESC LIMIT ?2"
    ))?;
    let rows = stmt.query_map(
        params![project_id, limit.unwrap_or(20).clamp(1, 50)],
        read::scan_from_row,
    )?;
    Ok(NovelSourceScanList {
        items: rows.collect::<Result<Vec<_>, _>>()?,
    })
}

pub(crate) fn cancel_scan_in_conn(
    conn: &Connection,
    project_id: &str,
    scan_id: &str,
) -> AppResult<NovelSourceScanRun> {
    gate::ensure_project_writable(conn, project_id)?;
    let current = read_scan_in_conn(conn, project_id, scan_id)?;
    if matches!(current.status.as_str(), "queued" | "running") {
        conn.execute(
            "UPDATE novel_source_scan_runs SET status = 'cancelled', finished_at = ?3
             WHERE id = ?1 AND project_id = ?2 AND status IN ('queued','running')",
            params![scan_id, project_id, now_iso()],
        )?;
    }
    read_scan_in_conn(conn, project_id, scan_id)
}

pub(crate) fn ensure_scan_running_in_conn(
    conn: &Connection,
    project_id: &str,
    root_id: &str,
    scan_id: &str,
) -> AppResult<()> {
    let active: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_source_scan_runs
         WHERE id = ?1 AND project_id = ?2 AND root_id = ?3 AND status = 'running')",
        params![scan_id, project_id, root_id],
        |row| row.get(0),
    )?;
    if !active {
        return Err(AppError::Validation(
            "scan_cancelled: 扫描已取消或失去执行权".into(),
        ));
    }
    gate::ensure_project_writable(conn, project_id)?;
    let enabled: bool = conn.query_row(
        "SELECT enabled FROM novel_source_root_settings WHERE id = ?1 AND project_id = ?2",
        params![root_id, project_id],
        |row| row.get(0),
    )?;
    if !enabled {
        return Err(AppError::Validation(
            "source_root_disabled: 来源目录已停用".into(),
        ));
    }
    Ok(())
}

pub(crate) fn run_scan_blocking(
    db: &Db,
    project_id: &str,
    root_id: &str,
    scan_id: &str,
    cancel: &AtomicBool,
) -> AppResult<NovelSourceScanRun> {
    run_scan_blocking_authorized(db, project_id, root_id, scan_id, cancel, &|_| Ok(()))
}

pub(crate) type ScanAuthorization<'a> = &'a dyn Fn(&Connection) -> AppResult<()>;

pub(crate) fn run_scan_blocking_authorized(
    db: &Db,
    project_id: &str,
    root_id: &str,
    scan_id: &str,
    cancel: &AtomicBool,
    authorize: ScanAuthorization<'_>,
) -> AppResult<NovelSourceScanRun> {
    let claimed = db.with_transaction(|conn| {
        gate::ensure_project_writable(conn, project_id)?;
        if read_scan_in_conn(conn, project_id, scan_id)?.root_id != root_id {
            return Err(AppError::NotFound("扫描任务不属于当前来源目录".into()));
        }
        conn.execute(
            "UPDATE novel_source_scan_runs SET status = 'failed', finished_at = ?4,
                 error_code = 'scan_abandoned', error_message = '扫描进程中断，已按超时收敛'
             WHERE id = ?1 AND project_id = ?2 AND root_id = ?3 AND status = 'running'
               AND julianday(started_at) < julianday(?4, '-10 minutes')",
            params![scan_id, project_id, root_id, now_iso()],
        )?;
        Ok(conn.execute(
            "UPDATE novel_source_scan_runs SET status = 'running'
             WHERE id = ?1 AND project_id = ?2 AND root_id = ?3 AND status = 'queued'",
            params![scan_id, project_id, root_id],
        )? == 1)
    })?;
    if claimed {
        scan::run_claimed_scan(db, project_id, root_id, scan_id, cancel, authorize)?;
    }
    db.with_read(|conn| {
        authorize(conn)?;
        read_scan_in_conn(conn, project_id, scan_id)
    })
}
