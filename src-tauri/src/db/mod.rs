//! SQLite 连接管理、迁移与设置存储。
pub mod models;
pub use models::*;

use std::path::Path;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;

use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior};

use crate::error::{AppError, AppResult};

/// 读连接池大小：WAL 下多个只读连接可与单写连接并行，降低快照/历史查询的互斥等待。
const READ_POOL_SIZE: usize = 3;

mod backfill;
mod bootstrap;
mod clipboard;
mod migrations;
mod repair;
mod settings;
mod settings_defaults;

pub use backfill::backfill_origin_labels;
use bootstrap::*;
pub use clipboard::{
    ClipboardConfig, ClipboardConfigError, ClipboardConfigErrorKind, CLIPBOARD_ORIGIN_EXISTING,
    CLIPBOARD_ORIGIN_FRESH, CLIPBOARD_ORIGIN_KEY, CLIPBOARD_ORIGIN_LEGACY_PAUSED,
    CLIPBOARD_ORIGIN_MISSING, CLIPBOARD_SETTING_KEYS,
};
pub use migrations::apply_migrations;
#[cfg(debug_assertions)]
pub use migrations::migrations_for_test;
pub(crate) use migrations::MIGRATIONS;
pub use settings::Settings;
pub use settings_defaults::*;

/// 参数绑定到 SQLite 的 LIKE 条件，配套 ESCAPE '\'。空词、裁剪和作用域由调用方决定。
pub fn like_pattern(term: &str) -> String {
    let mut pattern = String::with_capacity(term.len() + 2);
    pattern.push('%');
    for ch in term.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            pattern.push('\\');
        }
        pattern.push(ch);
    }
    pattern.push('%');
    pattern
}

/// Read the actual schema version, including committed WAL frames. An unreadable
/// version is an error, never a new database. No SQLite writer configuration
/// or migration/seed may run before this guard.
fn read_supported_schema_version(conn: &Connection) -> AppResult<i64> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    migrations::ensure_schema_supported(version, MIGRATIONS.as_slice())?;
    Ok(version)
}

/// Inspect existing files through a genuine read-only, WAL-aware connection.
/// Immutable mode would miss a future version stored in committed WAL frames.
fn preflight_existing_schema(path: &Path) -> AppResult<()> {
    if path.try_exists()? {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        read_supported_schema_version(&conn)?;
    }
    Ok(())
}

pub struct Db {
    /// 唯一写连接：SQLite 单写者，写事务在它上面串行化。
    writer: Mutex<Connection>,
    /// 只读连接池（WAL 快照读）；内存库为空，回退写连接。
    readers: Vec<Mutex<Connection>>,
    /// 数据库文件路径（内存库为 None），用于诊断 WAL/主库文件大小。
    path: Option<std::path::PathBuf>,
    // Opaque local event key, computed once from the actual canonical DB path.
    // No DB polling or mobile connection is needed for a CLI writer to signal it.
    mobile_change_event: Option<String>,
    next_reader: AtomicUsize,
    /// 读查询延迟采样（轻量原子计数，供性能诊断；采样本身 < 1µs）。
    read_calls: AtomicU64,
    read_nanos: AtomicU64,
    read_slow: AtomicU64,
}

impl Db {
    /// 实际打开的数据库路径；内存数据库没有跨进程通知地址。
    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    /// 打开（或创建）数据库并执行迁移。
    pub fn open(path: &Path) -> AppResult<Self> {
        preflight_existing_schema(path)?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        // The file may have appeared or changed after the read-only preflight.
        // Revalidate on the actual writer before journal mode or seed writes.
        let prior_version = read_supported_schema_version(&conn)?;
        configure_writer(&conn)?;
        let mut db = Self {
            writer: Mutex::new(conn),
            readers: Vec::new(),
            path: Some(path.to_path_buf()),
            mobile_change_event: crate::mobile_sync::change_notifier::commit_event_name(path),
            next_reader: AtomicUsize::new(0),
            read_calls: AtomicU64::new(0),
            read_nanos: AtomicU64::new(0),
            read_slow: AtomicU64::new(0),
        };
        db.migrate()?;
        db.seed(prior_version)?;
        db.readers = (0..READ_POOL_SIZE)
            .filter_map(|_| match open_reader(path) {
                Ok(c) => Some(Mutex::new(c)),
                Err(e) => {
                    tracing::warn!("只读连接打开失败（回退写连接读）: {}", e);
                    None
                }
            })
            .collect();
        Ok(db)
    }

