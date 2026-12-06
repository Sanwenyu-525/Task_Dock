//! 纯文本正文 UTF-8 字节上限与失败无副作用回归。

use super::*;
use crate::agent_access::{service, Principal, Source};

fn stored_counts(db: &Db) -> (i64, i64) {
    db.with_read(|conn| {
        Ok(conn.query_row(
            "SELECT (SELECT COUNT(*) FROM knowledge_documents), \
             (SELECT COUNT(*) FROM knowledge_chunks)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?)
    })
    .unwrap()
}

fn assert_stored_content(db: &Db, id: &str, expected: &str) {
    let (content, size, hash): (String, i64, String) = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT content,size_bytes,content_hash FROM knowledge_documents WHERE id=?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )?)
        })
        .unwrap();
    assert!(content == expected, "落库正文必须完整保留");
    assert_eq!(size, expected.len() as i64);
    assert_eq!(hash, content_hash(expected.as_bytes()));
}

fn assert_size_error(error: AppError) {
    match error {
        AppError::Validation(message) => assert_eq!(
            message,
            format!("正文超过 {MAX_DOCUMENT_BYTES} UTF-8 字节上限")
        ),
        other => panic!("正文超限必须返回校验错误: {other:?}"),
    }
}

#[test]
fn create_text_at_byte_limit_preserves_full_content_and_tail_index() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = kb(&db, "字节边界");
    let marker = " ByteLimitTail";
    let content = format!("{}{marker}", "a".repeat(MAX_DOCUMENT_BYTES - marker.len()));
    let (report, id) = create_text_impl(&db, &kb_id, "完整正文", &content).unwrap();
    let id = id.unwrap();
    assert_eq!(report.imported, 1);
    assert_stored_content(&db, &id, &content);
    let last_chunk: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT content FROM knowledge_chunks WHERE doc_id=?1 ORDER BY ordinal DESC LIMIT 1",
                [&id],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert!(last_chunk.ends_with(marker), "正文尾部必须进入索引");
}

#[test]
fn create_text_one_byte_over_limit_leaves_no_document_or_index() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = kb(&db, "拒绝超限");
    let content = "a".repeat(MAX_DOCUMENT_BYTES + 1);
    // 使用无事务包装的连接级入口，避免回滚掩盖校验前写入。
    let error = db
        .with_conn(|conn| create_text_impl_in_conn(conn, &kb_id, "超限正文", &content))
        .unwrap_err();
    assert_size_error(error);
    assert_eq!(stored_counts(&db), (0, 0));
}

#[test]
fn create_text_uses_utf8_bytes_and_rejects_oversized_duplicate_prefix() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = kb(&db, "多字节边界");
    let content = format!(
        "{}{}",
        "界".repeat(MAX_DOCUMENT_BYTES / 3),
        "a".repeat(MAX_DOCUMENT_BYTES % 3)
    );
    assert_eq!(content.len(), MAX_DOCUMENT_BYTES);
    assert!(content.chars().count() < MAX_DOCUMENT_BYTES);
    let (_, id) = db
        .with_conn(|conn| create_text_impl_in_conn(conn, &kb_id, "多字节正文", &content))
        .unwrap();
    let id = id.unwrap();
    let before = stored_counts(&db);
    let oversized = format!("{content}b");
    assert_size_error(create_text_impl(&db, &kb_id, "不得截断查重", &oversized).unwrap_err());
    let split_character = format!("{}界", "a".repeat(MAX_DOCUMENT_BYTES - 2));
    assert_eq!(split_character.len(), MAX_DOCUMENT_BYTES + 1);
    assert_size_error(create_text_impl(&db, &kb_id, "字符跨界", &split_character).unwrap_err());
    assert_eq!(stored_counts(&db), before);
    assert_stored_content(&db, &id, &content);
}

#[test]
fn create_text_counts_whitespace_before_trimming() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = kb(&db, "空白边界");
    let content = format!("token{}", " ".repeat(MAX_DOCUMENT_BYTES - 5));
    assert_eq!(content.len(), MAX_DOCUMENT_BYTES);
    let (_, id) = create_text_impl(&db, &kb_id, "尺寸内去空白", &content).unwrap();
    assert_stored_content(&db, id.as_deref().unwrap(), "token");
    let before = stored_counts(&db);
    let oversized = format!("{content} ");
    assert_size_error(create_text_impl(&db, &kb_id, "空白也计入上限", &oversized).unwrap_err());
    assert_eq!(stored_counts(&db), before);
}

