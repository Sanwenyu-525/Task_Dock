use super::*;

/// 按固定「当前本地时间」计算统计（测试可注入时间）。
pub fn report_at(db: &Db, kind: RangeKind, now_local: DateTime<Local>) -> AppResult<TaskAnalytics> {
    let today = now_local.date_naive();
    let now_utc = now_local.with_timezone(&Utc);
    let buckets = trend_buckets(kind, today);
    let bounds: Vec<(DateTime<Utc>, DateTime<Utc>)> = buckets
        .iter()
        .map(|b| (local_midnight(b.start), local_midnight(b.end)))
        .collect();
    let (window_start, window_end) = (bounds[0].0, bounds[bounds.len() - 1].1);

    let (events, tasks, completed_with_events, recurring) =
        db.with_read(|conn| load_rows(conn, window_start, window_end))?;

    let mut stats: Vec<BucketStat> = vec![BucketStat::default(); buckets.len()];
    let mut category_counts: HashMap<String, i64> = HashMap::new();
    let mut priority_counts: HashMap<u8, i64> = HashMap::new();

    // 1) 完成事件：按 completed_at 落桶。只有最后一桶（本期）参与分类/优先级分布。
    for event in &events {
        let Some(completed) = parse_utc(&event.completed_at) else {
            continue;
        };
        let Some(idx) = bucket_index(&bounds, completed) else {
            continue;
        };
        let bucket = &mut stats[idx];
        bucket.completed += 1;
        if event.kind == "recurring" {
            bucket.recurring_completed += 1;
        }
        if idx + 1 == stats.len() {
            let category = normalize_category(&event.category);
            *category_counts.entry(category).or_default() += 1;
            let priority = event.priority.clamp(0, 3) as u8;
            *priority_counts.entry(priority).or_default() += 1;
        }
    }

    // 2) 到期发生次数：事件保存历史期次的 due 快照；任务当前行只补充
    //    「没有完成事件」的已完成任务与所有未完成任务，按 (task_id, due_at) 去重。
    let mut occurrences: HashMap<(String, String), Option<String>> = HashMap::new();
    for event in &events {
        if let Some(due) = &event.due_at {
            let key = (event.task_id.clone(), due.clone());
            match occurrences.get_mut(&key) {
                Some(slot) => {
                    // 同一 (task_id, due_at) 可能出现多条事件（并发双击、回填 + 用户）。
                    // 取最早的完成时间，保证「是否逾期」不随查询返回顺序漂移。
                    let earlier = slot
                        .as_deref()
                        .map_or(true, |prev| event.completed_at.as_str() < prev);
                    if earlier {
                        *slot = Some(event.completed_at.clone());
                    }
                }
                None => {
                    occurrences.insert(key, Some(event.completed_at.clone()));
                }
            }
        }
    }
    for task in &tasks {
        let key = (task.id.clone(), task.due_at.clone());
        if task.status == "completed" {
            // 已完成任务的 due_at 可能在完成后被编辑；有事件时以事件快照为准。
            // 仅在完全没有事件（例如从旧备份恢复）时才回退到任务当前行。
            if !completed_with_events.contains(&task.id) {
                occurrences
                    .entry(key)
                    .or_insert_with(|| task.completed_at.clone());
            }
        } else {
            // 仍未完成：任务当前行优先于可能残留的旧事件（重开后未清理的历史事件）。
            occurrences.insert(key, None);
        }
    }
    for ((_, due), completed_at) in &occurrences {
        let Some(due_at) = parse_utc(due) else {
            continue;
        };
        let Some(idx) = bucket_index(&bounds, due_at) else {
            continue;
        };
        let bucket = &mut stats[idx];
        bucket.due += 1;
        match completed_at.as_deref().and_then(parse_utc) {
            Some(completed) => {
                bucket.due_completed += 1;
                if completed > due_at {
                    bucket.due_overdue += 1;
                }
            }
            None => {
                // 仍未完成：截止时间已过才算逾期（本期尚未到期的任务不算）
                if due_at < now_utc {
                    bucket.due_overdue += 1;
                }
            }
        }
    }

    let summary_bucket = &stats[stats.len() - 1];
    let summary = AnalyticsSummary {
        completed: summary_bucket.completed,
        recurring_completed: summary_bucket.recurring_completed,
        due: summary_bucket.due,
        due_completed: summary_bucket.due_completed,
        due_overdue: summary_bucket.due_overdue,
        completion_rate: rate(summary_bucket.due_completed, summary_bucket.due),
        overdue_rate: rate(summary_bucket.due_overdue, summary_bucket.due),
    };

    let trend: Vec<TrendPoint> = buckets
        .iter()
        .zip(stats.iter())
        .map(|(bucket, stat)| {
            let (start, end) = (local_midnight(bucket.start), local_midnight(bucket.end));
            TrendPoint {
                key: bucket.start.format("%Y-%m-%d").to_string(),
                label: bucket_label(kind, bucket, today.year()),
                start: start.to_rfc3339(),
                end: end.to_rfc3339(),
                completed: stat.completed,
                due: stat.due,
                due_completed: stat.due_completed,
                due_overdue: stat.due_overdue,
                completion_rate: rate(stat.due_completed, stat.due),
                overdue_rate: rate(stat.due_overdue, stat.due),
            }
        })
        .collect();

    let total_completed = summary.completed.max(1) as f64;
    let mut by_category: Vec<CategoryStat> = category_counts
        .into_iter()
        .map(|(category, completed)| CategoryStat {
            category,
            completed,
            share: if summary.completed > 0 {
                completed as f64 / total_completed
            } else {
                0.0
            },
        })
        .collect();
    by_category.sort_by(|a, b| {
        b.completed
            .cmp(&a.completed)
            .then(a.category.cmp(&b.category))
    });

    let by_priority: Vec<PriorityStat> = (0u8..=3)
        .map(|priority| {
            let completed = priority_counts.get(&priority).copied().unwrap_or(0);
            PriorityStat {
                priority,
                completed,
                share: if summary.completed > 0 {
                    completed as f64 / total_completed
                } else {
                    0.0
                },
            }
        })
        .collect();

    let (range_start, range_end) = range_window(kind, today);
    // 完整性只针对本期；趋势桶的历史缺失不在本字段里逐桶声明。
    let history_complete = evaluate_history_complete(
        &recurring,
        &events,
        &tasks,
        range_start,
        range_end,
        now_local,
    );

    Ok(TaskAnalytics {
        range: kind.key(),
        range_label: kind.label(),
        range_start: range_start.format("%Y-%m-%d").to_string(),
        range_end: range_end.format("%Y-%m-%d").to_string(),
        generated_at: crate::agents::now_iso(),
        summary,
        trend,
        by_category,
        by_priority,
        history_complete,
        definitions: DEFINITIONS,
    })
}