    /// 内存数据库（测试用）。
    #[allow(dead_code)]
    pub fn open_in_memory() -> AppResult<Self> {
        let conn = Connection::open_in_memory()?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        let db = Self {
            writer: Mutex::new(conn),
            readers: Vec::new(),
            path: None,
            mobile_change_event: None,
            next_reader: AtomicUsize::new(0),
            read_calls: AtomicU64::new(0),
            read_nanos: AtomicU64::new(0),
            read_slow: AtomicU64::new(0),
        };
        db.migrate()?;
        db.seed(0)?;
        Ok(db)
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        // 锁中毒时不 panic：前一次 panic 的连接依然可用（SQLite 连接本身未损坏）。
        self.writer.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 只读查询：优先使用读连接池；内存库回退到写连接。
    /// 注意：只读连接上禁止执行写语句（PRAGMA query_only=ON 会直接报错）。
    pub fn with_read<T>(&self, f: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
        if self.readers.is_empty() {
            return self.with_conn(f);
        }
        let started = Instant::now();
        let start = self.next_reader.fetch_add(1, Ordering::Relaxed) % self.readers.len();
        // 跳过被长快照读占用的连接（如完整备份），否则普通查询会排队等整个备份结束。
        // 全部繁忙时仍阻塞在起始连接上（不失败，保持旧行为）。
        let mut conn = None;
        for offset in 0..self.readers.len() {
            match self.readers[(start + offset) % self.readers.len()].try_lock() {
                Ok(guard) => {
                    conn = Some(guard);
                    break;
                }
                Err(std::sync::TryLockError::Poisoned(e)) => {
                    conn = Some(e.into_inner());
                    break;
                }
                Err(std::sync::TryLockError::WouldBlock) => {}
            }
        }
        let conn = match conn {
            Some(guard) => guard,
            None => self.readers[start]
                .lock()
                .unwrap_or_else(|e| e.into_inner()),
        };
        let out = f(&conn);
        let elapsed = started.elapsed();
        self.read_calls.fetch_add(1, Ordering::Relaxed);
        self.read_nanos
            .fetch_add(elapsed.as_nanos() as u64, Ordering::Relaxed);
        if elapsed.as_millis() >= 100 {
            self.read_slow.fetch_add(1, Ordering::Relaxed);
        }
        out
    }

    /// 读查询延迟摘要（诊断面板）。采样 = 一次 with_read 调用（含排队等锁）。
    pub fn read_stats(&self) -> serde_json::Value {
        let calls = self.read_calls.load(Ordering::Relaxed);
        let nanos = self.read_nanos.load(Ordering::Relaxed);
        let avg_ms = if calls == 0 {
            0.0
        } else {
            ((nanos as f64 / calls as f64) / 1_000_000.0 * 100.0).round() / 100.0
        };
        serde_json::json!({
            "pool_size": self.readers.len(),
            "calls": calls,
            "avg_ms": avg_ms,
            "slow_queries_100ms": self.read_slow.load(Ordering::Relaxed),
        })
    }

    /// SQLite 文件与缓存诊断：页缓存/空闲页/WAL 大小，用于区分「SQLite 缓存增长」与其他内存。
    /// 只读 PRAGMA，不改变任何状态。
    pub fn storage_stats(&self) -> serde_json::Value {
        let pragmas = self
            .with_read(|conn| {
                let page_count: i64 = conn.query_row("PRAGMA page_count", [], |r| r.get(0))?;
                let page_size: i64 = conn.query_row("PRAGMA page_size", [], |r| r.get(0))?;
                let freelist: i64 =
                    conn.query_row("PRAGMA freelist_count", [], |r| r.get(0))?;
                let cache_size: i64 = conn.query_row("PRAGMA cache_size", [], |r| r.get(0))?;
                let journal: String =
                    conn.query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
                let autockpt: i64 = conn
                    .query_row("PRAGMA wal_autocheckpoint", [], |r| r.get(0))
                    .unwrap_or(-1);
                Ok(serde_json::json!({
                    "page_count": page_count,
                    "page_size": page_size,
                    "freelist_pages": freelist,
                    "cache_size": cache_size,
                    "cache_kib": if cache_size < 0 { -cache_size } else { cache_size * page_size / 1024 },
                    "journal_mode": journal,
                    "wal_autocheckpoint_pages": autockpt,
                }))
            })
            .unwrap_or_else(|e| serde_json::json!({ "error": e.to_string() }));
        let size_of = |p: &Path| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
        let (db_bytes, wal_bytes, shm_bytes) = match &self.path {
            Some(p) => {
                let wal = std::path::PathBuf::from(format!("{}-wal", p.display()));
                let shm = std::path::PathBuf::from(format!("{}-shm", p.display()));
                (size_of(p), size_of(&wal), size_of(&shm))
            }
            None => (0, 0, 0),
        };
        serde_json::json!({
            "read_pool": self.readers.len(),
            "db_bytes": db_bytes,
            "wal_bytes": wal_bytes,
            "shm_bytes": shm_bytes,
            "pragma": pragmas,
            "read": self.read_stats(),
        })
    }

    /// 库内已应用的最大事件受理序号（启动/恢复备份后抬高全局序号起点）。
    pub fn max_ingest_seq(&self) -> AppResult<u64> {
        self.with_read(|conn| {
            conn.query_row(
                "SELECT COALESCE(MAX(last_ingest_seq), 0) FROM agent_runs",
                [],
                |r| r.get::<_, i64>(0),
            )
            .map(|v| v.max(0) as u64)
            .map_err(AppError::from)
        })
    }

    pub fn migrate(&self) -> AppResult<()> {
        let conn = self.conn();
        let current = read_supported_schema_version(&conn)?;
        apply_migrations(&conn, current, MIGRATIONS.as_slice())?;
        read_supported_schema_version(&conn)?;
        // v12 一次性回填：只在首次升级时扫描历史；导入备份后由 data 模块显式重跑。
        let backfilled: Option<String> = conn
            .query_row(
                "SELECT value FROM application_settings WHERE key = 'origin_backfill_v12'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if backfilled.is_none() {
            backfill_origin_labels(&conn)?;
            conn.execute(
                "INSERT OR REPLACE INTO application_settings (key, value, updated_at) VALUES ('origin_backfill_v12', 'true', ?1)",
                rusqlite::params![crate::agents::now_iso()],
            )?;
            tracing::info!("已回填事件来源分类（v12）");
        }
        Ok(())
    }

    /// 首次启动写入默认数据。
    ///
    /// `prior_version` 是迁移前的 `PRAGMA user_version`：0 表示全新库，
    /// < 7 表示从没有剪贴板模块的旧版本升级。剪贴板键不再每次启动补齐，
    /// 否则用户配置丢失会被默认值静默覆盖（详见 `seed_clipboard_config`）。
    fn seed(&self, prior_version: i64) -> AppResult<()> {
        let now = crate::agents::now_iso();
        let conn = self.conn();
        read_supported_schema_version(&conn)?;
        // 来源预置由迁移（含 v2 INSERT OR IGNORE）统一完成，避免两份清单漂移。
        // 默认设置
        let defaults: &[(&str, &str)] = &[
            ("theme", "\"system\""),
            ("mode", "\"full\""),
            ("material", "\"glass\""),
            ("snap_enabled", "true"),
            ("autostart", "false"),
            ("hotkey_enabled", "true"),
            ("http_enabled", "true"),
            ("http_port", "47821"),
            ("mock_enabled", "true"),
            ("notify_reminder", "true"),
            ("notify_agent", "true"),
            ("notify_muted", "false"),
            ("notify_burst_max", "3"),
            ("notify_rate_window_secs", "60"),
            ("notify_done_aggregate", "true"),
            ("agent_alert_sound", "true"),
            ("overdue_grace_hours", "24"),
            ("stale_run_minutes", "15"),
            ("auto_backup", "true"),
            ("backup_retain_days", "7"),
            // 事件接入管线与保留策略（v0.5 性能专项）
            ("ingest_queue_capacity", "1024"),
            ("ingest_batch_size", "100"),
            ("ingest_coalesce_ms", "250"),
            ("agent_event_retention_days", "30"),
            ("agent_event_max_rows", "200000"),
            ("agent_event_archive", "true"),
            ("agent_inbox_max_file_bytes", "4194304"),
            ("agent_inbox_max_files", "200"),
            ("perf_diagnostics_enabled", "true"),
        ];
        for (k, v) in defaults {
            conn.execute(
                "INSERT OR IGNORE INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)",
                rusqlite::params![k, v, now],
            )?;
        }
        // HTTP 接入令牌：首次启动生成随机令牌
        let has_token: i64 = conn.query_row(
            "SELECT COUNT(*) FROM application_settings WHERE key = 'http_token'",
            [],
            |r| r.get(0),
        )?;
        if has_token == 0 {
            let token = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO application_settings (key, value, updated_at) VALUES ('http_token', ?1, ?2)",
                rusqlite::params![serde_json::to_string(&token)?, now],
            )?;
        }
        seed_clipboard_config(&conn, prior_version)?;
        seed_clipboard_consent(&conn)?;
        Ok(())
    }

