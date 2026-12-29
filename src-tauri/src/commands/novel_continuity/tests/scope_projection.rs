//! 事件多章/场景的真实连续性范围，以及合章保留原稿后的历史身份。
use super::*;
use crate::commands::{novel_revisions as review,project_workspace as projects};

fn observation_page(db:&Db,project:&str,finding:&str)->NovelContinuityObservationPage {
    db.with_read(|conn| list_continuity_observations_in_conn(conn,project,finding,100,0)).unwrap()
}

#[test]
fn long_book_event_rules_cover_every_real_presentation_and_scene_link_without_duplicate_findings() {
    let db=memdb();
    let project=novel_project(&db,"长篇事件定位").id;
    let chapters=(1..=131).map(|n| insert_chapter(&db,&project,&format!("第{n}章"),"合成正文。" )).collect::<Vec<_>>();
    let first=&chapters[0]; let last=&chapters[130];
    let scene=insert_scene(&db,&project,last,"末章场景",None,"written");
    let interval=insert_event(&db,&project,"倒置区间","interval","2026-01-03","2026-01-02",None,None);
    let from=insert_event(&db,&project,"晚发生事件","absolute","2026-01-05","",None,None);
    let to=insert_event(&db,&project,"早发生事件","absolute","2026-01-04","",None,None);
    let relative=insert_event(&db,&project,"相对事件","relative","","",None,None);
    db.with_transaction(|conn| {
        conn.execute("UPDATE novel_timeline_events SET time_precision='day' WHERE id IN (?1,?2,?3)",params![interval,from,to])?;
        Ok(())
    }).unwrap();
    insert_relation(&db,&project,&from,&to,"before",true);
    insert_presentation(&db,&project,&interval,first,None);
    let tail_presentation=insert_presentation(&db,&project,&interval,last,Some(&scene));
    insert_presentation(&db,&project,&from,first,None);
    insert_presentation(&db,&project,&to,last,Some(&scene));
    insert_presentation(&db,&project,&relative,first,None);
    // 该相对事件仅以场景关联出现在末章，不要求重复建一条叙事呈现。
    insert_scene_link(&db,&project,&scene,"timeline_event",&relative);
    let rules=vec![interval_time::RULE.into(),interval_time::ORDER_RULE.into(),"event.relative_anchor_missing".into()];
    let result=continuity_run_impl(&db,&project,"chapter",Some(last),rules.clone()).unwrap();
    assert_eq!(result.created_count,3);
    let snapshot=continuity_versioned_snapshot_impl(&db,&project).unwrap();
    assert_eq!(snapshot.findings.len(),3);
    let primaries=snapshot.findings.iter().map(|r|(r.finding.id.clone(),r.finding.scope_chapter_id.clone())).collect::<HashMap<_,_>>();
    for row in &snapshot.findings {
        let history=observation_page(&db,&project,&row.finding.id);
        assert_eq!(history.total,1);
        assert_eq!(history.items[0].baseline.scope_id.as_deref(),Some(last.as_str()));
        let ids=history.items[0].baseline.chapters.iter().map(|c|c.chapter_id.as_str()).collect::<HashSet<_>>();
        assert!(ids.contains(first.as_str())&&ids.contains(last.as_str()));
    }
    let scene_check=continuity_run_impl(&db,&project,"scene",Some(&scene),rules.clone()).unwrap();
    assert_eq!((scene_check.created_count,scene_check.refreshed_count),(0,3));
    let first_check=continuity_run_impl(&db,&project,"chapter",Some(first),rules.clone()).unwrap();
    assert_eq!((first_check.created_count,first_check.refreshed_count),(0,3));
    let no_cover=continuity_run_impl(&db,&project,"chapter",Some(&chapters[55]),rules.clone()).unwrap();
    assert_eq!((no_cover.created_count,no_cover.refreshed_count,no_cover.stale_count),(0,0,0));
    let snapshot=continuity_versioned_snapshot_impl(&db,&project).unwrap();
    for row in &snapshot.findings {
        assert_eq!(row.finding.scope_chapter_id,primaries[&row.finding.id]);
        assert_eq!(observation_page(&db,&project,&row.finding.id).total,3);
    }
    let finding=snapshot.findings.iter().find(|r|r.finding.rule_id==interval_time::RULE).unwrap().finding.id.clone();
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM novel_event_presentations WHERE project_id=?1 AND id=?2",params![project,tail_presentation])?;
        Ok(())
    }).unwrap();
    // 末章不再呈现事件，不能将旧定位当成本轮检查已证明问题消失。
    let moved=continuity_run_impl(&db,&project,"chapter",Some(last),vec![interval_time::RULE.into()]).unwrap();
    assert_eq!((moved.refreshed_count,moved.stale_count),(0,0));
    assert_eq!(observation_page(&db,&project,&finding).total,3);
    assert_eq!(db.with_read(|conn| read_versioned_finding(conn,&project,&finding)).unwrap().finding.status,"new");
    db.with_transaction(|conn| {
        conn.execute("UPDATE novel_timeline_events SET end_value='2026-01-06' WHERE project_id=?1 AND id=?2",params![project,interval])?;
        Ok(())
    }).unwrap();
    let fixed_structure=continuity_run_impl(&db,&project,"chapter",Some(first),vec![interval_time::RULE.into()]).unwrap();
    assert_eq!(fixed_structure.stale_count,1);
    let latest=observation_page(&db,&project,&finding);
    assert_eq!(latest.total,4); assert_eq!(latest.items[0].outcome,"not_matched");
    assert_eq!(latest.items[0].baseline.scope_id.as_deref(),Some(first.as_str()));
    assert_eq!(db.with_read(|conn| read_versioned_finding(conn,&project,&finding)).unwrap().finding.status,"stale");
    let other=novel_project(&db,"另一本小说").id;
    assert!(continuity_run_impl(&db,&other,"chapter",Some(first),rules.clone()).is_err());
    projects::workspace_project_set_status_impl(&db,&project,"archived".into()).unwrap();
    assert!(continuity_run_impl(&db,&project,"book",None,rules).is_err());
    assert_eq!(observation_page(&db,&project,&finding).total,4);
}

