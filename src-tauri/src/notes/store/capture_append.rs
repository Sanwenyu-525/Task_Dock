//! 快速笔记数据层：capture_append 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

/// 追加收集来源结果；`skipped` 为已在来源关系中的重复条目数。
#[derive(Debug, Clone, Serialize)]
pub struct AppendCapturesResult {
    pub note: Note,
    pub appended: usize,
    pub skipped: usize,
}

/// 笔记的收集来源追踪视图（6.1）。
///
/// - 关系来自 `note_capture_sources`；来源条目被删除时不报错，只把 `exists`
///   置为 `false`，保留弱引用与旧 `capture_id`；
/// - `kind` / `preview` 仅在来源仍存在时给出；`preview` 为正文首行安全摘要，
///   不回显长正文；已删除来源只返回弱引用字段。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NoteCaptureSource {
    pub capture_id: String,
    pub relation_kind: String,
    pub position: i64,
    pub created_at: String,
    pub exists: bool,
    pub kind: Option<String>,
    pub preview: Option<String>,
}

/// 来源摘要截断字符数（首行）。
pub(crate) const SOURCE_PREVIEW_LIMIT: usize = 60;

pub(crate) fn source_preview_of(
    content: Option<&str>,
    url: Option<&str>,
    note: Option<&str>,
) -> Option<String> {
    let first_line = content
        .unwrap_or("")
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("")
        .trim()
        .to_string();
    let base = if !first_line.is_empty() {
        first_line
    } else {
        url.or(note).unwrap_or("").trim().to_string()
    };
    if base.is_empty() {
        return None;
    }
    let mut chars = base.chars();
    let head: String = chars.by_ref().take(SOURCE_PREVIEW_LIMIT).collect();
    Some(if chars.next().is_some() {
        format!("{head}…")
    } else {
        head
    })
}

/// 笔记引用的暂存条目解析视图（不持久化磁盘路径）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NoteShelfLinkView {
    pub note_id: String,
    pub shelf_item_id: String,
    /// `active` = 条目仍在；`missing` = 已被删除 / 清空，只保留弱引用记录。
    pub state: String,
    pub kind: Option<String>,
    pub display_name: Option<String>,
    pub exists_state: Option<String>,
    pub group_id: Option<String>,
    pub group_name: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// 把收集箱条目按创建时间正序追加到笔记正文。
