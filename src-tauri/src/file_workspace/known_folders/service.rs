use std::collections::{HashSet, VecDeque};
#[cfg(windows)]
use std::sync::OnceLock;
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::{KnownFolder, SOURCE};
use crate::file_workspace::sample::Sample;

const MAX_WORKERS: usize = 4;
#[cfg(windows)]
const CACHE_TTL: Duration = Duration::from_secs(3);
#[cfg(windows)]
const REFRESH_WAIT: Duration = Duration::from_millis(800);
const SLOT_RECHECK: Duration = Duration::from_millis(10);
const TIMEOUT: &str = "FS_KNOWN_FOLDER_TIMEOUT";
const IN_FLIGHT: &str = "FS_KNOWN_FOLDER_IN_FLIGHT";
const START_FAILED: &str = "FS_KNOWN_FOLDER_PROBE_START_FAILED";
const PANIC: &str = "FS_KNOWN_FOLDER_PROBE_PANIC";

struct FolderSpec {
    id: &'static str,
    kind: &'static str,
    display_name: &'static str,
}

const SPECS: [FolderSpec; 8] = [
    FolderSpec {
        id: "known-folder.desktop",
        kind: "desktop",
        display_name: "桌面",
    },
    FolderSpec {
        id: "known-folder.documents",
        kind: "documents",
        display_name: "文档",
    },
    FolderSpec {
        id: "known-folder.downloads",
        kind: "downloads",
        display_name: "下载",
    },
    FolderSpec {
        id: "known-folder.pictures",
        kind: "pictures",
        display_name: "图片",
    },
    FolderSpec {
        id: "known-folder.music",
        kind: "music",
        display_name: "音乐",
    },
    FolderSpec {
        id: "known-folder.videos",
        kind: "videos",
        display_name: "视频",
    },
    FolderSpec {
        id: "known-folder.links",
        kind: "links",
        display_name: "链接",
    },
    FolderSpec {
        id: "known-folder.saved-games",
        kind: "saved_games",
        display_name: "保存的游戏",
    },
];

