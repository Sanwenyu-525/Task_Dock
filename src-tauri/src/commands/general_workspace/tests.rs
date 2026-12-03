//! 通用工作台单元测试

use super::*;
use crate::commands::project_workspace::{
    workspace_item_list_impl, workspace_item_save_impl, workspace_project_delete_impl,
    workspace_project_save_impl, workspace_task_link_add_impl,
};
use std::collections::BTreeSet;

fn temp_db_path(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "td-general-{}-{}",
        tag,
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).expect("创建临时目录");
    dir.join("test.db")
}

fn create_project(
    db: &Db,
    name: &str,
    kind: &str,
) -> crate::commands::project_workspace::WorkspaceProject {
    workspace_project_save_impl(
        db,
        None,
        name.to_string(),
        kind.to_string(),
        None,
        None,
        None,
    )
    .expect("创建项目")
}

fn sample_stages() -> Vec<TemplateStageInput> {
    serde_json::from_value(serde_json::json!([
        {
            "title": "准备阶段",
            "items": ["调研目标", "列出清单"],
            "milestone": { "title": "准备完成", "note": "开工前检查" }
        },
        {
            "title": "执行阶段",
            "items": ["落地第一项", "落地第二项"],
            "milestone": { "title": "执行完成" }
        }
    ]))
    .expect("模板样例合法")
}

// ── V1 收口验收补充（2026-11-17）─────────────────────────────────────

struct TemplateDef {
    id: &'static str,
    expected_items: usize,
    expected_milestones: usize,
    stage_titles: Vec<&'static str>,
    milestone_titles: Vec<&'static str>,
    stages: serde_json::Value,
}

/// 与前端 `templates.ts` 的六个模板逐一对照（事项/里程碑/阶段标题）。
fn template_defs() -> Vec<TemplateDef> {
    vec![
        TemplateDef {
            id: "blank",
            expected_items: 0,
            expected_milestones: 0,
            stage_titles: vec![],
            milestone_titles: vec![],
            stages: serde_json::json!([]),
        },
        TemplateDef {
            id: "study-plan",
            expected_items: 6,
            expected_milestones: 3,
            stage_titles: vec!["目标梳理", "计划拆解", "学习执行"],
            milestone_titles: vec!["目标确认", "计划就绪", "阶段验收"],
            stages: serde_json::json!([
                { "title": "目标梳理", "items": ["明确学习目标", "盘点已有基础"], "milestone": { "title": "目标确认", "note": "目标与基础盘点完成" } },
                { "title": "计划拆解", "items": ["制定学习计划", "准备学习资料"], "milestone": { "title": "计划就绪" } },
                { "title": "学习执行", "items": ["按计划学习", "练习与复盘"], "milestone": { "title": "阶段验收" } }
            ]),
        },
        TemplateDef {
            id: "personal-plan",
            expected_items: 5,
            expected_milestones: 3,
            stage_titles: vec!["现状盘点", "计划制定", "跟进调整"],
            milestone_titles: vec!["现状清晰", "计划落地", "阶段回顾"],
            stages: serde_json::json!([
                { "title": "现状盘点", "items": ["梳理现状与期望"], "milestone": { "title": "现状清晰" } },
                { "title": "计划制定", "items": ["拆解行动步骤", "安排时间节奏"], "milestone": { "title": "计划落地" } },
                { "title": "跟进调整", "items": ["执行行动项", "定期回顾调整"], "milestone": { "title": "阶段回顾" } }
            ]),
        },
        TemplateDef {
            id: "content-production",
            expected_items: 7,
            expected_milestones: 3,
            stage_titles: vec!["选题策划", "素材准备", "制作发布"],
            milestone_titles: vec!["选题定稿", "素材就绪", "成品交付"],
            stages: serde_json::json!([
                { "title": "选题策划", "items": ["确定选题", "调研参考案例"], "milestone": { "title": "选题定稿" } },
                { "title": "素材准备", "items": ["收集素材", "整理素材清单"], "milestone": { "title": "素材就绪" } },
                { "title": "制作发布", "items": ["完成初稿", "审核修改", "发布成品"], "milestone": { "title": "成品交付" } }
            ]),
        },
        TemplateDef {
            id: "event-planning",
            expected_items: 7,
            expected_milestones: 3,
            stage_titles: vec!["方案策划", "筹备落实", "执行复盘"],
            milestone_titles: vec!["方案确认", "筹备就绪", "活动收官"],
            stages: serde_json::json!([
                { "title": "方案策划", "items": ["确定目标与规模", "拟定活动方案"], "milestone": { "title": "方案确认" } },
                { "title": "筹备落实", "items": ["排期与预算", "落实场地与物料", "邀约参与人员"], "milestone": { "title": "筹备就绪" } },
                { "title": "执行复盘", "items": ["现场执行", "整理反馈复盘"], "milestone": { "title": "活动收官" } }
            ]),
        },
        TemplateDef {
            id: "research",
            expected_items: 6,
            expected_milestones: 3,
            stage_titles: vec!["问题界定", "方案设计", "分析总结"],
            milestone_titles: vec!["问题界定", "方案成型", "成果交付"],
            stages: serde_json::json!([
                { "title": "问题界定", "items": ["明确研究问题", "检索文献资料"], "milestone": { "title": "问题界定" } },
                { "title": "方案设计", "items": ["设计研究方法", "制定执行计划"], "milestone": { "title": "方案成型" } },
                { "title": "分析总结", "items": ["收集分析资料", "撰写结论报告"], "milestone": { "title": "成果交付" } }
            ]),
        },
    ]
}

fn stages_of(value: &serde_json::Value) -> Vec<TemplateStageInput> {
    serde_json::from_value(value.clone()).expect("模板阶段结构合法")
}

fn count_direct(db: &Db, project_id: &str, table: &str) -> i64 {
    let sql = format!("SELECT COUNT(*) FROM {table} WHERE project_id = ?1");
    db.with_read(|c| {
        let n: i64 = c.query_row(&sql, params![project_id], |r| r.get(0))?;
        Ok(n)
    })
    .expect("直接计数")
}

fn hex_hash(bytes: &[u8]) -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

mod part_01;
mod part_02;
