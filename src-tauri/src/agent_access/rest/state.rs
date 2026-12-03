//! REST 运行时共享状态。

use super::*;

pub(crate) struct RateState {
    pub(crate) window: Instant,
    pub(crate) count: u32,
}

pub(crate) struct RestState {
    pub(crate) db: Arc<Db>,
    pub(crate) port: u16,
    pub(crate) shutdown: Arc<Notify>,
    pub(crate) rate: Mutex<RateState>,
}