/// 供命令层调用：读取任务统计。
pub fn report(db: &Db, range: Option<&str>) -> AppResult<TaskAnalytics> {
    let kind = RangeKind::parse(range)?;
    report_at(db, kind, Local::now())
}

/// 写入一次完成事件。调用方保证 `completed_at` 是本次真实完成时间。
///
/// `kind`：`once`（普通任务）或 `recurring`（重复任务的某一期）。
///
/// 幂等约束：同一任务、同一 `kind`、同一非空 `due_at` 只保留一条事件（与迁移里的
/// 部分唯一索引一致）。并发双击、「回填 + 用户」同时出现时第二条同源事件被忽略而
/// 不是重复计数。`due_at` 为 NULL 时不参与去重：重复任务如果曾无截止日期，推进后
/// 每期都会写入新的 `due_at`，若把 NULL 也当同一期次，会把后续期次全部吞掉；
/// 真正的并发保护由调度器推进函数的期次 CAS 负责。
pub fn record_completion(
    conn: &Connection,
    task_id: &str,
    completed_at: &str,
    due_at: Option<&str>,
    category: &str,
    priority: i64,
    kind: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO task_completion_events
           (id, task_id, completed_at, due_at, category, priority, origin, kind, created_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, 'user', ?7, ?8
         WHERE ?4 IS NULL OR NOT EXISTS (
           SELECT 1 FROM task_completion_events
           WHERE task_id = ?2 AND kind = ?7 AND due_at = ?4
         )",
        rusqlite::params![
            uuid::Uuid::new_v4().to_string(),
            task_id,
            completed_at,
            due_at,
            category,
            priority.clamp(0, 3),
            kind,
            crate::agents::now_iso(),
        ],
    )?;
    Ok(())
}

/// 取消一次完成（用户把任务重新打开）：删除对应完成时间的事件，
/// 保持「完成数量」与任务当前状态一致，避免重开后仍计入历史完成。
///
/// 不限定 `origin`：升级回填事件（`backfill`）与用户事件共用 `tasks.completed_at`，
/// 若只删 `user`，升级前完成的普通任务被重新打开后仍会计入历史，重开后再完成同一次
/// 还会出现两个完成数。
pub fn remove_completion(conn: &Connection, task_id: &str, completed_at: &str) -> AppResult<()> {
    conn.execute(
        "DELETE FROM task_completion_events
         WHERE task_id = ?1 AND completed_at = ?2",
        rusqlite::params![task_id, completed_at],
    )?;
    Ok(())
}
