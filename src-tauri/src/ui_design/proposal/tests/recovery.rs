use super::*;
use std::fs;

#[test]
fn broken_staged_image_cannot_renew_or_publish_a_partially_claimed_version() {
    let _serial = crate::ui_design::tests::TEST_SERIAL.lock().unwrap();
    let fixture = Fixture::new();
    let store = fixture.store();
    let db = Db::open_in_memory().unwrap();
    let service = DesignProposalService::new(&db, &store);
    let sid = make_session(&service, None).session.id;
    let first = store
        .stage_preview(&db, None, &sid, &Uuid::new_v4().to_string(), specimen())
        .unwrap();
    let upload = Uuid::new_v4().to_string();
    let second = store
        .stage_preview(&db, None, &sid, &upload, specimen())
        .unwrap();
    let path = store.directory.join(format!("{}.png", second.id));
    let original = fs::read(&path).unwrap();
    let request = Uuid::new_v4().to_string();
    let commit = || {
        let mut input = version_content();
        input.preview_ids = vec![first.id.clone(), second.id.clone()];
        service.write_with_receipt(
            None,
            Some(&request),
            Action::CreateScheme {
                session_id: sid.clone(),
                expected_revision: 1,
                input,
            },
        )
    };

    let conn = store.open(true).unwrap().unwrap();
    let expires = chrono::Utc::now().timestamp() + 3600;
    conn.execute(
        "UPDATE design_preview_staging SET expires_at=?1 WHERE upload_id=?2",
        params![expires, upload],
    )
    .unwrap();
    // The second failure keeps the same file size, so metadata alone cannot detect it.
    for replaced in [false, true] {
        if replaced {
            fs::write(&path, vec![0u8; original.len()]).unwrap();
        } else {
            fs::remove_file(&path).unwrap();
        }
        assert!(matches!(
            store.stage_preview(&db, None, &sid, &upload, specimen()),
            Err(AppError::NotFound(_))
        ));
        assert!(matches!(commit(), Err(AppError::NotFound(_))));
        let unchanged: bool = conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM design_preview_staging WHERE state='staged')=2
                AND (SELECT expires_at FROM design_preview_staging WHERE upload_id=?1)=?2
                AND NOT EXISTS(SELECT 1 FROM design_version_receipts)
                AND NOT EXISTS(SELECT 1 FROM design_previews)",
                params![upload, expires],
                |r| r.get(0),
            )
            .unwrap();
        assert!(unchanged);
        let current = detail(&conn, "", &sid).unwrap();
        assert_eq!(current.session.revision, 1);
        assert!(current.schemes.is_empty() && current.versions.is_empty());
    }
    fs::write(&path, original).unwrap();
    let result = get_detail(commit().unwrap());
    assert_eq!(result.versions.len(), 1);
    assert_eq!(result.versions[0].preview_ids, [first.id, second.id]);
    assert_eq!(result.session.revision, 2);
}
