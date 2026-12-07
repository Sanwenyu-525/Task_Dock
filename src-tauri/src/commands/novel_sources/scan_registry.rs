//! 扫描取消登记表：进程内标志，扫描结束/取消后移除。
//!
//! 只保存 `scan_id → AtomicBool`，不持有数据库连接；进程重启后旧的 running
//! 行由 [`super::start_scan`] 的超时收敛逻辑处理。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

static REGISTRY: LazyLock<Mutex<HashMap<String, Arc<AtomicBool>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub fn register(scan_id: &str) -> Arc<AtomicBool> {
    let flag = Arc::new(AtomicBool::new(false));
    if let Ok(mut registry) = REGISTRY.lock() {
        registry.insert(scan_id.to_string(), Arc::clone(&flag));
    }
    flag
}

pub fn cancel(scan_id: &str) -> bool {
    REGISTRY
        .lock()
        .ok()
        .and_then(|registry| registry.get(scan_id).cloned())
        .map(|flag| {
            flag.store(true, Ordering::SeqCst);
            true
        })
        .unwrap_or(false)
}

pub fn remove(scan_id: &str) {
    if let Ok(mut registry) = REGISTRY.lock() {
        registry.remove(scan_id);
    }
}

pub fn is_active(scan_id: &str) -> bool {
    REGISTRY
        .lock()
        .ok()
        .map(|registry| registry.contains_key(scan_id))
        .unwrap_or(false)
}