#[test]
fn merged_retired_chapter_is_history_only_for_finding_observation_and_review_baseline() {
    use projects::chapter_merge::{NovelChapterMergeInput,novel_chapter_merge_preview_impl,novel_chapter_merge_apply_impl};
    let db=memdb();
    let project=novel_project(&db,"合章前连续性证据").id;
    let source=projects::novel_chapter_save_impl(&db,None,project.clone(),None,"退役章".into(),Some(1)).unwrap().id;
    let target=projects::novel_chapter_save_impl(&db,None,project.clone(),None,"保留章".into(),Some(0)).unwrap().id;
    projects::novel_chapter_save_content_impl(&db,&source,"退役旧正文".into()).unwrap();
    projects::novel_chapter_save_content_impl(&db,&target,"原保留正文".into()).unwrap();
    let event=insert_event(&db,&project,"原事件","unknown","","",None,None);
    let candidate=NovelContinuityAiCandidate{
        title:"旧事件待核实".into(),explanation:"仅作为作者待核实的建议".into(),severity:"high".into(),confidence:0.7,
        target_type:"timeline_event".into(),target_id:event.clone(),scope_chapter_id:Some(source.clone()),scope_scene_id:None,
        evidence:vec![NovelContinuityEvidenceDraft{ref_type:"timeline_event".into(),ref_id:event,role:"原事件".into(),label:"旧事件".into(),excerpt:"旧证据".into()}],
    };
    ai_import_impl(&db,&project,vec![candidate.clone()]).unwrap();
    let before=continuity_versioned_snapshot_impl(&db,&project).unwrap().findings.remove(0);
    let finding=before.finding.id.clone();
    assert!(before.finding.scope_valid);
    let observed=observation_page(&db,&project,&finding).items.remove(0);
    assert!(observed.baseline.chapters.iter().any(|c|c.chapter_id==source&&c.available));
    let round=review::review_round_save_impl(&db,&project,None,review::NovelReviewRoundDraft{
        name:"全书审校".into(),goal:"作者检查".into(),scope_kind:"book".into(),scope_volume_id:None,scope_chapter_id:None,scope_scene_id:None,
        dimensions:vec!["连续性".into()],status:"active".into(),
    }).unwrap().id;
    let preview=review_bridge_preview_impl(&db,&project,&finding,&round).unwrap();
    assert!(preview.can_convert); assert!(preview.chapter_baseline.is_some());
    let merge=NovelChapterMergeInput{target_chapter_id:target,source_chapter_id:source.clone()};
    let merge_preview=novel_chapter_merge_preview_impl(&db,&project,merge.clone()).unwrap();
    novel_chapter_merge_apply_impl(&db,&project,merge,&merge_preview.preview_hash).unwrap();
    let current=db.with_read(|conn| read_versioned_finding(conn,&project,&finding)).unwrap();
    assert!(!current.finding.scope_valid);
    assert_eq!(current.finding.scope_chapter_id.as_deref(),Some(source.as_str()));
    assert_eq!(current.finding.scope_chapter_title,"退役章");
    let historical=observation_page(&db,&project,&finding).items.remove(0);
    assert_eq!(serde_json::to_value(&historical.snapshot).unwrap(),serde_json::to_value(&observed.snapshot).unwrap());
    assert_eq!(serde_json::to_value(&historical.baseline).unwrap(),serde_json::to_value(&observed.baseline).unwrap());
    assert!(db.with_transaction(|conn| require_current_continuity_observation_in_conn(conn,&project,&observed.id,&finding,"matched")).is_err());
    let blocked=review_bridge_preview_impl(&db,&project,&finding,&round).unwrap();
    assert!(!blocked.can_convert); assert!(blocked.chapter_baseline.is_none());
    assert!(ai_import_impl(&db,&project,vec![candidate]).is_err());
    // 老数据可能留下退役父章的场景；历史仍留在原表，不能作为当前场景运行。
    let legacy=insert_scene(&db,&project,&source,"保留旧场景",None,"written");
    assert!(continuity_run_impl(&db,&project,"scene",Some(&legacy),vec!["scene.event_location_conflict".into()]).is_err());
    assert!(continuity_run_impl(&db,&project,"chapter",Some(&source),vec!["thread.no_setup_position".into()]).is_err());
    assert_eq!(observation_page(&db,&project,&finding).total,1);
}


