//! 从设定或大纲节点反查场景；仅设定引用包含主地点。
use super::*;
use serde_json::{json, Value};

const MATCHED: &str = "WITH matched(id) AS (
    SELECT id FROM novel_scene_plans WHERE ?3='worldview' AND project_id=?1 AND location_id=?2
    UNION
    SELECT scene_id FROM novel_scene_links
    WHERE project_id=?1 AND entity_type=?3 AND entity_id=?2
)";

pub(crate) enum SceneReferenceTarget<'a> {
    Worldview(&'a str),
    OutlineNode(&'a str),
}

pub(crate) fn referenced_scenes_in_conn(
    conn: &Connection,
    project: &str,
    target: SceneReferenceTarget<'_>,
    limit: i64,
    offset: i64,
) -> AppResult<Value> {
    ensure_novel_project(conn, project, false)?;
    let (kind, id) = match target {
        SceneReferenceTarget::Worldview(id) => {
            ensure_worldview(conn, project, id)?;
            ("worldview", id)
        }
        SceneReferenceTarget::OutlineNode(id) => {
            ensure_outline_node(conn, project, id)?;
            ("outline_node", id)
        }
    };
    if !(1..=200).contains(&limit) || offset < 0 {
        return Err(AppError::Validation(
            "每页可查 1 到 200 个场景，起始位置不能为负".into(),
        ));
    }
    let total: i64 = conn.query_row(
        &format!("{MATCHED} SELECT COUNT(*) FROM matched"),
        params![project, id, kind],
        |row| row.get(0),
    )?;
    let mut stmt = conn.prepare(&format!(
        "{MATCHED}
        SELECT s.id, s.title, s.chapter_id, COALESCE(c.title,''), v.title, (?3='worldview' AND s.location_id IS ?2),
               l.id IS NOT NULL, COALESCE(l.role,''), COALESCE(l.note,''),
               EXISTS(SELECT 1 FROM novel_active_chapters a WHERE a.project_id=s.project_id AND a.id=s.chapter_id)
        FROM matched m JOIN novel_scene_plans s ON s.id=m.id AND s.project_id=?1
        LEFT JOIN novel_chapters c ON c.id=s.chapter_id AND c.project_id=?1
        LEFT JOIN novel_volumes v ON v.id=c.volume_id AND v.project_id=?1
        LEFT JOIN novel_scene_links l ON l.project_id=?1 AND l.scene_id=s.id
              AND l.entity_type=?3 AND l.entity_id=?2
        ORDER BY v.id IS NULL, v.sort_order, v.created_at, v.id,
                 c.sort_order, c.created_at, c.id, s.sort_order, s.created_at, s.id
        LIMIT ?4 OFFSET ?5"
    ))?;
    let scenes = stmt.query_map(params![project, id, kind, limit, offset], |row| {
        Ok(json!({
            "sceneId":row.get::<_,String>(0)?, "sceneTitle":row.get::<_,String>(1)?,
            "chapterId":row.get::<_,String>(2)?, "chapterTitle":row.get::<_,String>(3)?,
            "volumeTitle":row.get::<_,Option<String>>(4)?, "primaryLocation":row.get::<_,bool>(5)?,
            "linked":row.get::<_,bool>(6)?, "role":row.get::<_,String>(7)?, "note":row.get::<_,String>(8)?,
            "chapterAvailable":row.get::<_,bool>(9)?,
        }))
    })?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut result = json!({"scenes":scenes, "total":total});
    if let SceneReferenceTarget::OutlineNode(id) = target {
        result["outlineNodeId"] = json!(id);
    }
    Ok(result)
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::{novel_story_planning as planning,project_workspace as projects};
    use projects::chapter_merge::{NovelChapterMergeInput,novel_chapter_merge_apply_impl,novel_chapter_merge_preview_impl};

    #[test]
    fn reverse_references_keep_retired_titles_notes_and_exact_pages_but_never_claim_active_navigation() {
        let db=Db::open_in_memory().unwrap();
        let project=projects::workspace_project_save_impl(&db,None,"反查历史测试".into(),"novel".into(),None,None,None).unwrap().id;
        let target=projects::novel_chapter_save_impl(&db,None,project.clone(),None,"保留章".into(),Some(0)).unwrap().id;
        let source=projects::novel_chapter_save_impl(&db,None,project.clone(),None,"退役章".into(),Some(1)).unwrap().id;
        projects::novel_chapter_save_content_impl(&db,&target,"当前稿".into()).unwrap();
        projects::novel_chapter_save_content_impl(&db,&source,"历史稿".into()).unwrap();
        let outline=planning::outline_node_save_impl(&db,&project,None,planning::NovelOutlineNodeDraft{
            parent_id:None,node_kind:"beat".into(),title:"故事节点".into(),summary:String::new(),status:"planned".into(),target_chapter_id:None,sort_order:0,
        }).unwrap().id;
        let merge=NovelChapterMergeInput{target_chapter_id:target.clone(),source_chapter_id:source.clone()};
        let preview=novel_chapter_merge_preview_impl(&db,&project,merge.clone()).unwrap();
        novel_chapter_merge_apply_impl(&db,&project,merge,&preview.preview_hash).unwrap();
        let world=uuid::Uuid::new_v4().to_string();let live_scene=uuid::Uuid::new_v4().to_string();let legacy_scene=uuid::Uuid::new_v4().to_string();
        db.with_transaction(|conn| {
            conn.execute("INSERT INTO novel_worldview_entries(id,project_id,kind,name,description,tags,sort_order,created_at,updated_at)
                VALUES(?1,?2,'location','测试地点','','[]',0,?3,?3)",params![world,project,now_iso()])?;
            for (scene,chapter,title) in [(&live_scene,&target,"现行场景"),(&legacy_scene,&source,"旧关联证据场景")] {
                // 第二条模拟旧版本保留在退役章的历史关联；正常新写入口已拒绝此情况。
                conn.execute("INSERT INTO novel_scene_plans(id,project_id,chapter_id,title,location_id,created_at,updated_at)
                    VALUES(?1,?2,?3,?4,?5,?6,?6)",params![scene,project,chapter,title,world,now_iso()])?;
                for (kind,id) in [("worldview",&world),("outline_node",&outline)] {
                    conn.execute("INSERT INTO novel_scene_links(id,project_id,scene_id,entity_type,entity_id,role,note,created_at)
                       VALUES(?1,?2,?3,?4,?5,'原关联','原证据备注',?6)",params![uuid::Uuid::new_v4().to_string(),project,scene,kind,id,now_iso()])?;
                }
            }
            Ok(())
        }).unwrap();
        for is_outline in [false,true] {
            let get=|offset|db.with_read(|conn| {
                let kind=if is_outline {SceneReferenceTarget::OutlineNode(&outline)} else {SceneReferenceTarget::Worldview(&world)};
                referenced_scenes_in_conn(conn,&project,kind,1,offset)
            }).unwrap();
            let live=get(0);let historical=get(1);let empty=get(2);
            assert_eq!(live["total"],2);assert_eq!(historical["total"],2);assert_eq!(empty["total"],2);
            assert_eq!(empty["scenes"],json!([]));
            assert_eq!(live["scenes"][0]["sceneId"],live_scene);assert_eq!(live["scenes"][0]["chapterAvailable"],true);
            assert_eq!(historical["scenes"][0]["sceneId"],legacy_scene);assert_eq!(historical["scenes"][0]["chapterId"],source);
            assert_eq!(historical["scenes"][0]["chapterTitle"],"退役章");assert_eq!(historical["scenes"][0]["chapterAvailable"],false);
            assert_eq!(historical["scenes"][0]["sceneTitle"],"旧关联证据场景");assert_eq!(historical["scenes"][0]["note"],"原证据备注");
            assert_eq!(historical["scenes"][0]["linked"],true);assert_eq!(historical["scenes"][0]["primaryLocation"],!is_outline);
        }
        let foreign=projects::workspace_project_save_impl(&db,None,"另一作品".into(),"novel".into(),None,None,None).unwrap().id;
        assert!(db.with_read(|conn|referenced_scenes_in_conn(conn,&foreign,SceneReferenceTarget::Worldview(&world),1,0)).is_err());
        assert!(db.with_read(|conn|referenced_scenes_in_conn(conn,&foreign,SceneReferenceTarget::OutlineNode(&outline),1,0)).is_err());
        projects::workspace_project_set_status_impl(&db,&project,"archived".into()).unwrap();
        let archived=db.with_read(|conn|referenced_scenes_in_conn(conn,&project,SceneReferenceTarget::Worldview(&world),2,0)).unwrap();
        assert_eq!(archived["total"],2);assert_eq!(archived["scenes"][1]["chapterAvailable"],false);
    }
}
