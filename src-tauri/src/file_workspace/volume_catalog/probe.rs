use std::collections::{HashSet, VecDeque};
#[cfg(windows)]
use std::sync::OnceLock;
use std::sync::{mpsc, Arc, Mutex};

use super::{Duration, Instant, Probe, VolumeEntry};

const LOCAL_WORKERS: usize = 4;
const REMOTE_WORKERS: usize = 2;
const LOCAL_WAIT: Duration = Duration::from_millis(800);
const REMOTE_WAIT: Duration = Duration::from_millis(500);
const SLOT_RECHECK: Duration = Duration::from_millis(10);

#[derive(Default)]
struct ActiveProbes {
    local: usize,
    remote: usize,
    paths: HashSet<String>,
}

#[derive(Default)]
pub(super) struct ProbeBudget(Mutex<ActiveProbes>);

enum Claim {
    Busy,
    Full,
    Slot(ProbeSlot),
}

struct ProbeSlot {
    budget: Arc<ProbeBudget>,
    key: String,
    remote: bool,
}

impl ProbeBudget {
    fn claim(self: &Arc<Self>, path: &str, remote: bool) -> Claim {
        let key = path.to_lowercase();
        let mut active = self.0.lock().unwrap_or_else(|error| error.into_inner());
        if active.paths.contains(&key) {
            return Claim::Busy;
        }
        let (used, limit) = if remote {
            (&mut active.remote, REMOTE_WORKERS)
        } else {
            (&mut active.local, LOCAL_WORKERS)
        };
        if *used >= limit {
            return Claim::Full;
        }
        *used += 1;
        active.paths.insert(key.clone());
        Claim::Slot(ProbeSlot {
            budget: Arc::clone(self),
            key,
            remote,
        })
    }
}

impl Drop for ProbeSlot {
    fn drop(&mut self) {
        let mut active = self
            .budget
            .0
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        active.paths.remove(&self.key);
        if self.remote {
            active.remote -= 1;
        } else {
            active.local -= 1;
        }
    }
}

#[cfg(windows)]
pub(super) fn budget() -> &'static Arc<ProbeBudget> {
    static BUDGET: OnceLock<Arc<ProbeBudget>> = OnceLock::new();
    BUDGET.get_or_init(|| Arc::new(ProbeBudget::default()))
}

pub(super) struct ProbeResult {
    pub probe: Probe,
    /// Publish verified identity before potentially blocking capacity calls.
    pub identity_path: Option<String>,
    pub drive_type: Option<&'static str>,
}

struct ProbeEvent {
    index: usize,
    sent_at: Instant,
    event: Event,
}

enum Event {
    Identity(Option<String>, &'static str),
    Finished(Probe),
}

type ReportIdentity<'a> = dyn Fn(Option<String>, &'static str) + 'a;
type ProbeOperation = fn(&str, &'static str, &ReportIdentity<'_>) -> Probe;

#[derive(Clone, Copy)]
pub(super) struct WaitLimits {
    local: Duration,
    remote: Duration,
}

impl Default for WaitLimits {
    fn default() -> Self {
        Self {
            local: LOCAL_WAIT,
            remote: REMOTE_WAIT,
        }
    }
}

fn remote_lane(entry: &VolumeEntry) -> bool {
    matches!(entry.drive_type, "remote" | "unclassified")
}

