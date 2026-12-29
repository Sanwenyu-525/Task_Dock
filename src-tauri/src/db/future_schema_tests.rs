//! Future schema must fail closed before writer configuration, including a version
//! committed only in WAL. All files are unique synthetic test fixtures.
use super::*;
use sha2::{Digest, Sha256};
use std::path::PathBuf;

struct SchemaFixture {
    root: PathBuf,
    path: PathBuf,
}

impl SchemaFixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("taskdock-future-schema-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).expect("unique test directory");
        let path = root.join("synthetic.db");
        Self { root, path }
    }
    fn sidecar(&self, suffix: &str) -> PathBuf {
        self.root.join(format!("synthetic.db{suffix}"))
    }
    fn persistent_fingerprint(&self) -> (Option<(usize, Vec<u8>)>, Option<(usize, Vec<u8>)>) {
        fn fingerprint(path: &Path) -> Option<(usize, Vec<u8>)> {
            if path.try_exists().unwrap() {
                let bytes = std::fs::read(path).unwrap();
                Some((bytes.len(), Sha256::digest(&bytes).to_vec()))
            } else {
                None
            }
        }
        (fingerprint(&self.path), fingerprint(&self.sidecar("-wal")))
    }
}
impl Drop for SchemaFixture {
    fn drop(&mut self) {
        // This fixture owns only these exact names; never recursively remove a directory.
        for suffix in ["-wal", "-shm", "-journal", ""] {
            let _ = std::fs::remove_file(self.sidecar(suffix));
        }
        let _ = std::fs::remove_dir(&self.root);
    }
}

fn latest() -> i64 {
    MIGRATIONS.iter().map(|(version, _)| *version).max().unwrap()
}

fn assert_future_rejected(result: AppResult<Db>) {
    assert!(matches!(result, Err(AppError::Unavailable(ref reason))
        if reason.contains(&format!("v{}", latest() + 1))
            && reason.contains(&format!("v{}", latest()))));
}

#[test]
fn future_schema_file_does_not_enter_writer_mode_or_seed() {
    let fixture = SchemaFixture::new();
    {
        let conn = Connection::open(&fixture.path).unwrap();
        conn.execute_batch("CREATE TABLE sentinel(value TEXT); INSERT INTO sentinel VALUES ('synthetic');").unwrap();
        conn.pragma_update(None, "user_version", latest() + 1).unwrap();
    }
    let before = fixture.persistent_fingerprint();
    assert!(before.0.is_some() && before.1.is_none());
    assert_future_rejected(Db::open(&fixture.path));
    assert_eq!(fixture.persistent_fingerprint(), before, "future DB and WAL must not be modified or created");
    let reader = Connection::open_with_flags(&fixture.path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    assert_eq!(reader.query_row("PRAGMA user_version", [], |r| r.get::<_,i64>(0)).unwrap(), latest()+1);
    assert_eq!(reader.query_row("SELECT value FROM sentinel", [], |r|r.get::<_,String>(0)).unwrap(), "synthetic");
}

#[test]
fn future_schema_committed_only_in_wal_is_rejected_without_checkpoint() {
    let fixture = SchemaFixture::new();
    let writer = Connection::open(&fixture.path).unwrap();
    writer.pragma_update(None, "journal_mode", "WAL").unwrap();
    writer.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
    writer.execute_batch("CREATE TABLE sentinel(value TEXT); INSERT INTO sentinel VALUES ('synthetic');").unwrap();
    writer.pragma_update(None, "user_version", latest()).unwrap();
    // This checkpoint is ONLY on the synthetic fixture, establishing an older
    // main-file header. The next committed version remains solely in WAL.
    writer.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);").unwrap();
    writer.pragma_update(None, "user_version", latest()+1).unwrap();
    let file_bytes = std::fs::read(&fixture.path).unwrap();
    assert_eq!(u32::from_be_bytes(file_bytes[60..64].try_into().unwrap()) as i64, latest());
    assert!(std::fs::metadata(fixture.sidecar("-wal")).unwrap().len()>0);
    let before=fixture.persistent_fingerprint();
    assert_future_rejected(Db::open(&fixture.path));
    // Keep the original synthetic connection alive during comparison. Its
    // eventual normal close may checkpoint. Shared-memory read markers are
    // transient SQLite coordination metadata, not durable DB/WAL contents.
    assert_eq!(fixture.persistent_fingerprint(),before,"future version only in WAL must not be checkpointed or overwritten");
    assert_eq!(writer.query_row("PRAGMA user_version",[],|r|r.get::<_,i64>(0)).unwrap(),latest()+1);
}

#[test]
fn new_file_and_supported_old_version_still_open_and_migrate() {
    let fresh=SchemaFixture::new();
    let db=Db::open(&fresh.path).unwrap();
    assert_eq!(db.with_read(|conn|Ok(conn.query_row("PRAGMA user_version",[],|r|r.get::<_,i64>(0))?)).unwrap(),latest());
    drop(db);
    let old=SchemaFixture::new();
    {
        let conn=Connection::open(&old.path).unwrap();
        apply_migrations(&conn,0,&MIGRATIONS[..1]).unwrap();
        assert_eq!(conn.query_row("PRAGMA user_version",[],|r|r.get::<_,i64>(0)).unwrap(),MIGRATIONS[0].0);
    }
    let db=Db::open(&old.path).unwrap();
    assert_eq!(db.with_read(|conn|Ok(conn.query_row("PRAGMA user_version",[],|r|r.get::<_,i64>(0))?)).unwrap(),latest());
}
