//! FLOW-03 方案 D：能力缺口只读提示的口径。
//!
//! 只统计「必需 + 未就绪」，不把推荐项算成缺口，也不因 limit 截断而少报总数。

use super::*;
use task_dock_lib::collab::actor::Actor;
use task_dock_lib::development_lifecycle::capability_gaps::{
    capability_gaps as read_gaps, CapabilityGapsRequest,
};

fn seed(db: &Db) {
    db.with_transaction(|conn| {
        conn.execute_batch(
            r#"
            INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
              VALUES ('novel','小说项目','novel','active','2026-12-05','2026-12-05');
            INSERT INTO project_capabilities(id,name,category,description,mastery,mastery_note,created_at,updated_at)
              VALUES ('c1','性能压测','tool','','unknown','','2026-12-05','2026-12-05'),
                     ('c2','真机回归','human','','unknown','','2026-12-05','2026-12-05'),
                     ('c3','可选用例库','tool','','unknown','','2026-12-05','2026-12-05'),
                     ('c4','已解决能力','tool','','unknown','','2026-12-05','2026-12-05'),
                     ('c5','外项目能力','tool','','unknown','','2026-12-05','2026-12-05');
            INSERT INTO project_capability_requirements(id,project_id,capability_id,necessity,target_level,
                status,impact,alternative,source,sort_order,created_at,updated_at)
              VALUES ('r1','a','c1','required','proficient','open','压测缺环境','','user',0,'2026-12-05','2026-12-05'),
                     ('r2','a','c2','required','basic','open','缺真机','','user',1,'2026-12-05','2026-12-05'),
                     ('r3','a','c3','optional','basic','open','','','user',2,'2026-12-05','2026-12-05'),
                     ('r4','a','c4','required','basic','resolved','','','user',3,'2026-12-05','2026-12-05'),
                     ('r5','b','c5','required','basic','open','外项目','','user',0,'2026-12-05','2026-12-05');
            "#,
        )?;
        Ok(())
    })
    .unwrap();
}

fn request(root: &str, limit: Option<usize>) -> CapabilityGapsRequest {
    serde_json::from_value(serde_json::json!({ "workspaceProjectId": root, "limit": limit })).unwrap()
}

#[test]
fn only_required_open_gaps_are_listed_and_total_ignores_the_limit() {
    let db = setup();
    seed(&db);
    let actor = Actor::ui();
    let page = read_gaps(&db, &actor, &request("a", None)).unwrap();
    assert_eq!(page.total, 2);
    let names = page
        .gaps
        .iter()
        .map(|gap| gap.capability_name.as_str())
        .collect::<Vec<_>>();
    assert_eq!(names, vec!["性能压测", "真机回归"]);
    assert_eq!(page.gaps[0].target_level, "proficient");
    assert!(!page.truncated);

    // limit 只截断列表，不篡改总数；同时把 truncated 标出来。
    let one = read_gaps(&db, &actor, &request("a", Some(1))).unwrap();
    assert_eq!(one.gaps.len(), 1);
    assert_eq!(one.total, 2);
    assert!(one.truncated);
}

#[test]
fn capability_gaps_stay_inside_development_projects() {
    let db = setup();
    seed(&db);
    let actor = Actor::ui();
    let other = read_gaps(&db, &actor, &request("b", None)).unwrap();
    assert_eq!(other.total, 1);
    assert_eq!(other.gaps[0].capability_name, "外项目能力");
    let novel = read_gaps(&db, &actor, &request("novel", None)).unwrap_err();
    assert!(matches!(novel, AppError::Validation(_)), "{novel:?}");
}