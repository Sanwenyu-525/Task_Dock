//! 上下文配置、装配与预览测试。

use super::*;
use crate::capability::knowledge::{self, KnowledgeBaseInput};

fn temp_dir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("td-ctx-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn save_validates_references_and_duplicate_is_independent() {
    let db = Db::open_in_memory().unwrap();
    let mut config = ContextConfig::default();
    config.kb_ids.push("missing".into());
    assert!(save_impl(
        &db,
        ContextInput {
            id: None,
            name: "上下文".into(),
            description: String::new(),
            project_id: None,
            config,
        }
    )
    .is_err());

    let profile = save_impl(
        &db,
        ContextInput {
            id: None,
            name: "上下文".into(),
            description: String::new(),
            project_id: None,
            config: ContextConfig {
                rules: "保持人物一致".into(),
                ..Default::default()
            },
        },
    )
    .unwrap();
    let copy = duplicate_impl(&db, &profile.id).unwrap();
    assert!(copy.name.contains("副本"));
    assert_ne!(copy.id, profile.id);
    let updated = save_impl(
        &db,
        ContextInput {
            id: Some(copy.id.clone()),
            name: "副本改名".into(),
            description: String::new(),
            project_id: None,
            config: ContextConfig::default(),
        },
    )
    .unwrap();
    assert_eq!(updated.name, "副本改名");
    assert_eq!(
        get_impl(&db, &profile.id).unwrap().config.rules,
        "保持人物一致"
    );
}

fn seed_project(db: &Db, id: &str, name: &str) {
    let now = now_iso();
    db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO workspace_projects(id,name,kind,root_path,dev_project_id,note,status,created_at,updated_at) \
                 VALUES(?1,?2,'general','',NULL,'','active',?3,?3)",
                params![id, name, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
}

fn seed_task(db: &Db, id: &str, project: Option<&str>) {
    let now = now_iso();
    db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO tasks(id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at) \
                 VALUES(?1,?1,'',2,'pending','','[]',0,?2,?2)",
                params![id, now],
            )?;
            if let Some(project) = project {
                conn.execute(
                    "INSERT INTO workspace_task_links(project_id,task_id,created_at) VALUES(?1,?2,?3)",
                    params![project, id, now],
                )?;
            }
            Ok::<_, AppError>(())
        })
        .unwrap();
}

fn project_kb(db: &Db, name: &str, project: &str) -> String {
    knowledge::create_base_impl(
        db,
        KnowledgeBaseInput {
            name: name.into(),
            description: String::new(),
            kind: "project".into(),
            project_id: Some(project.into()),
            workspace_id: None,
        },
    )
    .unwrap()
    .id
}

