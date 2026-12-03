//! 事件入库状态机：校验→幂等→轮次推进→通知记录。

use super::*;

/// 事务内状态机：不触碰 Tauri，可用任意 rusqlite Connection（含内存库）做集成测试。
/// `transport` 由服务端按接入入口确定；`ev.transport` 的客户端声明仅作兼容读取、不采信。
pub fn ingest_core(
    conn: &Connection,
    ev: &AgentEvent,
    now: &str,
    transport: Transport,
) -> AppResult<IngestOutcome> {
    let state = validate_event(ev)?;
    let occurred = normalize_ts(ev.occurred_at.as_deref().unwrap_or(now));
    // 历史补录：离线积压（Hook 文件兜底 / spool 重放）在启动后才受理，
    // 不能当成实时状态迁移；活跃状态同时按失联语义落为 disconnected。
    let backfill = is_backfill_event(&occurred, now);
    let history_only = backfill && state.is_active();
    // 因果序号：由入口受理时分配；直接调用 ingest_core 的旧路径/测试在此补齐。
    let ingest_seq = ev.ingest_seq.unwrap_or_else(next_ingest_seq) as i64;
    let title = ev.task_title.clone().unwrap_or_default();
    let pending: Vec<String> = ev.pending_items.clone().unwrap_or_default();
    let pending_json = if pending.is_empty() {
        "[]".to_string()
    } else {
        serde_json::to_string(&pending)?
    };
    let message = ev.message.clone();
    let run_ext = ev
        .run_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let instance_ext = ev
        .instance_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    // 自测会话隔离：verify 管线产生的事件标记为 selftest，不污染真实会话与验证状态
    let selftest = is_selftest_session(&ev.session_id);
    let evidence = if selftest {
        "selftest".to_string()
    } else {
        ev.evidence_type
            .as_deref()
            .unwrap_or("observed")
            .to_string()
    };
    let confidence = ev.confidence.unwrap_or(1.0).clamp(0.0, 1.0);
    let schema_version = ev.schema_version.unwrap_or(1);

    // 1. 来源必须已注册且启用；category 由服务端注册表维护，是可信分类的根。
    let source: Option<(bool, String)> = conn
        .query_row(
            "SELECT enabled, category FROM agent_sources WHERE id = ?1",
            rusqlite::params![ev.source_id],
            |r| Ok((r.get::<_, i64>(0)? != 0, r.get::<_, String>(1)?)),
        )
        .optional()?;
    let (source_enabled, source_category) =
        source.ok_or_else(|| AppError::Agent(format!("未注册的来源: {}", ev.source_id)))?;
    if !source_enabled {
        return Err(AppError::Agent(format!("来源已禁用: {}", ev.source_id)));
    }
    let origin = if source_category == "benchmark" {
        EventOrigin::Benchmark
    } else if source_category == "mock" || transport == Transport::Mock {
        EventOrigin::Mock
    } else if transport == Transport::Manual {
        EventOrigin::Manual
    } else if selftest {
        EventOrigin::Selftest
    } else {
        EventOrigin::Real
    };

    // 2. 事件级幂等：唯一 dedupe_key，重复事件直接短路
    let dkey = dedupe_key(ev, state, &occurred);
    let event_row_id = uuid::Uuid::new_v4().to_string();
    let inserted = conn.execute(
        "INSERT INTO agent_events
           (id, source_id, session_external_id, run_external_id, event_type, state, message, received_at,
            schema_version, event_id, instance_id, parent_run_id, occurred_at, transport, evidence_type, confidence, dedupe_key, ingest_seq, origin)
         VALUES (?1, ?2, ?3, ?4, 'status', ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
         ON CONFLICT(dedupe_key) DO NOTHING",
        rusqlite::params![
            event_row_id,
            ev.source_id,
            ev.session_id,
            run_ext,
            state.as_str(),
            message,
            now,
            schema_version,
            ev.event_id,
            instance_ext,
            ev.parent_run_id,
            occurred,
            transport.as_str(),
            evidence,
            confidence,
            dkey,
            ingest_seq,
            origin.as_str(),
        ],
    )? > 0;
    if !inserted {
        // 幂等命中：解析既有事件对应的轮次，仅返回（不重复通知、不改状态）
        let prior: Option<(Option<String>, String)> = conn
            .query_row(
                "SELECT run_external_id, session_external_id FROM agent_events WHERE dedupe_key = ?1",
                rusqlite::params![dkey],
                |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?;
        let (run_row_id, session_row_id) =
            resolve_prior_run(conn, &ev.source_id, &prior, &run_ext)?;
        return Ok(IngestOutcome {
            run_row_id,
            session_row_id,
            state,
            prev_state: None,
            origin,
            deduplicated: true,
            late: false,
            backfill,
            notification: None,
        });
    }

    // 2.5 来源隔离：同一会话/轮次不允许跨可信分类混写。
    // 例如真实会话 ID 被压测脚本复用，或自测会话伪造真实会话 ID：
    // 事件仍保留流水（供审计），但绝不改变既有真实/测试轮次状态，也不发通知。
    let existing_session_origin: Option<String> = conn
        .query_row(
            "SELECT origin FROM agent_sessions WHERE source_id = ?1 AND external_id = ?2",
            rusqlite::params![ev.source_id, ev.session_id],
            |r| r.get(0),
        )
        .optional()?;
    let origin_conflict = existing_session_origin
        .as_deref()
        .map(|o| o != origin.as_str())
        .unwrap_or(false);
    if origin_conflict {
        conn.execute(
            "UPDATE agent_sources SET last_event_at = ?1, updated_at = ?1 WHERE id = ?2",
            rusqlite::params![now, ev.source_id],
        )?;
        let run_row_id: Option<String> = if let Some(ext) = &run_ext {
            conn.query_row(
                "SELECT id FROM agent_runs WHERE source_id = ?1 AND external_run_id = ?2",
                rusqlite::params![ev.source_id, ext],
                |r| r.get(0),
            )
            .optional()?
        } else {
            conn.query_row(
                "SELECT last_run_id FROM agent_sessions WHERE source_id = ?1 AND external_id = ?2",
                rusqlite::params![ev.source_id, ev.session_id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten()
        };
        return Ok(IngestOutcome {
            run_row_id: run_row_id.unwrap_or_default(),
            session_row_id: String::new(),
            state,
            prev_state: None,
            origin,
            deduplicated: false,
            late: true,
            backfill,
            notification: None,
        });
    }

    // 3. 实例层 upsert（同一 Agent 的多个实例分开记录；自测事件不建实例，防止污染真实实例表）
    let instance_row_id: Option<String> = if let Some(iext) = &instance_ext {
        if selftest {
            None
        } else {
            let iid = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO agent_instances (id, source_id, instance_key, display_name, exe_path, first_seen_at, last_seen_at, origin)
                 VALUES (?1, ?2, ?3, ?3, '', ?4, ?4, ?5)
                 ON CONFLICT(source_id, instance_key) DO UPDATE SET last_seen_at = MAX(agent_instances.last_seen_at, excluded.last_seen_at)",
                rusqlite::params![iid, ev.source_id, iext, occurred, origin.as_str()],
            )?;
            conn.query_row(
                "SELECT id FROM agent_instances WHERE source_id = ?1 AND instance_key = ?2",
                rusqlite::params![ev.source_id, iext],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        }
    } else {
        None
    };

    // 4. 会话 upsert（scope = 来源 + 会话外部 ID；不同来源同外部 ID 不冲突）
    //    历史补录的活跃事件没有当前心跳：新会话直接落 disconnected，不进入实时集合。
    let session_status = if history_only {
        AgentState::Disconnected
    } else {
        state
    };
    let new_session_id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at, last_run_id, instance_id, origin)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, NULL, ?7, ?8)
         ON CONFLICT(source_id, external_id) DO UPDATE SET
           title = CASE WHEN length(excluded.title) > 0 THEN excluded.title ELSE agent_sessions.title END,
           instance_id = COALESCE(excluded.instance_id, agent_sessions.instance_id)",
        rusqlite::params![
            new_session_id,
            ev.source_id,
            ev.session_id,
            title,
            session_status.as_str(),
            occurred,
            instance_row_id,
            origin.as_str(),
        ],
    )?;
    let session_row_id: String = conn.query_row(
        "SELECT id FROM agent_sessions WHERE source_id = ?1 AND external_id = ?2",
        rusqlite::params![ev.source_id, ev.session_id],
        |r| r.get(0),
    )?;

    // 5. 轮次状态机
    struct ExistingRun {
        id: String,
        status: String,
        ended_at: Option<String>,
        last_ingest_seq: i64,
        last_event_at: String,
    }
    let existing: Option<ExistingRun> = if let Some(ext) = &run_ext {
        conn.query_row(
            "SELECT id, status, ended_at, last_ingest_seq, last_event_at FROM agent_runs WHERE source_id = ?1 AND external_run_id = ?2",
            rusqlite::params![ev.source_id, ext],
            |r| Ok(ExistingRun { id: r.get(0)?, status: r.get(1)?, ended_at: r.get(2)?, last_ingest_seq: r.get(3)?, last_event_at: r.get(4)? }),
        )
        .optional()?
    } else {
        conn.query_row(
            "SELECT id, status, ended_at, last_ingest_seq, last_event_at FROM agent_runs WHERE session_id = ?1 AND status IN ('running','waiting','idle')
             ORDER BY updated_at DESC LIMIT 1",
            rusqlite::params![session_row_id],
            |r| Ok(ExistingRun { id: r.get(0)?, status: r.get(1)?, ended_at: r.get(2)?, last_ingest_seq: r.get(3)?, last_event_at: r.get(4)? }),
        )
        .optional()?
        .or_else(|| {
            conn.query_row(
                "SELECT id, status, ended_at, last_ingest_seq, last_event_at FROM agent_runs WHERE session_id = ?1
                 ORDER BY updated_at DESC LIMIT 1",
                rusqlite::params![session_row_id],
                |r| Ok(ExistingRun { id: r.get(0)?, status: r.get(1)?, ended_at: r.get(2)?, last_ingest_seq: r.get(3)?, last_event_at: r.get(4)? }),
            )
            .optional()
            .unwrap_or(None)
        })
    };

    // 因果顺序屏障（受理序号）：该轮次已经应用过更大的受理序号时，本次只记录
    // 事件流水，不改变轮次/会话状态、不发通知。适用于合并缓冲、批处理、跨通道交错。
    let ordered_late = existing
        .as_ref()
        .map(|r| r.last_ingest_seq > 0 && ingest_seq <= r.last_ingest_seq)
        .unwrap_or(false);

    // 因果顺序屏障（事件时间）：文件积压/离线恢复会把很旧的事件排在新事件之后受理，
    // 此时序号更新但事件时间更旧；只入流水，不回退状态。终态后确实更新的事件时间
    // 仍允许开启新一轮，避免误杀重连。时间无法解析时不启用该屏障（只用序号）。
    let prev_status = existing.as_ref().and_then(|r| AgentState::parse(&r.status));
    let prev_terminal = prev_status.map(|s| s.is_terminal()).unwrap_or(false);
    let opens_new_round = prev_terminal
        && !state.is_terminal()
        && existing
            .as_ref()
            .and_then(|r| r.ended_at.as_deref())
            .map(|e| occurred.as_str() > e)
            .unwrap_or(true);
    let time_late = existing
        .as_ref()
        .filter(|r| !r.last_event_at.is_empty())
        .filter(|_| !opens_new_round)
        .and_then(|r| {
            match (
                DateTime::parse_from_rfc3339(&r.last_event_at),
                DateTime::parse_from_rfc3339(&occurred),
            ) {
                (Ok(prev), Ok(cur)) => Some(cur < prev),
                _ => None,
            }
        })
        .unwrap_or(false);
    // 历史补录的活跃事件：同一轮内只补流水（与迟到事件同一保护层）；
    // 但上一轮是真实终态（completed/failed）、事件时间更新时是积压里的**新一轮**，
    // 仍要落一个 disconnected 轮次，否则一次长会话的十几次执行会被折叠成一轮。
    // 注意：补录自己合成的 disconnected 不算轮次边界（否则每条 running 都会开新轮）。
    let backfill_new_round =
        history_only && opens_new_round && prev_status != Some(AgentState::Disconnected);
    let stale = ordered_late || time_late || (history_only && !backfill_new_round);

    let mut prev_state: Option<AgentState> = None;
    let mut late = stale;
    let run_row_id: String = match existing {
        Some(run) => {
            let prev = AgentState::parse(&run.status);
            prev_state = prev;
            if stale {
                run.id
            } else if history_only {
                // 积压里的新一轮：状态按失联落库（没有当前心跳），但保留轮次粒度。
                if run_ext.is_some() {
                    conn.execute(
                        "UPDATE agent_runs SET status = 'disconnected', updated_at = MAX(updated_at, ?1), ended_at = ?1
                         WHERE id = ?2",
                        rusqlite::params![occurred, run.id],
                    )?;
                    run.id
                } else {
                    insert_new_run(
                        conn,
                        &ev.source_id,
                        &session_row_id,
                        instance_row_id.as_deref(),
                        run_ext.as_deref(),
                        ev.parent_run_id.as_deref().filter(|s| !s.trim().is_empty()),
                        &title,
                        AgentState::Disconnected,
                        &occurred,
                        &pending_json,
                        ingest_seq,
                        origin,
                    )?
                }
            } else {
                let prev_terminal = prev.map(|p| p.is_terminal()).unwrap_or(false);
                let is_new_round = prev_terminal
                    && !state.is_terminal()
                    && run
                        .ended_at
                        .as_deref()
                        .map(|e| occurred.as_str() > e)
                        .unwrap_or(true);
                if prev_terminal && !state.is_terminal() && !is_new_round {
                    // 乱序保护：终态后的迟到活跃事件（如 completed 之后到达的旧 running）
                    // 只记录事件，绝不让已结束的轮次复活。
                    late = true;
                    run.id
                } else if is_new_round {
                    // 终态后重连/新一轮：携带同一 external_run_id 时唯一索引
                    // idx_runs_external(source_id, external_run_id) 禁止开第二行，
                    // 必须重开原轮次（状态回活跃、ended_at 清空）。
                    if run_ext.is_some() {
                        conn.execute(
                            "UPDATE agent_runs SET
                           status = ?1,
                           updated_at = MAX(updated_at, ?2),
                           ended_at = NULL,
                           pending_items = CASE WHEN length(?3) > 2 THEN ?3 ELSE pending_items END,
                           task_title = CASE WHEN length(?4) > 0 THEN ?4 ELSE task_title END,
                           instance_id = COALESCE(?5, instance_id),
                           parent_run_id = COALESCE(?6, parent_run_id)
                         WHERE id = ?7",
                            rusqlite::params![
                                state.as_str(),
                                occurred,
                                pending_json,
                                title,
                                instance_row_id,
                                ev.parent_run_id.as_deref().filter(|s| !s.trim().is_empty()),
                                run.id,
                            ],
                        )?;
                        run.id
                    } else {
                        // 无 run_id 的会话新一轮执行：旧轮次保持终态，新开一个轮次
                        insert_new_run(
                            conn,
                            &ev.source_id,
                            &session_row_id,
                            instance_row_id.as_deref(),
                            run_ext.as_deref(),
                            ev.parent_run_id.as_deref().filter(|s| !s.trim().is_empty()),
                            &title,
                            state,
                            &occurred,
                            &pending_json,
                            ingest_seq,
                            origin,
                        )?
                    }
                } else {
                    // 常规更新（含终态间修正，如 completed 修正为 failed；ended_at 保留首个）
                    conn.execute(
                        "UPDATE agent_runs SET
                       status = ?1,
                       updated_at = MAX(updated_at, ?2),
                       ended_at = CASE WHEN ?3 THEN COALESCE(ended_at, ?2) ELSE ended_at END,
                       pending_items = CASE WHEN length(?4) > 2 THEN ?4 ELSE pending_items END,
                       task_title = CASE WHEN length(?5) > 0 THEN ?5 ELSE task_title END,
                       instance_id = COALESCE(?6, instance_id),
                       parent_run_id = COALESCE(?7, parent_run_id)
                     WHERE id = ?8",
                        rusqlite::params![
                            state.as_str(),
                            occurred,
                            state.is_terminal(),
                            pending_json,
                            title,
                            instance_row_id,
                            ev.parent_run_id.as_deref().filter(|s| !s.trim().is_empty()),
                            run.id,
                        ],
                    )?;
                    run.id
                }
            }
        }
        None => insert_new_run(
            conn,
            &ev.source_id,
            &session_row_id,
            instance_row_id.as_deref(),
            run_ext.as_deref(),
            ev.parent_run_id.as_deref().filter(|s| !s.trim().is_empty()),
            &title,
            if history_only {
                AgentState::Disconnected
            } else {
                state
            },
            &occurred,
            &pending_json,
            ingest_seq,
            origin,
        )?,
    };

    // 6. 水位：受理序号无论是否应用状态都推进；事件时间只向前推进。
    //    旧序号/旧时间事件（合并缓冲/文件积压/跨通道迟到）因此无法覆盖新状态。
    conn.execute(
        "UPDATE agent_runs SET
           last_ingest_seq = MAX(last_ingest_seq, ?1),
           last_event_at = CASE WHEN length(?2) > 0 AND ?2 > last_event_at THEN ?2 ELSE last_event_at END
         WHERE id = ?3",
        rusqlite::params![ingest_seq, occurred, run_row_id],
    )?;

    // 7. 会话指针更新（迟到事件不改变会话状态/指针；时间戳只向前）
    //    历史补录的活跃事件用 session_status（disconnected），不得把会话标成运行中。
    if !late {
        conn.execute(
            "UPDATE agent_sessions SET last_run_id = ?1, status = ?2, last_seen_at = MAX(last_seen_at, ?3) WHERE id = ?4",
            rusqlite::params![run_row_id, session_status.as_str(), occurred, session_row_id],
        )?;
    }

    // 7.5 历史补录：状态已按失联落库，这里只把轮次/会话的时间跨度推进到最后一条积压事件，
    //     让历史列表显示真实起止与「最近一次活动」，不恢复任何活跃状态。
    //     只改 disconnected 轮次的 ended_at，绝不改写 completed/failed 的结束时间。
    if backfill {
        conn.execute(
            "UPDATE agent_runs SET
               updated_at = MAX(updated_at, ?1),
               ended_at = CASE
                 WHEN status = 'disconnected' AND (ended_at IS NULL OR ended_at < ?1) THEN ?1
                 ELSE ended_at
               END
             WHERE id = ?2",
            rusqlite::params![occurred, run_row_id],
        )?;
        conn.execute(
            "UPDATE agent_sessions SET last_seen_at = MAX(last_seen_at, ?1) WHERE id = ?2",
            rusqlite::params![occurred, session_row_id],
        )?;
    }

    // 8. 补齐事件行的轮次外部 ID
    if run_ext.is_some() {
        conn.execute(
            "UPDATE agent_events SET run_external_id = ?1 WHERE id = ?2",
            rusqlite::params![run_ext, event_row_id],
        )?;
    }

    // 8. 来源健康分层（v3 + v12）：
    //    - event_received：任何事件都记录（流水 + last_event_at）；
    //    - transport_verified：真实通道打通（自测事件即可证明通道，Mock/Manual/压测永不）；
    //    - verified（natural_session_verified）：真实来源 + 真实通道 + 非自测会话 才置位。
    match origin {
        EventOrigin::Real => {
            conn.execute(
                "UPDATE agent_sources SET verified = 1, transport_verified = 1, last_event_at = ?1, updated_at = ?1 WHERE id = ?2",
                rusqlite::params![now, ev.source_id],
            )?;
        }
        EventOrigin::Selftest if transport.is_real() => {
            conn.execute(
                "UPDATE agent_sources SET transport_verified = 1, last_event_at = ?1, updated_at = ?1 WHERE id = ?2",
                rusqlite::params![now, ev.source_id],
            )?;
        }
        _ => {
            conn.execute(
                "UPDATE agent_sources SET last_event_at = ?1, updated_at = ?1 WHERE id = ?2",
                rusqlite::params![now, ev.source_id],
            )?;
        }
    }

    // 9. 状态跃迁通知（事务内写通知记录；Agent 执行结束 ≠ 关联任务完成，仅通知、不改任务状态）
    //    只有真实事件可以产生通知：自测/压测/模拟/人工事件即使状态跃迁也不进入收件箱。
    //    running（非 running → running 跃迁，如新轮次启动/等待后继续）同轮次只通知一次，
    //    心跳类重复事件由 occurrence 幂等去重，不重复弹出。
    let mut notification = None;
    let changed = prev_state.map(|p| p != state).unwrap_or(true);
    if origin.is_real()
        && !late
        && !backfill
        && changed
        && matches!(
            state,
            AgentState::Running | AgentState::Waiting | AgentState::Completed | AgentState::Failed
        )
    {
        let (kind, title_cn) = match state {
            AgentState::Running => ("agent_running", "Agent 正在执行"),
            AgentState::Waiting => ("agent_waiting", "Agent 等待处理"),
            AgentState::Completed => ("agent_done", "Agent 本轮执行完成"),
            _ => ("agent_failed", "Agent 执行失败"),
        };
        let source_name: String = conn
            .query_row(
                "SELECT display_name FROM agent_sources WHERE id = ?1",
                rusqlite::params![ev.source_id],
                |r| r.get(0),
            )
            .unwrap_or_else(|_| ev.source_id.clone());
        let body = if title.is_empty() {
            format!("{} · 会话 {}", source_name, ev.session_id)
        } else {
            format!("{} · {}", source_name, title)
        };
        // 同一轮次同一状态只通知一次（occurrence 幂等）
        let occurrence = format!("{}:{}", run_row_id, state.as_str());
        let nh_id = uuid::Uuid::new_v4().to_string();
        let n = conn.execute(
            "INSERT OR IGNORE INTO notification_history
               (id, kind, title, body, ref_type, ref_id, occurrence, is_read, created_at, agent_origin)
             VALUES (?1, ?2, ?3, ?4, 'agent_run', ?5, ?6, 0, ?7, 'real')",
            rusqlite::params![
                nh_id,
                kind,
                title_cn,
                body,
                run_row_id,
                occurrence,
                now,
            ],
        )?;
        if n > 0 {
            notification = Some(NotificationOut {
                kind: kind.to_string(),
                title: title_cn.to_string(),
                body,
                nh_id,
                run_id: Some(run_row_id.clone()),
                source_id: Some(ev.source_id.clone()),
                session_id: Some(session_row_id.clone()),
                source_name,
                detail: ev
                    .message
                    .as_deref()
                    .map(str::trim)
                    .filter(|m| !m.is_empty())
                    .map(str::to_string),
                task_title: if title.is_empty() {
                    None
                } else {
                    Some(title.clone())
                },
            });
        }
    }

    Ok(IngestOutcome {
        run_row_id,
        session_row_id,
        state,
        prev_state,
        origin,
        deduplicated: false,
        late,
        backfill,
        notification,
    })
}

#[allow(clippy::too_many_arguments)]
fn insert_new_run(
    conn: &Connection,
    source_id: &str,
    session_row_id: &str,
    instance_id: Option<&str>,
    run_ext: Option<&str>,
    parent_run_id: Option<&str>,
    title: &str,
    state: AgentState,
    occurred: &str,
    pending_json: &str,
    ingest_seq: i64,
    origin: EventOrigin,
) -> AppResult<String> {
    let rid = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO agent_runs
           (id, session_id, source_id, external_run_id, task_title, status, started_at, updated_at, ended_at, pending_items, meta, instance_id, parent_run_id, last_ingest_seq, last_event_at, origin)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, CASE WHEN ?8 THEN ?7 ELSE NULL END, ?9, '{}', ?10, ?11, ?12, ?7, ?13)",
        rusqlite::params![
            rid,
            session_row_id,
            source_id,
            run_ext,
            title,
            state.as_str(),
            occurred,
            state.is_terminal(),
            pending_json,
            instance_id,
            parent_run_id,
            ingest_seq,
            origin.as_str(),
        ],
    )?;
    Ok(rid)
}

