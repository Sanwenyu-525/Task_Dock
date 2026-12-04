//! 知识库测试分片 03/03。

use super::*;

#[test]
fn knowledge_base_binding_is_real_or_rejected() {
    let db = Db::open_in_memory().unwrap();
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects(id,name,kind,root_path,dev_project_id,note,status,created_at,updated_at) \
             VALUES('ws1','真实工作空间','general','',NULL,'','active',?1,?1)",
            [&now],
        )?;
        Ok(())
    })
    .unwrap();

    // 项目/工作区必须绑定真实对象，禁止伪绑定。
    assert!(create_base_impl(
        &db,
        KnowledgeBaseInput {
            name: "伪项目".into(),
            description: String::new(),
            kind: "project".into(),
            project_id: None,
            workspace_id: None,
        }
    )
    .is_err());
    assert!(create_base_impl(
        &db,
        KnowledgeBaseInput {
            name: "伪工作区".into(),
            description: String::new(),
            kind: "workspace".into(),
            project_id: None,
            workspace_id: Some("missing".into()),
        }
    )
    .is_err());

    let project = create_base_impl(
        &db,
        KnowledgeBaseInput {
            name: "项目库".into(),
            description: String::new(),
            kind: "project".into(),
            project_id: Some("ws1".into()),
            workspace_id: None,
        },
    )
    .unwrap();
    assert_eq!(project.project_id.as_deref(), Some("ws1"));
    assert!(project.workspace_id.is_none());

    let workspace = create_base_impl(
        &db,
        KnowledgeBaseInput {
            name: "工作区库".into(),
            description: String::new(),
            kind: "workspace".into(),
            project_id: Some("ws1".into()),
            workspace_id: Some("ws1".into()),
        },
    )
    .unwrap();
    assert!(workspace.project_id.is_none());
    assert_eq!(workspace.workspace_id.as_deref(), Some("ws1"));

    // 改成 personal 必须清除绑定；改成 project 必须重新选择真实项目。
    let personal = update_base_impl(
        &db,
        &workspace.id,
        KnowledgeBasePatch {
            name: "工作区库".into(),
            description: String::new(),
            kind: "personal".into(),
            project_id: Some("ws1".into()),
            workspace_id: Some("ws1".into()),
        },
    )
    .unwrap();
    assert!(personal.project_id.is_none() && personal.workspace_id.is_none());
    assert!(update_base_impl(
        &db,
        &personal.id,
        KnowledgeBasePatch {
            name: "工作区库".into(),
            description: String::new(),
            kind: "project".into(),
            project_id: None,
            workspace_id: None,
        }
    )
    .is_err());
}

// ── 分块只读诊断（chunk IPC）────────────────────────────────────

#[test]
fn chunk_page_is_ordered_and_paginated() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = kb(&db, "分块库");
    let content = format!(
        "{}{}{}",
        "甲".repeat(1200),
        "乙".repeat(1200),
        "丙".repeat(1200)
    );
    let (_, doc_id) = create_text_impl(&db, &kb_id, "长文本", &content).unwrap();
    let doc_id = doc_id.unwrap();

    let page1 = get_document_chunks_impl(&db, &doc_id, None, 0, 2).unwrap();
    assert_eq!(page1.chunks.len(), 2);
    assert_eq!(page1.chunks[0].ordinal, 0);
    assert_eq!(page1.chunks[0].start_offset, 0);
    assert_eq!(page1.chunks[1].ordinal, 1);
    assert!(page1.chunks[1].start_offset > page1.chunks[0].start_offset);
    assert!(page1.has_more, "4 个分块只取 2 个时 hasMore 必须为 true");

    let page2 = get_document_chunks_impl(&db, &doc_id, None, 2, 2).unwrap();
    assert_eq!(page2.chunks[0].ordinal, 2);
    assert!(page2.chunks[0].start_offset > page1.chunks[1].start_offset);

    // 超过末尾：空页且没有更多。
    let tail = get_document_chunks_impl(&db, &doc_id, None, 99, 2).unwrap();
    assert!(tail.chunks.is_empty());
    assert!(!tail.has_more);
    assert_eq!(tail.total, page1.total);
}

