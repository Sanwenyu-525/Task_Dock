//! 正文不可变快照的连接内核心，UI 与 CLI 共用。
use super::*;

fn load_revision_endpoint(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
    revision_id: Option<&str>,
    current_chapter: &(String, String, String, i64, String),
) -> AppResult<(NovelRevisionDiffEndpoint, String)> {
    match revision_id {
        Some(id) => {
            let (rev_chapter, content, hash, source, revision_no) = conn
                .query_row(
                    "SELECT chapter_id, content, content_sha256, source, revision_no
                     FROM novel_manuscript_revisions WHERE id = ?1 AND project_id = ?2",
                    params![id, project_id],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, String>(3)?,
                            row.get::<_, i64>(4)?,
                        ))
                    },
                )
                .optional()?
                .ok_or_else(|| AppError::NotFound("正文快照不存在或已被删除".into()))?;
            if rev_chapter != chapter_id {
                return Err(AppError::Validation("两个版本不属于同一章节".into()));
            }
            if content_hash(&content) != hash {
                return Err(AppError::Validation(
                    "正文快照校验失败，内容可能已损坏，请从备份恢复".into(),
                ));
            }
            Ok((
                NovelRevisionDiffEndpoint {
                    revision_id: Some(id.to_string()),
                    revision_no: Some(revision_no),
                    label: format!("第 {revision_no} 版（{source}）"),
                    word_count: count_words(&content),
                    char_count: count_chars(&content),
                    content_sha256: hash,
                },
                content,
            ))
        }
        None => {
            let content = current_chapter.2.clone();
            Ok((
                NovelRevisionDiffEndpoint {
                    revision_id: None,
                    revision_no: None,
                    label: "当前正文".into(),
                    word_count: count_words(&content),
                    char_count: count_chars(&content),
                    content_sha256: content_hash(&content),
                },
                content,
            ))
        }
    }
}

fn push_diff_row(
    rows: &mut Vec<NovelRevisionDiffLine>,
    kind: &str,
    old_line: Option<i64>,
    new_line: Option<i64>,
    old_text: &str,
    new_text: &str,
) {
    rows.push(NovelRevisionDiffLine {
        kind: kind.into(),
        old_line,
        new_line,
        old_text: old_text.into(),
        new_text: new_text.into(),
    });
}

fn line_diff(old: &str, new: &str) -> AppResult<Vec<NovelRevisionDiffLine>> {
    if old.len() > MAX_DIFF_BYTES || new.len() > MAX_DIFF_BYTES {
        return Err(AppError::Validation(
            "正文超过 1 MB，暂不支持逐行对比".into(),
        ));
    }
    let old_lines: Vec<&str> = old.split('\n').collect();
    let new_lines: Vec<&str> = new.split('\n').collect();
    if old_lines.len() > MAX_DIFF_LINES || new_lines.len() > MAX_DIFF_LINES {
        return Err(AppError::Validation(format!(
            "正文超过 {MAX_DIFF_LINES} 行，暂不支持逐行对比"
        )));
    }
    let n = old_lines.len();
    let m = new_lines.len();
    let width = m + 1;
    let mut dp = vec![0u16; (n + 1) * width];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            let idx = i * width + j;
            dp[idx] = if old_lines[i] == new_lines[j] {
                dp[(i + 1) * width + j + 1] + 1
            } else {
                dp[(i + 1) * width + j].max(dp[i * width + j + 1])
            };
        }
    }
    #[derive(Clone)]
    enum DiffOp {
        Equal(usize, usize),
        Removed(usize),
        Added(usize),
    }
    let mut ops = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < n && j < m {
        if old_lines[i] == new_lines[j] {
            ops.push(DiffOp::Equal(i, j));
            i += 1;
            j += 1;
        } else if dp[(i + 1) * width + j] >= dp[i * width + j + 1] {
            ops.push(DiffOp::Removed(i));
            i += 1;
        } else {
            ops.push(DiffOp::Added(j));
            j += 1;
        }
    }
    while i < n {
        ops.push(DiffOp::Removed(i));
        i += 1;
    }
    while j < m {
        ops.push(DiffOp::Added(j));
        j += 1;
    }

    let mut rows = Vec::new();
    let mut cursor = 0usize;
    while cursor < ops.len() {
        match ops[cursor] {
            DiffOp::Equal(i, j) => {
                push_diff_row(
                    &mut rows,
                    "equal",
                    Some(i as i64 + 1),
                    Some(j as i64 + 1),
                    old_lines[i],
                    new_lines[j],
                );
                cursor += 1;
            }
            _ => {
                let mut removed = Vec::new();
                let mut added = Vec::new();
                while cursor < ops.len() && !matches!(ops[cursor], DiffOp::Equal(_, _)) {
                    match ops[cursor] {
                        DiffOp::Removed(i) => removed.push(i),
                        DiffOp::Added(j) => added.push(j),
                        DiffOp::Equal(_, _) => unreachable!(),
                    }
                    cursor += 1;
                }
                let paired = removed.len().min(added.len());
                for k in 0..paired {
                    let old_i = removed[k];
                    let new_j = added[k];
                    push_diff_row(
                        &mut rows,
                        "changed",
                        Some(old_i as i64 + 1),
                        Some(new_j as i64 + 1),
                        old_lines[old_i],
                        new_lines[new_j],
                    );
                }
                for old_i in removed.iter().skip(paired) {
                    push_diff_row(
                        &mut rows,
                        "removed",
                        Some(*old_i as i64 + 1),
                        None,
                        old_lines[*old_i],
                        "",
                    );
                }
                for new_j in added.iter().skip(paired) {
                    push_diff_row(
                        &mut rows,
                        "added",
                        None,
                        Some(*new_j as i64 + 1),
                        "",
                        new_lines[*new_j],
                    );
                }
            }
        }
    }
    Ok(rows)
}

pub fn revision_diff_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
    from_revision_id: &str,
    to_revision_id: Option<&str>,
) -> AppResult<NovelRevisionDiff> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = revision_diff_in_conn(
            &tx,
            project_id,
            chapter_id,
            from_revision_id,
            to_revision_id,
        )?;
        tx.commit()?;
        Ok(result)
    })
}

pub fn revision_diff_in_conn(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
    from_revision_id: &str,
    to_revision_id: Option<&str>,
) -> AppResult<NovelRevisionDiff> {
    ensure_novel_project(conn, project_id, false)?;
    ensure_chapter(conn, project_id, chapter_id)?;
    let current_state = read_chapter_state(conn, project_id, chapter_id)?;
    if current_state.0 != project_id {
        return Err(AppError::Validation("章节不属于当前项目".into()));
    }
    let (from, from_content) = load_revision_endpoint(
        conn,
        project_id,
        chapter_id,
        Some(from_revision_id),
        &current_state,
    )?;
    let (to, to_content) =
        load_revision_endpoint(conn, project_id, chapter_id, to_revision_id, &current_state)?;
    let lines = line_diff(&from_content, &to_content)?;
    let mut stats = NovelRevisionDiffStats::default();
    for line in &lines {
        match line.kind.as_str() {
            "equal" => stats.equal += 1,
            "added" => stats.added += 1,
            "removed" => stats.removed += 1,
            "changed" => stats.changed += 1,
            _ => {}
        }
    }
    Ok(NovelRevisionDiff {
        from,
        to,
        stats,
        lines,
    })
}