#[test]
fn create_text_still_deduplicates_normalized_content() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = kb(&db, "去重回归");
    let (_, id) = create_text_impl(&db, &kb_id, "初次", " \n相同正文\t ").unwrap();
    let before = stored_counts(&db);
    let (report, duplicate) = db
        .with_conn(|conn| create_text_impl_in_conn(conn, &kb_id, "再次", "相同正文"))
        .unwrap();
    assert!(duplicate.is_none());
    assert_eq!(report.imported, 0);
    assert_eq!(report.duplicates, 1);
    assert_eq!(stored_counts(&db), before);
    assert_stored_content(&db, id.as_deref().unwrap(), "相同正文");
}

#[test]
fn agent_service_create_and_update_share_raw_byte_limit() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = kb(&db, "Agent 正文边界");
    let principal = Principal::local(Source::Cli);
    let content = "a".repeat(MAX_DOCUMENT_BYTES);
    let input = |content: String| service::KnowledgeCreateInput {
        title: "Agent 正文".into(),
        content,
        kb_id: Some(kb_id.clone()),
        kb_name: None,
    };
    let mut new_base = input(format!("{content}b"));
    new_base.kb_id = None;
    new_base.kb_name = Some("首次写入".into());
    assert_size_error(service::create_knowledge(&db, &principal, new_base).unwrap_err());
    assert_eq!(
        list_bases_impl(&db, Some("首次写入"), None).unwrap().len(),
        0
    );
    assert_size_error(
        service::create_knowledge(&db, &principal, input(format!("{content}b"))).unwrap_err(),
    );
    assert_eq!(stored_counts(&db), (0, 0));
    let created = service::create_knowledge(&db, &principal, input(content.clone())).unwrap();
    assert_stored_content(&db, &created.id, &content);
    let duplicate = service::create_knowledge(&db, &principal, input(content.clone())).unwrap();
    assert_eq!(duplicate.id, created.id);
    assert_eq!(duplicate.revision, created.revision);
    let before = stored_counts(&db);
    for suffix in ["b", " "] {
        let error = service::update_knowledge(
            &db,
            &principal,
            &created.id,
            service::KnowledgePatch {
                title: Some("不得随超限正文写入".into()),
                content: Some(format!("{content}{suffix}")),
            },
            Some(created.revision),
        )
        .unwrap_err();
        assert_size_error(error);
    }
    let unchanged = service::get_knowledge(&db, &principal, &created.id).unwrap();
    assert_eq!(unchanged.title, created.title);
    assert_eq!(unchanged.revision, created.revision);
    assert_eq!(unchanged.updated_at, created.updated_at);
    assert_eq!(unchanged.status, "indexed");
    assert_eq!(stored_counts(&db), before);
    assert_stored_content(&db, &created.id, &content);

    let updated_content = "b".repeat(MAX_DOCUMENT_BYTES);
    let updated = service::update_knowledge(
        &db,
        &principal,
        &created.id,
        service::KnowledgePatch {
            title: None,
            content: Some(updated_content.clone()),
        },
        Some(created.revision),
    )
    .unwrap();
    assert!(updated.revision > created.revision);
    assert_eq!(updated.status, "indexed");
    assert_stored_content(&db, &created.id, &updated_content);
}

#[test]
fn agent_service_dedup_returns_content_owner_across_titles() {
    let db = Db::open_in_memory().unwrap();
    let kb_id = kb(&db, "跨标题去重");
    let principal = Principal::local(Source::Cli);
    let input = |title: &str, content: &str| service::KnowledgeCreateInput {
        title: title.into(),
        content: content.into(),
        kb_id: Some(kb_id.clone()),
        kb_name: None,
    };
    let a = service::create_knowledge(&db, &principal, input("标题 A", "正文 A")).unwrap();
    let b = service::create_knowledge(&db, &principal, input("标题 B", "正文 B")).unwrap();
    let before = stored_counts(&db);

    for title in ["标题 B", "新标题"] {
        let duplicate = service::create_knowledge(&db, &principal, input(title, " \n正文 A\t "))
            .expect("同库同正文应返回实际已有文档");
        assert_eq!(duplicate.id, a.id);
        assert_eq!(duplicate.title, a.title);
        assert_eq!(duplicate.revision, a.revision);
        assert_eq!(duplicate.updated_at, a.updated_at);
        assert_eq!(stored_counts(&db), before);
        let audited_id: String = db
            .with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT resource_id FROM agent_activity_logs \
                     WHERE action='knowledge.create' ORDER BY rowid DESC LIMIT 1",
                    [],
                    |row| row.get(0),
                )?)
            })
            .unwrap();
        assert_eq!(audited_id, a.id, "重复写入的审计必须归属于正文所有者");
    }

    let unchanged_b = service::get_knowledge(&db, &principal, &b.id).unwrap();
    assert_eq!(unchanged_b.title, b.title);
    assert_eq!(unchanged_b.revision, b.revision);
    assert_eq!(unchanged_b.updated_at, b.updated_at);
    assert_stored_content(&db, &a.id, "正文 A");
    assert_stored_content(&db, &b.id, "正文 B");
}
