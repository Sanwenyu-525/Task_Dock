//! Wiki 业务规则、所属库可见性与事务边界。

use rusqlite::Connection;

use super::{
    repository, WikiPage, WikiPageDeleteResult, WikiPageInput, WikiPageList, WikiPagePatch,
    WikiPageSummary,
};
use crate::capability::knowledge::{normalize_list_scope, normalize_project_ref};
use crate::capability::{check_text, content_hash, now_iso, MAX_DOCUMENT_BYTES};
use crate::db::Db;
use crate::error::{AppError, AppResult};

struct Scope<'a> {
    name: &'static str,
    project_id: Option<&'a str>,
}

impl<'a> Scope<'a> {
    fn new(scope: &str, project_id: Option<&'a str>) -> AppResult<Self> {
        if scope.trim().is_empty() {
            return Err(AppError::Validation("Wiki 操作需要显式 scope".into()));
        }
        let scope = check_text(scope, "Wiki 作用域", 16)?;
        let name = normalize_list_scope(Some(&scope))?;
        let project_id = normalize_project_ref(project_id);
        if name == "project" {
            let id =
                project_id.ok_or_else(|| AppError::Validation("项目视图需要 projectId".into()))?;
            check_text(id, "项目 ID", 128)?;
        } else if project_id.is_some() {
            return Err(AppError::Validation("仅项目作用域接受 projectId".into()));
        }
        Ok(Self { name, project_id })
    }

    fn ensure_base(&self, conn: &Connection, kb_id: &str) -> AppResult<()> {
        // 项目范围完全复用知识库的既有判定：文档关联可使全局库可见，
        // 但关联不会授权其他项目私有库。本轮 Wiki 没有独立的页级授权。
        repository::ensure_base_visible(conn, kb_id, self.name, self.project_id)
    }

    fn ensure_page(&self, conn: &Connection, page_id: &str) -> AppResult<String> {
        let kb_id = repository::parent_id(conn, page_id)?;
        self.ensure_base(conn, &kb_id)
            .map_err(|error| match error {
                AppError::NotFound(_) => repository::not_found(),
                other => other,
            })?;
        Ok(kb_id)
    }

    fn read_page(&self, conn: &Connection, page_id: &str) -> AppResult<WikiPage> {
        self.ensure_page(conn, page_id)?;
        repository::get(conn, page_id)
    }
}

pub fn list_pages_impl(
    db: &Db,
    kb_id: &str,
    scope: &str,
    project_id: Option<&str>,
    offset: usize,
    limit: usize,
) -> AppResult<WikiPageList> {
    let scope = Scope::new(scope, project_id)?;
    let kb_id = check_text(kb_id, "知识库 ID", 128)?;
    let limit = limit.clamp(1, 100);
    if offset > i64::MAX as usize {
        return Err(AppError::Validation("Wiki 列表 offset 超出范围".into()));
    }
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        scope.ensure_base(&tx, &kb_id)?;
        let (pages, total) = repository::list(&tx, &kb_id, offset, limit)?;
        let has_more = offset.saturating_add(pages.len()) < total as usize;
        tx.commit()?;
        Ok(WikiPageList {
            pages,
            total,
            offset,
            limit,
            has_more,
        })
    })
}

pub fn get_page_impl(
    db: &Db,
    page_id: &str,
    scope: &str,
    project_id: Option<&str>,
) -> AppResult<WikiPage> {
    let scope = Scope::new(scope, project_id)?;
    let page_id = check_text(page_id, "Wiki 页面 ID", 128)?;
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let page = scope.read_page(&tx, &page_id)?;
        tx.commit()?;
        Ok(page)
    })
}

pub fn create_page_impl(
    db: &Db,
    input: WikiPageInput,
    scope: &str,
    project_id: Option<&str>,
) -> AppResult<WikiPage> {
    let scope = Scope::new(scope, project_id)?;
    let now = now_iso();
    let page = WikiPage {
        metadata: WikiPageSummary {
            id: uuid::Uuid::new_v4().to_string(),
            kb_id: check_text(&input.kb_id, "知识库 ID", 128)?,
            page_type: input.page_type,
            slug: input.slug,
            title: input.title,
            summary: input.summary,
            status: input.status,
            revision: 1,
            content_hash: String::new(),
            created_at: now.clone(),
            updated_at: now,
        },
        content: input.content,
    };
    let mut page = validate_page(page)?;
    page.metadata.content_hash = content_hash(page.content.as_bytes());
    db.with_transaction(|conn| {
        scope.ensure_base(conn, &page.metadata.kb_id)?;
        repository::ensure_slug_available(
            conn,
            &page.metadata.kb_id,
            &page.metadata.slug,
            &page.metadata.id,
        )?;
        repository::insert(conn, &page)?;
        scope.read_page(conn, &page.metadata.id)
    })
}