#[cfg(windows)]
pub(super) async fn list() -> Vec<KnownFolder> {
    static SERVICE: OnceLock<Arc<FolderService>> = OnceLock::new();
    SERVICE
        .get_or_init(|| Arc::new(FolderService::new(CACHE_TTL, REFRESH_WAIT)))
        .get(Arc::new(|index, publish| {
            let (path, (exists, available, error)) = match super::windows_folder_path(index) {
                Ok(path) => {
                    publish(path.clone());
                    let result = super::classify_path(std::path::Path::new(&path));
                    (Some(path), result)
                }
                Err(code) => (None, (false, false, Some(code.to_string()))),
            };
            item(index, path, exists, available, error)
        }))
        .await
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn item(
    index: usize,
    path: Option<String>,
    exists: bool,
    available: bool,
    error_code: Option<String>,
) -> KnownFolder {
    let spec = &SPECS[index];
    KnownFolder {
        id: spec.id,
        kind: spec.kind,
        display_name: spec.display_name,
        path,
        exists,
        available,
        source: SOURCE,
        stale: false,
        captured_at: now_ms(),
        error_code,
    }
}

type PathReporter<'a> = dyn Fn(String) + 'a;
type Probe = dyn Fn(usize, &PathReporter<'_>) -> KnownFolder + Send + Sync;

#[derive(Default)]
struct Budget(Mutex<HashSet<usize>>);

enum Claim {
    Busy,
    Full,
    Slot(WorkerSlot),
}
struct WorkerSlot(Arc<Budget>, usize);

impl Budget {
    fn claim(self: &Arc<Self>, index: usize) -> Claim {
        let mut active = self.0.lock().unwrap_or_else(|error| error.into_inner());
        if active.contains(&index) {
            return Claim::Busy;
        }
        if active.len() >= MAX_WORKERS {
            return Claim::Full;
        }
        active.insert(index);
        Claim::Slot(WorkerSlot(Arc::clone(self), index))
    }
}

impl Drop for WorkerSlot {
    fn drop(&mut self) {
        self.0
             .0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .remove(&self.1);
    }
}

struct FolderService {
    sample: Sample<Vec<KnownFolder>>,
    budget: Arc<Budget>,
    ttl: Duration,
    wait: Duration,
}

enum Event {
    Path(String),
    Done(KnownFolder),
}

impl FolderService {
    fn new(ttl: Duration, wait: Duration) -> Self {
        Self {
            sample: Sample::default(),
            budget: Arc::new(Budget::default()),
            ttl,
            wait,
        }
    }

    async fn get(self: &Arc<Self>, probe: Arc<Probe>) -> Vec<KnownFolder> {
        let service = self.clone();
        self.sample
            .get(false, self.ttl, move |prior| {
                let prior = prior.unwrap_or_default();
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    service.collect(probe, &prior)
                }))
                .unwrap_or_else(|_| {
                    (0..SPECS.len())
                        .map(|index| missing(index, None, PANIC, &prior))
                        .collect()
                })
            })
            .await
            .unwrap_or_else(|| {
                (0..SPECS.len())
                    .map(|index| missing(index, None, PANIC, &[]))
                    .collect()
            })
    }

    fn collect(&self, probe: Arc<Probe>, prior: &[KnownFolder]) -> Vec<KnownFolder> {
        let mut todo: VecDeque<_> = (0..SPECS.len()).collect();
        let mut paths = vec![None; SPECS.len()];
        let mut rows = vec![None; SPECS.len()];
        let mut pending = HashSet::new();
        let deadline = Instant::now() + self.wait;
        let (send, receive) = mpsc::channel::<(usize, Instant, Event)>();
        loop {
            while let Some(index) = todo.front().copied() {
                if Instant::now() >= deadline {
                    break;
                }
                match self.budget.claim(index) {
                    Claim::Full => break,
                    Claim::Busy => rows[index] = Some(missing(index, None, IN_FLIGHT, prior)),
                    Claim::Slot(slot) => {
                        let send = send.clone();
                        let probe = Arc::clone(&probe);
                        let worker = std::thread::Builder::new()
                            .name("known-folder-probe".into())
                            .spawn(move || {
                                let emit = |value| {
                                    let _ = send.send((index, Instant::now(), value));
                                };
                                let report = |path| emit(Event::Path(path));
                                let result =
                                    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                                        probe(index, &report)
                                    }))
                                    .unwrap_or_else(|_| {
                                        item(index, None, false, false, Some(PANIC.into()))
                                    });
                                // Returning from the batch or closing a dialog does not stop OS
                                // work or release the slot; only the worker owns the slot.
                                drop(slot);
                                emit(Event::Done(result));
                            });
                        if worker.is_ok() {
                            pending.insert(index);
                        } else {
                            rows[index] = Some(missing(index, None, START_FAILED, prior));
                        }
                    }
                }
                todo.pop_front();
            }
            let now = Instant::now();
            let message = match receive.try_recv() {
                Ok(value) => Some(value),
                Err(_) if now < deadline && (!todo.is_empty() || !pending.is_empty()) => receive
                    .recv_timeout(SLOT_RECHECK.min(deadline.saturating_duration_since(now)))
                    .ok(),
                Err(_) => break,
            };
            if let Some((index, sent, event)) = message {
                if matches!(&event, Event::Done(_)) {
                    pending.remove(&index);
                }
                if sent > deadline {
                    continue;
                }
                match event {
                    Event::Path(path) => paths[index] = Some(path),
                    Event::Done(mut row) => {
                        if row.error_code.as_deref() == Some(PANIC) {
                            row = missing(index, paths[index].take(), PANIC, prior);
                        }
                        rows[index] = Some(row);
                    }
                }
            }
        }
        rows.into_iter()
            .enumerate()
            .map(|(index, row)| {
                row.unwrap_or_else(|| missing(index, paths[index].take(), TIMEOUT, prior))
            })
            .collect()
    }
}

