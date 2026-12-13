//! 来源读取与只读新鲜度检查；检查过程不写文档、索引或检查时间。

use super::*;

pub(super) struct SourceMeta {
    pub document: KnowledgeDocument,
    managed_rel_path: Option<String>,
}

pub(super) struct SourceContent {
    pub content: String,
    pub mime: String,
    pub hash: String,
}

pub(super) struct SourceProblem {
    pub status: KnowledgeSourceStatus,
    pub code: &'static str,
    pub reason: &'static str,
}

impl SourceProblem {
    fn new(status: KnowledgeSourceStatus, code: &'static str, reason: &'static str) -> Self {
        Self {
            status,
            code,
            reason,
        }
    }

    pub fn error(&self) -> AppError {
        AppError::Validation(format!("[{}] {}", self.code, self.reason))
    }
}

pub(super) fn read_source_meta(
    conn: &Connection,
    id: &str,
    project_id: Option<&str>,
) -> AppResult<SourceMeta> {
    conn.query_row(
        &format!(
            "SELECT {}, d.managed_rel_path FROM knowledge_documents d \
             JOIN knowledge_bases kb ON kb.id=d.kb_id \
             WHERE d.id=?1 AND (?2 IS NULL OR {})",
            doc_columns("d"),
            project_doc_visibility("d", "kb", 2)
        ),
        params![id, normalize_project_ref(project_id)],
        |row| {
            Ok(SourceMeta {
                document: row_to_doc(row)?,
                managed_rel_path: row.get(15)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("知识文档不存在: {id}")))
}

fn invalid_source() -> SourceProblem {
    SourceProblem::new(
        KnowledgeSourceStatus::Unsupported,
        "source_invalid",
        "来源记录不完整或存储模式不受支持",
    )
}

fn missing_source() -> SourceProblem {
    SourceProblem::new(
        KnowledgeSourceStatus::Missing,
        "source_missing",
        "来源未绑定或已不存在，请重新绑定原始资料",
    )
}

fn io_problem(error: std::io::Error) -> SourceProblem {
    if error.kind() == std::io::ErrorKind::NotFound {
        SourceProblem::new(
            KnowledgeSourceStatus::Missing,
            "source_missing",
            "来源已不存在",
        )
    } else {
        SourceProblem::new(
            KnowledgeSourceStatus::Inaccessible,
            "source_unreadable",
            "来源无法读取，请检查文件权限或稍后重试",
        )
    }
}

fn reject_link(path: &Path) -> Result<(), SourceProblem> {
    let metadata = std::fs::symlink_metadata(path).map_err(io_problem)?;
    if metadata.file_type().is_symlink() || crate::shelf::is_reparse_point(&metadata) {
        return Err(SourceProblem::new(
            KnowledgeSourceStatus::Inaccessible,
            "source_invalid",
            "来源路径包含不受支持的链接或重解析点",
        ));
    }
    Ok(())
}

fn file_path(data_dir: &Path, meta: &SourceMeta) -> Result<PathBuf, SourceProblem> {
    let doc = &meta.document;
    match doc.source_mode.as_str() {
        "reference" => {
            let raw = doc
                .source_path
                .as_deref()
                .filter(|p| !p.trim().is_empty())
                .ok_or_else(missing_source)?;
            if raw.split(['/', '\\']).any(|part| part == "..") {
                return Err(invalid_source());
            }
            let path =
                crate::file_workspace::validate_abs_path(raw).map_err(|_| invalid_source())?;
            reject_link(&path)?;
            Ok(path)
        }
        "imported" => {
            let rel = meta
                .managed_rel_path
                .as_deref()
                .filter(|p| !p.trim().is_empty())
                .ok_or_else(missing_source)?;
            let name = managed_file::managed_name(&doc.kb_id, rel).map_err(|_| invalid_source())?;
            let root = knowledge_root(data_dir);
            let path = safe_managed_path(&root, rel).ok_or_else(invalid_source)?;
            let kb_dir = root.join(&doc.kb_id);
            for checked in [&root, &kb_dir, &path] {
                reject_link(checked)?;
            }
            let canonical_root = std::fs::canonicalize(&root).map_err(io_problem)?;
            let canonical_kb = std::fs::canonicalize(&kb_dir).map_err(io_problem)?;
            let canonical = std::fs::canonicalize(&path).map_err(io_problem)?;
            if canonical_kb.parent() != Some(canonical_root.as_path())
                || canonical_kb.file_name() != Some(std::ffi::OsStr::new(&doc.kb_id))
                || canonical.parent() != Some(canonical_kb.as_path())
                || canonical.file_name() != Some(std::ffi::OsStr::new(name))
            {
                return Err(invalid_source());
            }
            Ok(path)
        }
        _ => Err(invalid_source()),
    }
}

fn read_file_source(data_dir: &Path, meta: &SourceMeta) -> Result<(String, String), SourceProblem> {
    let path = file_path(data_dir, meta)?;
    read_text_file_detailed(&path).map_err(|failure| {
        let code = failure.code();
        let (status, reason) = match code {
            "source_missing" => (KnowledgeSourceStatus::Missing, "来源已不存在"),
            "source_too_large" => (
                KnowledgeSourceStatus::Inaccessible,
                "来源超过知识文档大小上限",
            ),
            "source_unsupported" => (
                KnowledgeSourceStatus::Unsupported,
                "来源格式暂不支持，请先转为文本",
            ),
            "source_invalid" => (KnowledgeSourceStatus::Inaccessible, "来源不是普通文件"),
            _ => (
                KnowledgeSourceStatus::Inaccessible,
                "来源无法读取或文本编码不受支持",
            ),
        };
        SourceProblem::new(status, code, reason)
    })
}

/// 仅使用后端保存的来源身份；返回与既有导入相同口径的解析后正文哈希。
pub(super) fn read_source_content(
    conn: &Connection,
    data_dir: &Path,
    meta: &SourceMeta,
) -> Result<Option<SourceContent>, SourceProblem> {
    let doc = &meta.document;
    let (content, mime) = match doc.source_kind.as_str() {
        "file" | "folder" => read_file_source(data_dir, meta)?,
        "note" | "capture" if doc.source_mode == "reference" => {
            let id = doc
                .source_path
                .as_deref()
                .filter(|id| !id.trim().is_empty())
                .ok_or_else(missing_source)?;
            let result = if doc.source_kind == "note" {
                read_note(conn, id)
            } else {
                read_capture(conn, id)
            };
            let (_, content) = result.map_err(|error| match error {
                AppError::NotFound(_) => SourceProblem::new(
                    KnowledgeSourceStatus::Missing,
                    "source_missing",
                    "原始记录已被删除",
                ),
                _ => SourceProblem::new(
                    KnowledgeSourceStatus::Inaccessible,
                    "source_unreadable",
                    "原始记录暂时无法读取",
                ),
            })?;
            let mime = if doc.source_kind == "note" {
                "text/markdown"
            } else {
                "text/plain"
            };
            (content, mime.to_string())
        }
        // 历史备份中的 text/reference 同样没有外部来源。
        "text" => return Ok(None),
        _ => return Err(invalid_source()),
    };
    if content.len() > MAX_DOCUMENT_BYTES {
        return Err(SourceProblem::new(
            KnowledgeSourceStatus::Inaccessible,
            "source_too_large",
            "来源超过知识文档大小上限",
        ));
    }
    let hash = content_hash(content.as_bytes());
    Ok(Some(SourceContent {
        content,
        mime,
        hash,
    }))
}

pub fn check_document_source_impl(
    db: &Db,
    data_dir: &Path,
    id: &str,
    project_id: Option<&str>,
) -> AppResult<KnowledgeSourceCheck> {
    db.with_read(|conn| {
        let meta = read_source_meta(conn, id, project_id)?;
        let source = read_source_content(conn, data_dir, &meta);
        let doc = meta.document;
        let (status, hash, code, reason) = match source {
            Ok(None) => (
                KnowledgeSourceStatus::Standalone,
                None,
                "standalone",
                "独立知识快照，没有外部来源",
            ),
            Ok(Some(source)) if source.hash == doc.content_hash => (
                KnowledgeSourceStatus::Current,
                Some(source.hash),
                "current",
                "来源与当前知识快照一致",
            ),
            Ok(Some(source)) => (
                KnowledgeSourceStatus::Changed,
                Some(source.hash),
                "changed",
                "来源已更新，确认后可替换当前知识快照",
            ),
            Err(problem) => (problem.status, None, problem.code, problem.reason),
        };
        Ok(KnowledgeSourceCheck {
            doc_id: doc.id,
            source_kind: doc.source_kind,
            source_mode: doc.source_mode,
            status,
            checked_at: now_iso(),
            indexed_at: doc.indexed_at,
            source_hash: hash,
            indexed_hash: doc.content_hash,
            reason_code: code.into(),
            reason: reason.into(),
        })
    })
}
