//! 知识库测试分片 01/03。

use super::*;

#[test]
fn reference_import_search_and_delete_never_touches_original() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("ref");
    let file = data.join("note.md");
    std::fs::write(&file, "# 人物\n林深在雨夜抵达旧城。").unwrap();
    let kb_id = kb(&db, "小说资料");
    let (report, doc_id) = import_file_impl(
        &db,
        &data,
        &kb_id,
        file.to_str().unwrap(),
        "reference",
        None,
    )
    .unwrap();
    assert_eq!(report.imported, 1);
    let doc_id = doc_id.unwrap();
    let page = search_impl(&db, "雨夜", &[], None, None, 10, 0).unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.hits[0].doc_id, doc_id);
    assert!(page.hits[0].snippet.contains("雨夜"));
    delete_document_impl(&db, &data, &doc_id).unwrap();
    assert!(file.exists(), "引用模式删除不得删除原文件");
    assert_eq!(stats_impl(&db).unwrap().doc_count, 0);
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn imported_copy_is_removed_but_original_kept() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("copy");
    let file = data.join("doc.txt");
    std::fs::write(&file, "任务拆解与验收标准").unwrap();
    let kb_id = kb(&db, "项目资料");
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
    let managed_path = knowledge_root(&data).join(managed);
    assert!(managed_path.exists());
    let report = delete_document_impl(&db, &data, &doc_id).unwrap();
    assert!(report.deleted_copy);
    assert!(file.exists());
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn import_into_missing_kb_leaves_no_managed_dir() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("missing-kb");
    let file = data.join("note.md");
    std::fs::write(&file, "正文内容").unwrap();
    let missing_id = "00000000-0000-0000-0000-000000000000";

    // 导入模式：身份校验必须在创建目录/副本之前失败。
    let result = import_file_impl(
        &db,
        &data,
        missing_id,
        file.to_str().unwrap(),
        "imported",
        None,
    );
    assert!(result.is_err(), "不存在的知识库必须在落盘前失败");
    let managed_dir = knowledge_root(&data).join(missing_id);
    assert!(!managed_dir.exists(), "不得创建受管目录");
    let root = knowledge_root(&data);
    if let Ok(entries) = std::fs::read_dir(&root) {
        assert_eq!(entries.count(), 0, "受管根下不得残留文件");
    }

    // 引用模式同样先校验身份，不落盘。
    let reference = import_file_impl(
        &db,
        &data,
        missing_id,
        file.to_str().unwrap(),
        "reference",
        None,
    );
    assert!(reference.is_err());
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn import_traversal_kb_id_rejected_without_fs_write() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("traversal-kb");
    let file = data.join("note.md");
    std::fs::write(&file, "正文").unwrap();

    let result = import_file_impl(
        &db,
        &data,
        "../../evil",
        file.to_str().unwrap(),
        "imported",
        None,
    );
    assert!(result.is_err(), "路径穿越的 KB ID 必须拒绝");
    assert!(!data.join("evil").exists(), "不得在数据目录外创建条目");
    let root = knowledge_root(&data);
    if let Ok(entries) = std::fs::read_dir(&root) {
        assert_eq!(entries.count(), 0, "受管根下不得残留");
    }
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn duplicate_content_is_not_inserted_twice() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("dup");
    let a = data.join("a.txt");
    let b = data.join("b.txt");
    std::fs::write(&a, "相同内容").unwrap();
    std::fs::write(&b, "相同内容").unwrap();
    let kb_id = kb(&db, "资料");
    let (first, _) =
        import_file_impl(&db, &data, &kb_id, a.to_str().unwrap(), "reference", None).unwrap();
    assert_eq!(first.imported, 1);
    let (second, _) =
        import_file_impl(&db, &data, &kb_id, b.to_str().unwrap(), "reference", None).unwrap();
    assert_eq!(second.duplicates, 1);
    assert_eq!(stats_impl(&db).unwrap().doc_count, 1);
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn unsupported_format_is_rejected_without_fake_success() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("pdf");
    let pdf = data.join("manual.pdf");
    std::fs::write(&pdf, b"%PDF-1.4").unwrap();
    let kb_id = kb(&db, "资料");
    let (report, doc_id) =
        import_file_impl(&db, &data, &kb_id, pdf.to_str().unwrap(), "reference", None).unwrap();
    assert_eq!(report.failed, 1);
    assert!(doc_id.is_none());
    assert_eq!(stats_impl(&db).unwrap().doc_count, 0);
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn folder_import_skips_binary_and_counts_supported() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("folder");
    std::fs::write(data.join("a.md"), "第一章").unwrap();
    std::fs::write(data.join("b.txt"), "第二章").unwrap();
    std::fs::write(data.join("c.bin"), b"\x00\x01").unwrap();
    let kb_id = kb(&db, "资料");
    let report =
        import_folder_impl(&db, &data, &kb_id, data.to_str().unwrap(), "reference").unwrap();
    assert_eq!(report.imported, 2);
    assert_eq!(stats_impl(&db).unwrap().doc_count, 2);
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn note_import_reads_note_without_modifying_it() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO notes(id,title,content,created_at,updated_at) VALUES('n1','设定','旧城在北方',?1,?1)",
            [&now],
        )?;
        Ok(())
    })
    .unwrap();
    let kb_id = kb(&db, "小说");
    let (report, _) = import_note_impl(&db, &kb_id, "n1").unwrap();
    assert_eq!(report.imported, 1);
    let content: String = db
        .with_read(|conn| {
            Ok(conn.query_row("SELECT content FROM notes WHERE id='n1'", [], |r| r.get(0))?)
        })
        .unwrap();
    assert_eq!(content, "旧城在北方");
}