/// 幂等命中时解析既有事件归属的轮次（仅用于返回值，不改变任何状态）。
fn resolve_prior_run(
    conn: &Connection,
    source_id: &str,
    prior: &Option<(Option<String>, String)>,
    run_ext: &Option<String>,
) -> AppResult<(String, String)> {
    if let Some((Some(r), sess)) = prior {
        if let Some(rid) = conn
            .query_row(
                "SELECT id FROM agent_runs WHERE source_id = ?1 AND external_run_id = ?2",
                rusqlite::params![source_id, r],
                |row| row.get::<_, String>(0),
            )
            .optional()?
        {
            if let Some(sid) = conn
                .query_row(
                    "SELECT id FROM agent_sessions WHERE source_id = ?1 AND external_id = ?2",
                    rusqlite::params![source_id, sess],
                    |row| row.get::<_, String>(0),
                )
                .optional()?
            {
                return Ok((rid, sid));
            }
            return Ok((rid, String::new()));
        }
    }
    if let Some(r) = run_ext {
        if let Some(rid) = conn
            .query_row(
                "SELECT id FROM agent_runs WHERE source_id = ?1 AND external_run_id = ?2",
                rusqlite::params![source_id, r],
                |row| row.get::<_, String>(0),
            )
            .optional()?
        {
            return Ok((rid, String::new()));
        }
    }
    Ok((String::new(), String::new()))
}