#[test]
fn ai_evidence_exact_duplicates_collapse_but_conflicting_same_identity_or_oversize_never_silently_drop() {
    let db=memdb();
    let project=novel_project(&db,"证据身份和真实摘录").id;
    let body=format!("{}尾","甲".repeat(MAX_EXCERPT-1));
    let chapter=insert_chapter(&db,&project,"证据章",&body);
    let explicit=NovelContinuityEvidenceDraft{
        ref_type:"chapter".into(),ref_id:chapter.clone(),role:"target".into(),label:"正文目标".into(),excerpt:body.clone(),
    };
    let mut same=explicit.clone();same.role=" target ".into();same.label=" 正文目标 ".into();
    let other=NovelContinuityEvidenceDraft{
        role:"时间判断".into(),label:"时间逻辑证据".into(),excerpt:"另一个有独立语义的证据".into(),..explicit.clone()
    };
    let candidate=NovelContinuityAiCandidate{
        title:"小说事实待核实".into(),explanation:"作者需自行确认".into(),severity:"medium".into(),confidence:0.7,
        target_type:"chapter".into(),target_id:chapter.clone(),scope_chapter_id:Some(chapter),scope_scene_id:None,
        evidence:vec![explicit.clone(),same,other.clone()],
    };
    assert_eq!(ai_import_impl(&db,&project,vec![candidate.clone()]).unwrap().created_count,1);
    let first=continuity_versioned_snapshot_impl(&db,&project).unwrap().findings.remove(0);
    let id=first.finding.id.clone();
    assert_eq!(first.finding.evidence.len(),2);
    let target=first.finding.evidence.iter().find(|e|e.role=="target").unwrap();
    assert_eq!(target.label,"正文目标"); assert_eq!(target.excerpt,body);assert_eq!(target.excerpt.chars().count(),MAX_EXCERPT);
    let first_observed=observation_page(&db,&project,&id).items.remove(0);
    finding_update_impl(&db,&project,&id,"accepted","作者已核对上一版证据").unwrap();
    let before=serde_json::to_value(continuity_versioned_snapshot_impl(&db,&project).unwrap()).unwrap();
    let mut invalid=candidate.clone();
    let mut different=explicit.clone();different.excerpt="同一个目标角色的不一致证据".into();
    invalid.evidence=vec![explicit.clone(),different.clone()];
    assert!(ai_import_impl(&db,&project,vec![invalid.clone()]).unwrap_err().to_string().contains("同一证据对象与角色已有不同"));
    different=explicit.clone();different.label="不一致标签".into();invalid.evidence=vec![explicit.clone(),different];
    assert!(ai_import_impl(&db,&project,vec![invalid.clone()]).unwrap_err().to_string().contains("同一证据对象与角色已有不同"));
    let mut oversize=explicit.clone();oversize.excerpt.push('甲');invalid.evidence=vec![explicit.clone(),oversize];
    assert!(ai_import_impl(&db,&project,vec![invalid]).unwrap_err().to_string().contains("证据摘录不能超过"));
    assert_eq!(serde_json::to_value(continuity_versioned_snapshot_impl(&db,&project).unwrap()).unwrap(),before);
    assert_eq!(observation_page(&db,&project,&id).total,1);
    // 下一次明确提交单一新证据是新观察；历史原始证据、作者状态不随之消失。
    let mut revised=candidate;let mut changed=explicit;changed.excerpt="新证据待作者复核".into();revised.evidence=vec![changed,other];
    assert_eq!(ai_import_impl(&db,&project,vec![revised]).unwrap().refreshed_count,1);
    let current=db.with_read(|conn| read_versioned_finding(conn,&project,&id)).unwrap();
    assert_eq!(current.finding.status,"accepted");
    let page=observation_page(&db,&project,&id);assert_eq!(page.total,2);
    assert_eq!(serde_json::to_value(&page.items[1].snapshot).unwrap(),serde_json::to_value(&first_observed.snapshot).unwrap());
    assert!(page.items[0].snapshot.evidence.iter().any(|e|e.role=="target"&&e.excerpt=="新证据待作者复核"));
}


