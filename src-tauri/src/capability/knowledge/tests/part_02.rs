//! 知识库测试分片 02/03。

use super::*;

#[test]
fn list_bases_scoped_separates_global_project_and_unowned() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("scope");
    let now = now_iso();
    for (id, name) in [("p1", "项目一"), ("p2", "项目二")] {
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
    let kb_global = kb(&db, "全局库");
    let kb_a = create_base_impl(
        &db,
        KnowledgeBaseInput {
            name: "A 库".into(),
            description: String::new(),
            kind: "project".into(),
            project_id: Some("p1".into()),
            workspace_id: None,
        },
    )
    .unwrap()
    .id;
    let kb_b = create_base_impl(
        &db,
        KnowledgeBaseInput {
            name: "B 库".into(),
            description: String::new(),
            kind: "project".into(),
            project_id: Some("p2".into()),
            workspace_id: None,
        },
    )
    .unwrap()
    .id;
    // B 的私有库即使有一条文档被关联到 p1，也不能整库进入 p1 的项目视图。
    let kb_b_shared = create_base_impl(
        &db,
        KnowledgeBaseInput {
            name: "B 共享文档库".into(),
            description: String::new(),
            kind: "project".into(),
            project_id: Some("p2".into()),
            workspace_id: None,
        },
    )
    .unwrap()
    .id;
    let b_file = data.join("b-private.md");
    std::fs::write(&b_file, "B 私有内容").unwrap();
    let (_, b_doc) = import_file_impl(
        &db,
        &data,
        &kb_b_shared,
        b_file.to_str().unwrap(),
        "reference",
        None,
    )
    .unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO knowledge_links(id,doc_id,target_kind,target_id,label,created_at) \
             VALUES('lk-b-p1',?1,'project','p1','',?2)",
            params![b_doc.unwrap(), now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    // 全局库里的文档明确关联到 p1 后，才允许出现在 p1 的项目视图。
    let file = data.join("shared.md");
    std::fs::write(&file, "共享约定").unwrap();
    let (_, doc) = import_file_impl(
        &db,
        &data,
        &kb_global,
        file.to_str().unwrap(),
        "reference",
        None,
    )
    .unwrap();
    add_link_impl(&db, doc.as_deref().unwrap(), "project", "p1", "", None).unwrap();

    let ids = |scope: &str, project: Option<&str>| {
        let mut out: Vec<String> = list_bases_scoped_impl(&db, None, None, Some(scope), project)
            .unwrap()
            .into_iter()
            .map(|b| b.id)
            .collect();
        out.sort();
        out
    };
    assert_eq!(ids("all", None), {
        let mut all = vec![
            kb_global.clone(),
            kb_a.clone(),
            kb_b.clone(),
            kb_b_shared.clone(),
        ];
        all.sort();
        all
    });
    assert_eq!(ids("global", None), vec![kb_global.clone()]);
    let mut p1_view = vec![kb_a.clone(), kb_global.clone()];
    p1_view.sort();
    assert_eq!(
        ids("project", Some("p1")),
        p1_view,
        "A 看不到 B 的私有库（即使 B 的文档被关联到 A）"
    );
    let mut p2_view = vec![kb_b.clone(), kb_b_shared.clone()];
    p2_view.sort();
    assert_eq!(ids("project", Some("p2")), p2_view);
    assert!(list_bases_scoped_impl(&db, None, None, Some("project"), None).is_err());

    // 项目删除：绑定被 SET NULL，库只能进入 unowned，不能被当成全局。
    db.with_conn(|conn| {
        conn.execute("DELETE FROM workspace_projects WHERE id='p2'", [])?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let mut unowned = vec![kb_b.clone(), kb_b_shared.clone()];
    unowned.sort();
    assert_eq!(ids("unowned", None), unowned);
    assert!(!ids("global", None).contains(&kb_b));
    let base = get_base_impl(&db, &kb_b, None).unwrap().base;
    assert_eq!(base.ownership, "unowned");
    assert_eq!(base.doc_count, 0);
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn project_scope_keeps_other_projects_documents_out() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("scope-docs");
    let now = now_iso();
    for (id, name) in [("p1", "项目一"), ("p2", "项目二")] {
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
    let project_kb = |name: &str, project: &str| {
        create_base_impl(
            &db,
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
    };
    let kb_a = project_kb("A 库", "p1");
    let kb_b = project_kb("B 库", "p2");
    let kb_global = kb(&db, "全局库");
    let write = |name: &str, body: &str| {
        let file = data.join(name);
        std::fs::write(&file, body).unwrap();
        file
    };
    let import = |kb_id: &str, name: &str, body: &str| {
        let file = write(name, body);
        import_file_impl(&db, &data, kb_id, file.to_str().unwrap(), "reference", None)
            .unwrap()
            .1
            .unwrap()
    };
    let _doc_a = import(&kb_a, "a.md", "AlphaOnly");
    let doc_b = import(&kb_b, "b.md", "BetaOnly");
    let shared = import(&kb_global, "shared.md", "SharedToken");
    let global_only = import(&kb_global, "only.md", "GlobalOnly");

    // 模拟历史/外部写入：B 的私有文档有一条到 p1 的关联（关联不是授权）。
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO knowledge_links(id,doc_id,target_kind,target_id,label,created_at) \
             VALUES('lk-b-p1',?1,'project','p1','',?2)",
            params![doc_b, now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    add_link_impl(&db, &shared, "project", "p1", "", None).unwrap();

    // 文档列表：其他项目私有库直接不可见，且与不存在同一类错误（不泄露归属）。
    let denied = list_documents_impl(&db, &kb_b, None, None, None, 0, 50, Some("p1")).unwrap_err();
    let denied_other =
        list_documents_impl(&db, &kb_b, None, None, None, 0, 50, Some("project-x")).unwrap_err();
    assert_eq!(denied.to_string(), denied_other.to_string());
    let missing =
        list_documents_impl(&db, "no-such-kb", None, None, None, 0, 50, Some("p1")).unwrap_err();
    // 消息只保留「类别 + 调用方已知的知识库 id」，不同调用必须同构。
    let unify = |text: &str| {
        text.rsplit_once(": ")
            .map(|(prefix, _)| prefix.to_string())
            .unwrap_or_else(|| text.to_string())
    };
    assert_eq!(unify(&denied.to_string()), unify(&missing.to_string()));
    assert!(denied.to_string().contains("知识库不存在"));

    // 全局库在项目视图只返回明确关联的文档。
    let global_docs =
        list_documents_impl(&db, &kb_global, None, None, None, 0, 50, Some("p1")).unwrap();
    assert_eq!(global_docs.total, 1);
    assert_eq!(global_docs.documents[0].id, shared);

    // 详情：跨项目文档、未关联的全局文档都不可见；已关联的全局文档可见。
    assert!(get_document_impl(&db, &doc_b, Some("p1")).is_err());
    assert!(get_document_impl(&db, &global_only, Some("p1")).is_err());
    assert!(get_document_impl(&db, &shared, Some("p1")).is_ok());
    assert!(get_base_impl(&db, &kb_b, Some("p1")).is_err());
    let detail = get_base_impl(&db, &kb_global, Some("p1")).unwrap();
    assert_eq!(detail.recent_documents.len(), 1);
    assert_eq!(detail.recent_documents[0].id, shared);

    // 检索：其他项目私有文档不出现，已关联的全局文档仍可命中。
    assert_eq!(
        search_impl(&db, "BetaOnly", &[], None, Some("p1"), 20, 0)
            .unwrap()
            .total,
        0
    );
    assert!(
        search_impl(&db, "BetaOnly", &[], None, Some("p2"), 20, 0)
            .unwrap()
            .total
            >= 1
    );
    assert_eq!(
        search_impl(&db, "SharedToken", &[], None, Some("p1"), 20, 0)
            .unwrap()
            .total,
        1
    );
    assert_eq!(
        search_impl(&db, "GlobalOnly", &[], None, Some("p1"), 20, 0)
            .unwrap()
            .total,
        0
    );

    // 反向链接：B 的私有文档不能出现在 p1 的反向链接里。
    let back = backlinks_impl(&db, "project", "p1", None).unwrap();
    assert!(back.iter().all(|item| item.doc_id != doc_b));
    assert!(back.iter().any(|item| item.doc_id == shared));

    // 私有文档不允许再被关联到其他项目：跨项目共享需要独立授权。
    assert!(add_link_impl(&db, &doc_b, "project", "p1", "", None).is_err());
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn reference_reindex_requires_confirmation_before_reading_latest_source() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("reindex-ref");
    let file = data.join("a.md");
    std::fs::write(&file, "Alpha").unwrap();
    let kb_id = kb(&db, "资料");
    let (_, doc_id) = import_file_impl(
        &db,
        &data,
        &kb_id,
        file.to_str().unwrap(),
        "reference",
        None,
    )
    .unwrap();
    let doc_id = doc_id.unwrap();
    assert_eq!(
        search_impl(&db, "Alpha", &[], None, None, 10, 0)
            .unwrap()
            .total,
        1
    );

    std::fs::write(&file, "Beta").unwrap();
    assert!(matches!(
        reindex_document_impl(&db, &data, &doc_id),
        Err(AppError::Conflict(_))
    ));
    let check = check_document_source_impl(&db, &data, &doc_id, None).unwrap();
    let doc = update_document_from_source_impl(
        &db,
        &data,
        &doc_id,
        check.source_hash.as_deref().unwrap(),
        &check.indexed_hash,
        None,
    )
    .unwrap();
    assert_eq!(doc.status, "indexed");
    assert_eq!(
        search_impl(&db, "Beta", &[], None, None, 10, 0)
            .unwrap()
            .total,
        1
    );
    assert_eq!(
        search_impl(&db, "Alpha", &[], None, None, 10, 0)
            .unwrap()
            .total,
        0,
        "重新索引后旧内容不应继续命中"
    );

    delete_document_impl(&db, &data, &doc_id).unwrap();
    assert!(file.exists(), "删除知识文档不得删除原文件");
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn rebuild_kb_skips_changed_reference_sources() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("rebuild-ref");
    let a = data.join("a.md");
    let b = data.join("b.md");
    std::fs::write(&a, "FirstAlpha").unwrap();
    std::fs::write(&b, "FirstBeta").unwrap();
    let kb_id = kb(&db, "资料");
    import_file_impl(&db, &data, &kb_id, a.to_str().unwrap(), "reference", None).unwrap();
    import_file_impl(&db, &data, &kb_id, b.to_str().unwrap(), "reference", None).unwrap();
    std::fs::write(&a, "SecondGamma").unwrap();
    std::fs::write(&b, "SecondDelta").unwrap();

    let report = rebuild_kb_impl(&db, &data, &kb_id).unwrap();
    assert_eq!(report.indexed, 0);
    assert_eq!(report.failed, 0);
    assert_eq!(report.skipped, 2);
    assert_eq!(
        search_impl(&db, "Gamma", &[], None, None, 10, 0)
            .unwrap()
            .total,
        0
    );
    assert_eq!(
        search_impl(&db, "Delta", &[], None, None, 10, 0)
            .unwrap()
            .total,
        0
    );
    assert_eq!(
        search_impl(&db, "FirstAlpha", &[], None, None, 10, 0)
            .unwrap()
            .total,
        1
    );
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn reference_reindex_marks_missing_source_as_failed() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("reindex-missing");
    let file = data.join("gone.md");
    std::fs::write(&file, "BeforeDelete").unwrap();
    let kb_id = kb(&db, "资料");
    let (_, doc_id) = import_file_impl(
        &db,
        &data,
        &kb_id,
        file.to_str().unwrap(),
        "reference",
        None,
    )
    .unwrap();
    let doc_id = doc_id.unwrap();
    std::fs::remove_file(&file).unwrap();

    let error = reindex_document_impl(&db, &data, &doc_id).unwrap_err();
    assert!(error.to_string().contains("source_missing"), "{error}");
    let doc = get_document_impl(&db, &doc_id, None).unwrap();
    assert_eq!(doc.document.status, "failed");
    assert!(doc.document.error.contains("source_missing"));
    assert_eq!(doc.document.chunk_count, 0);
    assert_eq!(
        search_impl(&db, "BeforeDelete", &[], None, None, 10, 0)
            .unwrap()
            .total,
        0,
        "来源丢失后不得继续命中旧分块"
    );
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn imported_reindex_reads_managed_copy_not_original() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("reindex-copy");
    let file = data.join("source.md");
    std::fs::write(&file, "OriginalText").unwrap();
    let kb_id = kb(&db, "资料");
    let (_, doc_id) =
        import_file_impl(&db, &data, &kb_id, file.to_str().unwrap(), "imported", None).unwrap();
    let doc_id = doc_id.unwrap();
    let managed: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT managed_rel_path FROM knowledge_documents WHERE id=?1",
                [&doc_id],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    let managed_path = knowledge_root(&data).join(&managed);
    std::fs::write(&managed_path, "ManagedGamma").unwrap();
    std::fs::write(&file, "SourceDelta").unwrap();

    assert!(matches!(
        reindex_document_impl(&db, &data, &doc_id),
        Err(AppError::Conflict(_))
    ));
    let check = check_document_source_impl(&db, &data, &doc_id, None).unwrap();
    update_document_from_source_impl(
        &db,
        &data,
        &doc_id,
        check.source_hash.as_deref().unwrap(),
        &check.indexed_hash,
        None,
    )
    .unwrap();
    assert_eq!(
        search_impl(&db, "ManagedGamma", &[], None, None, 10, 0)
            .unwrap()
            .total,
        1
    );
    assert_eq!(
        search_impl(&db, "SourceDelta", &[], None, None, 10, 0)
            .unwrap()
            .total,
        0
    );
    std::fs::remove_dir_all(data).ok();
}
