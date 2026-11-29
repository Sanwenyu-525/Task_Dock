//! 剪贴板持久化：record 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

/// 记录一次剪贴板变化：去重 → 落盘 → 入库 → 自动分组。
pub fn record_capture(
    db: &Db,
    root: &Path,
    payload: &CapturedContent,
    settings: &Settings,
) -> AppResult<CaptureOutcome> {
    let p = normalize(payload);
    if p.kind.is_empty() {
        return Err(AppError::Validation("剪贴板内容类型无效".into()));
    }
    let hash = engine::hash_of(&p);
    if let Some(existing) = find_by_hash(db, &hash)? {
        // 来源三字段作为一个整体决定是否替换，不能各字段独立 CASE：
        // 否则一次“新应用 + 空标题”的采集会把旧标题留在新应用上。
        let (source_app, source_title, source_kind) = reconcile_source_snapshot(
            (
                &existing.source_app,
                &existing.source_title,
                &existing.source_kind,
            ),
            (&p.source_app, &p.source_title, &p.source_kind),
        );
        let stored_source_app = secure::encrypt_for_write(
            db,
            settings.clipboard_encrypt_history,
            &secure::item_field_aad(&existing.id, "source_app"),
            &source_app,
        )?;
        let stored_source_title = secure::encrypt_for_write(
            db,
            settings.clipboard_encrypt_history,
            &secure::item_field_aad(&existing.id, "source_title"),
            &source_title,
        )?;
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE clipboard_items SET copy_count = copy_count + 1, last_seen_at = ?1,
                    source_app = ?2, source_title = ?3, source_kind = ?4
                 WHERE id = ?5",
                params![
                    crate::agents::now_iso(),
                    stored_source_app,
                    stored_source_title,
                    source_kind,
                    existing.id
                ],
            )?;
            Ok(())
        })?;
        let item = get_item(db, &existing.id)?;
        return Ok(CaptureOutcome {
            item,
            created: false,
            group_id: None,
            skipped_reason: None,
        });
    }

    let item_id = uuid::Uuid::new_v4().to_string();
    // 资产加密开关与正文字段共用同一开关：CEK 只解封装一次，图像写入与正文入库
    // 使用同一把密钥，避免出现“正文密文、图片明文”的半套状态。
    let asset_key = if settings.clipboard_encrypt_history {
        Some(secure::cek(db)?)
    } else {
        None
    };
    let assets = match &p.image {
        Some(img) => Some(write_assets(
            root,
            &item_id,
            img,
            asset_key.as_ref().map(|k| &**k),
        )?),
        None => None,
    };
    let now = Utc::now();
    let now_iso = now.to_rfc3339();
    let file_paths_json = serde_json::to_string(&p.file_paths)?;
    // 标题在入库前一次性生成（worker 线程内，不在 Win32 回调/UI 路径）；
    // 输入已受 MAX_TEXT_BYTES / MAX_HTML_BYTES 限制，规则本身 O(行数)。
    // 标题与摘要同源：只从净化后的文本视图取，script/style 正文不参与命名。
    let title = engine::make_title(
        &p.kind,
        &p.text,
        &engine::sanitize_html(&p.html),
        &p.file_paths,
        p.image.as_ref().map(|i| i.width),
        p.image.as_ref().map(|i| i.height),
    );

    // 正文入库前加密（ADR-0012）：开关开启时缺信封会创建 CEK，失败直接返回错误，
    // 绝不降级为明文落库。`preview`/`title`/`source_*`/`file_paths` 使用同一开关与 CEK，
    // 搜索改为解密后过滤，不再依赖 SQL LIKE 命中密文。
    let stored_text = secure::encrypt_for_write(
        db,
        settings.clipboard_encrypt_history,
        &secure::item_field_aad(&item_id, "text"),
        &p.text,
    )?;
    let stored_html = secure::encrypt_for_write(
        db,
        settings.clipboard_encrypt_history,
        &secure::item_field_aad(&item_id, "html"),
        &p.html,
    )?;
    // 元数据与正文共用同一开关与 CEK：preview/title/source_*/file_paths 全量加密。
    let stored_preview = secure::encrypt_for_write(
        db,
        settings.clipboard_encrypt_history,
        &secure::item_field_aad(&item_id, "preview"),
        &p.preview,
    )?;
    let stored_title = secure::encrypt_for_write(
        db,
        settings.clipboard_encrypt_history,
        &secure::item_field_aad(&item_id, "title"),
        &title,
    )?;
    let stored_source_app = secure::encrypt_for_write(
        db,
        settings.clipboard_encrypt_history,
        &secure::item_field_aad(&item_id, "source_app"),
        &p.source_app,
    )?;
    let stored_source_title = secure::encrypt_for_write(
        db,
        settings.clipboard_encrypt_history,
        &secure::item_field_aad(&item_id, "source_title"),
        &p.source_title,
    )?;
    let stored_paths = secure::encrypt_for_write(
        db,
        settings.clipboard_encrypt_history,
        &secure::item_field_aad(&item_id, "file_paths"),
        &file_paths_json,
    )?;

    let result = db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        // 文件已落盘；若此处唯一约束冲突（极端并发），回滚后按重复处理
        let insert = tx.execute(
            "INSERT INTO clipboard_items
             (id, kind, text, html, preview, title, title_source, content_hash, byte_size, source_app, source_title,
              image_width, image_height, file_paths, favorite, pinned, copy_count, created_at, last_seen_at, source_kind)
             VALUES (?1,?2,?3,?4,?5,?6,'auto',?7,?8,?9,?10,?11,?12,?13,0,0,1,?14,?14,?15)",
            params![
                item_id,
                p.kind,
                stored_text,
                stored_html,
                stored_preview,
                stored_title,
                hash,
                p.byte_size,
                stored_source_app,
                stored_source_title,
                p.image.as_ref().map(|i| i.width as i64),
                p.image.as_ref().map(|i| i.height as i64),
                stored_paths,
                now_iso,
                p.source_kind
            ],
        );
        if let Err(e) = insert {
            let _ = tx.rollback();
            return Err(AppError::from(e));
        }
        if let Some(assets) = &assets {
            for a in assets {
                tx.execute(
                    "INSERT INTO clipboard_assets (id, item_id, role, path, byte_size, width, height, created_at)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                    params![a.id, item_id, a.role, a.rel, a.size, a.width, a.height, now_iso],
                )?;
            }
        }

        let open = open_group(&tx)?;
        let candidate = load_candidate(&tx)?;
        let candidate_at = candidate.as_ref().and_then(|c| parse_iso(&c.at));
        let source_known =
            source_app_is_known(&p.source_app) && source_kind_is_known(&p.source_kind);
        let action = {
            let session = open.as_ref().map(|o| GroupSession {
                family: o.family,
                has_image: o.has_image,
                last_at: o.last_at,
                item_count: o.item_count,
                last_source_app: o.last_source_app.as_deref(),
                last_source_known: o.last_source_known,
                last_image_source_app: o.last_image_source_app.as_deref(),
                last_image_source_known: o.last_image_source_known,
                name_source: &o.name_source,
            });
            let candidate_view = candidate.as_ref().zip(candidate_at).map(|(c, at)| GroupCandidate {
                item_id: &c.item_id,
                family: family_from_code(&c.family),
                at,
                source_app: &c.source_app,
                source_known: c.source_known,
            });
            engine::decide_group(
                &p.kind,
                settings.clipboard_auto_group,
                now,
                settings.clipboard_group_window_secs as i64,
                session.as_ref(),
                candidate_view.as_ref(),
                &p.source_app,
                source_known,
            )
        };
        let window = Duration::seconds(settings.clipboard_group_window_secs.max(1) as i64);
        let session_stale = open
            .as_ref()
            .map(|o| {
                o.item_count >= MAX_AUTO_GROUP_ITEMS
                    || o.last_at.map(|t| now - t > window).unwrap_or(true)
            })
            .unwrap_or(false);
        let item_family = CollectFamily::of_kind(&p.kind);
        let group_id = match action {
            GroupAction::Append => {
                if let Some(o) = open.as_ref() {
                    append_group_item(&tx, &o.id, &item_id, "auto", &now_iso)?;
                    // 关联文本主题只在时间兜底组上生效：可靠来源标题优先，
                    // 用户手动改名（manual）永不自动覆盖。
                    if o.name_source == "auto_time"
                        && !matches!(p.kind.as_str(), KIND_IMAGE | KIND_FILES)
                    {
                        let topic_src = if p.text.trim().is_empty() { &p.preview } else { &p.text };
                        if let Some(topic) = engine::group_topic(topic_src) {
                            let name = engine::topic_group_name(o.family, &topic);
                            tx.execute(
                                "UPDATE clipboard_groups SET name = ?1, name_source = 'auto_source', updated_at = ?2
                                 WHERE id = ?3 AND name_source = 'auto_time'",
                                params![name, now_iso, o.id],
                            )?;
                        }
                    }
                    clear_candidate(&tx)?;
                    Some(o.id.clone())
                } else {
                    None
                }
            }
            GroupAction::CreateWithCandidate => {
                // 候选条目可能已被手动整理或删除：不再并入自动组。
                let candidate_ok = match candidate.as_ref() {
                    Some(c) => !item_grouped(&tx, &c.item_id)? && candidate_at.is_some(),
                    None => false,
                };
                if candidate_ok {
                    close_all_collecting(&tx)?;
                    let cand = candidate.as_ref().expect("candidate checked");
                    let first_family = family_from_code(&cand.family);
                    let topic = candidate_topic(&tx, &cand.item_id)?;
                    let _seq = next_group_seq(&tx)?;
                    let (name, name_source) = engine::auto_group_name(
                        name_family(first_family, item_family),
                        topic.as_deref(),
                        &engine::local_time_label(),
                    );
                    let gid =
                        create_group_row(&tx, &name, name_source, "auto", "collecting", &now_iso)?;
                    append_group_item(&tx, &gid, &cand.item_id, "auto", &now_iso)?;
                    append_group_item(&tx, &gid, &item_id, "auto", &now_iso)?;
                    clear_candidate(&tx)?;
                    Some(gid)
                } else {
                    clear_candidate(&tx)?;
                    save_candidate(
                        &tx,
                        &item_id,
                        item_family,
                        &now_iso,
                        &p.source_app,
                        source_known,
                    )?;
                    None
                }
            }
            GroupAction::Candidate => {
                // 不能并入：结束已满额/过期的收集会话，当前条目成为新候选。
                if session_stale {
                    if let Some(o) = open.as_ref() {
                        close_group_conn(&tx, &o.id)?;
                    }
                }
                save_candidate(
                    &tx,
                    &item_id,
                    item_family,
                    &now_iso,
                    &p.source_app,
                    source_known,
                )?;
                None
            }
            GroupAction::None => {
                if session_stale {
                    if let Some(o) = open.as_ref() {
                        close_group_conn(&tx, &o.id)?;
                    }
                }
                // 自动分组关闭时不保留候选。
                clear_candidate(&tx)?;
                None
            }
        };
        tx.commit()?;
        Ok(group_id)
    });

    let group_id = match result {
        Ok(g) => g,
        Err(e) => {
            if let Some(assets) = &assets {
                for a in assets {
                    if let Ok(abs) = asset_abs(root, &a.rel) {
                        let _ = std::fs::remove_file(abs);
                    }
                }
            }
            return Err(e);
        }
    };
    Ok(CaptureOutcome {
        item: get_item(db, &item_id)?,
        created: true,
        group_id,
        skipped_reason: None,
    })
}