#[test]
fn finding_state_and_deletion_are_transactional_and_readonly_never_modifies_history() {
    let db=memdb();let project=novel_project(&db,"连续性状态原子").id;
    insert_thread(&db,&project,"待核实线索","planned");
    continuity_run_impl(&db,&project,"book",None,vec!["thread.no_setup_position".into()]).unwrap();
    let first=continuity_versioned_snapshot_impl(&db,&project).unwrap().findings.remove(0);
    let id=first.finding.id.clone();let actor=Principal::local(Source::Ui);let mut readonly=actor.clone();readonly.read_only=true;
    let before=serde_json::to_value(&first).unwrap();
    assert!(db.with_conn(|conn| finding_update_in_conn(conn,&project,&id,"accepted","作者确认",Some(first.revision),&actor)).is_err());
    assert!(db.with_transaction(|conn| finding_update_in_conn(conn,&project,&id,"accepted","作者确认",Some(first.revision),&readonly)).is_err());
    db.with_conn(|conn| {conn.execute_batch("CREATE TRIGGER synthetic_finding_history_failure BEFORE INSERT ON novel_continuity_finding_history
      BEGIN SELECT RAISE(ABORT,'synthetic_finding_history_failure'); END;")?;Ok(())}).unwrap();
    assert!(finding_update_checked_impl(&db,&project,&id,"accepted","作者确认",Some(first.revision)).is_err());
    assert_eq!(serde_json::to_value(db.with_read(|conn|read_versioned_finding(conn,&project,&id)).unwrap()).unwrap(),before);
    db.with_conn(|conn| {conn.execute_batch("DROP TRIGGER synthetic_finding_history_failure;")?;Ok(())}).unwrap();
    finding_update_checked_impl(&db,&project,&id,"accepted","作者确认",Some(first.revision)).unwrap();
    let accepted=db.with_read(|conn|read_versioned_finding(conn,&project,&id)).unwrap();
    finding_update_checked_impl(&db,&project,&id,"fixed","作者修复",Some(accepted.revision)).unwrap();
    let fixed=db.with_read(|conn|read_versioned_finding(conn,&project,&id)).unwrap();
    assert!(db.with_conn(|conn|finding_delete_in_conn(conn,&project,&id,Some(fixed.revision),&actor)).is_err());
    assert!(db.with_transaction(|conn|finding_delete_in_conn(conn,&project,&id,Some(fixed.revision),&readonly)).is_err());
    assert_eq!(db.with_read(|conn|read_versioned_finding(conn,&project,&id)).unwrap().revision,fixed.revision);
    let observation=observation_page(&db,&project,&id).items.remove(0);
    finding_delete_checked_impl(&db,&project,&id,Some(fixed.revision)).unwrap();
    let retained=observation_page(&db,&project,&id).items.remove(0);
    assert!(!retained.finding_available);
    assert_eq!(serde_json::to_value(&retained.snapshot).unwrap(),serde_json::to_value(&observation.snapshot).unwrap());
}


#[test]
fn relative_anchor_rule_only_accepts_current_project_nonself_anchor_and_preserves_old_rule_evidence() {
    let db=memdb();let project=novel_project(&db,"本书锚点").id;let other=novel_project(&db,"另一本书").id;
    let anchor=insert_event(&db,&project,"本书有效锚点","absolute","2026-01-01","",None,None);
    let foreign=insert_event(&db,&other,"其他书保密锚点","absolute","2026-01-01","",None,None);
    let valid=insert_event(&db,&project,"有效相对事件","relative","","",Some(&anchor),None);
    let no_anchor=insert_event(&db,&project,"无锚点","relative","","",None,None);
    let cross=insert_event(&db,&project,"旧数据跨书锚点","relative","","",Some(&foreign),None);
    let same=insert_event(&db,&project,"旧数据自锚点","relative","","",None,None);
    db.with_transaction(|conn| {conn.execute("UPDATE novel_timeline_events SET relative_anchor_event_id=?1 WHERE id=?1 AND project_id=?2",params![same,project])?;Ok(())}).unwrap();
    let rule="event.relative_anchor_missing";
    assert_eq!(continuity_run_impl(&db,&project,"book",None,vec![rule.into()]).unwrap().created_count,3);
    let rows=continuity_versioned_snapshot_impl(&db,&project).unwrap().findings;
    assert_eq!(rows.len(),3);assert!(rows.iter().all(|r|r.finding.rule_version==2&&r.finding.target_id!=valid));
    for expected in [&no_anchor,&cross,&same] { assert!(rows.iter().any(|r|&r.finding.target_id==expected)); }
    let cross_finding=rows.iter().find(|r|r.finding.target_id==cross).unwrap().finding.id.clone();
    let json=serde_json::to_string(&rows).unwrap();
    assert!(!json.contains(foreign.as_str()));assert!(!json.contains("其他书保密锚点"));
    assert!(continuity_versioned_snapshot_impl(&db,&other).unwrap().findings.is_empty());
    let original=observation_page(&db,&project,&cross_finding).items.remove(0);
    // 模拟已迁移保留的旧 v1 Finding；本轮v2未检出时会冻结原版证据而非伪造v2来源。
    db.with_transaction(|conn| {
        conn.execute("UPDATE novel_continuity_findings SET rule_version=1 WHERE id=?1 AND project_id=?2",params![cross_finding,project])?;
        conn.execute("UPDATE novel_timeline_events SET relative_anchor_event_id=?1 WHERE project_id=?2 AND id IN(?3,?4)",params![anchor,project,cross,same])?;
        Ok(())
    }).unwrap();
    let rerun=continuity_run_impl(&db,&project,"book",None,vec![rule.into()]).unwrap();
    assert_eq!(rerun.stale_count,2);assert_eq!(rerun.refreshed_count,1);
    let history=observation_page(&db,&project,&cross_finding);
    assert_eq!(history.total,2);assert_eq!(history.items[0].outcome,"not_matched");
    assert_eq!(history.items[0].snapshot.rule_version,1);
    assert_eq!(history.items[0].baseline.rules[0].version,2);
    assert_eq!(serde_json::to_value(&history.items[1].snapshot).unwrap(),serde_json::to_value(&original.snapshot).unwrap());
    let foreign_unchanged:bool=db.with_read(|conn|Ok(conn.query_row("SELECT EXISTS(SELECT 1 FROM novel_timeline_events WHERE id=?1 AND project_id=?2 AND title='其他书保密锚点')",params![foreign,other],|r|r.get(0))?)).unwrap();
    assert!(foreign_unchanged);
}