#[test]
fn links_require_existing_targets_and_are_bidirectional() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("links");
    let file = data.join("x.md");
    std::fs::write(&file, "关联测试").unwrap();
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
    assert!(add_link_impl(&db, &doc_id, "task", "missing", "", None).is_err());
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO tasks(id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at) \
             VALUES('t1','任务','',2,'pending','','[]',0,?1,?1)",
            [&now],
        )?;
        Ok(())
    })
    .unwrap();
    let links = add_link_impl(&db, &doc_id, "task", "t1", "关联任务", None).unwrap();
    assert_eq!(links.len(), 1);
    let back = backlinks_impl(&db, "task", "t1", None).unwrap();
    assert_eq!(back[0].doc_id, doc_id);
    let remaining = remove_link_impl(&db, &doc_id, &links[0].id, None).unwrap();
    assert!(remaining.is_empty());
    std::fs::remove_dir_all(data).ok();
}

/// 项目视图不能拿到其他项目关联的 id / 标签 / 元数据；全局管理视图仍可见全部。
#[test]
fn link_metadata_respects_project_scope() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("link-scope");
    let root_a = data.join("pa");
    let root_b = data.join("pb");
    let outside = data.join("outside");
    std::fs::create_dir_all(&root_a).unwrap();
    std::fs::create_dir_all(&root_b).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    let file_a = root_a.join("inside.md");
    std::fs::write(&file_a, "A 内部文件").unwrap();
    let file_out = outside.join("outside.md");
    std::fs::write(&file_out, "外部文件").unwrap();

    let now = now_iso();
    db.with_conn(|conn| {
        for (id, root) in [("p1", &root_a), ("p2", &root_b)] {
            conn.execute(
                "INSERT INTO workspace_projects(id,name,kind,root_path,dev_project_id,note,status,created_at,updated_at) \
                 VALUES(?1,?1,'general',?2,NULL,'','active',?3,?3)",
                params![id, root.to_string_lossy().to_string(), now],
            )?;
        }
        for (id, project) in [("t1", "p1"), ("t2", "p2")] {
            conn.execute(
                "INSERT INTO tasks(id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at) \
                 VALUES(?1,?1,'',2,'pending','','[]',0,?2,?2)",
                params![id, now],
            )?;
            conn.execute(
                "INSERT INTO workspace_task_links(project_id,task_id,created_at) VALUES(?1,?2,?3)",
                params![project, id, now],
            )?;
        }
        Ok::<_, AppError>(())
    })
    .unwrap();

    let kb_global = kb(&db, "全局资料");
    let (_, doc) = create_text_impl(&db, &kb_global, "共享.md", "共享正文").unwrap();
    let doc = doc.unwrap();
    // 全局管理视图下建立跨项目关联：同一全局文档分别关联 A、B（能力必须保留）。
    add_link_impl(&db, &doc, "project", "p1", "A 关联", None).unwrap();
    add_link_impl(&db, &doc, "project", "p2", "B 关联", None).unwrap();
    add_link_impl(&db, &doc, "task", "t1", "A 任务", None).unwrap();
    add_link_impl(&db, &doc, "task", "t2", "B 任务", None).unwrap();
    add_link_impl(&db, &doc, "file", file_a.to_str().unwrap(), "A 文件", None).unwrap();
    add_link_impl(
        &db,
        &doc,
        "file",
        file_out.to_str().unwrap(),
        "外部文件",
        None,
    )
    .unwrap();

    // A 视图：项目 A + A 任务 + 项目根内的文件；不含 B 的关联与外部文件。
    let view_a = get_document_impl(&db, &doc, Some("p1")).unwrap();
    assert_eq!(view_a.links.len(), 3, "{:?}", view_a.links);
    assert!(view_a.links.iter().all(|l| l.label.starts_with('A')));
    let listed_a = list_links_impl(&db, &doc, Some("p1")).unwrap();
    assert_eq!(listed_a.len(), 3);

    // B 视图：不能看到 A 的关联元数据。
    let view_b = get_document_impl(&db, &doc, Some("p2")).unwrap();
    assert_eq!(view_b.links.len(), 2, "{:?}", view_b.links);
    assert!(view_b.links.iter().all(|l| l.label.starts_with('B')));

    // 全局管理视图仍返回全部关联（不破坏多项目关联能力）。
    let all = get_document_impl(&db, &doc, None).unwrap();
    assert_eq!(all.links.len(), 6, "{:?}", all.links);

    // 项目视图删不到其他项目的关联：按不存在处理。
    let b_link = all
        .links
        .iter()
        .find(|l| l.label == "B 关联")
        .unwrap()
        .id
        .clone();
    assert!(remove_link_impl(&db, &doc, &b_link, Some("p1")).is_err());
    let after = get_document_impl(&db, &doc, None).unwrap();
    assert_eq!(after.links.len(), 6, "跨项目删除不得生效");

    // 本项目可见的关联可以删，返回值仍按项目视图过滤。
    let a_link = all
        .links
        .iter()
        .find(|l| l.label == "A 关联")
        .unwrap()
        .id
        .clone();
    let remaining = remove_link_impl(&db, &doc, &a_link, Some("p1")).unwrap();
    assert_eq!(remaining.len(), 2, "{remaining:?}");
    assert!(remaining.iter().all(|l| l.label.starts_with('A')));

    // 删掉项目 A 关联后，该全局文档在 A 视图不再可见（文档可见性独立于关联权限），
    // 但全局管理视图仍能读取。
    assert!(get_document_impl(&db, &doc, Some("p1")).is_err());
    assert!(get_document_impl(&db, &doc, None).is_ok());
    std::fs::remove_dir_all(data).ok();
}