#[test]
fn chunk_page_respects_project_visibility() {
    let db = Db::open_in_memory().unwrap();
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
    let kb_p1 = project_kb("P1 库", "p1");
    let kb_p2 = project_kb("P2 库", "p2");
    let kb_global = kb(&db, "全局库");
    let create = |kb_id: &str, title: &str, body: &str| {
        create_text_impl(&db, kb_id, title, body)
            .unwrap()
            .1
            .unwrap()
    };
    let doc_p1 = create(&kb_p1, "p1 文档", "P1BodyToken");
    let doc_p2 = create(&kb_p2, "p2 文档", "P2BodyToken");
    let doc_shared = create(&kb_global, "共享文档", "SharedBodyToken");
    let doc_global_only = create(&kb_global, "全局文档", "GlobalOnlyBodyToken");
    add_link_impl(&db, &doc_shared, "project", "p1", "", None).unwrap();

    assert!(get_document_chunks_impl(&db, &doc_p2, Some("p1"), 0, 50).is_err());
    assert!(get_document_chunks_impl(&db, &doc_global_only, Some("p1"), 0, 50).is_err());
    assert!(get_document_chunks_impl(&db, &doc_shared, Some("p1"), 0, 50).is_ok());
    assert!(get_document_chunks_impl(&db, &doc_p1, Some("p1"), 0, 50).is_ok());

    // 不可见与不存在使用同一 NotFound 语义（只比较类别，id 由调用方已知）。
    let unify = |text: &str| {
        text.rsplit_once(": ")
            .map(|(prefix, _)| prefix.to_string())
            .unwrap_or_else(|| text.to_string())
    };
    let invisible = get_document_chunks_impl(&db, &doc_p2, Some("p1"), 0, 50).unwrap_err();
    let missing = get_document_chunks_impl(&db, "no-such-doc", Some("p1"), 0, 50).unwrap_err();
    assert_eq!(unify(&invisible.to_string()), unify(&missing.to_string()));
    assert!(invisible.to_string().contains("知识文档不存在"));
}

#[test]
fn chunk_page_clamps_limit_and_handles_empty_document() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = kb(&db, "边界库");
    let (_, doc_id) = create_text_impl(&db, &kb_id, "小文档", "只有一小段正文").unwrap();
    let doc_id = doc_id.unwrap();

    let zero = get_document_chunks_impl(&db, &doc_id, None, 0, 0).unwrap();
    assert_eq!(zero.limit, 1);
    assert!(zero.chunks.len() <= 1);
    let huge = get_document_chunks_impl(&db, &doc_id, None, 0, 500).unwrap();
    assert_eq!(huge.limit, 100);

    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO knowledge_documents(id,kb_id,title,source_kind,source_mode,source_path,managed_rel_path,mime,size_bytes,content,content_hash,status,error,chunk_count,indexed_at,created_at,updated_at) \
             VALUES('empty-doc',?1,'空文档','text','imported',NULL,NULL,'text/plain',0,'','hash','indexed','',0,?2,?2,?2)",
            params![kb_id, now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let empty = get_document_chunks_impl(&db, "empty-doc", None, 0, 50).unwrap();
    assert_eq!(empty.total, 0);
    assert!(empty.chunks.is_empty());
    assert!(!empty.has_more);
}

#[test]
fn chunk_read_does_not_mutate_document_or_kb() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = kb(&db, "只读库");
    let (_, doc_id) = create_text_impl(&db, &kb_id, "只读文档", "只读正文 token").unwrap();
    let doc_id = doc_id.unwrap();
    let read_doc_state = || {
        db.with_read(|conn| {
            Ok(conn.query_row(
                "SELECT status, updated_at, indexed_at, chunk_count FROM knowledge_documents WHERE id=?1",
                [&doc_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, i64>(3)?,
                    ))
                },
            )?)
        })
        .unwrap()
    };
    let read_kb_updated = || {
        db.with_read(|conn| {
            Ok(conn.query_row(
                "SELECT updated_at FROM knowledge_bases WHERE id=?1",
                [&kb_id],
                |r| r.get::<_, String>(0),
            )?)
        })
        .unwrap()
    };
    let read_chunk_count = || {
        db.with_read(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM knowledge_chunks WHERE doc_id=?1",
                [&doc_id],
                |r| r.get::<_, i64>(0),
            )?)
        })
        .unwrap()
    };

    let before = read_doc_state();
    let kb_before = read_kb_updated();
    let chunks_before = read_chunk_count();
    let page = get_document_chunks_impl(&db, &doc_id, None, 0, 50).unwrap();
    assert_eq!(page.total, chunks_before);
    assert_eq!(
        read_doc_state(),
        before,
        "只读分块不得改变状态/时间戳/分块数"
    );
    assert_eq!(
        read_kb_updated(),
        kb_before,
        "只读分块不得改变知识库更新时间"
    );
    assert_eq!(read_chunk_count(), chunks_before);
}