///
/// - 单事务、最多 20 条、正文最终不超过 `MAX_CONTENT`；
/// - 重复来源（含历史 `source_capture_id` 回填关系）跳过，不重复追加；
/// - 附件不迁移，只追加正文 / URL / 备注文本；
/// - `expected_revision`：会改写正文的新增追加必须携带基线 revision 做 CAS；
///   纯重复（无新增、只 skipped）保持幂等，不要求基线。携带 `None` 但存在新增
///   内容时返回 Validation，不允许无并发基线覆盖他人刚保存的正文。
pub fn append_captures(
    db: &Db,
    note_id: &str,
    capture_ids: &[String],
    expected_revision: Option<i64>,
) -> AppResult<AppendCapturesResult> {
    if capture_ids.is_empty() {
        return Err(AppError::Validation("至少选择 1 条收集记录".into()));
    }
    if capture_ids.len() > MAX_APPEND_CAPTURES {
        return Err(AppError::Validation(format!(
            "一次最多追加 {MAX_APPEND_CAPTURES} 条收集记录"
        )));
    }
    let mut seen = std::collections::HashSet::with_capacity(capture_ids.len());
    let unique: Vec<&str> = capture_ids
        .iter()
        .map(String::as_str)
        .filter(|id| !id.trim().is_empty() && seen.insert(*id))
        .collect();
    if unique.is_empty() {
        return Err(AppError::Validation("收集记录 ID 不能为空".into()));
    }

    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let current = get_in_conn(&tx, note_id)?;

        let mut existing: std::collections::HashSet<String> = {
            let mut stmt =
                tx.prepare("SELECT capture_id FROM note_capture_sources WHERE note_id = ?1")?;
            let rows = stmt.query_map([note_id], |r| r.get(0))?;
            rows.collect::<rusqlite::Result<std::collections::HashSet<_>>>()?
        };
        // 历史兼容：旧列 source_capture_id 指向的转换来源同样视为已存在，不重复追加。
        if let Some(legacy) = current.source_capture_id.as_deref() {
            if !legacy.is_empty() {
                existing.insert(legacy.to_string());
            }
        }

        let mut selected = Vec::new();
        for capture_id in &unique {
            let row = tx
                .query_row(
                    "SELECT content, url, note, created_at FROM quick_capture_items WHERE id = ?1",
                    [capture_id],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, Option<String>>(1)?,
                            r.get::<_, Option<String>>(2)?,
                            r.get::<_, String>(3)?,
                        ))
                    },
                )
                .optional()?;
            let Some(row) = row else {
                return Err(AppError::NotFound(format!(
                    "收集记录不存在或已删除: {capture_id}"
                )));
            };
            selected.push((capture_id.to_string(), row));
        }
        selected.sort_by(|a, b| a.1 .3.cmp(&b.1 .3).then_with(|| a.0.cmp(&b.0)));

        let mut body = current.content.clone();
        let mut appended = 0usize;
        let mut skipped = 0usize;
        let mut next_position: i64 = tx.query_row(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM note_capture_sources WHERE note_id = ?1",
            [note_id],
            |r| r.get(0),
        )?;
        let now = now_iso();
        for (capture_id, (content, url, note_text, created_at)) in selected {
            if existing.contains(&capture_id) {
                skipped += 1;
                continue;
            }
            let mut block = String::from("\n\n---\n\n【收集箱追加 · ");
            block.push_str(&created_at);
            block.push_str("】\n");
            if content.trim().is_empty() {
                block.push_str("(无正文)");
            } else {
                block.push_str(content.trim());
            }
            if let Some(url) = normalize_link(url) {
                block.push_str("\n");
                block.push_str(&url);
            }
            if let Some(extra) = normalize_link(note_text) {
                block.push_str("\n备注：");
                block.push_str(&extra);
            }
            body.push_str(&block);
            tx.execute(
                "INSERT INTO note_capture_sources \
                 (note_id, capture_id, relation_kind, position, created_at) \
                 VALUES (?1, ?2, 'appended', ?3, ?4)",
                params![note_id, capture_id, next_position, now],
            )?;
            next_position += 1;
            appended += 1;
        }

        if appended == 0 {
            tx.commit()?;
            return Ok(AppendCapturesResult {
                note: current,
                appended: 0,
                skipped,
            });
        }
        validate(&current.title, &body)?;
        match expected_revision {
            Some(expected) => {
                if expected != current.revision {
                    return Err(AppError::Conflict(
                        "笔记已在其他位置更新，请查看最新内容后再追加".into(),
                    ));
                }
            }
            None => {
                return Err(AppError::Validation(
                    "追加必须携带 expected_revision 基线".into(),
                ));
            }
        }
        let changed = tx.execute(
            "UPDATE notes SET content = ?2, revision = revision + 1, updated_at = ?3 \
             WHERE id = ?1 AND revision = ?4",
            params![note_id, body, now, current.revision],
        )?;
        if changed == 0 {
            return Err(AppError::Conflict(
                "笔记已在其他位置更新，请查看最新内容后再追加".into(),
            ));
        }
        let note = get_in_conn(&tx, note_id)?;
        tx.commit()?;
        Ok(AppendCapturesResult {
            note,
            appended,
            skipped,
        })
    })
}

/// 列出笔记的全部收集来源（6.1）。
///
/// 关系表为空时回退读取历史列 `notes.source_capture_id`（只读展示，不回填关系行）；
/// 来源条目已被删除的行保留为弱引用：`exists=false`，`kind` / `preview` 为 `None`。
pub fn list_capture_sources(db: &Db, note_id: &str) -> AppResult<Vec<NoteCaptureSource>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT s.capture_id, s.relation_kind, s.position, s.created_at, \
                    c.id, c.kind, c.content, c.url, c.note \
             FROM note_capture_sources s \
             LEFT JOIN quick_capture_items c ON c.id = s.capture_id \
             WHERE s.note_id = ?1 \
             ORDER BY s.position ASC, s.created_at ASC, s.capture_id ASC",
        )?;
        let rows = stmt.query_map([note_id], |r| {
            let capture_id: String = r.get(0)?;
            let relation_kind: String = r.get(1)?;
            let position: i64 = r.get(2)?;
            let created_at: String = r.get(3)?;
            let item_id: Option<String> = r.get(4)?;
            let kind: Option<String> = r.get(5)?;
            let content: Option<String> = r.get(6)?;
            let url: Option<String> = r.get(7)?;
            let note_text: Option<String> = r.get(8)?;
            let exists = item_id.is_some();
            let preview =
                source_preview_of(content.as_deref(), url.as_deref(), note_text.as_deref());
            Ok(NoteCaptureSource {
                capture_id,
                relation_kind,
                position,
                created_at,
                exists,
                kind,
                preview,
            })
        })?;
        let mut out: Vec<NoteCaptureSource> = rows.collect::<rusqlite::Result<_>>()?;

        if out.is_empty() {
            // 旧库兼容：没有关系行时按历史 source_capture_id 回退，只读不写。
            let legacy: Option<String> = conn
                .query_row(
                    "SELECT source_capture_id FROM notes WHERE id = ?1",
                    [note_id],
                    |r| r.get::<_, Option<String>>(0),
                )
                .optional()?
                .flatten()
                .filter(|s| !s.is_empty());
            if let Some(capture_id) = legacy {
                let row = conn
                    .query_row(
                        "SELECT kind, content, url, note, created_at FROM quick_capture_items \
                         WHERE id = ?1",
                        [&capture_id],
                        |r| {
                            Ok((
                                r.get::<_, Option<String>>(0)?,
                                r.get::<_, Option<String>>(1)?,
                                r.get::<_, Option<String>>(2)?,
                                r.get::<_, Option<String>>(3)?,
                                r.get::<_, String>(4)?,
                            ))
                        },
                    )
                    .optional()?;
                match row {
                    Some((kind, content, url, note_text, created_at)) => {
                        out.push(NoteCaptureSource {
                            capture_id,
                            relation_kind: "converted_from".into(),
                            position: 0,
                            created_at,
                            exists: true,
                            kind,
                            preview: source_preview_of(
                                content.as_deref(),
                                url.as_deref(),
                                note_text.as_deref(),
                            ),
                        })
                    }
                    None => out.push(NoteCaptureSource {
                        capture_id,
                        relation_kind: "converted_from".into(),
                        position: 0,
                        created_at: String::new(),
                        exists: false,
                        kind: None,
                        preview: None,
                    }),
                }
            }
        }
        Ok(out)
    })
}

