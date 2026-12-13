//! Async admission for the two file-system samplers. No blocking waiter per IPC.
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::sync::watch;

type Completed<T> = Option<T>;
type Flight<T> = watch::Sender<Option<Completed<T>>>;

struct State<T> {
    last: Option<(Instant, T)>,
    running: Option<Flight<T>>,
    /// 本代已有调用方放弃等待（原生调用仍在跑）。只影响后续调用方是否还要
    /// 再等一次同一个代，不释放代际、不启动新枚举。
    stalled_at: Option<Instant>,
}

pub(super) struct Sample<T> {
    state: Arc<Mutex<State<T>>>,
}

impl<T> Default for Sample<T> {
    fn default() -> Self {
        Self {
            state: Arc::new(Mutex::new(State {
                last: None,
                running: None,
                stalled_at: None,
            })),
        }
    }
}

impl<T: Clone + Send + Sync + 'static> Sample<T> {
    pub(super) async fn get(
        &self,
        force: bool,
        ttl: Duration,
        build: impl FnOnce(Option<T>) -> T + Send + 'static,
    ) -> Option<T> {
        let mut receiver = {
            let mut state = self.state.lock().unwrap_or_else(|err| err.into_inner());
            if let Some(running) = &state.running {
                running.subscribe()
            } else {
                if let Some((at, last)) = &state.last {
                    if !force && at.elapsed() < ttl {
                        return Some(last.clone());
                    }
                }
                let previous = state.last.as_ref().map(|(_, last)| last.clone());
                let (sender, receiver) = watch::channel(None);
                state.running = Some(sender.clone());
                state.stalled_at = None;
                let state = Arc::clone(&self.state);
                // Only the owner enters the blocking pool. It completes and publishes
                // even if every IPC waiter is dropped. Native probes hold their own
                // slots independently of this generation's result/timeout.
                tokio::task::spawn_blocking(move || {
                    let done =
                        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| build(previous)))
                            .ok();
                    let mut state = state.lock().unwrap_or_else(|err| err.into_inner());
                    if let Some(result) = &done {
                        state.last = Some((Instant::now(), result.clone()));
                    }
                    sender.send_replace(Some(done));
                    state.running = None;
                    state.stalled_at = None;
                });
                receiver
            }
        };
        let completed = receiver.wait_for(Option::is_some).await.ok()?;
        completed.as_ref().cloned().flatten()
    }

    /// 等待调用时已在途的代际收尾，不启动新采样。
    pub(super) async fn wait_for_current(&self) {
        let running = self
            .state
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .running
            .as_ref()
            .map(|flight| flight.subscribe());
        if let Some(mut receiver) = running {
            let _ = receiver.wait_for(Option::is_some).await;
        }
    }

    /// 上一次**已完成**的采样值（不启动新代、不加入在跑代）。
    ///
    /// 用于「调用方等待超时」时仍能给出陈旧但可解释的结果；不构成第二套缓存：
    /// 与 TTL 命中读取的是同一个 `last`。
    pub(super) fn last_completed(&self) -> Option<T> {
        self.state
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .last
            .as_ref()
            .map(|(_, value)| value.clone())
    }

    /// 当前代是否已经超时过（原生调用仍在进行）。命中的调用方立即返回陈旧结果，
    /// 不必为一个不可取消的原生调用反复等满整个截止时间。
    pub(super) fn stalled(&self) -> bool {
        let state = self.state.lock().unwrap_or_else(|err| err.into_inner());
        state.running.is_some() && state.stalled_at.is_some()
    }

    /// 记录「本代有调用方放弃等待」。代际本身继续跑完，结果仍写回 `last`。
    pub(super) fn mark_stalled(&self) {
        let mut state = self.state.lock().unwrap_or_else(|err| err.into_inner());
        if state.running.is_some() {
            state.stalled_at.get_or_insert_with(Instant::now);
        }
    }

    #[cfg(test)]
    pub(super) fn waiter_count(&self) -> usize {
        self.state
            .lock()
            .unwrap()
            .running
            .as_ref()
            .map_or(0, |flight| flight.receiver_count())
    }
}