#[test]
fn search_pagination_counts_documents_not_chunks() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = kb(&db, "检索分页库");

    // 第一块不命中：后续多个分块才含关键词，命中偏移不能用 0 占位。
    let long_body = format!(
        "{} Needle {} Needle end",
        "A".repeat(1300),
        "B".repeat(1100)
    );
    let (_, doc_multi) = create_text_impl(&db, &kb_id, "正文多块", &long_body).unwrap();
    let doc_multi = doc_multi.unwrap();
    let (_, doc_body) = create_text_impl(&db, &kb_id, "正文命中文档", "只有一次 Needle").unwrap();
    let doc_body = doc_body.unwrap();
    let (_, doc_prefix) = create_text_impl(&db, &kb_id, "Needle 前缀标题", "前缀标题的普通正文").unwrap();
    let doc_prefix = doc_prefix.unwrap();
    let (_, doc_contains) =
        create_text_impl(&db, &kb_id, "标题包含 Needle 文档", "标题包含场景的普通正文").unwrap();
    let doc_contains = doc_contains.unwrap();
    let (_, doc_exact) = create_text_impl(&db, &kb_id, "Needle", "标题完全相等场景的普通正文").unwrap();
    let doc_exact = doc_exact.unwrap();

    // 多分块文档确实有 >=2 个块含关键词；命中分块偏移必须是其中某个块的起点。
    let multi_chunk_hits: i64 = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM knowledge_chunks WHERE doc_id=?1 AND content LIKE '%Needle%'",
                [&doc_multi],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert!(multi_chunk_hits >= 2, "构造必须覆盖多分块命中");
    let chunk_starts: Vec<i64> = db
        .with_read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT start_offset FROM knowledge_chunks WHERE doc_id=?1 AND content LIKE '%Needle%' ORDER BY ordinal",
            )?;
            let rows = stmt.query_map([&doc_multi], |r| r.get(0))?;
            Ok(rows.collect::<Result<Vec<_>, _>>()?)
        })
        .unwrap();

    // 更新时间用于同 rank 内排序：正文命中两篇中 doc_multi 更新更晚。
    db.with_conn(|conn| {
        for (id, at) in [
            (&doc_exact, "2026-12-01T01:00:00Z"),
            (&doc_prefix, "2026-12-01T02:00:00Z"),
            (&doc_contains, "2026-12-01T03:00:00Z"),
            (&doc_multi, "2026-12-01T05:00:00Z"),
            (&doc_body, "2026-12-01T04:00:00Z"),
        ] {
            conn.execute(
                "UPDATE knowledge_documents SET updated_at=?2 WHERE id=?1",
                params![id, at],
            )?;
        }
        Ok::<_, AppError>(())
    })
    .unwrap();

    let mut seen = std::collections::HashSet::new();
    let mut collected = Vec::new();
    let mut offsets = Vec::new();
    let mut pages = Vec::new();
    let mut checked_chunk_hit = false;
    for offset in [0usize, 2, 4] {
        let page = search_impl(&db, "Needle", &[], None, None, 2, offset as u32).unwrap();
        assert_eq!(page.total, 5, "total 必须是去重后的文档数");
        assert_eq!(page.offset, offset, "offset 以文档为单位");
        assert_eq!(page.hits.len(), if offset == 4 { 1 } else { 2 });
        for hit in &page.hits {
            if hit.doc_id == doc_multi {
                checked_chunk_hit = true;
                assert!(
                    hit.chunk_offset > 0 && chunk_starts.first() == Some(&hit.chunk_offset),
                    "chunkOffset 必须是实际命中分块的 start_offset"
                );
                assert!(hit.snippet.contains("Needle"));
            }
        }
        collected.extend(page.hits.iter().map(|hit| hit.doc_id.clone()));
        offsets.push(page.offset);
        pages.push(page.has_more);
    }
    assert!(checked_chunk_hit, "测试必须真正检查多分块正文命中的偏移");

    let all = search_impl(&db, "Needle", &[], None, None, 10, 0).unwrap();
    assert_eq!(all.total, 5);
    assert_eq!(all.hits.len(), 5);
    for hit in &all.hits {
        assert!(seen.insert(hit.doc_id.clone()), "同一文档不得出现两条命中");
    }
    assert_eq!(seen.len(), 5, "多页不得遗漏文档");
    assert_eq!(
        collected,
        vec![
            doc_exact.clone(),
            doc_prefix.clone(),
            doc_contains.clone(),
            doc_multi.clone(),
            doc_body.clone()
        ],
        "rank 优先、updated_at 倒序、跨页连续无重复"
    );
    assert_eq!(offsets, vec![0, 2, 4]);
    assert_eq!(pages, vec![true, true, false], "hasMore 与 total 同语义");

    let beyond = search_impl(&db, "Needle", &[], None, None, 2, 6).unwrap();
    assert!(beyond.hits.is_empty());
    assert!(!beyond.has_more, "越界页不得继续报 hasMore");
}