    pub fn get_setting(&self, key: &str) -> AppResult<Option<serde_json::Value>> {
        let conn = self.conn();
        let raw: Option<String> = conn
            .query_row(
                "SELECT value FROM application_settings WHERE key = ?1",
                rusqlite::params![key],
                |r| r.get(0),
            )
            .optional()?;
        Ok(raw.map(|s| serde_json::from_str(&s).unwrap_or(serde_json::Value::Null)))
    }

    pub fn set_setting(&self, key: &str, value: serde_json::Value) -> AppResult<()> {
        let now = crate::agents::now_iso();
        let conn = self.conn();
        conn.execute(
            "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            rusqlite::params![key, serde_json::to_string(&value)?, now],
        )?;
        Ok(())
    }

    /// 读取全部设置为 JSON 对象（前端一次性获取）。
    pub fn all_settings(&self) -> AppResult<serde_json::Value> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT key, value FROM application_settings")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut map = serde_json::Map::new();
        for row in rows {
            let (k, v) = row?;
            map.insert(
                k,
                serde_json::from_str(&v).unwrap_or(serde_json::Value::Null),
            );
        }
        Ok(serde_json::Value::Object(map))
    }

    /// 原始键值读取：保留 JSON 损坏的字符串，供剪贴板配置做 fail-closed 判断。
    ///
    /// `all_settings` 会把非法 JSON 静默转成 Null，无法区分「键缺失」「值损坏」
    /// 与「数据库读取失败」；剪贴板隐私开关不能建立在这种有损视图上。
    pub fn all_settings_raw(&self) -> AppResult<Vec<(String, String)>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT key, value FROM application_settings")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn get_setting_raw(&self, key: &str) -> AppResult<Option<String>> {
        let conn = self.conn();
        conn.query_row(
            "SELECT value FROM application_settings WHERE key = ?1",
            rusqlite::params![key],
            |r| r.get(0),
        )
        .optional()
        .map_err(AppError::from)
    }

    pub fn with_conn<T>(&self, f: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
        let conn = self.conn();
        let before = conn.total_changes();
        let result = f(&conn);
        // A closure may return Err after an earlier autocommit statement. The
        // wake is only a hint; the authenticated reader checks the durable cursor.
        let changed = conn.is_autocommit() && conn.total_changes() != before;
        drop(conn);
        if changed {
            crate::mobile_sync::change_notifier::signal_commit(self.mobile_change_event.as_deref());
        }
        result
    }

    /// 为长耗时后台任务打开独立连接（WAL 下可与主写连接并发）：
    /// 用于回收站索引扫描等「分钟级、分批提交」的任务，避免长时间占用
    /// 唯一写连接导致其他模块的写入排队。
    pub fn open_worker_connection(&self) -> AppResult<Connection> {
        let path = self
            .path
            .as_ref()
            .ok_or_else(|| AppError::Validation("内存数据库不支持后台任务连接".into()))?;
        preflight_existing_schema(path)?;
        let conn = Connection::open(path)?;
        read_supported_schema_version(&conn)?;
        configure_writer(&conn)?;
        Ok(conn)
    }

    /// Execute a group of writes on the single writer connection as one transaction.
    /// The closure receives the transaction through `Connection` deref and must not
    /// start or commit a nested transaction. Returning an error rolls back all writes.
    pub fn with_transaction<T>(&self, f: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
        let mut conn = self.conn();
        let before = conn.total_changes();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let value = f(&tx)?;
        tx.commit()?;
        let changed = conn.total_changes() != before;
        drop(conn);
        if changed {
            crate::mobile_sync::change_notifier::signal_commit(self.mobile_change_event.as_deref());
        }
        Ok(value)
    }
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod future_schema_tests;