fn missing(index: usize, path: Option<String>, code: &str, prior: &[KnownFolder]) -> KnownFolder {
    // A newly resolved registration beats the historical path even if metadata blocked.
    // Never open a path solely because it appeared in a previous successful generation.
    let old = prior.get(index).filter(|row| row.path.is_some());
    let context = if path.is_none() { old } else { None };
    let mut row = item(
        index,
        path.or_else(|| context.and_then(|old| old.path.clone())),
        false,
        false,
        Some(code.to_string()),
    );
    if let Some(old) = context {
        row.stale = true;
        row.captured_at = old.captured_at;
    }
    row
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::thread;

    #[tokio::test]
    async fn coalesced_callers_and_ttl_before_refresh() {
        let service = Arc::new(FolderService::new(
            Duration::from_secs(2),
            Duration::from_secs(2),
        ));
        let calls = Arc::new(AtomicUsize::new(0));
        let release = Arc::new(AtomicBool::new(false));
        let entered = Arc::new(AtomicBool::new(false));
        let probe: Arc<Probe> = {
            let (calls, release, entered) = (calls.clone(), release.clone(), entered.clone());
            Arc::new(move |index, _| {
                calls.fetch_add(1, Ordering::SeqCst);
                entered.store(true, Ordering::SeqCst);
                while !release.load(Ordering::SeqCst) {
                    thread::sleep(Duration::from_millis(1));
                }
                item(index, Some(format!("folder-{index}")), true, true, None)
            })
        };
        let spawn = || {
            let (service, probe) = (service.clone(), probe.clone());
            tokio::spawn(async move { service.get(probe).await })
        };
        let deadline = Instant::now() + Duration::from_secs(1);
        let first = spawn();
        while !entered.load(Ordering::SeqCst) {
            if Instant::now() >= deadline {
                release.store(true, Ordering::SeqCst);
                panic!("probe did not start");
            }
            tokio::task::yield_now().await;
        }
        let peers: Vec<_> = (0..64).map(|_| spawn()).collect();
        while service.sample.waiter_count() != 65 {
            if Instant::now() >= deadline {
                release.store(true, Ordering::SeqCst);
                panic!("caller did not join");
            }
            tokio::task::yield_now().await;
        }
        release.store(true, Ordering::SeqCst);
        let first = first.await.unwrap();
        for peer in peers {
            assert_eq!(peer.await.unwrap(), first);
        }
        assert_eq!(service.get(probe.clone()).await, first);
        assert_eq!(calls.load(Ordering::SeqCst), SPECS.len());
    }

    #[tokio::test]
    async fn hanging_network_metadata_does_not_add_workers_or_delay_other_directories() {
        let service = Arc::new(FolderService::new(
            Duration::ZERO,
            Duration::from_millis(250),
        ));
        let blocked_count = Arc::new(AtomicUsize::new(0));
        let released = Arc::new(AtomicBool::new(false));
        let previously = service
            .get(Arc::new(|index, _| {
                item(index, Some(format!("old-{index}")), true, true, None)
            }))
            .await;
        let probe: Arc<Probe> = {
            let (blocked_count, released) = (blocked_count.clone(), released.clone());
            Arc::new(move |index, report| {
                if index == 1 {
                    blocked_count.fetch_add(1, Ordering::SeqCst);
                    report(r"\\server\new-documents".to_string());
                    while !released.load(Ordering::SeqCst) {
                        thread::sleep(Duration::from_millis(2));
                    }
                }
                item(index, Some(format!("fresh-{index}")), true, true, None)
            })
        };
        let first = service.get(probe.clone()).await;
        let second = service.get(probe.clone()).await;
        released.store(true, Ordering::SeqCst);
        assert_eq!(blocked_count.load(Ordering::SeqCst), 1);
        assert_eq!(first[1].error_code.as_deref(), Some(TIMEOUT));
        assert_eq!(first[1].path.as_deref(), Some(r"\\server\new-documents"));
        assert!(!first[1].available && !first[1].stale);
        assert_eq!(second[1].error_code.as_deref(), Some(IN_FLIGHT));
        assert_eq!(second[1].path, first[1].path);
        assert_eq!(second[1].captured_at, first[1].captured_at);
        assert!(second[1].stale && !second[1].available);
        assert_ne!(second[1].path, previously[1].path);
        for (index, row) in second.iter().enumerate() {
            if index != 1 {
                assert!(row.available);
            }
        }
        let deadline = Instant::now() + Duration::from_secs(1);
        while !service.budget.0.lock().unwrap().is_empty() {
            assert!(Instant::now() < deadline, "worker slot failed to release");
            tokio::task::yield_now().await;
        }
        assert!(service.get(probe).await.iter().all(|row| row.available));
        assert_eq!(blocked_count.load(Ordering::SeqCst), 2);
    }
}