/// 文件关联必须按真实路径归属判定：`..` 逃逸、同名前缀目录都不能进入项目视图。
#[test]
fn file_link_path_cannot_escape_project_root() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("link-escape");
    let root = data.join("proj");
    let outside = data.join("outside");
    let sibling = data.join("proj-evil");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::create_dir_all(&sibling).unwrap();
    let inner = root.join("inner.md");
    std::fs::write(&inner, "项目内部").unwrap();
    let escaped = outside.join("escape.md");
    std::fs::write(&escaped, "项目外部").unwrap();
    let sibling_file = sibling.join("other.md");
    std::fs::write(&sibling_file, "同名前缀").unwrap();

    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects(id,name,kind,root_path,dev_project_id,note,status,created_at,updated_at) \
             VALUES('p1','项目','general',?1,NULL,'','active',?2,?2)",
            params![root.to_string_lossy().to_string(), now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let kb_project = create_base_impl(
        &db,
        KnowledgeBaseInput {
            name: "项目资料".into(),
            description: String::new(),
            kind: "project".into(),
            project_id: Some("p1".into()),
            workspace_id: None,
        },
    )
    .unwrap()
    .id;
    let (_, doc) = create_text_impl(&db, &kb_project, "共享.md", "共享正文").unwrap();
    let doc = doc.unwrap();
    add_link_impl(&db, &doc, "file", inner.to_str().unwrap(), "内部文件", None).unwrap();
    // 模拟历史/外部写入的越界关联：读取必须 fail-closed，而不是按字符串前缀放行。
    let escape_target = root
        .join("..")
        .join("outside")
        .join("escape.md")
        .to_string_lossy()
        .to_string();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO knowledge_links(id,doc_id,target_kind,target_id,label,created_at) \
             VALUES('l-escape',?1,'file',?2,'越界文件',?3)",
            params![doc, escape_target, now],
        )?;
        conn.execute(
            "INSERT INTO knowledge_links(id,doc_id,target_kind,target_id,label,created_at) \
             VALUES('l-sibling',?1,'file',?2,'同名前缀',?3)",
            params![doc, sibling_file.to_string_lossy().to_string(), now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let global = get_document_impl(&db, &doc, None).unwrap();
    assert_eq!(global.links.len(), 3, "{:?}", global.links);
    let view = get_document_impl(&db, &doc, Some("p1")).unwrap();
    assert_eq!(view.links.len(), 1, "只允许项目根内文件: {:?}", view.links);
    assert_eq!(view.links[0].label, "内部文件");

    assert!(remove_link_impl(&db, &doc, "l-escape", Some("p1")).is_err());
    assert!(remove_link_impl(&db, &doc, "l-sibling", Some("p1")).is_err());
    let still = get_document_impl(&db, &doc, None).unwrap();
    assert_eq!(still.links.len(), 3, "越界关联不得被项目视图删除");
    std::fs::remove_dir_all(data).ok();
}

#[test]
fn search_filters_by_kb_and_project() {
    let db = Db::open_in_memory().unwrap();
    let data = temp_dir("filter");
    let f1 = data.join("a.md");
    let f2 = data.join("b.md");
    std::fs::write(&f1, "Alpha 项目约定").unwrap();
    std::fs::write(&f2, "Beta 项目约定").unwrap();
    let now = now_iso();
    let project_id = db
        .with_conn(|conn| {
            conn.execute(
                "INSERT INTO workspace_projects(id,name,kind,root_path,dev_project_id,note,status,created_at,updated_at) \
                 VALUES('p1','项目','general','',NULL,'','active',?1,?1)",
                [&now],
            )?;
            Ok::<_, AppError>("p1".to_string())
        })
        .unwrap();
    let k1 = create_base_impl(
        &db,
        KnowledgeBaseInput {
            name: "A".into(),
            description: String::new(),
            kind: "project".into(),
            project_id: Some(project_id.clone()),
            workspace_id: None,
        },
    )
    .unwrap()
    .id;
    let k2 = kb(&db, "B");
    import_file_impl(&db, &data, &k1, f1.to_str().unwrap(), "reference", None).unwrap();
    import_file_impl(&db, &data, &k2, f2.to_str().unwrap(), "reference", None).unwrap();
    let by_kb = search_impl(&db, "约定", &[k1.clone()], None, None, 10, 0).unwrap();
    assert_eq!(by_kb.total, 1);
    assert_eq!(by_kb.hits[0].kb_id, k1);
    let by_project = search_impl(&db, "约定", &[], None, Some("p1"), 10, 0).unwrap();
    assert_eq!(by_project.total, 1);
    assert_eq!(by_project.hits[0].title, "a.md");
    std::fs::remove_dir_all(data).ok();
}