pub(super) fn probe_entries(
    entries: &[VolumeEntry],
    operation: ProbeOperation,
    budget: &Arc<ProbeBudget>,
    waits: WaitLimits,
) -> Vec<ProbeResult> {
    let start = Instant::now();
    let mut queues = [VecDeque::new(), VecDeque::new()];
    let deadlines = [start + waits.local, start + waits.remote];
    for (index, entry) in entries.iter().enumerate() {
        queues[usize::from(remote_lane(entry))].push_back(index);
    }
    let mut results: Vec<_> = entries
        .iter()
        .map(|_| ProbeResult {
            probe: Probe::timeout(),
            identity_path: None,
            drive_type: None,
        })
        .collect();
    let mut pending = HashSet::new();
    let (sender, receiver) = mpsc::channel::<ProbeEvent>();

    loop {
        for (lane, queue) in queues.iter_mut().enumerate() {
            while let Some(index) = queue.front().copied() {
                if Instant::now() >= deadlines[lane] {
                    queue.clear();
                    break;
                }
                let entry = &entries[index];
                match budget.claim(&entry.probe_path, lane == 1) {
                    Claim::Full => break,
                    Claim::Busy => {
                        results[index].probe = Probe::failed("FS_VOLUME_PROBE_IN_FLIGHT");
                    }
                    Claim::Slot(slot) => {
                        let sender = sender.clone();
                        let path = entry.probe_path.clone();
                        let kind = entry.drive_type;
                        // The slot belongs to the worker, not the request. A timeout only stops
                        // waiting; it neither cancels Win32 nor releases that slot/path early.
                        let spawned = std::thread::Builder::new()
                            .name("volume-catalog-probe".into())
                            .spawn(move || {
                                let send = |event| {
                                    let _ = sender.send(ProbeEvent {
                                        index,
                                        sent_at: Instant::now(),
                                        event,
                                    });
                                };
                                let publish = |unc, kind| send(Event::Identity(unc, kind));
                                let result =
                                    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                                        operation(&path, kind, &publish)
                                    }))
                                    .unwrap_or_else(|_| Probe::failed("FS_VOLUME_PROBE_PANIC"));
                                drop(slot);
                                send(Event::Finished(result));
                            });
                        if spawned.is_ok() {
                            pending.insert(index);
                        } else {
                            results[index].probe = Probe::failed("FS_VOLUME_PROBE_SPAWN_FAILED");
                        }
                    }
                }
                queue.pop_front();
            }
        }

        let now = Instant::now();
        let soonest = deadlines
            .iter()
            .enumerate()
            .filter(|(lane, deadline)| {
                now < **deadline
                    && (!queues[*lane].is_empty()
                        || pending
                            .iter()
                            .any(|index| usize::from(remote_lane(&entries[*index])) == *lane))
            })
            .map(|(_, deadline)| *deadline)
            .min();
        // Drain already-produced results even if this request's last wait just expired;
        // the worker's timestamp, not dispatch order, determines whether it was on time.
        let event = match receiver.try_recv() {
            Ok(event) => Some(event),
            Err(_) => soonest.and_then(|deadline| {
                receiver
                    .recv_timeout(SLOT_RECHECK.min(deadline.saturating_duration_since(now)))
                    .ok()
            }),
        };
        if let Some(ProbeEvent {
            index,
            sent_at,
            event,
        }) = event
        {
            let lane = usize::from(remote_lane(&entries[index]));
            let finished = matches!(&event, Event::Finished(_));
            if sent_at <= deadlines[lane] {
                match event {
                    Event::Identity(unc, kind) => {
                        results[index].identity_path = unc;
                        results[index].drive_type = Some(kind);
                    }
                    Event::Finished(probe) => results[index].probe = probe,
                }
            }
            if finished {
                pending.remove(&index);
            }
        } else if soonest.is_none() {
            break;
        }
    }
    results
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn entry(path: &str, drive_type: &'static str) -> VolumeEntry {
        VolumeEntry {
            id: path.into(),
            identity_kind: "temporary",
            mount_paths: vec![],
            mount_paths_error_code: None,
            drive_letters: vec![],
            drive_type,
            probe_path: path.into(),
        }
    }

    #[test]
    fn network_timeouts_keep_paths_and_slots_without_blocking_local_results() {
        static NETWORK_COUNT: AtomicUsize = AtomicUsize::new(0);
        static RELEASE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        fn tester(path: &str, kind: &'static str, report: &ReportIdentity<'_>) -> Probe {
            if kind == "remote" {
                NETWORK_COUNT.fetch_add(1, Ordering::SeqCst);
                report(Some(r"\\server\share".into()), kind);
                while !RELEASE.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(2));
                }
            }
            Probe::failed(if path == "local" {
                "LOCAL_DONE"
            } else {
                "REMOTE_DONE"
            })
        }
        let budget = Arc::new(ProbeBudget::default());
        let items = [
            entry("r1", "remote"),
            entry("r2", "remote"),
            entry("r3", "remote"),
            entry("local", "fixed"),
        ];
        let waits = WaitLimits {
            local: Duration::from_secs(1),
            remote: Duration::from_millis(150),
        };
        let first = probe_entries(&items, tester, &budget, waits);
        // Unblock workers before asserting (avoid a test permanently pinning a failing worker).
        let second = probe_entries(&items, tester, &budget, waits);
        RELEASE.store(true, Ordering::SeqCst);
        assert_eq!(NETWORK_COUNT.load(Ordering::SeqCst), REMOTE_WORKERS);
        assert_eq!(first[0].identity_path.as_deref(), Some(r"\\server\share"));
        assert_eq!(
            first[0].probe.error_code.as_deref(),
            Some("FS_VOLUME_TIMEOUT")
        );
        assert_eq!(
            second[0].probe.error_code.as_deref(),
            Some("FS_VOLUME_PROBE_IN_FLIGHT")
        );
        assert_eq!(
            second[2].probe.error_code.as_deref(),
            Some("FS_VOLUME_TIMEOUT")
        );
        assert_eq!(second[3].probe.error_code.as_deref(), Some("LOCAL_DONE"));
        for _ in 0..100 {
            if budget.0.lock().unwrap().paths.is_empty() {
                return;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        panic!("completed probes did not return their slots");
    }

    #[test]
    fn local_lane_is_bounded_independently() {
        let budget = Arc::new(ProbeBudget::default());
        let local: Vec<_> = (0..LOCAL_WORKERS)
            .map(|i| match budget.claim(&format!("local-{i}"), false) {
                Claim::Slot(slot) => slot,
                _ => panic!("local capacity not available"),
            })
            .collect();
        assert!(matches!(budget.claim("overflow", false), Claim::Full));
        assert!(matches!(budget.claim("LOCAL-0", false), Claim::Busy));
        assert!(matches!(budget.claim("network", true), Claim::Slot(_)));
        drop(local);
        assert!(matches!(budget.claim("overflow", false), Claim::Slot(_)));
    }
}
