//! 只读空间分析的短期任务注册表：限并发、协作取消和取消先于启动的有界保留。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, OnceLock,
};
use std::time::{Duration, Instant};

use super::{analysis, DiskScanReport};
use crate::error::{AppError, AppResult};

const MAX_ACTIVE: usize = 2;
const MAX_EARLY_CANCELS: usize = 64;
const CANCEL_TTL: Duration = Duration::from_secs(30);

#[derive(Default)]
struct Registry {
    active: HashMap<String, Arc<AtomicBool>>,
    early_cancels: HashMap<String, Instant>,
}

fn registry() -> &'static Mutex<Registry> {
    static REGISTRY: OnceLock<Mutex<Registry>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(Registry::default()))
}

fn validate_id(id: &str) -> AppResult<()> {
    if !(8..=128).contains(&id.len())
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(AppError::Validation("空间分析任务标识无效".into()));
    }
    Ok(())
}

impl Registry {
    fn prune(&mut self) {
        self.early_cancels.retain(|_, at| at.elapsed() < CANCEL_TTL);
    }

    fn start(&mut self, id: &str) -> AppResult<Arc<AtomicBool>> {
        self.prune();
        if self.active.contains_key(id) {
            return Err(AppError::Conflict("空间分析任务已存在".into()));
        }
        if self.active.len() >= MAX_ACTIVE {
            return Err(AppError::Overloaded(
                "已有空间分析进行中，请稍后重试".into(),
            ));
        }
        let cancel = Arc::new(AtomicBool::new(self.early_cancels.remove(id).is_some()));
        self.active.insert(id.to_owned(), Arc::clone(&cancel));
        Ok(cancel)
    }

    fn cancel(&mut self, id: &str) {
        self.prune();
        if let Some(flag) = self.active.get(id) {
            flag.store(true, Ordering::Relaxed);
        } else {
            if self.early_cancels.len() >= MAX_EARLY_CANCELS {
                if let Some(oldest) = self
                    .early_cancels
                    .iter()
                    .min_by_key(|(_, at)| *at)
                    .map(|(id, _)| id.clone())
                {
                    self.early_cancels.remove(&oldest);
                }
            }
            self.early_cancels.insert(id.to_owned(), Instant::now());
        }
    }
}

/// Guard 在成功、错误与线程异常退出时都释放槽位。
struct ScanGuard(String);

impl Drop for ScanGuard {
    fn drop(&mut self) {
        if let Ok(mut tasks) = registry().lock() {
            tasks.active.remove(&self.0);
        }
    }
}

pub fn analyze_disk_task(
    path: &str,
    scan_id: Option<&str>,
    protected: &[PathBuf],
) -> AppResult<DiskScanReport> {
    let id = scan_id
        .map(str::to_owned)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    validate_id(&id)?;
    let cancel = registry()
        .lock()
        .map_err(|_| AppError::Unavailable("空间分析任务状态不可用".into()))?
        .start(&id)?;
    let _guard = ScanGuard(id);
    analysis::scan_cancellable(Path::new(path), cancel, protected)
}

pub fn cancel_disk_analysis(scan_id: &str) -> AppResult<()> {
    validate_id(scan_id)?;
    registry()
        .lock()
        .map_err(|_| AppError::Unavailable("空间分析任务状态不可用".into()))?
        .cancel(scan_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_before_registration_is_preserved() {
        let mut tasks = Registry::default();
        tasks.cancel("test-early");
        assert!(tasks.start("test-early").unwrap().load(Ordering::Relaxed));
        assert!(tasks.early_cancels.is_empty());
    }

    #[test]
    fn cancellation_targets_only_one_scan_and_slots_are_bounded() {
        let mut tasks = Registry::default();
        let first = tasks.start("test-one").unwrap();
        let second = tasks.start("test-two").unwrap();
        assert!(tasks.start("test-three").is_err());
        assert!(tasks.start("test-one").is_err());
        tasks.cancel("test-one");
        assert!(first.load(Ordering::Relaxed));
        assert!(!second.load(Ordering::Relaxed));
    }

    #[test]
    fn early_cancellation_storage_is_bounded_and_expires() {
        let mut tasks = Registry::default();
        for index in 0..100 {
            tasks.cancel(&format!("test-{index:04}"));
        }
        assert_eq!(tasks.early_cancels.len(), MAX_EARLY_CANCELS);
        tasks
            .early_cancels
            .insert("expired-id".into(), Instant::now() - CANCEL_TTL);
        tasks.prune();
        assert!(!tasks.early_cancels.contains_key("expired-id"));
    }

    #[test]
    fn failed_scan_releases_its_registry_slot() {
        let id = uuid::Uuid::new_v4().to_string();
        assert!(analyze_disk_task("relative-path", Some(&id), &[]).is_err());
        assert!(!registry().lock().unwrap().active.contains_key(&id));
    }

    #[test]
    fn rejects_unbounded_or_malformed_identifiers() {
        assert!(validate_id("short").is_err());
        assert!(validate_id(&"x".repeat(129)).is_err());
        assert!(validate_id("bad/path").is_err());
        assert!(validate_id("valid-id_123").is_ok());
    }
}
