//! 开发生命周期集成测试：production lib + 真实 SQLite，不编译无关 lib 单元测试。

use task_dock_lib::db::Db;
use task_dock_lib::development_lifecycle::{
    get_object, list_items, EntityRef, LifecycleObjectRequest, LifecycleRequest, WorkItem,
};
use task_dock_lib::error::AppError;

#[path = "development_lifecycle/actions.rs"]
mod actions;
#[path = "development_lifecycle/artifact_tests.rs"]
mod artifact_tests;
#[path = "development_lifecycle/backup.rs"]
mod backup;
#[path = "development_lifecycle/build_commit.rs"]
mod build_commit;
#[path = "development_lifecycle/build_reviews.rs"]
mod build_reviews;
#[path = "development_lifecycle/capability_gaps.rs"]
mod capability_gaps;
#[path = "development_lifecycle/capability_links.rs"]
mod capability_links;
#[path = "development_lifecycle/delivery.rs"]
mod delivery;
#[path = "development_lifecycle/monitor.rs"]
mod monitor;
#[path = "development_lifecycle/detail.rs"]
mod detail;
#[path = "development_lifecycle/evidence_detail.rs"]
mod evidence_detail;
#[path = "development_lifecycle/feature_design.rs"]
mod feature_design;
#[path = "development_lifecycle/feature_task_create.rs"]
mod feature_task_create;
#[path = "development_lifecycle/git_review.rs"]
mod git_review;
#[path = "development_lifecycle/intake.rs"]
mod intake;
#[path = "development_lifecycle/issue_pool.rs"]
mod issue_pool;
#[path = "development_lifecycle/issue_work.rs"]
mod issue_work;
#[path = "development_lifecycle/ipc.rs"]
mod ipc;
#[path = "development_lifecycle/item_operations.rs"]
mod item_operations;
#[path = "development_lifecycle/task_context_projection.rs"]
mod task_context_projection;
#[path = "development_lifecycle/item_link.rs"]
mod item_link;
#[path = "development_lifecycle/item_quality.rs"]
mod item_quality;
#[path = "development_lifecycle/queries.rs"]
mod queries;
#[path = "development_lifecycle/relations.rs"]
mod relations;
#[path = "development_lifecycle/release_candidates.rs"]
mod release_candidates;
#[path = "development_lifecycle/requirement_trace.rs"]
mod requirement_trace;
#[path = "development_lifecycle/requirement_close.rs"]
mod requirement_close;
#[path = "development_lifecycle/schedule.rs"]
mod schedule;
#[path = "development_lifecycle/task_execution.rs"]
mod task_execution;
#[path = "development_lifecycle/triage.rs"]
mod triage;
#[cfg(debug_assertions)]
#[path = "development_lifecycle/upgrade.rs"]
mod upgrade;

fn setup() -> Db {
    let db = Db::open_in_memory().unwrap();
    seed_lifecycle_fixture(&db);
    db
}

