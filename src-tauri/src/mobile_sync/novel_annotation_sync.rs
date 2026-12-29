//! Ordinary, editable annotations. Separate from frozen mobile intake.
use super::*;

const ENTITY: &str = "novel_annotation";
const KEYS: [&str; 8] = [
    "projectId",
    "chapterId",
    "paragraphIndex",
    "excerpt",
    "note",
    "anchorHash",
    "chapterHash",
    "timestamp",
];

pub const MIGRATION_176: (i64, &str) = (
    176,
    r#"
CREATE TABLE novel_annotations (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  fields_json TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision > 0),
  deleted INTEGER NOT NULL CHECK(deleted IN (0,1)),
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_novel_annotation_scope ON novel_annotations(project_id, chapter_id, deleted, revision);
CREATE TABLE novel_annotation_receipts (
  op_id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL,
  digest TEXT NOT NULL
);
"#,
);

// Semantic database fence only: historical JSON and v1 operation receipts
// remain byte-for-byte unchanged. An older binary's eight-key UPSERT must not
// silently erase an explicit type. Ordinary deletion can still tombstone the
// same typed fields. The authorized snapshot restore path is handled below.
const KIND_GUARD_SQL: &str = r#"CREATE TRIGGER novel_annotation_kind_immutable
BEFORE UPDATE OF fields_json ON novel_annotations
WHEN CASE WHEN json_valid(OLD.fields_json) THEN
    CASE WHEN json_extract(OLD.fields_json,'$.kind') IN ('annotation','excerpt') THEN
        CASE WHEN json_valid(NEW.fields_json) THEN
            json_extract(NEW.fields_json,'$.kind') IS NOT json_extract(OLD.fields_json,'$.kind')
        ELSE 1 END
    ELSE 0 END
ELSE 0 END
BEGIN SELECT RAISE(ABORT,'explicit annotation kind cannot be changed or omitted'); END;"#;
pub const MIGRATION_185: (i64,&str)=(185,KIND_GUARD_SQL);

pub(crate) fn annotation_kind_version(conn:&Connection)->AppResult<Option<u32>>{
    let version:i64=conn.query_row("PRAGMA user_version",[],|r|r.get(0))?;
    if version<185{return Ok(None);}
    let installed:Option<String>=conn.query_row(
        "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='novel_annotation_kind_immutable' AND tbl_name='novel_annotations'",
        [],|r|r.get(0),
    ).optional()?;
    let normalize=|sql:&str|sql.trim().trim_end_matches(';').split_ascii_whitespace().collect::<Vec<_>>().join(" ");
    Ok(installed.filter(|sql|normalize(sql)==normalize(KIND_GUARD_SQL)).map(|_|2))
}

/// Absent is legacy (not an explicitly chosen intent); null or unknown is
/// malformed. Do not turn a note's contents into a persisted intent.
pub(crate) fn parse_annotation_kind(fields:&Map<String,Value>)->Result<Option<&'static str>,()>{
    match fields.get("kind"){
        None=>Ok(None),
        Some(value) if value.as_str()==Some("annotation")=>Ok(Some("annotation")),
        Some(value) if value.as_str()==Some("excerpt")=>Ok(Some("excerpt")),
        _=>Err(()),
    }
}

fn canonical_uuid(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|value| !value.is_nil() && value.to_string() == id)
}

fn bounded_str<'a>(fields: &'a Map<String, Value>, key: &str, max: usize) -> Option<&'a str> {
    fields
        .get(key)?
        .as_str()
        .filter(|value| value.chars().count() <= max)
}

fn hash_valid(value: Option<&Value>) -> bool {
    match value {
        Some(Value::Null) => true,
        Some(Value::String(s)) => {
            s.len() == 64
                && s.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        }
        _ => false,
    }
}

fn valid(op: &SyncOp) -> bool {
    let f = &op.patch;
    canonical_uuid(&op.id)
        && canonical_uuid(&op.op_id)
        && op.base_rev >= 0
        && op.base_fields.is_empty()
        && match parse_annotation_kind(f){
            Ok(None)=>f.len()==KEYS.len(),
            Ok(Some(_))=>f.len()==KEYS.len()+1,
            Err(())=>false,
        }
        && KEYS.iter().all(|k| f.contains_key(*k))
        && ["projectId", "chapterId"]
            .iter()
            .all(|k| bounded_str(f, k, 120).is_some_and(|s| !s.trim().is_empty() && s == s.trim()))
        && f.get("paragraphIndex")
            .and_then(Value::as_i64)
            .is_some_and(|v| (0..=1_000_000).contains(&v))
        // The mobile wire parser measures JavaScript UTF-16 code units, not
        // Unicode scalar values. Preserve exact text (including whitespace);
        // only an empty excerpt is invalid. This also gates portable restores,
        // so malformed snapshots fail closed instead of poisoning a pull cursor.
        && f.get("excerpt")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty() && s.encode_utf16().count() <= 120)
        && f.get("note")
            .and_then(Value::as_str)
            .is_some_and(|s| s.encode_utf16().count() <= 500)
        && hash_valid(f.get("anchorHash"))
        && hash_valid(f.get("chapterHash"))
        && f.get("timestamp")
            .and_then(Value::as_i64)
            .is_some_and(|v| v > 0 && v <= 9_007_199_254_740_991)
}