pub fn update_page_impl(
    db: &Db,
    page_id: &str,
    input: WikiPagePatch,
    scope: &str,
    project_id: Option<&str>,
) -> AppResult<WikiPage> {
    let scope = Scope::new(scope, project_id)?;
    let page_id = check_text(page_id, "Wiki 页面 ID", 128)?;
    check_revision(input.expected_revision)?;
    if input.expected_revision == i64::MAX {
        return Err(AppError::Validation(
            "Wiki 页面版本已达上限，无法继续更新".into(),
        ));
    }
    db.with_transaction(|conn| {
        let mut page = scope.read_page(conn, &page_id)?;
        if page.metadata.revision != input.expected_revision {
            return Err(repository::conflict());
        }
        apply_patch(&mut page, &input)?;
        let mut page = validate_page(page)?;
        repository::ensure_slug_available(
            conn,
            &page.metadata.kb_id,
            &page.metadata.slug,
            &page_id,
        )?;
        page.metadata.content_hash = content_hash(page.content.as_bytes());
        page.metadata.updated_at = now_iso();
        // 即使已读过版本，SQL 仍必须带版本条件，不能退化为先检查再无条件更新。
        repository::update(conn, &page, input.expected_revision)?;
        scope.read_page(conn, &page_id)
    })
}

pub fn delete_page_impl(
    db: &Db,
    page_id: &str,
    expected_revision: i64,
    scope: &str,
    project_id: Option<&str>,
) -> AppResult<WikiPageDeleteResult> {
    let scope = Scope::new(scope, project_id)?;
    let page_id = check_text(page_id, "Wiki 页面 ID", 128)?;
    check_revision(expected_revision)?;
    db.with_transaction(|conn| {
        let kb_id = scope.ensure_page(conn, &page_id)?;
        repository::delete(conn, &page_id, expected_revision)?;
        Ok(WikiPageDeleteResult {
            page_id,
            kb_id,
            deleted: true,
            revision: expected_revision,
        })
    })
}

fn check_revision(revision: i64) -> AppResult<()> {
    if revision < 1 {
        return Err(AppError::Validation("expectedRevision 超出有效范围".into()));
    }
    Ok(())
}

fn apply_patch(page: &mut WikiPage, patch: &WikiPagePatch) -> AppResult<()> {
    if patch.page_type.is_none()
        && patch.slug.is_none()
        && patch.title.is_none()
        && patch.summary.is_none()
        && patch.content.is_none()
        && patch.status.is_none()
    {
        return Err(AppError::Validation("Wiki 更新内容不能为空".into()));
    }
    if let Some(value) = &patch.page_type {
        page.metadata.page_type.clone_from(value);
    }
    if let Some(value) = &patch.slug {
        page.metadata.slug.clone_from(value);
    }
    if let Some(value) = &patch.title {
        page.metadata.title.clone_from(value);
    }
    if let Some(value) = &patch.summary {
        page.metadata.summary.clone_from(value);
    }
    if let Some(value) = &patch.content {
        page.content.clone_from(value);
    }
    if let Some(value) = &patch.status {
        page.metadata.status.clone_from(value);
    }
    Ok(())
}

fn validate_page(mut page: WikiPage) -> AppResult<WikiPage> {
    let m = &mut page.metadata;
    m.page_type = check_text(&m.page_type, "Wiki 类型", 20)?;
    if !matches!(
        m.page_type.as_str(),
        "source" | "entity" | "concept" | "topic" | "query"
    ) {
        return Err(AppError::Validation(
            "Wiki 类型非法（允许 source|entity|concept|topic|query）".into(),
        ));
    }
    m.slug = check_text(&m.slug, "Wiki slug", 100)?;
    if !m.slug.split('-').all(|part| {
        !part.is_empty()
            && part
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    }) {
        return Err(AppError::Validation(
            "Wiki slug 只允许小写字母、数字及单横线分段".into(),
        ));
    }
    m.title = check_text(&m.title, "Wiki 标题", 200)?;
    m.summary = m.summary.trim().to_string();
    if m.summary.chars().count() > 2000 {
        return Err(AppError::Validation("Wiki 摘要超过 2000 字符".into()));
    }
    if page.content.len() > MAX_DOCUMENT_BYTES {
        return Err(AppError::Validation("Wiki 正文超过 2 MiB".into()));
    }
    if [&m.summary, &page.content].into_iter().any(|text| {
        text.chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
    }) {
        return Err(AppError::Validation("Wiki 摘要或正文含非法控制字符".into()));
    }
    m.status = check_text(&m.status, "Wiki 状态", 20)?;
    if !matches!(m.status.as_str(), "draft" | "published" | "archived") {
        return Err(AppError::Validation(
            "Wiki 状态非法（允许 draft|published|archived）".into(),
        ));
    }
    Ok(page)
}
