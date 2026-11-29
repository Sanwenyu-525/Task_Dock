//! 剪贴板持久化：jobs 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;


// ── 粘贴任务审计 ────────────────────────────────────────────

/// 粘贴任务审计行。
///
/// 隐私边界（ADR-0012 §3.2，批次 11 复核）：`target_title`/`target_exe`/`message` 是
/// 粘贴操作元数据，不保存剪贴板正文；`target_title` 可能包含窗口文档名，属于已登记
/// 残余风险。不要在这里顺手写入条目正文或预览。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PasteJob {
    pub id: String,
    pub group_id: String,
    pub target_title: String,
    pub target_exe: String,
    pub status: String,
    pub total: i64,
    pub sent: i64,
    /// 从逐项持久化状态读取，跨重启保留，无需增加第二套计数列。
    #[serde(default)]
    pub skipped: i64,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub message: String,
    pub remaining_items: Vec<String>,
    /// 按键可能已经发出但无法证明的条目：不进入待处理队列，不会被自动重发。
    #[serde(default)]
    pub uncertain_items: Vec<String>,
    pub restored: bool,
}

/// 单个条目的持久化状态。用户可以看到「第几项、什么类型、走到哪一步、是否发过按键」。
///
/// `error_message` 只放状态机文案、序号或错误码，不放被粘贴条目正文（批次 11 复核）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PasteItemRow {
    pub job_id: String,
    pub position: i64,
    pub item_id: String,
    pub kind: String,
    pub state: String,
    pub error_message: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub key_sent: bool,
    pub confirmed: bool,
    pub retry_safe: bool,
    /// SendInput 的投递时刻（v56）。非空即代表「可能已经产生外部副作用」。
    #[serde(default)]
    pub dispatch_started_at: Option<String>,
}

pub fn create_paste_job(
    db: &Db,
    group_id: &str,
    target_title: &str,
    target_exe: &str,
    item_ids: &[String],
) -> AppResult<String> {
    let id = uuid::Uuid::new_v4().to_string();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO clipboard_paste_jobs
             (id, group_id, target_title, target_exe, status, total, sent, started_at, ended_at, message, remaining_items, restored)
             VALUES (?1, ?2, ?3, ?4, 'running', ?5, 0, ?6, NULL, '', ?7, 0)",
            params![
                id,
                group_id,
                target_title,
                target_exe,
                item_ids.len() as i64,
                crate::agents::now_iso(),
                serde_json::to_string(item_ids)?
            ],
        )?;
        Ok(())
    })?;
    Ok(id)
}

/// 继续任务前重置状态（保留累计 sent/total）。
pub fn reset_paste_job(db: &Db, id: &str, sent: i64, remaining: &[String]) -> AppResult<()> {
    db.with_conn(|conn| {
        let n = conn.execute(
            "UPDATE clipboard_paste_jobs SET status = 'running', sent = ?1, remaining_items = ?2,
                message = '', ended_at = NULL, restored = 0 WHERE id = ?3",
            params![sent, serde_json::to_string(remaining)?, id],
        )?;
        if n == 0 {
            return Err(AppError::NotFound("粘贴任务不存在".into()));
        }
        Ok(())
    })
}

pub fn update_paste_job(
    db: &Db,
    id: &str,
    sent: i64,
    remaining: &[String],
    message: &str,
) -> AppResult<()> {
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE clipboard_paste_jobs SET sent = ?1, remaining_items = ?2, message = ?3 WHERE id = ?4",
            params![sent, serde_json::to_string(remaining)?, message, id],
        )?;
        Ok(())
    })
}