fn seed_lifecycle_fixture(db: &Db) {
    db.with_transaction(|conn| {
        conn.execute_batch(r#"
          INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
            VALUES ('a','项目 A','development','active','2026-12-05','2026-12-05'),
                   ('b','项目 B','development','active','2026-12-05','2026-12-05');
          INSERT INTO planning_projects(id,name,workspace_project_id,is_active,archived,created_at,updated_at)
            VALUES ('current','当前计划','a',1,0,'2026-12-05','2026-12-05'),
                   ('old','旧计划','a',0,0,'2026-12-04','2026-12-05'),
                   ('arch','归档计划','a',0,1,'2026-12-03','2026-12-05'),
                   ('foreign','外项目计划','b',1,0,'2026-12-05','2026-12-05');
          UPDATE workspace_projects SET active_plan_id='current' WHERE id='a';
          UPDATE workspace_projects SET active_plan_id='foreign' WHERE id='b';
          INSERT INTO collab_issues(id,project_id,kind,title,description,status,created_at,updated_at)
            VALUES ('i1','current','feature','预览 100%_test','需求正文','open','2026-12-05','2026-12-05'),
                   ('b1','old','bug','拖拽 Bug','Bug 正文','resolved','2026-12-05','2026-12-05'),
                   ('iarch','arch','improvement','历史需求','旧需求正文','open','2026-12-05','2026-12-05'),
                   ('iforeign','foreign','feature','外项目私有需求','不应泄露','open','2026-12-05','2026-12-05');
          INSERT INTO planning_features(id,project_id,title,created_at,updated_at)
            VALUES ('f1','current','预览功能','2026-12-05','2026-12-05'),
                   ('fold','old','旧计划功能','2026-12-05','2026-12-05'),
                   ('farch','arch','归档功能','2026-12-05','2026-12-05');
          INSERT INTO tasks(id,title,status,created_at,updated_at)
            VALUES ('t1','实现预览','pending','2026-12-05','2026-12-05'),
                   ('t2','验收已完成任务','completed','2026-12-05','2026-12-05'),
                   ('manual','DWS 手工任务','pending','2026-12-05','2026-12-05'),
                   ('unlinked','未归属任务','pending','2026-12-05','2026-12-05'),
                   ('foreign-task','外项目任务','pending','2026-12-05','2026-12-05');
          INSERT INTO workspace_task_links(project_id,task_id,created_at)
            VALUES ('a','t1','2026-12-05'),('a','t2','2026-12-05'),('b','foreign-task','2026-12-05');
          INSERT INTO planning_milestones(id,project_id,name,kind,created_at,updated_at)
            VALUES ('phase','current','实现阶段','phase','2026-12-05','2026-12-05');
          INSERT INTO task_plan_links(id,task_id,project_id,phase_id,created_at)
            VALUES ('tp','t1','a','phase','2026-12-05');
          INSERT INTO dws_task_links(id,project_id,task_id,created_at,updated_at)
            VALUES ('d1','a','t1','2026-12-05','2026-12-05'),('d2','a','manual','2026-12-05','2026-12-05');
          INSERT INTO planning_feature_task_links(id,workspace_project_id,feature_id,task_id,relation,created_at)
            VALUES ('ft','a','f1','t1','implements','2026-12-05');
          INSERT INTO collab_plans(id,project_id,issue_id,title,status,breakdown_json,created_at,updated_at)
            VALUES ('c1','current','i1','预览设计方案','draft','[{"title":"实现"}]','2026-12-05','2026-12-05'),
                   ('c2','old',NULL,'待审批方案','in_review','[]','2026-12-05','2026-12-05'),
                   ('c3','current',NULL,'已批准方案','approved','[{"title":"实现"}]','2026-12-05','2026-12-05'),
                   ('ca','current',NULL,'待验收方案','accepting','[]','2026-12-05','2026-12-05');
          INSERT INTO collab_issue_links(id,issue_id,target_kind,target_id,relation,created_at)
            VALUES ('ip','i1','plan','c1','related','2026-12-05');
          INSERT INTO collab_plan_links(id,plan_id,target_kind,target_id,created_at)
            VALUES ('pi','c1','issue','i1','2026-12-05'),('pt','ca','task','t2','2026-12-05');
        "#)?;
        Ok(())
    }).unwrap();
}

fn request() -> LifecycleRequest {
    LifecycleRequest {
        workspace_project_id: "a".into(),
        ..Default::default()
    }
}

fn object(kind: &str, id: &str) -> LifecycleObjectRequest {
    LifecycleObjectRequest {
        r#ref: EntityRef {
            workspace_project_id: "a".into(),
            kind: kind.into(),
            id: id.into(),
            planning_project_id: None,
        },
    }
}

fn has_action(item: &WorkItem, id: &str) -> bool {
    item.actions
        .iter()
        .any(|action| action.id == id && action.enabled)
}