fn digest(device_id: &str, op: &SyncOp) -> String {
    // Explicit field order independent of JSON input map order.
    let payload = json!([
        device_id,
        op.entity,
        op.id,
        op.base_rev,
        op.deleted,
        KEYS.iter().map(|key| &op.patch[*key]).collect::<Vec<_>>()
    ]);
    // Keep the exact v1 digest of already frozen/committed eight-key operations.
    // Typed requests deliberately use a separately versioned, kind-bound digest.
    let payload=match parse_annotation_kind(&op.patch){
        Ok(Some(kind))=>json!(["novel-annotation-kind-v2",payload,kind]),
        _=>payload,
    };
    format!("{:x}", sha2::Sha256::digest(payload.to_string().as_bytes()))
}

pub(crate) fn owns_receipt(conn: &Connection, op_id: &str) -> AppResult<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_annotation_receipts WHERE op_id=?1)",
        [op_id],
        |row| row.get(0),
    )?)
}

pub(crate) fn load_change(conn: &Connection, id: &str) -> AppResult<Option<SyncChange>> {
    let raw: Option<(String, i64, bool, i64)> = conn
        .query_row(
            "SELECT fields_json,revision,deleted,updated_at FROM novel_annotations WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    raw.map(|(fields, rev, deleted, updated_at)| {
        let fields = serde_json::from_str(&fields)
            .map_err(|_| AppError::Validation("批注持久记录损坏".into()))?;
        Ok(SyncChange {
            entity: ENTITY.into(),
            id: id.into(),
            rev,
            deleted,
            fields,
            updated_at,
        })
    })
    .transpose()
}

pub(crate) fn list(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
) -> AppResult<Vec<SyncChange>> {
    let mut stmt = conn.prepare("SELECT id FROM novel_annotations WHERE project_id=?1 AND chapter_id=?2 AND deleted=0 ORDER BY revision,id")?;
    let ids = stmt
        .query_map(params![project_id, chapter_id], |r| r.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    let mut rows = Vec::with_capacity(ids.len());
    for id in ids {
        if let Some(row) = load_change(conn, &id)? {
            rows.push(row);
        }
    }
    Ok(rows)
}

pub(crate) fn apply(
    conn: &Connection,
    device_id: &str,
    op: &SyncOp,
    ack: &mut Vec<String>,
    conflicts: &mut Vec<SyncConflict>,
) -> AppResult<()> {
    if !valid(op) {
        conflicts.push(conflict(op, "invalid_patch", None));
        return Ok(());
    }
    let kind=parse_annotation_kind(&op.patch).map_err(|_|AppError::Validation("批注类型无效".into()))?;
    if kind.is_some() && annotation_kind_version(conn)?!=Some(2){
        conflicts.push(conflict(op,"invalid_patch",None));
        return Ok(());
    }
    let digest = digest(device_id, op);
    let receipt: Option<(String, String)> = conn
        .query_row(
            "SELECT device_id,digest FROM novel_annotation_receipts WHERE op_id=?1",
            [&op.op_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if let Some((owner, previous)) = receipt {
        if owner != device_id {
            conflicts.push(conflict(op, "permission_denied", None));
        } else if previous != digest {
            conflicts.push(conflict(op, "invalid_patch", None));
        } else {
            ack_op(conn, device_id, op, ack)?;
        }
        return Ok(());
    }
    let occupied: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sync_ops WHERE op_id=?1 UNION ALL SELECT 1 FROM novel_mobile_submission_owners WHERE submission_id=?1 UNION ALL SELECT 1 FROM novel_draft_inbox WHERE id=?1 UNION ALL SELECT 1 FROM novel_mobile_intake WHERE id=?1)",
        [&op.op_id], |r| r.get(0))?;
    if occupied {
        conflicts.push(conflict(op, "invalid_patch", None));
        return Ok(());
    }

    let project = op.patch["projectId"].as_str().unwrap();
    let chapter = op.patch["chapterId"].as_str().unwrap();
    let existing = load_change(conn, &op.id)?;
    if let Some(row) = &existing {
        if row.fields["projectId"] != op.patch["projectId"]
            || row.fields["chapterId"] != op.patch["chapterId"]
        {
            conflicts.push(conflict(op, "permission_denied", None));
            return Ok(());
        }
    }
    let scope: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM workspace_projects WHERE id=?1 AND kind='novel' AND status='active')",
        [project], |r| r.get(0))?;
    if !scope {
        conflicts.push(conflict(op, "permission_denied", None));
        return Ok(());
    }
    if existing.is_none() {
        let active: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM novel_active_chapters WHERE project_id=?1 AND id=?2)",
            params![project, chapter],
            |r| r.get(0),
        )?;
        if !active {
            conflicts.push(conflict(op, "permission_denied", None));
            return Ok(());
        }
    }
    if existing.as_ref().is_some_and(|r| r.deleted)
        || existing.as_ref().map(|r| r.rev).unwrap_or(0) != op.base_rev
        || (existing.is_none() && op.deleted)
    {
        conflicts.push(conflict(op, "stale_revision", existing));
        return Ok(());
    }

    if let Some(row)=&existing {
        // A legacy client may have displayed an excerpt with a thought as a
        // modification annotation. Do not guess what a new eight-key write
        // meant, or allow a typed row's intent to be changed implicitly.
        // Exact committed v1 receipts, current scope and CAS were checked above.
        let previous_kind=row.fields.as_object().ok_or(()).and_then(parse_annotation_kind);
        if previous_kind.is_err() || previous_kind.is_ok_and(|previous|previous.is_some()&&previous!=kind){
            conflicts.push(conflict(op,"invalid_patch",existing.clone()));
            return Ok(());
        }
    }

    // All writes are under the enclosing push transaction. The authoritative revision is the inserted seq.
    conn.execute(
        "INSERT INTO sync_changes(entity,id,deleted,changed_at) VALUES (?1,?2,?3,?4)",
        params![ENTITY, op.id, op.deleted, now_iso()],
    )?;
    let rev = conn.last_insert_rowid();
    let fields = Value::Object(op.patch.clone()).to_string();
    conn.execute(
        "INSERT INTO novel_annotations(id,project_id,chapter_id,fields_json,revision,deleted,updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7)
         ON CONFLICT(id) DO UPDATE SET fields_json=excluded.fields_json,revision=excluded.revision,deleted=excluded.deleted,updated_at=excluded.updated_at",
         params![op.id,project,chapter,fields,rev,op.deleted,now_ms()])?;
    conn.execute(
        "INSERT INTO novel_annotation_receipts(op_id,device_id,digest) VALUES (?1,?2,?3)",
        params![op.op_id, device_id, digest],
    )?;
    ack_op(conn, device_id, op, ack)
}