/// 列出笔记的暂存引用；失效引用保留并标记 `missing`，不伪造路径或内容。
pub fn list_shelf_links(db: &Db, note_id: &str) -> AppResult<Vec<NoteShelfLinkView>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT l.note_id, l.shelf_item_id, i.id, i.kind, i.display_name, i.exists_state, \
                    i.group_id, g.name, l.created_at, l.updated_at \
             FROM note_shelf_links l \
             LEFT JOIN shelf_items i ON i.id = l.shelf_item_id \
             LEFT JOIN shelf_groups g ON g.id = i.group_id \
             WHERE l.note_id = ?1 \
             ORDER BY l.created_at ASC, l.shelf_item_id ASC",
        )?;
        let rows = stmt.query_map([note_id], |r| {
            let item_id: Option<String> = r.get(2)?;
            Ok(NoteShelfLinkView {
                note_id: r.get(0)?,
                shelf_item_id: r.get(1)?,
                state: if item_id.is_some() {
                    "active".into()
                } else {
                    "missing".into()
                },
                kind: r.get(3)?,
                display_name: r.get(4)?,
                exists_state: r.get(5)?,
                group_id: r.get(6)?,
                group_name: r.get(7)?,
                created_at: r.get(8)?,
                updated_at: r.get(9)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(AppError::from)
    })
}

/// 新建 / 刷新笔记到暂存条目的弱引用；条目必须当前存在，但不复制文件。
pub fn link_shelf(db: &Db, note_id: &str, shelf_item_id: &str) -> AppResult<()> {
    let shelf_item_id = shelf_item_id.trim();
    if shelf_item_id.is_empty() {
        return Err(AppError::Validation("暂存条目 ID 不能为空".into()));
    }
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let note_exists: i64 =
            tx.query_row("SELECT COUNT(*) FROM notes WHERE id = ?1", [note_id], |r| {
                r.get(0)
            })?;
        if note_exists == 0 {
            return Err(AppError::NotFound("笔记不存在或已删除".into()));
        }
        let item_exists: i64 = tx.query_row(
            "SELECT COUNT(*) FROM shelf_items WHERE id = ?1",
            [shelf_item_id],
            |r| r.get(0),
        )?;
        if item_exists == 0 {
            return Err(AppError::NotFound("暂存条目不存在或已删除".into()));
        }
        let now = now_iso();
        tx.execute(
            "INSERT INTO note_shelf_links (note_id, shelf_item_id, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?3) \
             ON CONFLICT(note_id, shelf_item_id) DO UPDATE SET updated_at = excluded.updated_at",
            params![note_id, shelf_item_id, now],
        )?;
        tx.commit()?;
        Ok(())
    })
}

pub fn unlink_shelf(db: &Db, note_id: &str, shelf_item_id: &str) -> AppResult<bool> {
    db.with_conn(|conn| {
        Ok(conn.execute(
            "DELETE FROM note_shelf_links WHERE note_id = ?1 AND shelf_item_id = ?2",
            params![note_id, shelf_item_id],
        )? > 0)
    })
}

