use super::*;

#[test]
fn v132_preserves_legacy_rows_and_unique_keys_are_scoped_to_device() {
    let base = std::env::temp_dir().join(format!("taskdock-upload-migration-{}", Uuid::new_v4()));
    fs::create_dir_all(&base).unwrap();
    let path = base.join("db.sqlite");
    let conn = rusqlite::Connection::open(&path).unwrap();
    let old = crate::db::migrations_for_test()
        .iter()
        .copied()
        .filter(|(version, _)| *version <= 131)
        .collect::<Vec<_>>();
    crate::db::apply_migrations(&conn, 0, &old).unwrap();
    conn.execute(
        "INSERT INTO mobile_files
        (id,device_id,direction,name,size,status,chunk_size,chunks,created_at,updated_at)
        VALUES ('legacy','device-1','to_desktop','old.bin',8,'pending',196608,1,'now','now')",
        [],
    )
    .unwrap();
    drop(conn);
    let db = Db::open(&path).unwrap();
    let root = base.join("mobile_files");
    assert!(load_file(&db, "legacy")
        .unwrap()
        .client_transfer_id
        .is_none());
    let a = create_upload_idempotent(&db, &root, "device-1", "a", 8, "same-key").unwrap();
    let b = create_upload_idempotent(&db, &root, "device-2", "a", 8, "same-key").unwrap();
    assert_ne!(a.id, b.id);
    let duplicate = db.with_conn(|conn| {
        conn.execute(
            "UPDATE mobile_files SET client_transfer_id='same-key' WHERE id='legacy'",
            [],
        )?;
        Ok(())
    });
    assert!(duplicate.is_err());
    assert_eq!(list_all(&db).unwrap().len(), 3);
    drop(db);
    let _ = fs::remove_dir_all(base);
}