/// Restore ordinary annotations using local revisions, preserving missing-section
/// legacy backups and emitting durable tombstones for omitted records.
pub(crate) fn restore_snapshot(
    conn: &Connection,
    rows: Option<&[Map<String, Value>]>,
) -> AppResult<()> {
    restore_snapshot_inner(conn, rows, false)
}

/// Local failure rollback is an exact original annotation set, not a portable
/// replacement. The original pre-backup includes all live rows and tombstones.
/// Never retain private imported text from a failed import as a new tombstone.
pub(crate) fn restore_rollback_snapshot(
    conn: &Connection,
    rows: Option<&[Map<String, Value>]>,
) -> AppResult<()> {
    if rows.is_none() && conn.query_row("SELECT EXISTS(SELECT 1 FROM novel_annotations)", [], |r| r.get::<_, bool>(0))? {
        return Err(AppError::Validation("恢复前批注快照缺失，无法安全判断原记录；恢复副本仍保留".into()));
    }
    restore_snapshot_inner(conn, rows, true)
}

fn restore_snapshot_inner(
    conn: &Connection,
    rows: Option<&[Map<String, Value>]>,
    authoritative_rollback: bool,
) -> AppResult<()> {
    if conn.is_autocommit(){
        return Err(AppError::Validation("批注恢复必须在官方恢复事务中执行".into()));
    }
    if let Some(rows) = rows {
        let mut incoming = std::collections::HashSet::new();
        for record in rows {
            let invalid = || AppError::Validation("备份批注记录无效".into());
            let id = record
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(invalid)?;
            if !incoming.insert(id.to_string()) {
                return Err(invalid());
            }
            let raw = record
                .get("fields_json")
                .and_then(Value::as_str)
                .ok_or_else(invalid)?;
            let fields: Map<String, Value> = serde_json::from_str(raw).map_err(|_| invalid())?;
            let deleted = match record.get("deleted").and_then(Value::as_i64) {
                Some(0) => false,
                Some(1) => true,
                _ => return Err(invalid()),
            };
            let op = SyncOp {
                op_id: Uuid::new_v4().to_string(),
                entity: ENTITY.into(),
                id: id.into(),
                base_rev: 0,
                patch: fields,
                deleted,
                base_fields: Map::new(),
            };
            if !valid(&op)
                || record.get("project_id") != op.patch.get("projectId")
                || record.get("chapter_id") != op.patch.get("chapterId")
            {
                return Err(invalid());
            }
            // Historical weak references may be absent, but any existing
            // project/chapter identity must agree with the restored snapshot.
            let mismatched: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM workspace_projects WHERE id=?1 AND kind<>'novel'
                 UNION ALL SELECT 1 FROM novel_chapters WHERE id=?2 AND project_id<>?1)",
                params![
                    op.patch["projectId"].as_str(),
                    op.patch["chapterId"].as_str()
                ],
                |r| r.get(0),
            )?;
            if mismatched {
                return Err(AppError::Validation(
                    "备份批注来源与现有作品或章节不一致".into(),
                ));
            }
            let kind=parse_annotation_kind(&op.patch).map_err(|_|invalid())?;
            if kind.is_some() && annotation_kind_version(conn)?!=Some(2){
                return Err(AppError::Validation("当前数据库缺少批注类型保护，不能恢复显式类型".into()));
            }
            let mut revision=1;
            if let Some(existing) = load_change(conn, id)? {
                if existing.fields["projectId"] != op.patch["projectId"]
                    || existing.fields["chapterId"] != op.patch["chapterId"]
                {
                    return Err(AppError::Validation("备份批注身份与本机来源不一致".into()));
                }
                revision=existing.rev;
                let previous=existing.fields.as_object().ok_or(()).and_then(parse_annotation_kind);
                if previous.is_ok_and(|previous|previous.is_some()&&previous!=kind){
                    // The authorized restore is an exact same-identity replacement
                    // of a validated historical snapshot, not a write exception
                    // exposed to clients. No SQL FK refers to this weak annotation
                    // ID; delete/reinsert preserves the ID and revision inside the
                    // existing transaction, then follows the regular revision rebase.
                    let removed=conn.execute("DELETE FROM novel_annotations WHERE id=?1 AND project_id=?2 AND chapter_id=?3",
                        params![id,op.patch["projectId"].as_str(),op.patch["chapterId"].as_str()])?;
                    if removed!=1{return Err(invalid());}
                }
            }
            // Explicit snapshot restore is not an ordinary sync resurrection.
            conn.execute("INSERT INTO novel_annotations(id,project_id,chapter_id,fields_json,revision,deleted,updated_at)
                VALUES (?1,?2,?3,?4,?5,?6,?7)
                ON CONFLICT(id) DO UPDATE SET fields_json=excluded.fields_json,deleted=excluded.deleted,updated_at=excluded.updated_at",
                params![id,op.patch["projectId"].as_str(),op.patch["chapterId"].as_str(),raw,revision,deleted,now_ms()])?;
        }
        let ids = {
            let mut stmt = conn.prepare(if authoritative_rollback {
                "SELECT id FROM novel_annotations"
            } else {
                "SELECT id FROM novel_annotations WHERE deleted=0"
            })?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<Result<Vec<_>, _>>()?;
            rows
        };
        for id in ids {
            if !incoming.contains(&id) {
                if authoritative_rollback {
                    // The failed import may have introduced both live rows and
                    // tombstones. Erase their full payload AND log references.
                    // AUTOINCREMENT is not reset, so original devices can pull
                    // the freshly rebased authoritative rows after rollback.
                    conn.execute("DELETE FROM novel_annotations WHERE id=?1", [&id])?;
                    conn.execute("DELETE FROM sync_changes WHERE entity=?1 AND id=?2", params![ENTITY,id])?;
                } else {
                    conn.execute(
                        "UPDATE novel_annotations SET deleted=1,updated_at=?2 WHERE id=?1",
                        params![id, now_ms()],
                    )?;
                }
            }
        }
    }
    let records = {
        let mut stmt = conn.prepare("SELECT id,deleted FROM novel_annotations ORDER BY id")?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        rows
    };
    for (id, deleted) in records {
        conn.execute(
            "INSERT INTO sync_changes(entity,id,deleted,changed_at) VALUES (?1,?2,?3,?4)",
            params![ENTITY, id, deleted, now_iso()],
        )?;
        let rev = conn.last_insert_rowid();
        conn.execute(
            "UPDATE novel_annotations SET revision=?2 WHERE id=?1",
            params![id, rev],
        )?;
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Db {
        let db = Db::open_in_memory().unwrap();
        db.with_conn(|conn| {
            conn.execute("INSERT INTO workspace_projects(id,name,kind,status,root_path,dev_project_id,note,created_at,updated_at) VALUES ('p1','Novel','novel','active','',NULL,'','2026-12-01','2026-12-01')", [])?;
            conn.execute("INSERT INTO novel_chapters(id,project_id,volume_id,title,content,word_count,sort_order,created_at,updated_at) VALUES ('c1','p1',NULL,'Chapter','unchanged',1,0,'2026-12-01','2026-12-01')", [])?;
            Ok(())
        }).unwrap();
        db
    }

    fn op(id: &str, base_rev: i64) -> SyncOp {
        SyncOp {
            op_id: Uuid::new_v4().to_string(), entity: ENTITY.into(), id:id.into(), base_rev,
            patch: json!({"projectId":"p1","chapterId":"c1","paragraphIndex":1,"excerpt":"excerpt","note":"note","anchorHash":null,"chapterHash":null,"timestamp":1766830000000i64}).as_object().unwrap().clone(),
            deleted:false,base_fields:Map::new(),
        }
    }

    fn row(db: &Db, id: &str) -> SyncChange {
        db.with_conn(|c| load_change(c, id)).unwrap().unwrap()
    }

    #[test]
    fn annotation_desktop_mobile_cas_replay_and_tombstone() {
        let db = db();
        let id = Uuid::new_v4().to_string();
        let initial = op(&id, 0);
        assert_eq!(
            apply_push(&db, "desktop:local", &[initial.clone()])
                .unwrap()
                .ack,
            vec![initial.op_id.clone()]
        );
        let first = row(&db, &id);
        assert!(first.rev > 0);
        assert!(pull(&db, 0, 500)
            .unwrap()
            .changes
            .iter()
            .all(|c| c.entity != ENTITY));
        let cap = pull_with_entities(&db, 0, 500, None, &[ENTITY.into()]).unwrap();
        assert_eq!(cap.supported_entities, vec![ENTITY.to_string()]);
        assert!(cap.changes.iter().any(|c| c.id == id && c.rev == first.rev));
        let mut edit = op(&id, first.rev);
        edit.patch.insert("note".into(), json!("phone edit"));
        assert_eq!(
            apply_push(&db, "phone", &[edit.clone()]).unwrap().ack.len(),
            1
        );
        let edited = row(&db, &id);
        assert!(edited.rev > first.rev);
        assert_eq!(edited.fields["note"], "phone edit");
        assert_eq!(
            apply_push(&db, "phone", &[edit.clone()]).unwrap().ack.len(),
            1
        );
        assert_eq!(row(&db, &id).rev, edited.rev);
        assert_eq!(
            apply_push(&db, "other-phone", &[edit.clone()])
                .unwrap()
                .conflicts[0]
                .reason,
            "permission_denied"
        );
        let mut changed = edit.clone();
        changed.patch.insert("note".into(), json!("different"));
        assert_eq!(
            apply_push(&db, "phone", &[changed]).unwrap().conflicts[0].reason,
            "invalid_patch"
        );
        let stale = op(&id, first.rev);
        assert_eq!(
            apply_push(&db, "desktop:local", &[stale])
                .unwrap()
                .conflicts[0]
                .reason,
            "stale_revision"
        );
        let mut delete = op(&id, edited.rev);
        delete.patch = edited.fields.as_object().unwrap().clone();
        delete.deleted = true;
        assert_eq!(
            apply_push(&db, "desktop:local", &[delete])
                .unwrap()
                .ack
                .len(),
            1
        );
        let tomb = row(&db, &id);
        assert!(tomb.deleted);
        assert_eq!(tomb.fields["projectId"], "p1");
        assert_eq!(
            apply_push(&db, "phone", &[op(&id, tomb.rev)])
                .unwrap()
                .conflicts[0]
                .reason,
            "stale_revision"
        );
        assert!(pull(&db, 0, 500)
            .unwrap()
            .changes
            .iter()
            .all(|c| c.entity != ENTITY));
        let page = pull_with_entities(&db, 0, 500, None, &[ENTITY.into()]).unwrap();
        assert!(page
            .changes
            .iter()
            .filter(|c| c.entity == ENTITY)
            .all(|c| c.deleted && c.rev == tomb.rev));
        let text: String = db
            .with_conn(|c| {
                Ok(c.query_row(
                    "SELECT content FROM novel_chapters WHERE id='c1'",
                    [],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert_eq!(text, "unchanged");
    }

    #[test]
    fn annotation_wire_text_limits_reject_unreadable_rows_without_cursor_poison() {
        let db = db();
        let mut boundary = op(&Uuid::new_v4().to_string(), 0);
        boundary.patch.insert("excerpt".into(), json!("🌊".repeat(60)));
        boundary.patch.insert("note".into(), json!("🌊".repeat(250)));
        assert_eq!(apply_push(&db, "desktop:local", &[boundary.clone()]).unwrap().ack.len(), 1);
        let before = row(&db, &boundary.id);
        for (key, text) in [("excerpt", "".to_string()), ("excerpt", "🌊".repeat(61)), ("note", "🌊".repeat(251))] {
            let mut bad = op(&Uuid::new_v4().to_string(), 0);
            bad.patch.insert(key.into(), json!(text));
            let result = apply_push(&db, "desktop:local", &[bad.clone()]).unwrap();
            assert!(result.ack.is_empty());
            assert_eq!(result.conflicts[0].reason, "invalid_patch");
            assert!(db.with_conn(|c| load_change(c, &bad.id)).unwrap().is_none());
            assert_eq!(db.with_conn(|c| latest_seq(c, ENTITY, &bad.id)).unwrap(), 0);
        }
        // The mobile parser allows nonempty whitespace verbatim; do not trim it.
        let mut whitespace = op(&Uuid::new_v4().to_string(), 0);
        whitespace.patch.insert("excerpt".into(), json!(" \n "));
        whitespace.patch.insert("note".into(), json!(""));
        assert_eq!(apply_push(&db, "phone", &[whitespace.clone()]).unwrap().ack.len(), 1);
        let later = row(&db, &whitespace.id);
        assert!(later.rev > before.rev);
        assert_eq!(later.fields["excerpt"], " \n ");
        let page = pull_with_entities(&db, before.rev, 500, None, &[ENTITY.into()]).unwrap();
        let annotations: Vec<_> = page.changes.iter().filter(|c| c.entity == ENTITY).collect();
        assert_eq!(annotations.len(), 1);
        assert_eq!(annotations[0].id, whitespace.id);
        assert_eq!(annotations[0].fields, later.fields);
    }

    #[test]
    fn annotation_restore_rebases_and_keeps_omitted_tombstones() {
        let db = db();
        let id = Uuid::new_v4().to_string();
        let original = op(&id, 0);
        assert_eq!(apply_push(&db, "phone", &[original]).unwrap().ack.len(), 1);
        let previous = row(&db, &id);
        db.with_conn(|conn| {
            let tx = conn.unchecked_transaction()?;
            tx.execute("DELETE FROM sync_changes", [])?;
            restore_snapshot(&tx, None)?;
            tx.commit()?;
            Ok(())
        })
        .unwrap();
        let retained = row(&db, &id);
        assert!(retained.rev > previous.rev);
        assert!(!retained.deleted);
        db.with_conn(|conn| {
            let tx = conn.unchecked_transaction()?;
            tx.execute("DELETE FROM sync_changes", [])?;
            restore_snapshot(&tx, Some(&[]))?;
            tx.commit()?;
            Ok(())
        })
        .unwrap();
        assert!(row(&db, &id).deleted);
        assert!(row(&db, &id).rev > retained.rev);
        assert!(!crate::commands::backup::is_local_transient_table(
            "novel_annotations"
        ));
        assert!(crate::commands::backup::is_local_transient_table(
            "novel_annotation_receipts"
        ));
    }

    #[test]
    fn failed_import_rollback_preserves_original_tombstone_and_erases_foreign_payload() {
        fn snapshot(change: &SyncChange) -> Map<String, Value> {
            json!({"id":change.id,"project_id":change.fields["projectId"],"chapter_id":change.fields["chapterId"],
                "fields_json":change.fields.to_string(),"deleted":i64::from(change.deleted)})
                .as_object().unwrap().clone()
        }
        let db = db();
        let alive = op(&Uuid::new_v4().to_string(), 0);
        let dead = op(&Uuid::new_v4().to_string(), 0);
        assert_eq!(apply_push(&db, "phone", &[alive.clone(),dead.clone()]).unwrap().ack.len(),2);
        let mut delete = op(&dead.id, row(&db,&dead.id).rev);
        delete.deleted=true;
        assert_eq!(apply_push(&db,"phone",&[delete]).unwrap().ack.len(),1);
        let original_alive=row(&db,&alive.id);
        let original_dead=row(&db,&dead.id);
        let original=[snapshot(&original_alive),snapshot(&original_dead)];
        let foreign_id=Uuid::new_v4().to_string();
        let foreign_dead_id=Uuid::new_v4().to_string();
        let mut foreign=snapshot(&original_alive);
        foreign.insert("id".into(),json!(foreign_id));
        let mut foreign_fields=original_alive.fields.clone();
        foreign_fields["note"]=json!("FOREIGN_FAILED_IMPORT_ONLY");
        foreign.insert("fields_json".into(),json!(foreign_fields.to_string()));
        let mut foreign_dead=foreign.clone(); foreign_dead.insert("id".into(),json!(foreign_dead_id));
        foreign_dead.insert("deleted".into(),json!(1));
        db.with_conn(|c| {
            let tx=c.unchecked_transaction()?;
            restore_snapshot(&tx,Some(&[foreign,foreign_dead]))?;
            tx.commit()?; Ok(())
        }).unwrap();
        assert!(row(&db,&alive.id).deleted);
        assert_eq!(row(&db,&foreign_id).fields["note"],"FOREIGN_FAILED_IMPORT_ONLY");
        assert!(db.with_conn(|c| restore_rollback_snapshot(c,None)).is_err());
        assert!(row(&db,&foreign_dead_id).deleted);
        db.with_conn(|c| {
            let tx=c.unchecked_transaction()?;
            restore_rollback_snapshot(&tx,Some(&original))?;
            tx.commit()?; Ok(())
        }).unwrap();
        assert!(!row(&db,&alive.id).deleted);
        assert!(row(&db,&dead.id).deleted);
        assert_eq!(row(&db,&alive.id).fields,original_alive.fields);
        assert_eq!(row(&db,&dead.id).fields,original_dead.fields);
        assert!(row(&db,&alive.id).rev>original_dead.rev);
        for id in [&foreign_id,&foreign_dead_id] {
            assert!(db.with_conn(|c| load_change(c,id)).unwrap().is_none());
            assert_eq!(db.with_conn(|c| latest_seq(c,ENTITY,id)).unwrap(),0);
        }
        let page=pull_with_entities(&db,original_dead.rev,500,None,&[ENTITY.into()]).unwrap();
        let ids:std::collections::HashSet<_>=page.changes.iter().filter(|c|c.entity==ENTITY).map(|c|c.id.as_str()).collect();
        assert_eq!(ids,std::collections::HashSet::from([alive.id.as_str(),dead.id.as_str()]));
        assert!(!serde_json::to_string(&page).unwrap().contains("FOREIGN_FAILED_IMPORT_ONLY"));
    }

    #[test]
    fn annotation_scope_cross_entity_and_rollback() {
        let db = db();
        let id = Uuid::new_v4().to_string();
        let initial = op(&id, 0);
        assert_eq!(
            apply_push(&db, "a", &[initial.clone()]).unwrap().ack.len(),
            1
        );
        let mut cross = initial.clone();
        cross.entity = "task".into();
        assert_eq!(
            apply_push(&db, "a", &[cross]).unwrap().conflicts[0].reason,
            "invalid_patch"
        );
        let mut cross_scope = op(&id, row(&db, &id).rev);
        cross_scope
            .patch
            .insert("chapterId".into(), json!("wrong chapter"));
        assert_eq!(
            apply_push(&db, "a", &[cross_scope]).unwrap().conflicts[0].reason,
            "permission_denied"
        );
        let mut reverse = op(&Uuid::new_v4().to_string(), 0);
        db.with_conn(|c| {
            record_op(c, &reverse.op_id, "a")?;
            Ok(())
        })
        .unwrap();
        assert_eq!(
            apply_push(&db, "a", &[reverse.clone()]).unwrap().conflicts[0].reason,
            "invalid_patch"
        );
        reverse.op_id = Uuid::new_v4().to_string();
        db.with_conn(|c| { c.execute_batch("CREATE TRIGGER fail_annotation_receipt BEFORE INSERT ON novel_annotation_receipts BEGIN SELECT RAISE(ABORT,'simulated'); END;")?; Ok(()) }).unwrap();
        assert!(apply_push(&db, "a", &[reverse.clone()]).is_err());
        assert!(db
            .with_conn(|c| load_change(c, &reverse.id))
            .unwrap()
            .is_none());
        assert_eq!(
            db.with_conn(|c| latest_seq(c, ENTITY, &reverse.id))
                .unwrap(),
            0
        );
    }

    #[test]
    fn kind_v2_preserves_v1_digest_and_replays_old_receipt_without_reclassifying(){
        let db=db();
        let id=Uuid::new_v4().to_string();
        let legacy=op(&id,0);
        let original_payload=json!(["phone",legacy.entity,legacy.id,legacy.base_rev,legacy.deleted,
            KEYS.iter().map(|key|&legacy.patch[*key]).collect::<Vec<_>>()]);
        let old_digest=format!("{:x}",sha2::Sha256::digest(original_payload.to_string().as_bytes()));
        assert_eq!(digest("phone",&legacy),old_digest);
        assert_eq!(apply_push(&db,"phone",&[legacy.clone()]).unwrap().ack,vec![legacy.op_id.clone()]);
        let legacy_row=row(&db,&id);
        assert!(legacy_row.fields.get("kind").is_none());

        let mut typed=op(&id,legacy_row.rev);
        typed.patch.insert("kind".into(),json!("excerpt"));
        typed.patch.insert("note".into(),json!("读书感想并不是修改指令"));
        assert_ne!(digest("desktop:local",&typed),old_digest);
        assert_eq!(apply_push(&db,"desktop:local",&[typed.clone()]).unwrap().ack,vec![typed.op_id.clone()]);
        let saved=row(&db,&id);
        assert_eq!(saved.fields["kind"],"excerpt");
        assert_eq!(saved.fields["note"],"读书感想并不是修改指令");
        assert_eq!(apply_push(&db,"phone",&[legacy]).unwrap().ack.len(),1,"committed original v1 still ACKs");
        assert_eq!(row(&db,&id).rev,saved.rev);
        let mut same_id_kind_changed=typed.clone();same_id_kind_changed.patch.insert("kind".into(),json!("annotation"));
        assert_eq!(apply_push(&db,"desktop:local",&[same_id_kind_changed]).unwrap().conflicts[0].reason,"invalid_patch");
        let old_editor=op(&id,saved.rev);
        let old_rejected=apply_push(&db,"phone",&[old_editor]).unwrap();
        assert!(old_rejected.ack.is_empty());
        assert_eq!(old_rejected.conflicts[0].reason,"invalid_patch");
        let mut changed_type=op(&id,saved.rev);changed_type.patch.insert("kind".into(),json!("annotation"));
        assert_eq!(apply_push(&db,"phone",&[changed_type]).unwrap().conflicts[0].reason,"invalid_patch");
        assert_eq!(row(&db,&id).rev,saved.rev);
        let mut new_edit=op(&id,saved.rev);
        new_edit.patch=saved.fields.as_object().unwrap().clone();
        new_edit.patch.insert("note".into(),json!("新的读书想法"));
        assert_eq!(apply_push(&db,"phone",&[new_edit]).unwrap().ack.len(),1);
        let edited=row(&db,&id);
        assert_eq!(edited.fields["kind"],"excerpt");
        assert_eq!(edited.fields["note"],"新的读书想法");
        let page=pull_with_entities(&db,saved.rev,500,None,&[ENTITY.into()]).unwrap();
        assert_eq!(page.annotation_kind_version,Some(2));
        assert!(page.changes.iter().any(|row|row.id==id&&row.fields["kind"]=="excerpt"));
        assert!(pull(&db,0,500).unwrap().annotation_kind_version.is_none());
        let mut delete=op(&id,edited.rev);delete.deleted=true;
        delete.patch=edited.fields.as_object().unwrap().clone();
        assert_eq!(apply_push(&db,"phone",&[delete]).unwrap().ack.len(),1);
        let deleted=row(&db,&id);assert!(deleted.deleted);assert_eq!(deleted.fields["kind"],"excerpt");
    }

    #[test]
    fn kind_v2_schema_guard_blocks_old_upsert_and_does_not_advertise_missing_protection(){
        let db=db();
        let id=Uuid::new_v4().to_string();
        let mut initial=op(&id,0);initial.patch.insert("kind".into(),json!("annotation"));
        assert_eq!(db.with_read(annotation_kind_version).unwrap(),Some(2));
        assert_eq!(apply_push(&db,"phone",&[initial.clone()]).unwrap().ack.len(),1);
        let stored=row(&db,&id);
        let mut stripped=stored.fields.clone();stripped.as_object_mut().unwrap().remove("kind");
        assert!(db.with_transaction(|conn|{
            conn.execute("UPDATE novel_annotations SET fields_json=?1 WHERE id=?2",params![stripped.to_string(),id])?;Ok(())
        }).is_err());
        assert_eq!(row(&db,&id).fields,stored.fields);
        for value in [Value::Null,json!("unknown"),json!(false)]{
            let mut malformed=op(&Uuid::new_v4().to_string(),0);malformed.patch.insert("kind".into(),value);
            assert_eq!(apply_push(&db,"phone",&[malformed]).unwrap().conflicts[0].reason,"invalid_patch");
        }
        db.with_transaction(|conn|{conn.execute_batch("DROP TRIGGER novel_annotation_kind_immutable;")?;Ok(())}).unwrap();
        assert_eq!(db.with_read(annotation_kind_version).unwrap(),None);
        assert_eq!(pull_with_entities(&db,0,500,None,&[ENTITY.into()]).unwrap().annotation_kind_version,None);
        let mut typed=op(&Uuid::new_v4().to_string(),0);typed.patch.insert("kind".into(),json!("excerpt"));
        assert_eq!(apply_push(&db,"phone",&[typed.clone()]).unwrap().conflicts[0].reason,"invalid_patch");
        assert!(db.with_read(|conn|load_change(conn,&typed.id)).unwrap().is_none());
        // Missing capability cannot alter earlier typed data; legacy creates
        // remain independent until the host has been upgraded.
        let legacy=op(&Uuid::new_v4().to_string(),0);
        assert_eq!(apply_push(&db,"phone",&[legacy.clone()]).unwrap().ack.len(),1);
        assert!(row(&db,&legacy.id).fields.get("kind").is_none());
    }

    #[test]
    fn kind_v2_migration_is_semantic_fence_without_backfill_or_receipt_rehash(){
        let conn=Connection::open_in_memory().unwrap();
        conn.execute_batch(MIGRATION_176.1).unwrap();
        conn.pragma_update(None,"user_version",184).unwrap();
        let legacy=op(&Uuid::new_v4().to_string(),0);
        let raw=Value::Object(legacy.patch.clone()).to_string();
        let old_digest=digest("phone",&legacy);
        conn.execute("INSERT INTO novel_annotations VALUES(?1,'p1','c1',?2,1,0,1)",params![legacy.id,raw]).unwrap();
        conn.execute("INSERT INTO novel_annotation_receipts VALUES(?1,'phone',?2)",params![legacy.op_id,old_digest]).unwrap();
        assert_eq!(annotation_kind_version(&conn).unwrap(),None);
        crate::db::apply_migrations(&conn,184,&[MIGRATION_185]).unwrap();
        crate::db::apply_migrations(&conn,185,&[MIGRATION_185]).unwrap();
        assert_eq!(annotation_kind_version(&conn).unwrap(),Some(2));
        assert_eq!(conn.query_row("SELECT fields_json FROM novel_annotations WHERE id=?1",[&legacy.id],|r|r.get::<_,String>(0)).unwrap(),raw);
        assert_eq!(conn.query_row("SELECT digest FROM novel_annotation_receipts WHERE op_id=?1",[&legacy.op_id],|r|r.get::<_,String>(0)).unwrap(),old_digest);
    }

    #[test]
    fn authorized_kind_snapshot_restore_and_failed_rollback_preserve_exact_raw_identity(){
        let db=db();
        let id=Uuid::new_v4().to_string();
        let mut typed=op(&id,0);typed.patch.insert("kind".into(),json!("excerpt"));
        assert_eq!(apply_push(&db,"phone",&[typed]).unwrap().ack.len(),1);
        let stored=row(&db,&id);
        let snapshot=|f:&Value|json!({"id":id,"project_id":"p1","chapter_id":"c1","fields_json":f.to_string(),"deleted":0}).as_object().unwrap().clone();
        let typed_snapshot=snapshot(&stored.fields);
        let mut legacy=stored.fields.clone();legacy.as_object_mut().unwrap().remove("kind");
        let legacy_snapshot=snapshot(&legacy);
        assert!(db.with_conn(|c|restore_snapshot(c,Some(&[legacy_snapshot.clone()]))).is_err(),"ordinary autocommit cannot restore");
        assert_eq!(row(&db,&id).rev,stored.rev);
        let mut invalid=legacy_snapshot.clone();invalid.insert("id".into(),json!("bad-id"));
        assert!(db.with_transaction(|conn|restore_snapshot(conn,Some(&[legacy_snapshot.clone(),invalid]))).is_err());
        let after_failure=row(&db,&id);
        assert_eq!(after_failure.fields,stored.fields);
        assert_eq!(after_failure.rev,stored.rev);
        db.with_transaction(|conn|restore_snapshot(conn,Some(&[legacy_snapshot.clone()]))).unwrap();
        let restored=row(&db,&id);
        assert_eq!(restored.fields,legacy);assert!(restored.rev>stored.rev);
        db.with_transaction(|conn|restore_rollback_snapshot(conn,Some(&[typed_snapshot]))).unwrap();
        let rollback=row(&db,&id);
        assert_eq!(rollback.fields,stored.fields);assert!(rollback.rev>restored.rev);
        assert_eq!(rollback.id,id);
        assert!(db.with_transaction(|conn|{
            conn.execute("UPDATE novel_annotations SET fields_json=?1 WHERE id=?2",params![legacy.to_string(),id])?;Ok(())
        }).is_err(),"ordinary writer still cannot bypass guard after restore");
    }
}