/// 结束任务。`uncertain` 与本任务历史上已经累积的不确定项**合并**，绝不覆盖：
/// 续跑时 `run_plan` 只知道自己这一轮的不确定项，直接写回会把上一轮的历史抹掉。
/// 返回合并后的累计未解决数量，供事件与 UI 使用。
pub fn finish_paste_job(
    db: &Db,
    id: &str,
    status: &str,
    sent: i64,
    remaining: &[String],
    uncertain: &[String],
    message: &str,
    restored: bool,
) -> AppResult<usize> {
    db.with_transaction(|conn| {
        let existing: String = conn.query_row(
            "SELECT uncertain_items FROM clipboard_paste_jobs WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )?;
        let mut list: Vec<String> = serde_json::from_str(&existing).unwrap_or_default();
        for item in uncertain {
            if !list.contains(item) {
                list.push(item.clone());
            }
        }

        // 防御性一致性：任务级 uncertain 集合是权威「未解决」清单，逐项状态必须与它一致。
        // 正常的 run_plan 已在发送失败时写过 uncertain；这里再兜底一次，覆盖旧库/异常收尾，
        // 并把这些条目从 remaining 剔除，确保续跑绝不自动重发。
        let mut remaining_list = remaining.to_vec();
        remaining_list.retain(|item| !list.contains(item));
        let now = crate::agents::now_iso();
        for item in &list {
            conn.execute(
                "UPDATE clipboard_paste_items
                 SET state = 'uncertain', key_sent = 1, confirmed = 0, retry_safe = 0,
                     finished_at = COALESCE(finished_at, ?1),
                     dispatch_started_at = COALESCE(dispatch_started_at, ?1)
                 WHERE job_id = ?2 AND item_id = ?3",
                params![now, id, item],
            )?;
        }

        conn.execute(
            "UPDATE clipboard_paste_jobs SET status = ?1, sent = ?2, remaining_items = ?3,
                uncertain_items = ?4, message = ?5, restored = ?6, ended_at = ?7 WHERE id = ?8",
            params![
                status,
                sent,
                serde_json::to_string(&remaining_list)?,
                serde_json::to_string(&list)?,
                message,
                if restored { 1 } else { 0 },
                now,
                id
            ],
        )?;
        Ok(list.len())
    })
}

/// 「可恢复」谓词（第三轮收口重定义）：
///
/// 满足任一即可，且状态必须属于 `paused` / `interrupted` / `failed`：
/// a) 收敛后仍有剩余条目；b) 存在尚未解决的 uncertain 项。
///
/// 明确排除：`completed`；`running`（本进程活动任务，不由本查询找回）；
/// `cancelled`；uncertain 已全部解决；剩余条目在「底层条目已不存在」过滤后为空
/// 且无 unresolved uncertain 的任务。
pub(crate) fn job_is_resumable(job: &PasteJob) -> bool {
    if !matches!(
        job.status.as_str(),
        "paused" | "interrupted" | "failed"
    ) {
        return false;
    }
    !job.remaining_items.is_empty() || !job.uncertain_items.is_empty()
}

/// 收敛一个任务的剩余队列：只保留 `clipboard_items` 中仍存在的条目。
pub(crate) fn reconcile_remaining(conn: &Connection, job: &mut PasteJob) {
    job.remaining_items
        .retain(|item| get_item_quiet(conn, item).is_some());
}

/// 全部「可以继续」的任务，按 `started_at DESC`（同刻按 id 倒序）。
///
/// 与旧的单值查询不同：旧任务不会被更新的新任务静默覆盖。`group_id` 为 `None`
/// 时返回全部分组；传入则只返回该分组。返回前每个任务都收敛一次剩余队列。
pub fn resumable_paste_jobs(
    db: &Db,
    group_id: Option<&str>,
) -> AppResult<Vec<PasteJob>> {
    db.with_conn(|conn| {
        let mut sql = String::from(
            "SELECT id, group_id, target_title, target_exe, status, total, sent, started_at,
                    ended_at, message, remaining_items, uncertain_items, restored,
                    (SELECT COUNT(*) FROM clipboard_paste_items pi
                     WHERE pi.job_id = clipboard_paste_jobs.id AND pi.state = 'skipped')
             FROM clipboard_paste_jobs
             WHERE (status IN ('paused', 'interrupted', 'failed')
                OR uncertain_items NOT IN ('', '[]'))",
        );
        let mut args: Vec<Value> = Vec::new();
        if let Some(group) = group_id {
            sql.push_str(" AND group_id = ?");
            args.push(Value::from(group.to_string()));
        }
        sql.push_str(" ORDER BY started_at DESC, id DESC");
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(args), |r| row_to_paste_job(r))?;
        let mut jobs: Vec<PasteJob> = rows.collect::<Result<Vec<_>, _>>()?;
        for job in &mut jobs {
            reconcile_remaining(conn, job);
        }
        jobs.retain(|j| job_is_resumable(j));
        Ok(jobs)
    })
}

/// 最近一个「可以继续」的任务（兼容旧调用方）。
///
/// 内部复用 [`resumable_paste_jobs`] 的新谓词，行为不回退：旧的 paused/interrupted
/// 有剩余仍会命中，同时覆盖 failed 有剩余、以及只有 unresolved uncertain 的任务。
pub fn latest_resumable_paste_job(db: &Db) -> AppResult<Option<PasteJob>> {
    Ok(resumable_paste_jobs(db, None)?.into_iter().next())
}

pub(crate) fn row_to_paste_job(r: &rusqlite::Row<'_>) -> rusqlite::Result<PasteJob> {
    let remaining: String = r.get(10)?;
    let uncertain: String = r.get(11)?;
    Ok(PasteJob {
        id: r.get(0)?,
        group_id: r.get(1)?,
        target_title: r.get(2)?,
        target_exe: r.get(3)?,
        status: r.get(4)?,
        total: r.get(5)?,
        sent: r.get(6)?,
        skipped: r.get(13)?,
        started_at: r.get(7)?,
        ended_at: r.get(8)?,
        message: r.get(9)?,
        remaining_items: serde_json::from_str(&remaining).unwrap_or_default(),
        uncertain_items: serde_json::from_str(&uncertain).unwrap_or_default(),
        restored: r.get::<_, i64>(12)? != 0,
    })
}

pub fn get_paste_job(db: &Db, id: &str) -> AppResult<PasteJob> {
    db.with_conn(|conn| {
        let mut job = conn
            .query_row(
                "SELECT id, group_id, target_title, target_exe, status, total, sent, started_at,
                        ended_at, message, remaining_items, uncertain_items, restored,
                        (SELECT COUNT(*) FROM clipboard_paste_items pi
                         WHERE pi.job_id = clipboard_paste_jobs.id AND pi.state = 'skipped')
                 FROM clipboard_paste_jobs WHERE id = ?1",
                params![id],
                row_to_paste_job,
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("粘贴任务不存在".into()))?;
        job.remaining_items
            .retain(|id| get_item_quiet(conn, id).is_some());
        Ok(job)
    })
}