#[test]
fn context_profile_rejects_cross_project_resources() {
    let db = Db::open_in_memory().unwrap();
    seed_project(&db, "p1", "项目一");
    seed_project(&db, "p2", "项目二");
    let kb_a = project_kb(&db, "A 库", "p1");
    let kb_b = project_kb(&db, "B 库", "p2");
    let kb_global = knowledge::create_base_impl(
        &db,
        KnowledgeBaseInput {
            name: "全局库".into(),
            description: String::new(),
            kind: "personal".into(),
            project_id: None,
            workspace_id: None,
        },
    )
    .unwrap()
    .id;
    seed_task(&db, "t-a", Some("p1"));
    seed_task(&db, "t-b", Some("p2"));
    seed_task(&db, "t-global", None);

    let save = |project: Option<&str>, kb_ids: Vec<String>, task_ids: Vec<String>| {
        save_impl(
            &db,
            ContextInput {
                id: None,
                name: "上下文".into(),
                description: String::new(),
                project_id: project.map(str::to_string),
                config: ContextConfig {
                    kb_ids,
                    task_ids,
                    ..Default::default()
                },
            },
        )
    };

    // 项目上下文：可绑全局库 + 本项目库 + 本项目任务。
    let profile = save(
        Some("p1"),
        vec![kb_a.clone(), kb_global.clone()],
        vec!["t-a".into()],
    )
    .unwrap();
    assert_eq!(profile.project_id.as_deref(), Some("p1"));

    // 其他项目私有库 / 任务一律拒绝保存。
    assert!(save(Some("p1"), vec![kb_b.clone()], vec![]).is_err());
    assert!(save(Some("p1"), vec![], vec!["t-b".into()]).is_err());
    // 项目上下文不能绑定全局任务（没有项目归属）。
    assert!(save(Some("p1"), vec![], vec!["t-global".into()]).is_err());

    // 全局上下文：不能绑项目私有库 / 项目任务。
    assert!(save(None, vec![kb_b.clone()], vec![]).is_err());
    assert!(save(None, vec![kb_a.clone()], vec![]).is_err());
    assert!(save(None, vec![kb_global.clone()], vec![]).is_ok());
    assert!(save(None, vec![], vec!["t-a".into()]).is_err());
    assert!(save(None, vec![], vec!["t-global".into()]).is_ok());

    // 绕过保存直接写入旧配置（模拟历史数据）：装配必须重新判定并拒绝。
    let now = now_iso();
    let legacy_config = serde_json::to_string(&ContextConfig {
        kb_ids: vec![kb_b],
        task_ids: vec!["t-b".into()],
        ..Default::default()
    })
    .unwrap();
    db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO capability_contexts(id,name,description,project_id,config_json,created_at,updated_at) \
                 VALUES('legacy','旧配置','','p1',?1,?2,?2)",
                params![legacy_config, now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    assert!(assemble_impl(&db, Some("legacy"), None, None, None, None, None).is_err());

    // 项目删除后，已保存的上下文必须重新判定，不能继续装配。
    let project_profile = save(Some("p1"), vec![kb_a], vec!["t-a".into()]).unwrap();
    db.with_conn(|conn| {
        conn.execute("DELETE FROM workspace_projects WHERE id='p1'", [])?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    assert!(
        assemble_impl(&db, Some(&project_profile.id), None, None, None, None, None).is_err(),
        "项目删除后上下文必须拒绝装配"
    );
}

#[test]
fn project_assembly_limits_global_knowledge_to_linked_documents() {
    let db = Db::open_in_memory().unwrap();
    seed_project(&db, "p1", "项目一");
    let kb_global = knowledge::create_base_impl(
        &db,
        KnowledgeBaseInput {
            name: "全局库".into(),
            description: String::new(),
            kind: "personal".into(),
            project_id: None,
            workspace_id: None,
        },
    )
    .unwrap()
    .id;
    let linked = knowledge::create_text_impl(&db, &kb_global, "共享.md", "LinkedToken 内容")
        .unwrap()
        .1
        .unwrap();
    knowledge::create_text_impl(&db, &kb_global, "未关联.md", "PrivateToken 内容").unwrap();
    knowledge::add_link_impl(&db, &linked, "project", "p1", "", None).unwrap();

    let profile = save_impl(
        &db,
        ContextInput {
            id: None,
            name: "项目上下文".into(),
            description: String::new(),
            project_id: Some("p1".into()),
            config: ContextConfig {
                kb_ids: vec![kb_global.clone()],
                ..Default::default()
            },
        },
    )
    .unwrap();

    let bundle = assemble_impl(&db, Some(&profile.id), None, Some("p1"), None, None, None).unwrap();
    let knowledge = bundle
        .sections
        .iter()
        .find(|section| section.kind == "knowledge")
        .expect("应包含知识段");
    assert_eq!(knowledge.items.len(), 1);
    assert_eq!(knowledge.items[0].id, linked);
    assert!(knowledge.items[0].excerpt.contains("LinkedToken"));
    assert!(!knowledge.items[0].excerpt.contains("PrivateToken"));

    // 显式请求另一个项目必须被拒绝，而不是静默按 Profile 项目装配。
    assert!(assemble_impl(&db, Some(&profile.id), None, Some("p2"), None, None, None).is_err());
}

#[test]
fn assemble_respects_budget_and_sources() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("assemble");
    let file = data.join("a.md");
    std::fs::write(&file, "苏州城外的雨夜，林深抵达旧城。".repeat(20)).unwrap();
    let kb_id = knowledge::create_base_impl(
        &db,
        KnowledgeBaseInput {
            name: "小说".into(),
            description: String::new(),
            kind: "personal".into(),
            project_id: None,
            workspace_id: None,
        },
    )
    .unwrap()
    .id;
    knowledge::import_file_impl(
        &db,
        &data,
        &kb_id,
        file.to_str().unwrap(),
        "reference",
        None,
    )
    .unwrap();
    let config = ContextConfig {
        kb_ids: vec![kb_id],
        // 规则占掉大半预算，确保知识片段必须被截断。
        rules: "保持时间线一致与人物设定一致。".repeat(10),
        ..Default::default()
    };
    let bundle = assemble_impl(
        &db,
        None,
        Some(config.clone()),
        None,
        None,
        Some("雨夜"),
        None,
    )
    .unwrap();
    assert!(bundle.total_chars > 0);
    assert!(bundle.sections.iter().any(|s| s.kind == "knowledge"));
    assert!(bundle.sources.iter().any(|s| s.kind == "knowledge"));
    let small =
        assemble_impl(&db, None, Some(config), None, None, Some("雨夜"), Some(200)).unwrap();
    assert!(small.total_chars <= 200);
    assert!(small.truncated);
    std::fs::remove_dir_all(data).ok();
}

/// 草稿预览：`config` 必须是「当前草稿」，不能被库内已保存配置覆盖。
#[test]
fn assemble_prefers_draft_config_over_saved_profile() {
    let db = Db::open_in_memory().unwrap();
    seed_project(&db, "p1", "项目一");
    seed_project(&db, "p2", "项目二");
    let kb_old = project_kb(&db, "旧库", "p1");
    let kb_new = project_kb(&db, "新库", "p1");
    knowledge::create_text_impl(&db, &kb_old, "旧.md", "OldToken 内容").unwrap();
    knowledge::create_text_impl(&db, &kb_new, "新.md", "NewToken 内容").unwrap();
    let kb_b = project_kb(&db, "B 库", "p2");

    let profile = save_impl(
        &db,
        ContextInput {
            id: None,
            name: "已保存".into(),
            description: String::new(),
            project_id: Some("p1".into()),
            config: ContextConfig {
                rules: "旧规则".into(),
                kb_ids: vec![kb_old.clone()],
                ..Default::default()
            },
        },
    )
    .unwrap();

    // 1) 改规则后立即预览：必须反映新规则。
    let draft = ContextConfig {
        rules: "新规则".into(),
        kb_ids: vec![kb_old.clone()],
        ..Default::default()
    };
    let bundle = assemble_impl(
        &db,
        Some(&profile.id),
        Some(draft),
        Some("p1"),
        None,
        None,
        None,
    )
    .unwrap();
    let rules = bundle
        .sections
        .iter()
        .find(|section| section.kind == "rules")
        .expect("应包含规则段");
    assert!(
        rules.items[0].excerpt.contains("新规则"),
        "草稿规则必须生效"
    );
    assert!(!rules.items[0].excerpt.contains("旧规则"));

    // 2) 改知识库绑定后立即预览：必须使用新库。
    let draft = ContextConfig {
        rules: String::new(),
        kb_ids: vec![kb_new.clone()],
        ..Default::default()
    };
    let bundle = assemble_impl(
        &db,
        Some(&profile.id),
        Some(draft),
        Some("p1"),
        None,
        None,
        None,
    )
    .unwrap();
    let knowledge = bundle
        .sections
        .iter()
        .find(|section| section.kind == "knowledge")
        .expect("应包含知识段");
    assert!(
        knowledge
            .items
            .iter()
            .any(|item| item.excerpt.contains("NewToken")),
        "草稿知识库必须生效: {:?}",
        knowledge.items
    );
    assert!(!knowledge
        .items
        .iter()
        .any(|item| item.excerpt.contains("OldToken")));

    // 3) 改项目归属后预览：按新项目校验（p1 私有库放到 p2 下必须被拒绝）。
    let draft = ContextConfig {
        kb_ids: vec![kb_old.clone()],
        ..Default::default()
    };
    let err = assemble_impl(
        &db,
        Some(&profile.id),
        Some(draft),
        Some("p2"),
        None,
        None,
        None,
    )
    .unwrap_err();
    assert!(err.to_string().contains("其他项目"), "{err}");

    // 4) 非法跨项目配置仍然被拒绝（草稿里直接绑 B 的私有库）。
    let draft = ContextConfig {
        kb_ids: vec![kb_b],
        ..Default::default()
    };
    assert!(assemble_impl(
        &db,
        Some(&profile.id),
        Some(draft),
        Some("p1"),
        None,
        None,
        None
    )
    .is_err());

    // 5) 未保存的新 Profile 能直接预览（无 id）。
    let draft = ContextConfig {
        rules: "草稿规则".into(),
        kb_ids: vec![kb_new],
        ..Default::default()
    };
    let bundle = assemble_impl(&db, None, Some(draft), Some("p1"), None, None, None).unwrap();
    assert!(bundle
        .sections
        .iter()
        .any(|section| section.kind == "rules"));

    // 6) 传入不存在的 id 但带草稿配置：按新建草稿处理，不报 NotFound。
    let draft = ContextConfig {
        rules: "未保存".into(),
        ..Default::default()
    };
    assert!(assemble_impl(
        &db,
        Some("no-such-profile"),
        Some(draft),
        Some("p1"),
        None,
        None,
        None
    )
    .is_ok());

    // 7) 按 ID 装配（无草稿）仍读库内配置，且项目错位继续拒绝（MCP 路径不变）。
    let bundle = assemble_impl(&db, Some(&profile.id), None, Some("p1"), None, None, None).unwrap();
    let rules = bundle
        .sections
        .iter()
        .find(|section| section.kind == "rules")
        .expect("应包含规则段");
    assert!(rules.items[0].excerpt.contains("旧规则"));
    assert!(assemble_impl(&db, Some(&profile.id), None, Some("p2"), None, None, None).is_err());
}

/// 删除项目后 Context 必须保留「孤儿」身份：不是 Global、不能装配、可重新绑定。
#[test]
fn deleted_project_leaves_context_orphaned_not_global() {
    let db = Db::open_in_memory().unwrap();
    seed_project(&db, "p1", "项目一");
    seed_project(&db, "p2", "项目二");
    let global_kb = knowledge::create_base_impl(
        &db,
        KnowledgeBaseInput {
            name: "全局库".into(),
            description: String::new(),
            kind: "personal".into(),
            project_id: None,
            workspace_id: None,
        },
    )
    .unwrap()
    .id;

    // 项目 A 的 Profile（绑定 A 私有库）与只含全局库的项目 B Profile。
    let kb_a = project_kb(&db, "A 库", "p1");
    let profile_a = save_impl(
        &db,
        ContextInput {
            id: None,
            name: "A 上下文".into(),
            description: String::new(),
            project_id: Some("p1".into()),
            config: ContextConfig {
                kb_ids: vec![kb_a],
                ..Default::default()
            },
        },
    )
    .unwrap();
    let profile_global_only = save_impl(
        &db,
        ContextInput {
            id: None,
            name: "B 上下文".into(),
            description: String::new(),
            project_id: Some("p2".into()),
            config: ContextConfig {
                kb_ids: vec![global_kb.clone()],
                ..Default::default()
            },
        },
    )
    .unwrap();
    let global_profile = save_impl(
        &db,
        ContextInput {
            id: None,
            name: "全局上下文".into(),
            description: String::new(),
            project_id: None,
            config: ContextConfig {
                kb_ids: vec![global_kb.clone()],
                ..Default::default()
            },
        },
    )
    .unwrap();
    assert_eq!(global_profile.scope_kind, "global");

    // 应用层入口删项目（p1）与直接删库（p2，只靠触发器兜底）都必须留下孤儿身份。
    crate::project_hub::service::delete_project(&db, "p1").unwrap();
    db.with_conn(|conn| {
        conn.execute("DELETE FROM workspace_projects WHERE id='p2'", [])?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    for profile in [&profile_a, &profile_global_only] {
        let after = get_impl(&db, &profile.id).unwrap();
        assert_eq!(
            after.scope_kind, "orphaned",
            "{} 不得退化为全局",
            profile.id
        );
        assert_eq!(after.project_id, None, "project_id 必须置空");
        assert_eq!(
            after.orphan_project_id.as_deref(),
            profile.project_id.as_deref(),
            "必须保留原项目 id"
        );
        let err = assemble_impl(&db, Some(&profile.id), None, None, None, None, None).unwrap_err();
        assert!(err.to_string().contains("所属项目已删除"), "{err}");
    }

    // 全局 Profile 完全不受影响。
    let global_after = get_impl(&db, &global_profile.id).unwrap();
    assert_eq!(global_after.scope_kind, "global");
    assert!(assemble_impl(&db, Some(&global_profile.id), None, None, None, None, None).is_ok());

    // 编辑孤儿配置但不改项目：必须保持孤儿，不能静默变成全局。
    let renamed = save_impl(
        &db,
        ContextInput {
            id: Some(profile_a.id.clone()),
            name: "A 改名".into(),
            description: String::new(),
            project_id: None,
            config: ContextConfig::default(),
        },
    )
    .unwrap();
    assert_eq!(renamed.scope_kind, "orphaned");
    assert_eq!(renamed.orphan_project_id.as_deref(), Some("p1"));

    // 孤儿不能被复制成「全局副本」。
    assert!(duplicate_impl(&db, &profile_a.id).is_err());

    // 重新绑定到新项目：恢复可用，装配按新项目校验并通过。
    seed_project(&db, "p3", "项目三");
    let rebound = save_impl(
        &db,
        ContextInput {
            id: Some(profile_a.id.clone()),
            name: "A 上下文".into(),
            description: String::new(),
            project_id: Some("p3".into()),
            config: ContextConfig {
                kb_ids: vec![global_kb],
                ..Default::default()
            },
        },
    )
    .unwrap();
    assert_eq!(rebound.scope_kind, "project");
    assert_eq!(rebound.project_id.as_deref(), Some("p3"));
    assert!(rebound.orphan_project_id.is_none());
    assert!(assemble_impl(&db, Some(&rebound.id), None, Some("p3"), None, None, None).is_ok());
}

#[test]
fn orphaned_profile_can_explicitly_become_global() {
    let db = Db::open_in_memory().unwrap();
    seed_project(&db, "p1", "项目一");
    seed_project(&db, "p2", "项目二");
    let global_kb = knowledge::create_base_impl(
        &db,
        KnowledgeBaseInput {
            name: "全局库".into(),
            description: String::new(),
            kind: "personal".into(),
            project_id: None,
            workspace_id: None,
        },
    )
    .unwrap()
    .id;
    let kb_a = project_kb(&db, "A 库", "p1");
    // 绑定项目私有库的孤儿：转全局必须被拒绝，不能把项目资源带进全局。
    let bound = save_impl(
        &db,
        ContextInput {
            id: None,
            name: "A 上下文".into(),
            description: String::new(),
            project_id: Some("p1".into()),
            config: ContextConfig {
                kb_ids: vec![kb_a],
                ..Default::default()
            },
        },
    )
    .unwrap();
    // 只含全局库的项目配置：删除项目后允许显式转全局。
    let convertible = save_impl(
        &db,
        ContextInput {
            id: None,
            name: "B 上下文".into(),
            description: String::new(),
            project_id: Some("p2".into()),
            config: ContextConfig {
                kb_ids: vec![global_kb.clone()],
                ..Default::default()
            },
        },
    )
    .unwrap();
    let already_global = save_impl(
        &db,
        ContextInput {
            id: None,
            name: "全局上下文".into(),
            description: String::new(),
            project_id: None,
            config: ContextConfig {
                kb_ids: vec![global_kb],
                ..Default::default()
            },
        },
    )
    .unwrap();

    crate::project_hub::service::delete_project(&db, "p1").unwrap();
    crate::project_hub::service::delete_project(&db, "p2").unwrap();

    let denied = orphan_to_global_impl(&db, &bound.id).unwrap_err();
    assert!(
        denied.to_string().contains("项目私有") || denied.to_string().contains("全局"),
        "项目私有资源不得随转换进入全局: {denied}"
    );
    assert_eq!(get_impl(&db, &bound.id).unwrap().scope_kind, "orphaned");

    let converted = orphan_to_global_impl(&db, &convertible.id).unwrap();
    assert_eq!(converted.scope_kind, "global");
    assert_eq!(converted.project_id, None);
    assert!(converted.orphan_project_id.is_none());
    assert!(assemble_impl(&db, Some(&convertible.id), None, None, None, None, None).is_ok());

    // 非孤儿（包括本来就是全局的配置）不允许走这条恢复路径。
    assert!(orphan_to_global_impl(&db, &already_global.id).is_err());
}

#[test]
fn default_profile_is_unique_per_scope_and_replaces_previous() {
    let db = Db::open_in_memory().unwrap();
    seed_project(&db, "p1", "项目一");
    let save = |name: &str, project: Option<&str>| {
        save_impl(
            &db,
            ContextInput {
                id: None,
                name: name.into(),
                description: String::new(),
                project_id: project.map(str::to_string),
                config: ContextConfig::default(),
            },
        )
        .unwrap()
    };
    let a = save("A", Some("p1"));
    let b = save("B", Some("p1"));
    let global = save("全局", None);

    let a_default = set_default_impl(&db, &a.id).unwrap();
    assert!(a_default.is_default);

    // 同项目第二个默认生效后，旧默认必须被置 0（部分唯一索引约束）。
    let b_default = set_default_impl(&db, &b.id).unwrap();
    assert!(b_default.is_default);
    assert!(!get_impl(&db, &a.id).unwrap().is_default);

    // 全局默认与项目默认互不影响。
    let g_default = set_default_impl(&db, &global.id).unwrap();
    assert!(g_default.is_default);
    assert!(get_impl(&db, &b.id).unwrap().is_default);
}

#[test]
fn delete_default_profile_returns_explicit_fallback_hint() {
    let db = Db::open_in_memory().unwrap();
    seed_project(&db, "p1", "项目一");
    let a = save_impl(
        &db,
        ContextInput {
            id: None,
            name: "A".into(),
            description: String::new(),
            project_id: Some("p1".into()),
            config: ContextConfig::default(),
        },
    )
    .unwrap();
    let b = save_impl(
        &db,
        ContextInput {
            id: None,
            name: "B".into(),
            description: String::new(),
            project_id: Some("p1".into()),
            config: ContextConfig::default(),
        },
    )
    .unwrap();
    set_default_impl(&db, &a.id).unwrap();

    let report = delete_impl(&db, &a.id).unwrap();
    assert!(report.deleted);
    let fallback = report.fallback.expect("删除默认上下文必须返回回退提示");
    assert_eq!(fallback.kind, "next_profile");
    assert_eq!(fallback.profile_name.as_deref(), Some("B"));

    // 同作用域没有剩余 Profile：明确提示需要重新创建/指定，不按 updated_at 推断。
    let report2 = delete_impl(&db, &b.id).unwrap();
    assert_eq!(report2.fallback.expect("应仍有回退提示").kind, "none");
}

#[test]
fn task_binding_rejects_cross_project_and_global_mismatch() {
    let db = Db::open_in_memory().unwrap();
    seed_project(&db, "p1", "项目一");
    seed_project(&db, "p2", "项目二");
    let pa = save_impl(
        &db,
        ContextInput {
            id: None,
            name: "P1 上下文".into(),
            description: String::new(),
            project_id: Some("p1".into()),
            config: ContextConfig::default(),
        },
    )
    .unwrap();
    let pb = save_impl(
        &db,
        ContextInput {
            id: None,
            name: "P2 上下文".into(),
            description: String::new(),
            project_id: Some("p2".into()),
            config: ContextConfig::default(),
        },
    )
    .unwrap();
    let global = save_impl(
        &db,
        ContextInput {
            id: None,
            name: "全局上下文".into(),
            description: String::new(),
            project_id: None,
            config: ContextConfig::default(),
        },
    )
    .unwrap();

    seed_task(&db, "t1", Some("p1"));
    seed_task(&db, "t2", Some("p2"));
    seed_task(&db, "tg", None);

    // 项目 P2 的 Profile 不能绑定 P1 任务。
    assert!(task_binding_set_impl(&db, "t1", &pb.id, None).is_err());
    // 全局 Profile 不能绑定项目任务。
    assert!(task_binding_set_impl(&db, "t2", &global.id, None).is_err());

    let binding = task_binding_set_impl(&db, "t1", &pa.id, None).unwrap();
    assert_eq!(binding.project_id.as_deref(), Some("p1"));
    let got = task_binding_get_impl(&db, "t1").unwrap().unwrap();
    assert_eq!(got.profile_id, pa.id);

    // 全局 Profile 绑定全局任务。
    let global_binding = task_binding_set_impl(&db, "tg", &global.id, None).unwrap();
    assert_eq!(global_binding.project_id, None);
}

#[test]
fn picker_options_are_scoped_to_project() {
    let db = Db::open_in_memory().unwrap();
    seed_project(&db, "p1", "项目一");
    seed_project(&db, "p2", "项目二");
    let kb_p1 = project_kb(&db, "P1 库", "p1");
    let kb_p2 = project_kb(&db, "P2 库", "p2");
    let kb_global = knowledge::create_base_impl(
        &db,
        KnowledgeBaseInput {
            name: "全局库".into(),
            description: String::new(),
            kind: "personal".into(),
            project_id: None,
            workspace_id: None,
        },
    )
    .unwrap()
    .id;

    // 未关联任何项目的全局库不能进入项目选择器；显式关联文档后才可见。
    let data = temp_dir("picker");
    let file = data.join("global.md");
    std::fs::write(&file, "全局共享内容").unwrap();
    let (_, doc_id) = knowledge::import_file_impl(
        &db,
        &data,
        &kb_global,
        file.to_str().unwrap(),
        "reference",
        None,
    )
    .unwrap();
    let doc_id = doc_id.expect("导入应返回文档 id");
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO knowledge_links(id,doc_id,target_kind,target_id,label,created_at) \
                 VALUES('lk-picker-p1',?1,'project','p1','',?2)",
            params![doc_id, now_iso()],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let project_opts = picker_options_impl(&db, Some("p1")).unwrap();
    let project_ids: Vec<String> = project_opts
        .knowledge_bases
        .iter()
        .map(|k| k.id.clone())
        .collect();
    assert!(project_ids.contains(&kb_p1));
    assert!(project_ids.contains(&kb_global));
    assert!(!project_ids.contains(&kb_p2), "不得返回其他项目私有库");

    let global_opts = picker_options_impl(&db, None).unwrap();
    let global_ids: Vec<String> = global_opts
        .knowledge_bases
        .iter()
        .map(|k| k.id.clone())
        .collect();
    assert!(global_ids.contains(&kb_global));
    assert!(!global_ids.contains(&kb_p1));
    assert!(!global_ids.contains(&kb_p2));
}

#[test]
fn preview_reports_missing_resources_and_budget() {
    let db = Db::open_in_memory().unwrap();
    seed_project(&db, "p1", "项目一");
    let now = now_iso();
    let profile_id = uuid::Uuid::new_v4().to_string();
    let config = serde_json::to_string(&ContextConfig {
        kb_ids: vec!["missing-kb".into()],
        task_ids: vec!["missing-task".into()],
        ..Default::default()
    })
    .unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO capability_contexts(id,name,description,project_id,config_json,\
                 created_at,updated_at,scope_kind) \
                 VALUES(?1,'漂移上下文','',?2,?3,?4,?4,'project')",
            params![profile_id, "p1", config, now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let preview = preview_impl(&db, Some(&profile_id), Some("p1"), None, Some(200)).unwrap();
    assert_eq!(preview.project_id.as_deref(), Some("p1"));
    assert_eq!(preview.budget.max_chars, 200);
    let reasons: Vec<String> = preview.excluded.iter().map(|e| e.reason.clone()).collect();
    assert!(
        reasons.iter().any(|r| r.contains("缺失")),
        "应列出缺失资源: {reasons:?}"
    );
    assert!(preview.generated_at.len() >= 19);
}
