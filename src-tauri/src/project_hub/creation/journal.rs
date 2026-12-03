//! 目录操作日志。

use super::*;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JournalEntry {
    /// 操作身份（一次 `create_new` 一个）。旧版本条目没有该字段（空串）。
    #[serde(default)]
    pub(crate) op_id: String,
    pub(crate) path: String,
    /// `pending` / `created`；旧版本条目没有该字段（空串，按「可能已建目录」处理）。
    #[serde(default)]
    pub(crate) state: String,
    /// 拥有者进程 PID。
    #[serde(default)]
    pub(crate) pid: u32,
    /// 租约到期（epoch 毫秒）。
    #[serde(default)]
    pub(crate) lease_until_ms: i64,
    /// 发起创建的请求 ID（只用于诊断/关联，不参与幂等判定）。
    #[serde(default)]
    pub(crate) client_request_id: String,
    #[serde(rename = "createdAt", default)]
    pub(crate) created_at: String,
}

impl JournalEntry {
    pub(crate) fn is_legacy(&self) -> bool {
        self.op_id.is_empty()
    }
}

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 本进程在途的目录操作集合（Drop 自动摘除，panic 也能释放）。
pub(crate) fn active_ops() -> &'static Mutex<HashSet<String>> {
    static ACTIVE: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(HashSet::new()))
}

pub(crate) struct ActiveOp(String);

impl std::fmt::Debug for ActiveOp {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_tuple("ActiveOp").field(&self.0).finish()
    }
}

impl ActiveOp {
    pub(crate) fn begin(op_id: &str) -> Self {
        active_ops()
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .insert(op_id.to_string());
        Self(op_id.to_string())
    }
}

impl Drop for ActiveOp {
    fn drop(&mut self) {
        active_ops()
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .remove(&self.0);
    }
}

pub(crate) fn op_in_flight(op_id: &str) -> bool {
    !op_id.is_empty()
        && active_ops()
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .contains(op_id)
}

pub(crate) fn journal_read(conn: &Connection) -> AppResult<Vec<JournalEntry>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM application_settings WHERE key = ?1",
            params![JOURNAL_KEY],
            |r| r.get(0),
        )
        .optional()?;
    let Some(raw) = raw else {
        return Ok(Vec::new());
    };
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    match serde_json::from_str::<Vec<JournalEntry>>(&raw) {
        Ok(entries) => Ok(entries),
        Err(error) => {
            // 损坏的日志不能当作「没有日志」：否则后续写入会覆盖唯一的恢复线索。
            tracing::error!("项目目录恢复日志解析失败（保留原文，需人工核对）: {error}");
            Err(AppError::Unavailable(
                "项目目录恢复日志损坏，已阻止目录初始化（请检查应用设置）".into(),
            ))
        }
    }
}

pub(crate) fn journal_write(conn: &Connection, entries: &[JournalEntry]) -> AppResult<()> {
    if entries.is_empty() {
        conn.execute(
            "DELETE FROM application_settings WHERE key = ?1",
            params![JOURNAL_KEY],
        )?;
        return Ok(());
    }
    let value = serde_json::to_string(entries)?;
    conn.execute(
        "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![JOURNAL_KEY, value, now_iso()],
    )?;
    Ok(())
}

/// 追加条目：读-改-写在同一个 IMMEDIATE 事务里，多线程创建不会互相覆盖。
pub(crate) fn journal_add(db: &Db, entry: &JournalEntry) -> AppResult<()> {
    db.with_transaction(|conn| {
        let mut entries = journal_read(conn)?;
        entries.push(entry.clone());
        journal_write(conn, &entries)
    })
}

pub(crate) fn journal_set_state(db: &Db, op_id: &str, state: &str) -> AppResult<()> {
    db.with_transaction(|conn| {
        let mut entries = journal_read(conn)?;
        let mut changed = false;
        for entry in entries.iter_mut() {
            if entry.op_id == op_id && entry.state != state {
                entry.state = state.to_string();
                changed = true;
            }
        }
        if !changed {
            return Ok(());
        }
        journal_write(conn, &entries)
    })
}

/// 只按操作身份移除：绝不按路径批量删除，避免误删同一路径上其他操作的条目。
pub(crate) fn journal_remove_op(db: &Db, op_id: &str) -> AppResult<()> {
    if op_id.is_empty() {
        return Ok(());
    }
    db.with_transaction(|conn| {
        let mut entries = journal_read(conn)?;
        let before = entries.len();
        entries.retain(|entry| entry.op_id != op_id);
        if entries.len() == before {
            return Ok(());
        }
        journal_write(conn, &entries)
    })
}

/// 恢复日志条目的定位键（旧版条目没有 opId，用「路径 + 创建时间」定位）。
#[derive(Clone, Debug)]
pub(crate) enum JournalKey {
    Op(String),
    Legacy { path: String, created_at: String },
}

impl JournalKey {
    pub(crate) fn of(entry: &JournalEntry) -> Self {
        if entry.is_legacy() {
            Self::Legacy {
                path: path_key(&entry.path),
                created_at: entry.created_at.clone(),
            }
        } else {
            Self::Op(entry.op_id.clone())
        }
    }

    pub(crate) fn matches(&self, entry: &JournalEntry) -> bool {
        match self {
            Self::Op(op_id) => !entry.op_id.is_empty() && entry.op_id == *op_id,
            Self::Legacy { path, created_at } => {
                entry.is_legacy()
                    && path_key(&entry.path) == *path
                    && entry.created_at == *created_at
            }
        }
    }
}

/// 出清已处置的条目。
///
/// 关键点：在事务内**重新读取**当前日志再过滤。恢复过程可能耗时（磁盘 IO），
/// 期间其他创建操作会追加条目；用最初读到的快照整表覆盖会丢别人的日志（旧实现的缺陷）。
pub(crate) fn journal_prune(db: &Db, disposed: &[JournalKey]) -> AppResult<()> {
    if disposed.is_empty() {
        return Ok(());
    }
    db.with_transaction(|conn| {
        let entries = journal_read(conn)?;
        let kept: Vec<JournalEntry> = entries
            .into_iter()
            .filter(|entry| !disposed.iter().any(|key| key.matches(entry)))
            .collect();
        journal_write(conn, &kept)
    })
}
