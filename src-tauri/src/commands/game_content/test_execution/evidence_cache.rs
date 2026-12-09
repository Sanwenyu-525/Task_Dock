//! The cache contains file observations only. A current, safely opened handle must match its identity.
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex};
use std::time::{Duration, Instant};

use super::files::{ArtifactObservation, ArtifactReadError, PreparedArtifact};

const CACHE_LIFETIME: Duration = Duration::from_secs(120);
const MAX_CACHE_ENTRIES: usize = 128;
const MAX_HASHES: usize = 2;
const WAIT_LIMIT: Duration = Duration::from_secs(65);

#[derive(Clone)]
pub(super) struct FileCheck {
    pub id: String,
    pub checked_at: String,
    pub sha256: Option<String>,
    pub failure: Option<(&'static str, String)>,
    finished: Instant,
}

impl FileCheck {
    fn new(sha256: Option<String>, failure: Option<(&'static str, String)>) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            checked_at: crate::agents::now_iso(),
            sha256,
            failure,
            finished: Instant::now(),
        }
    }

    pub fn failed(error: ArtifactReadError) -> Self {
        Self::new(None, Some((error.status, error.error.user_message())))
    }

    fn blocked(message: &str) -> Self {
        Self::new(None, Some(("blocked", message.into())))
    }

    fn fresh(&self) -> bool {
        self.sha256.is_some() && self.finished.elapsed() < CACHE_LIFETIME
    }
}

#[derive(Default)]
struct CheckJob {
    value: Mutex<Option<FileCheck>>,
    ready: Condvar,
    cancelled: AtomicBool,
}

static CACHE: LazyLock<Mutex<HashMap<String, Arc<CheckJob>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub(super) fn cached(identity: &str) -> Option<FileCheck> {
    let job = CACHE.lock().unwrap().get(identity).cloned()?;
    let result = job.value.lock().unwrap().clone();
    result.filter(FileCheck::fresh)
}

pub(super) enum ArtifactHold {
    Current(PreparedArtifact),
    Read(ArtifactObservation),
}

impl ArtifactHold {
    pub(super) fn ensure_current(&self, root: &str, path: &str) -> Result<(), ArtifactReadError> {
        match self {
            Self::Current(file) => file.ensure_current(root, path),
            Self::Read(file) => file.ensure_current(root, path),
        }
    }
}

/// Wait and hash outside the database. Parallel callers of the same identity join one observation.
pub(super) fn check_until(
    file: PreparedArtifact,
    force: bool,
    deadline: Instant,
) -> (FileCheck, Option<ArtifactHold>) {
    check_bounded(file, force, deadline, || {})
}

#[cfg(test)]
fn check(file: PreparedArtifact, force: bool) -> (FileCheck, Option<ArtifactHold>) {
    check_with(file, force, || {})
}

#[cfg(test)]
fn check_with(
    file: PreparedArtifact,
    force: bool,
    before_read: impl FnOnce(),
) -> (FileCheck, Option<ArtifactHold>) {
    check_bounded(file, force, Instant::now() + WAIT_LIMIT, before_read)
}

fn check_bounded(
    file: PreparedArtifact,
    force: bool,
    deadline: Instant,
    before_read: impl FnOnce(),
) -> (FileCheck, Option<ArtifactHold>) {
    let (job, leader) = {
        let mut cache = CACHE.lock().unwrap();
        let existing = cache.get(&file.identity).filter(|job| {
            job.value
                .lock()
                .unwrap()
                .as_ref()
                .is_none_or(|result| file.reusable && !force && result.fresh())
        });
        if let Some(job) = existing {
            (Arc::clone(job), false)
        } else {
            if Instant::now() >= deadline {
                return (
                    FileCheck::blocked("本次复核已达时限，请单独重新检查此产物"),
                    None,
                );
            }
            if cache
                .values()
                .filter(|job| job.value.lock().unwrap().is_none())
                .count()
                >= MAX_HASHES
            {
                return (
                    FileCheck::blocked("本机产物复核已达到并发上限，请稍后重试"),
                    None,
                );
            }
            make_room(&mut cache);
            let job = Arc::new(CheckJob::default());
            cache.insert(file.identity.clone(), Arc::clone(&job));
            (job, true)
        }
    };

    if leader {
        before_read();
        let (result, hold) = match file.observe_until(&job.cancelled, deadline) {
            Ok(_) if job.cancelled.load(Ordering::Relaxed) => {
                (FileCheck::blocked("产物复核已取消，请重新检查"), None)
            }
            Ok(observed) => (
                FileCheck::new(Some(observed.sha256.clone()), None),
                Some(ArtifactHold::Read(observed)),
            ),
            Err(error) => (FileCheck::failed(error), None),
        };
        *job.value.lock().unwrap() = Some(result.clone());
        job.ready.notify_all();
        (result, hold)
    } else {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let (value, _) = job
            .ready
            .wait_timeout_while(
                job.value.lock().unwrap(),
                remaining.min(WAIT_LIMIT),
                |value| value.is_none(),
            )
            .unwrap();
        match value.as_ref() {
            Some(result) if result.sha256.is_some() => {
                (result.clone(), Some(ArtifactHold::Current(file)))
            }
            Some(result) => (result.clone(), None),
            None => (FileCheck::blocked("等待同一产物复核超时，请稍后重试"), None),
        }
    }
}

#[cfg(test)]
#[path = "evidence_cache_tests.rs"]
mod tests;

fn make_room(cache: &mut HashMap<String, Arc<CheckJob>>) {
    if cache.len() < MAX_CACHE_ENTRIES {
        return;
    }
    let oldest = cache
        .iter()
        .filter_map(|(key, job)| {
            job.value
                .lock()
                .unwrap()
                .as_ref()
                .map(|value| (key, value.finished))
        })
        .min_by_key(|(_, finished)| *finished)
        .map(|(key, _)| key.clone());
    if let Some(key) = oldest {
        cache.remove(&key);
    }
}

pub(super) fn remember_execution(observation: &ArtifactObservation, completed_at: &str) {
    if !observation.reusable {
        return;
    }
    let mut value = FileCheck::new(Some(observation.sha256.clone()), None);
    value.checked_at = completed_at.into();
    let mut cache = CACHE.lock().unwrap();
    if cache
        .get(&observation.identity)
        .is_some_and(|job| job.value.lock().unwrap().is_none())
    {
        return;
    }
    make_room(&mut cache);
    cache.insert(
        observation.identity.clone(),
        Arc::new(CheckJob {
            value: Mutex::new(Some(value)),
            ..CheckJob::default()
        }),
    );
}
