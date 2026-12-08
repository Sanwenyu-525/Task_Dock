use super::super::files::prepare_artifact;
use super::*;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Barrier};
use std::thread;

// Serialize this module's bounded-cache cases; the concurrency case creates its own real threads.
static SERIAL: Mutex<()> = Mutex::new(());

struct CachedFile {
    root: PathBuf,
    path: PathBuf,
    identities: Mutex<Vec<String>>,
}

impl CachedFile {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("taskdock-g02-cache-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("candidate.bin");
        std::fs::write(&path, b"cache candidate A").unwrap();
        Self {
            root,
            path,
            identities: Mutex::new(Vec::new()),
        }
    }

    fn prepare(&self) -> PreparedArtifact {
        let prepared =
            prepare_artifact(self.root.to_str().unwrap(), self.path.to_str().unwrap()).unwrap();
        self.identities
            .lock()
            .unwrap()
            .push(prepared.identity.clone());
        prepared
    }
}

impl Drop for CachedFile {
    fn drop(&mut self) {
        // A fixture may have several identities after real file edits. Never clear other tests.
        let identities = self.identities.lock().unwrap();
        let mut cache = CACHE.lock().unwrap();
        for identity in identities.iter() {
            cache.remove(identity);
        }
        drop(cache);
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn counted(
    file: PreparedArtifact,
    force: bool,
    reads: &AtomicUsize,
) -> (FileCheck, Option<ArtifactHold>) {
    check_with(file, force, || {
        reads.fetch_add(1, Ordering::SeqCst);
    })
}

fn wait_for_joiners(identity: &str, followers: usize) -> bool {
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        let joined = CACHE.lock().unwrap().get(identity).is_some_and(|job| {
            // One Arc in CACHE, one in the leader, and one held by each blocked follower.
            Arc::strong_count(job) >= followers + 2 && job.value.lock().unwrap().is_none()
        });
        if joined {
            return true;
        }
        thread::yield_now();
    }
    false
}

#[test]
fn concurrent_same_identity_checks_share_one_real_hash_and_observation_id() {
    let _serial = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
    const FOLLOWERS: usize = 3;
    let f = CachedFile::new();
    let leader_file = f.prepare();
    let identity = leader_file.identity.clone();
    let follower_files: Vec<_> = (0..FOLLOWERS).map(|_| f.prepare()).collect();
    let reads = Arc::new(AtomicUsize::new(0));
    let release = Arc::new(Barrier::new(2));
    let (entered_tx, entered_rx) = mpsc::channel();
    let leader_reads = Arc::clone(&reads);
    let leader_release = Arc::clone(&release);
    let leader = thread::spawn(move || {
        check_with(leader_file, false, || {
            leader_reads.fetch_add(1, Ordering::SeqCst);
            entered_tx.send(()).unwrap();
            leader_release.wait();
        })
    });
    entered_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("leader must enter the real SHA path");
    let start_followers = Arc::new(Barrier::new(FOLLOWERS + 1));
    let followers: Vec<_> = follower_files
        .into_iter()
        .map(|file| {
            let start = Arc::clone(&start_followers);
            let reads = Arc::clone(&reads);
            thread::spawn(move || {
                start.wait();
                counted(file, false, &reads)
            })
        })
        .collect();
    start_followers.wait();
    let joined_while_pending = wait_for_joiners(&identity, FOLLOWERS);
    // Always release the leader before assertions, so a regression cannot strand a worker.
    release.wait();
    let (first, first_hold) = leader.join().unwrap();
    let results: Vec<_> = followers
        .into_iter()
        .map(|thread| thread.join().unwrap())
        .collect();
    assert!(
        joined_while_pending,
        "followers must join the pending job, not merely hit a completed cache entry"
    );
    assert_eq!(reads.load(Ordering::SeqCst), 1);
    assert!(first.failure.is_none());
    assert_eq!(
        first.sha256.as_deref(),
        Some(format!("{:x}", Sha256::digest(b"cache candidate A")).as_str())
    );
    assert!(first_hold.is_some());
    for (result, hold) in &results {
        assert_eq!(result.id, first.id);
        assert_eq!(result.checked_at, first.checked_at);
        assert_eq!(result.sha256, first.sha256);
        assert!(result.failure.is_none());
        hold.as_ref()
            .expect("a joined successful check must retain its current handle")
            .ensure_current(f.root.to_str().unwrap(), f.path.to_str().unwrap())
            .unwrap();
    }
}

#[test]
fn ordinary_cache_hits_preserve_check_time_and_force_creates_a_new_observation() {
    let _serial = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
    let f = CachedFile::new();
    let reads = AtomicUsize::new(0);
    let (first, first_hold) = counted(f.prepare(), false, &reads);
    assert!(first.failure.is_none());
    drop(first_hold);
    let (hit, hit_hold) = counted(f.prepare(), false, &reads);
    assert_eq!(reads.load(Ordering::SeqCst), 1);
    assert_eq!(hit.id, first.id);
    assert_eq!(
        hit.checked_at, first.checked_at,
        "a cache hit must not invent a new verification time"
    );
    assert_eq!(hit.sha256, first.sha256);
    drop(hit_hold);
    let (forced, forced_hold) = counted(f.prepare(), true, &reads);
    assert_eq!(reads.load(Ordering::SeqCst), 2);
    assert_ne!(forced.id, first.id);
    assert_eq!(forced.sha256, first.sha256);
    assert!(forced.failure.is_none());
    assert!(forced_hold.is_some());
}

#[test]
fn equal_length_preserved_mtime_edits_cannot_reuse_the_old_observed_digest() {
    let _serial = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
    let f = CachedFile::new();
    let reads = AtomicUsize::new(0);
    let prepared = f.prepare();
    let old_identity = prepared.identity.clone();
    let (first, hold) = counted(prepared, false, &reads);
    assert!(first.failure.is_none());
    drop(hold);
    let metadata = std::fs::metadata(&f.path).unwrap();
    let timestamp = metadata.modified().unwrap();
    std::fs::write(&f.path, b"cache candidate B").unwrap();
    std::fs::File::options()
        .write(true)
        .open(&f.path)
        .unwrap()
        .set_modified(timestamp)
        .unwrap();
    let current_metadata = std::fs::metadata(&f.path).unwrap();
    assert_eq!(current_metadata.len(), metadata.len());
    assert_eq!(current_metadata.modified().unwrap(), timestamp);
    let changed_file = f.prepare();
    assert_ne!(changed_file.identity, old_identity);
    let (changed, changed_hold) = counted(changed_file, false, &reads);
    assert_eq!(reads.load(Ordering::SeqCst), 2);
    assert_ne!(changed.id, first.id);
    assert_ne!(changed.sha256, first.sha256);
    assert_eq!(
        changed.sha256,
        Some(format!("{:x}", Sha256::digest(b"cache candidate B")))
    );
    assert!(changed.failure.is_none());
    drop(changed_hold);
    std::fs::write(&f.path, b"cache candidate A").unwrap();
    let (restored, restored_hold) = counted(f.prepare(), false, &reads);
    assert_eq!(reads.load(Ordering::SeqCst), 3);
    assert_eq!(restored.sha256, first.sha256);
    assert_ne!(restored.id, first.id);
    assert!(restored_hold.is_some());
}

#[test]
fn an_expired_entry_requires_a_new_real_hash_without_touching_unrelated_entries() {
    let _serial = SERIAL.lock().unwrap_or_else(|error| error.into_inner());
    let f = CachedFile::new();
    let reads = AtomicUsize::new(0);
    let prepared = f.prepare();
    let identity = prepared.identity.clone();
    let (first, hold) = counted(prepared, false, &reads);
    assert!(first.failure.is_none());
    drop(hold);
    {
        let cache = CACHE.lock().unwrap();
        let job = cache
            .get(&identity)
            .expect("this fixture's observation must be cached");
        job.value.lock().unwrap().as_mut().unwrap().finished =
            Instant::now() - CACHE_LIFETIME - Duration::from_secs(1);
    }
    assert!(cached(&identity).is_none());
    let (fresh, fresh_hold) = counted(f.prepare(), false, &reads);
    assert_eq!(reads.load(Ordering::SeqCst), 2);
    assert_ne!(fresh.id, first.id);
    assert_eq!(fresh.sha256, first.sha256);
    assert!(fresh_hold.is_some());
}
