//! 快速捕获：state 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

// ── 公开操作 ────────────────────────────────────────────────

/// 窗口初始状态：草稿、上次类型、收集箱待处理数。
pub fn state(db: &Db) -> AppResult<CaptureState> {
    let (draft, draft_attachments) = db.with_read(|conn| {
        let draft = conn
            .query_row(
                "SELECT kind, content, updated_at FROM quick_capture_draft WHERE id = 'active'",
                [],
                |r| {
                    Ok(CaptureDraft {
                        kind: r.get(0)?,
                        content: r.get(1)?,
                        updated_at: r.get(2)?,
                        attachments: Vec::new(),
                    })
                },
            )
            .optional()
            .map_err(AppError::from)?;
        let attachments = attachments::list_draft(conn)?;
        Ok::<_, AppError>((draft, attachments))
    })?;
    // 只粘了图、还没打字就关闭窗口：数据库没有草稿行，但图片仍然存在。
    // 这里合成一条空正文草稿，保证再次唤起能恢复附件（不丢用户内容）。
    let draft = match draft {
        Some(mut draft) => {
            draft.attachments = draft_attachments;
            Some(draft)
        }
        None if !draft_attachments.is_empty() => {
            let updated_at = db
                .with_read(|conn| attachments::draft_latest_created_at(conn))?
                .unwrap_or_else(now_iso);
            Some(CaptureDraft {
                kind: last_type(db),
                content: String::new(),
                updated_at,
                attachments: draft_attachments,
            })
        }
        None => None,
    };
    let inbox_count = db.with_read(|conn| {
        let n: i64 = conn.query_row(
            "SELECT COUNT(*) FROM quick_capture_items WHERE status = 'inbox'",
            [],
            |r| r.get(0),
        )?;
        Ok::<_, AppError>(n.max(0) as u32)
    })?;
    let total_count = db.with_read(|conn| {
        let n: i64 =
            conn.query_row("SELECT COUNT(*) FROM quick_capture_items", [], |r| r.get(0))?;
        Ok::<_, AppError>(n.max(0) as u32)
    })?;
    Ok(CaptureState {
        draft,
        last_type: last_type(db),
        inbox_count,
        total_count,
    })
}

/// 保存草稿：内容 trim 为空则清空草稿；否则单行 upsert（原始内容保留）。
/// 返回 `saved_at`（前端据此显示「已保存」，不猜测）。
///
/// 有附件时即使正文为空也保留草稿行：否则「只粘一张图就关窗」会丢掉图片。
pub fn save_draft(db: &Db, kind: &str, content: &str) -> AppResult<DraftSaved> {
    let kind = kind.trim();
    if !is_kind(kind) {
        return Err(AppError::Validation("未知的捕获类型".into()));
    }
    let trimmed = content.trim();
    if !trimmed.is_empty() && trimmed.chars().count() > MAX_CONTENT {
        return Err(AppError::Validation(format!(
            "内容超过 {} 字符",
            MAX_CONTENT
        )));
    }
    let now = now_iso();
    db.with_conn(|conn| {
        let has_attachments = attachments::draft_count(conn)? > 0;
        if trimmed.is_empty() && !has_attachments {
            conn.execute("DELETE FROM quick_capture_draft WHERE id = 'active'", [])?;
        } else {
            conn.execute(
                "INSERT INTO quick_capture_draft (id, kind, content, updated_at)
                 VALUES ('active', ?1, ?2, ?3)
                 ON CONFLICT(id) DO UPDATE SET
                   kind = excluded.kind,
                   content = excluded.content,
                   updated_at = excluded.updated_at",
                rusqlite::params![kind, content, now],
            )?;
        }
        Ok::<_, AppError>(())
    })?;
    Ok(DraftSaved { saved_at: now })
}

/// 清空草稿（用户显式丢弃）：连同草稿附件一起删除。
pub fn clear_draft(db: &Db, files: &CaptureFiles) -> AppResult<()> {
    db.with_conn(|conn| {
        conn.execute("DELETE FROM quick_capture_draft WHERE id = 'active'", [])?;
        Ok::<_, AppError>(())
    })?;
    attachments::clear_draft(db, files)?;
    Ok(())
}

/// 记录上次选择的类型（只写设置，不写草稿）。
pub fn set_last_type(db: &Db, kind: &str) -> AppResult<()> {
    let kind = kind.trim();
    if !is_kind(kind) {
        return Err(AppError::Validation("未知的捕获类型".into()));
    }
    db.set_setting(
        SETTING_LAST_TYPE,
        serde_json::Value::String(kind.to_string()),
    )
}
