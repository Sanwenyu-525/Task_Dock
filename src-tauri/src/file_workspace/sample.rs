//! Async admission for the two file-system samplers. No blocking waiter per IPC.
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::sync::watch;

type Completed<T> = Option<T>;
type Flight<T> = watch::Sender<Option<Completed<T>>>;

struct State<T> {
    last: Option<(Instant, T)>,
    running: Option<Flight<T>>,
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
                });
                receiver
            }
        };
        let completed = receiver.wait_for(Option::is_some).await.ok()?;
        completed.as_ref().cloned().flatten()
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
