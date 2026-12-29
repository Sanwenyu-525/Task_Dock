//! Milestone-derived material evidence. Read-only, deterministic, not AI-generated.
use super::super::*;

const MAX_TARGETS: usize = 256;
const MAX_SCAN_BYTES: usize = 512 * 1024;
const MAX_CANDIDATES: usize = 80;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialEvidenceCandidate {
    pub id: String,
    pub target_type: String,
    pub target_id: String,
    pub target_name: String,
    pub target_revision: i64,
    pub target_updated_at: String,
    pub quote: String,
    pub byte_start: usize,
    pub byte_end: usize,
    pub status: &'static str,
    pub reason: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialEvidencePreview {
    pub project_id: String,
    pub chapter_id: String,
    pub revision_id: String,
    pub revision_no: i64,
    pub content_sha256: String,
    pub status: &'static str,
    pub provider_status: &'static str,
    pub coverage_complete: bool,
    pub candidates: Vec<MaterialEvidenceCandidate>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialMilestones {
    pub revisions: Vec<NovelManuscriptRevision>,
    pub truncated: bool,
}

// The committed milestone itself is the durable evidence trigger. No analysis
// on autosave, no separate queue that could become detached from a failed snapshot.
pub fn material_milestones_impl(db: &Db, project_id: &str, chapter_id: &str) -> AppResult<MaterialMilestones> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        ensure_novel_project(&tx, project_id, false)?;
        let (_, _, content, _, _) = read_chapter_state(&tx, project_id, chapter_id)?;
        let hash = content_hash(&content);
        let ids = {
            let mut stmt = tx.prepare(
                "SELECT id FROM novel_manuscript_revisions
                 WHERE project_id=?1 AND chapter_id=?2 AND source='milestone'
                 ORDER BY revision_no DESC LIMIT 101")?;
            let rows = stmt.query_map(params![project_id, chapter_id], |row| row.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        let mut revisions = Vec::new();
        for id in ids.iter().take(100) {
            revisions.push(read_revision_meta(&tx, project_id, id, &hash)?);
        }
        tx.commit()?;
        Ok(MaterialMilestones { revisions, truncated: ids.len() > 100 })
    })
}

pub fn material_evidence_preview_impl(db: &Db, project_id: &str, revision_id: &str) -> AppResult<MaterialEvidencePreview> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = material_evidence_preview_in_conn(&tx, project_id, revision_id)?;
        tx.commit()?;
        Ok(result)
    })
}

pub fn material_evidence_preview_in_conn(conn: &Connection, project_id: &str, revision_id: &str) -> AppResult<MaterialEvidencePreview> {
    ensure_novel_project(conn, project_id, false)?;
    let (chapter_id, content, hash, revision_no, source): (String, String, String, i64, String) = conn.query_row(
        "SELECT chapter_id,content,content_sha256,revision_no,source
         FROM novel_manuscript_revisions WHERE project_id=?1 AND id=?2",
        params![project_id, revision_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
    ).optional()?.ok_or_else(|| AppError::NotFound("材料证据快照不存在".into()))?;
    if source != "milestone" {
        return Err(AppError::Validation("材料证据仅来源于里程碑快照".into()));
    }
    if content_hash(&content) != hash {
        return Err(AppError::Validation("材料证据快照哈希校验失败".into()));
    }
    let active: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_active_chapters WHERE project_id=?1 AND id=?2)",
        params![project_id, chapter_id], |row| row.get(0))?;
    let (_, _, current, _, _) = read_chapter_state(conn, project_id, &chapter_id)?;
    let stale = !active || content_hash(&current) != hash;
    let mut stmt = conn.prepare(
        "SELECT 'character',id,name,updated_at FROM novel_characters WHERE project_id=?1
         UNION ALL SELECT 'worldview',id,name,updated_at FROM novel_worldview_entries WHERE project_id=?1
         ORDER BY 1,2 LIMIT 257")?;
    let rows = stmt.query_map([project_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, String>(3)?)))?;
    let targets = rows.collect::<Result<Vec<_>, _>>()?;
    // Never silently truncate: coverage records all bounds, and candidates are
    // exact lexical evidence only, not inferred presence, identity or canon.
    let mut complete = targets.len() <= MAX_TARGETS && content.len() <= MAX_SCAN_BYTES;
    let mut bound = content.len().min(MAX_SCAN_BYTES);
    while !content.is_char_boundary(bound) { bound -= 1; }
    let scan = &content[..bound];
    let mut candidates = Vec::new();
    for (kind, target_id, name, updated_at) in targets.iter().take(MAX_TARGETS) {
        if name.trim().is_empty() { continue; }
        let Some(start) = scan.find(name.as_str()) else { continue; };
        if candidates.len() >= MAX_CANDIDATES { complete = false; break; }
        let end = start + name.len();
        let same_name = targets.iter().filter(|(_, _, other, _)| other == name).count() > 1;
        let ambiguous = same_name || targets.len() > MAX_TARGETS;
        let domain = if kind == "character" { "novel.character" } else { "novel.worldview" };
        let target_revision = crate::agent_access::domains::revision::read_revision_snapshot(
            conn, domain, target_id, updated_at)?.revision;
        let id = content_hash(&serde_json::json!([
            "material-name-mention-v1", project_id, chapter_id, revision_id, hash,
            kind, target_id, target_revision, updated_at, start, end, name
        ]).to_string());
        let (status, reason) = if stale {
            ("stale", "snapshot_no_longer_current")
        } else if ambiguous {
            ("unknown", "identity_ambiguous_or_incomplete_catalog")
        } else {
            ("candidate", "literal_name_mention_requires_author_review")
        };
        candidates.push(MaterialEvidenceCandidate {
            id, target_type: kind.clone(), target_id: target_id.clone(), target_name: name.clone(),
            target_revision, target_updated_at: updated_at.clone(), quote: content[start..end].to_string(), byte_start: start, byte_end: end,
            status, reason,
        });
    }
    Ok(MaterialEvidencePreview {
        project_id: project_id.into(), chapter_id, revision_id: revision_id.into(),
        revision_no, content_sha256: hash,
        status: if stale { "stale" } else if candidates.iter().any(|item| item.status == "candidate") { "candidate" } else { "unknown" },
        provider_status: "ai_unavailable", coverage_complete: complete, candidates,
    })
}

#[tauri::command]
pub fn novel_material_milestones(db: State<'_, Arc<Db>>, project_id: String, chapter_id: String) -> AppResult<MaterialMilestones> {
    material_milestones_impl(&db, &project_id, &chapter_id)
}

#[tauri::command]
pub fn novel_material_evidence_preview(db: State<'_, Arc<Db>>, project_id: String, revision_id: String) -> AppResult<MaterialEvidencePreview> {
    material_evidence_preview_impl(&db, &project_id, &revision_id)
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::project_workspace::{
        novel_chapter_save_content_impl, novel_chapter_save_impl, novel_volume_save_impl,
        workspace_project_save_impl,
    };

    fn fixture(db: &Db, name: &str) -> (String, String) {
        let project = workspace_project_save_impl(db, None, name.into(), "novel".into(), None, None, None).unwrap();
        let volume = novel_volume_save_impl(db, None, project.id.clone(), "卷".into(), Some(0)).unwrap();
        let chapter = novel_chapter_save_impl(db, None, project.id.clone(), Some(volume.id), "章".into(), Some(0)).unwrap();
        (project.id, chapter.id)
    }

    fn snapshot(db: &Db, p: &str, c: &str, source: &str) -> NovelManuscriptRevision {
        revision_create_impl(db, p, c, NovelManuscriptRevisionDraft {
            source: source.into(), note: "".into(),
        }).unwrap()
    }

    fn character(db: &Db, p: &str, id: &str, name: &str) {
        db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO novel_characters(id,project_id,name,created_at,updated_at) VALUES(?1,?2,?3,'2026-12-28','2026-12-28')",
                params![id,p,name])?;
            Ok(())
        }).unwrap();
    }

    #[test]
    fn milestone_only_scoped_exact_evidence_and_stale() {
        let db = Db::open_in_memory().unwrap();
        let (p,c) = fixture(&db, "甲");
        let (other, _) = fixture(&db, "乙");
        character(&db, &p, "character-1", "杜衡");
        character(&db, &other, "character-other", "杜衡");
        let original = "前文\n杜衡来到浮田。";
        novel_chapter_save_content_impl(&db, &c, original.into()).unwrap();
        assert!(material_milestones_impl(&db,&p,&c).unwrap().revisions.is_empty());
        let manual = snapshot(&db,&p,&c,"manual");
        assert!(material_evidence_preview_impl(&db,&p,&manual.id).is_err());
        let milestone_content = format!("{original}\n观察记录。");
        novel_chapter_save_content_impl(&db,&c,milestone_content.clone()).unwrap();
        let milestone = snapshot(&db,&p,&c,"milestone");
        let list = material_milestones_impl(&db,&p,&c).unwrap();
        assert_eq!(list.revisions.len(),1);
        assert_eq!(list.revisions[0].id,milestone.id);
        let preview = material_evidence_preview_impl(&db,&p,&milestone.id).unwrap();
        assert_eq!(preview.content_sha256,content_hash(&milestone_content));
        assert_eq!(preview.provider_status,"ai_unavailable");
        assert_eq!(preview.status,"candidate");
        assert!(preview.coverage_complete);
        assert_eq!(preview.candidates.len(),1);
        let evidence = &preview.candidates[0];
        assert_eq!(evidence.target_id,"character-1");
        assert_eq!(evidence.quote,"杜衡");
        assert_eq!(&milestone_content[evidence.byte_start..evidence.byte_end],"杜衡");
        let same = material_evidence_preview_impl(&db,&p,&milestone.id).unwrap();
        assert_eq!(evidence.id,same.candidates[0].id);
        assert!(material_evidence_preview_impl(&db,&other,&milestone.id).is_err());
        assert!(material_milestones_impl(&db,&other,&c).is_err());

        character(&db,&p,"character-2","杜衡");
        let ambiguous = material_evidence_preview_impl(&db,&p,&milestone.id).unwrap();
        assert_eq!(ambiguous.candidates.len(),2);
        assert_eq!(ambiguous.status,"unknown");
        assert!(ambiguous.candidates.iter().all(|item| item.status == "unknown"));
        novel_chapter_save_content_impl(&db,&c,"修改后的正文。".into()).unwrap();
        let stale = material_evidence_preview_impl(&db,&p,&milestone.id).unwrap();
        assert_eq!(stale.status,"stale");
        assert!(stale.candidates.iter().all(|item| item.status == "stale"));
        // The evidence code has not written a relationship or overwritten a profile.
        db.with_read(|conn| {
            let refs: i64 = conn.query_row("SELECT COUNT(*) FROM novel_entity_refs WHERE project_id=?1",[&p], |r| r.get(0))?;
            assert_eq!(refs,0);
            let (_,_,content,_,_) = read_chapter_state(conn,&p,&c)?;
            assert_eq!(content,"修改后的正文。");
            Ok(())
        }).unwrap();
        assert_eq!(material_milestones_impl(&db,&p,&c).unwrap().revisions.len(),1);
    }
}
