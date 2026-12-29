//! 导入侧解析与结构校验：行反序列化、扩展模块归一化、引用完整性校验。

use super::*;
pub(super) fn rows_of<T: serde::de::DeserializeOwned>(
    data: &serde_json::Value,
    key: &str,
) -> AppResult<Vec<T>> {
    let arr = match data.get(key) {
        Some(v) => v
            .as_array()
            .ok_or_else(|| AppError::Validation(format!("{} 必须是数组", key)))?,
        None => return Ok(Vec::new()),
    };
    let mut out = Vec::with_capacity(arr.len());
    // 直接从借用行反序列化：不克隆整段数组与每一行（大备份可省数百 MB 峰值）。
    for (i, item) in arr.iter().enumerate() {
        let row: T = T::deserialize(item).map_err(|e| {
            AppError::Validation(format!("{}[{}] 字段缺失或类型不合法: {}", key, i, e))
        })?;
        out.push(row);
    }
    Ok(out)
}

/// 从内存 JSON 或落盘 JSONL 读取强类型行；错误信息与 `rows_of` 保持一致。
pub(super) fn table_rows<T: serde::de::DeserializeOwned>(
    src: SectionSource<'_>,
    table: &str,
) -> AppResult<Vec<T>> {
    match src {
        SectionSource::Value(data) => rows_of(data, table),
        SectionSource::Dir(dir) => {
            let mut out = Vec::new();
            crate::commands::backup::for_each_spilled_row_typed(dir, table, |_i, row| {
                out.push(row);
                Ok(())
            })?;
            Ok(out)
        }
    }
}

pub(super) fn events_of(src: SectionSource<'_>) -> AppResult<EventRows> {
    match src {
        SectionSource::Value(data) => Ok(EventRows::Memory(rows_of(data, "agent_events")?)),
        SectionSource::Dir(dir) => {
            let path = dir.join("agent_events.jsonl");
            if !path.exists() {
                return Ok(EventRows::Memory(Vec::new()));
            }
            Ok(EventRows::Spilled { path })
        }
    }
}

pub(super) fn dup_check<T>(items: &[T], key: impl Fn(&T) -> String, table: &str) -> AppResult<()> {
    let mut seen = std::collections::HashSet::new();
    for it in items {
        let k = key(it);
        if !seen.insert(k) {
            return Err(AppError::Validation(format!("{} 存在重复 id", table)));
        }
    }
    Ok(())
}

pub(super) fn table_columns(db: &Db, table: &str) -> AppResult<Vec<ColumnSpec>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(&format!("PRAGMA table_info({})", table))?;
        let rows = stmt.query_map([], |r| {
            Ok(ColumnSpec {
                name: r.get::<_, String>(1)?,
                not_null: r.get::<_, i64>(3)? != 0,
                has_default: r.get::<_, Option<String>>(4)?.is_some(),
                pk_order: r.get::<_, i64>(5)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
}

pub(super) fn normalize_extended_value(
    table: &str,
    column: &str,
    value: &serde_json::Value,
) -> AppResult<serde_json::Value> {
    match value {
        serde_json::Value::Null
        | serde_json::Value::Bool(_)
        | serde_json::Value::Number(_)
        | serde_json::Value::String(_) => Ok(value.clone()),
        serde_json::Value::Object(obj) => {
            if obj.len() == 1 {
                if let Some(b64) = obj.get("$blob_b64").and_then(|v| v.as_str()) {
                    use base64::Engine as _;
                    base64::engine::general_purpose::STANDARD
                        .decode(b64)
                        .map_err(|_| {
                            AppError::Validation(format!("{}.{} 的 Base64 数据非法", table, column))
                        })?;
                    return Ok(value.clone());
                }
            }
            Err(AppError::Validation(format!(
                "{}.{} 是不支持的对象值",
                table, column
            )))
        }
        serde_json::Value::Array(_) => Err(AppError::Validation(format!(
            "{}.{} 是不支持的数组值",
            table, column
        ))),
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn normalize_extended_row(
    table: &str,
    columns: &[ColumnSpec],
    known: &HashSet<&str>,
    required: &[&str],
    pk: &[&str],
    seen: &mut HashSet<String>,
    i: usize,
    row: &serde_json::Value,
) -> AppResult<serde_json::Map<String, serde_json::Value>> {
    let obj = row
        .as_object()
        .ok_or_else(|| AppError::Validation(format!("{}[{}] 必须是对象", table, i)))?;
    for key in obj.keys() {
        if !known.contains(key.as_str()) {
            return Err(AppError::Validation(format!(
                "{}[{}] 含未知列 {}（拒绝静默丢弃）",
                table, i, key
            )));
        }
    }
    for col in required {
        if !obj.contains_key(*col) || obj.get(*col) == Some(&serde_json::Value::Null) {
            return Err(AppError::Validation(format!(
                "{}[{}] 缺少必填列 {}",
                table, i, col
            )));
        }
    }
    let mut normalized = serde_json::Map::with_capacity(obj.len());
    for (key, value) in obj {
        let col = columns.iter().find(|c| c.name == *key).expect("已检查");
        if value.is_null() && col.not_null {
            return Err(AppError::Validation(format!(
                "{}[{}].{} 不能为空",
                table, i, key
            )));
        }
        normalized.insert(key.clone(), normalize_extended_value(table, key, value)?);
    }
    if !pk.is_empty() {
        let key = serde_json::to_string(
            &pk.iter()
                .map(|c| {
                    normalized
                        .get(*c)
                        .cloned()
                        .unwrap_or(serde_json::Value::Null)
                })
                .collect::<Vec<_>>(),
        )?;
        if !seen.insert(key) {
            return Err(AppError::Validation(format!(
                "{} 存在重复主键行: {:?}",
                table, pk
            )));
        }
    }
    crate::commands::backup::device_tables::detach_device_fields(table, &mut normalized);
    Ok(normalized)
}

/// 解析扩展模块行：列白名单来自目标库 schema，未知列/缺必填列/重复主键在写库前拒绝。
///
/// 备份按文件自带的 registry 校验完整性。manifest v1/v2 豁免历史上只登记
/// 却没有写出的 v77/v78 表。v3 声明的 section 缺失时拒绝恢复。
pub(super) fn parse_extended(
    db: &Db,
    data: &serde_json::Value,
    src: SectionSource<'_>,
) -> AppResult<ExtendedModules> {
    let flag = data
        .get("extended_modules")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let registry_tables: Option<Vec<String>> =
        data.get("registry").and_then(|v| v.as_array()).map(|arr| {
            arr.iter()
                .filter_map(|r| r.get("table").and_then(|t| t.as_str()).map(String::from))
                .collect()
        });
    let manifest_version = data
        .get("manifest_version")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let required: Vec<&'static str> = match &registry_tables {
        Some(names) => crate::commands::backup::EXTENDED_TABLES
            .iter()
            .copied()
            .filter(|t| names.iter().any(|n| n == *t))
            // v1/v2 的 writer 曾只登记这些表，没有写对应 section。
            .filter(|t| {
                manifest_version >= 3
                    || crate::commands::backup::table_rule(t)
                        .is_some_and(|rule| !(770..=800).contains(&rule.restore_order))
            })
            .collect(),
        None => crate::commands::backup::PRE_PLANNING_EXTENDED_TABLES.to_vec(),
    };
    let present: Vec<&'static str> = crate::commands::backup::EXTENDED_TABLES
        .iter()
        .copied()
        .filter(|t| src.has_table(t))
        .collect();
    if !flag && present.is_empty() {
        return Ok(ExtendedModules::default());
    }
    if flag || !present.is_empty() {
        for table in &required {
            if !src.has_table(table) {
                return Err(AppError::Validation(format!(
                    "扩展模块必须完整提供，缺少扩展数据表 {}",
                    table
                )));
            }
        }
    }
    let mut modules = ExtendedModules {
        active: true,
        tables: BTreeMap::new(),
    };
    for table in crate::commands::backup::EXTENDED_TABLES {
        if !src.has_table(table) {
            continue;
        }
        if matches!(*table, "novel_pending_operations" | "novel_pending_origin") {
            // These sections may only be empty. Never accept a remote journal or library identity.
            match &src {
                SectionSource::Value(data) => if !data.get(*table).and_then(|v|v.as_array()).is_some_and(|v|v.is_empty()){
                    return Err(AppError::Validation("备份不得包含本机待核对请求或来源身份".into()));
                },
                SectionSource::Dir(dir) => crate::commands::backup::for_each_spilled_row(dir,table,|_,_|Err(AppError::Validation("备份不得包含本机待核对请求或来源身份".into())))?,
            }
        }
        if crate::commands::backup::is_local_transient_table(table) {
            // 未完成操作日志属于设备本地瞬时状态：旧备份里的行一律忽略，
            // 不使用他机绝对路径执行任何文件操作。
            modules.tables.insert(*table, Vec::new());
            continue;
        }
        let columns = table_columns(db, table)?;
        if columns.is_empty() {
            return Err(AppError::Validation(format!(
                "目标数据库缺少扩展表 {}（无法恢复）",
                table
            )));
        }
        let known: HashSet<&str> = columns.iter().map(|c| c.name.as_str()).collect();
        let required: Vec<&str> = columns
            .iter()
            .filter(|c| c.not_null && !c.has_default)
            .map(|c| c.name.as_str())
            .collect();
        let pk: Vec<&str> = {
            let mut cols: Vec<&ColumnSpec> = columns.iter().filter(|c| c.pk_order > 0).collect();
            cols.sort_by_key(|c| c.pk_order);
            cols.into_iter().map(|c| c.name.as_str()).collect()
        };
        let mut seen: HashSet<String> = HashSet::new();
        let mut rows = Vec::new();
        match src {
            SectionSource::Value(data) => {
                let arr = data
                    .get(*table)
                    .and_then(|v| v.as_array())
                    .ok_or_else(|| AppError::Validation(format!("{} 必须是数组", table)))?;
                rows.reserve(arr.len());
                for (i, row) in arr.iter().enumerate() {
                    rows.push(normalize_extended_row(
                        table, &columns, &known, &required, &pk, &mut seen, i, row,
                    )?);
                }
            }
            SectionSource::Dir(dir) => {
                crate::commands::backup::for_each_spilled_row(dir, table, |i, row| {
                    rows.push(normalize_extended_row(
                        table, &columns, &known, &required, &pk, &mut seen, i, &row,
                    )?);
                    Ok(())
                })?;
            }
        }
        modules.tables.insert(*table, rows);
    }
    Ok(modules)
}

/// 解析并校验导出文件（不写库）。
/// - 结构与必需字段：逐表反序列化为强类型行（serde 严格模式，缺字段即报错）；
/// - 数据版本：1（v0.3 旧格式，缺 Agent 表）/ 2（完整 Agent 格式）/
///   3（v0.4，含导航三表）/ 4（任务窗口配置）/ 5（Agent 因果水位）；
///   缺表或新增字段缺省按旧语义处理，旧备份不会被拒绝；
/// - 引用完整性：reminder→task、task→rule、link→task、run→session、
///   session/instance→source（文件内 ∪ 目标库既有）；
/// - v1 兼容：旧文件导出过 agent_runs 但没有 agent_sessions，为孤儿 run
///   合成占位会话，而不是抛外键错误。
pub(super) fn parse_and_validate_src(
    db: &Db,
    data: &serde_json::Value,
    src: SectionSource<'_>,
) -> AppResult<ParsedImport> {
    if data.get("app").and_then(|v| v.as_str()) != Some("task-dock") {
        return Err(AppError::Validation("不是 Task Dock 的导出文件".into()));
    }
    let version = data.get("version").and_then(|v| v.as_i64()).unwrap_or(0);
    if !(1..=EXPORT_VERSION).contains(&version) {
        return Err(AppError::Validation(format!(
            "不支持的数据版本: {}",
            version
        )));
    }

    let mut parsed = ParsedImport {
        tasks: table_rows(src, "tasks")?,
        rules: table_rows(src, "recurrence_rules")?,
        reminders: table_rows(src, "task_reminders")?,
        links: table_rows(src, "task_agent_links")?,
        categories: table_rows(src, "task_categories")?,
        sources: table_rows(src, "agent_sources")?,
        instances: table_rows(src, "agent_instances")?,
        sessions: table_rows(src, "agent_sessions")?,
        runs: table_rows(src, "agent_runs")?,
        events: events_of(src)?,
        notifications: table_rows(src, "notification_history")?,
        // v1/v2 文件没有这三张表 → 返回空表（向后兼容，不视为损坏）
        nav_targets: table_rows(src, "navigation_targets")?,
        browser_groups: table_rows(src, "browser_groups")?,
        task_nav_targets: table_rows(src, "task_navigation_targets")?,
        nav_logs: table_rows(src, "navigation_log")?,
        settings: data
            .get("settings")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default(),
        extended: parse_extended(db, data, src)?,
        quick_capture_tables: {
            let mut tables = std::collections::BTreeMap::new();
            for table in [
                "quick_capture_items",
                "quick_capture_draft",
                "quick_capture_attachments",
            ] {
                tables.insert(table, table_rows(src, table)?);
            }
            tables
        },
    };

    // 既有来源（导入采用 upsert 合并，文件来源可与库内共存）
    let mut known_sources: std::collections::HashSet<String> = db
        .with_conn(|conn| {
            let mut stmt = conn.prepare("SELECT id FROM agent_sources")?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
        })?
        .into_iter()
        .collect();
    for s in &parsed.sources {
        known_sources.insert(s.id.clone());
    }

    // 表内唯一性
    dup_check(&parsed.tasks, |t| t.id.clone(), "tasks")?;
    dup_check(&parsed.rules, |r| r.id.clone(), "recurrence_rules")?;
    dup_check(&parsed.reminders, |r| r.id.clone(), "task_reminders")?;
    dup_check(&parsed.sources, |s| s.id.clone(), "agent_sources")?;
    dup_check(&parsed.instances, |i| i.id.clone(), "agent_instances")?;
    dup_check(&parsed.sessions, |s| s.id.clone(), "agent_sessions")?;
    dup_check(&parsed.runs, |r| r.id.clone(), "agent_runs")?;
    dup_check(&parsed.nav_targets, |t| t.id.clone(), "navigation_targets")?;
    dup_check(&parsed.browser_groups, |g| g.id.clone(), "browser_groups")?;
    // v128：网址分区引用必须能在同一文件内解析（恢复会先整体清空 browser_groups）。
    {
        let group_ids: std::collections::HashSet<&str> = parsed
            .browser_groups
            .iter()
            .map(|g| g.id.as_str())
            .collect();
        for target in &parsed.nav_targets {
            if let Some(group_id) = target.browser_group_id.as_deref() {
                if !group_ids.contains(group_id) {
                    return Err(AppError::Validation(format!(
                        "navigation_targets[{}] 引用了不存在的浏览器分区: {}",
                        target.id, group_id
                    )));
                }
                if target.target_type != "url" {
                    return Err(AppError::Validation(format!(
                        "navigation_targets[{}] 不是网址，不能属于浏览器分区",
                        target.id
                    )));
                }
            }
        }
        let mut group_names = std::collections::HashSet::with_capacity(parsed.browser_groups.len());
        for group in &parsed.browser_groups {
            let name = crate::grouping::validate_group_name(&group.name)?;
            if !group_names.insert(crate::grouping::group_name_key(&name)) {
                return Err(AppError::Validation(format!(
                    "browser_groups[{}] 分区名重复: {}",
                    group.id, name
                )));
            }
            crate::grouping::validate_group_visuals(&group.icon_key, &group.color_token)?;
        }
    }
    dup_check(
        &parsed.task_nav_targets,
        |l| l.id.clone(),
        "task_navigation_targets",
    )?;
    dup_check(&parsed.nav_logs, |l| l.id.clone(), "navigation_log")?;
    {
        let mut seen = std::collections::HashSet::new();
        for r in &parsed.reminders {
            if !seen.insert((r.task_id.clone(), r.occurrence.clone())) {
                return Err(AppError::Validation(
                    "task_reminders 违反 UNIQUE(task_id, occurrence)".into(),
                ));
            }
        }
        let mut seen = std::collections::HashSet::new();
        for r in &parsed.runs {
            if let Some(ext) = &r.external_run_id {
                if !seen.insert((r.source_id.clone(), ext.clone())) {
                    return Err(AppError::Validation(
                        "agent_runs 违反 UNIQUE(source_id, external_run_id)".into(),
                    ));
                }
            }
        }
        // v3：UNIQUE(task_id, target_id) —— 同一任务同一目标只允许一行
        let mut seen = std::collections::HashSet::new();
        for l in &parsed.task_nav_targets {
            if !seen.insert((l.task_id.clone(), l.target_id.clone())) {
                return Err(AppError::Validation(
                    "task_navigation_targets 违反 UNIQUE(task_id, target_id)".into(),
                ));
            }
        }
    }

    // 引用完整性
    let task_ids: std::collections::HashSet<String> =
        parsed.tasks.iter().map(|t| t.id.clone()).collect();
    let rule_ids: std::collections::HashSet<String> =
        parsed.rules.iter().map(|r| r.id.clone()).collect();
    let session_ids: std::collections::HashSet<String> =
        parsed.sessions.iter().map(|s| s.id.clone()).collect();
    let nav_target_ids: std::collections::HashSet<String> =
        parsed.nav_targets.iter().map(|t| t.id.clone()).collect();
    for t in &parsed.tasks {
        if let Some(rid) = &t.recurrence_rule_id {
            if !rule_ids.contains(rid) {
                return Err(AppError::Validation(format!(
                    "tasks[{}] 引用了不存在的 recurrence_rules: {}",
                    t.id, rid
                )));
            }
        }
    }
    for r in &parsed.reminders {
        if !task_ids.contains(&r.task_id) {
            return Err(AppError::Validation(format!(
                "task_reminders[{}] 引用了不存在的任务: {}",
                r.id, r.task_id
            )));
        }
    }
    for l in &parsed.links {
        if !task_ids.contains(&l.task_id) {
            return Err(AppError::Validation(format!(
                "task_agent_links[{}] 引用了不存在的任务: {}",
                l.id, l.task_id
            )));
        }
        // 身份为空 = 伪造/损坏数据（正常路径不可能产生），整体拒绝；
        // 来源不存在 = 历史失效（如来源删除后才做的备份），按历史记录保留。
        // task_agent_links.source_id 没有外键约束，保留不破坏引用完整性。
        if l.source_id.trim().is_empty() || l.session_external_id.trim().is_empty() {
            return Err(AppError::Validation(format!(
                "task_agent_links[{}] 身份字段为空（来源或会话 ID 缺失）",
                l.id
            )));
        }
    }
    for s in &parsed.sessions {
        if !known_sources.contains(&s.source_id) {
            return Err(AppError::Validation(format!(
                "agent_sessions[{}] 引用了不存在的来源: {}",
                s.id, s.source_id
            )));
        }
    }
    for i in &parsed.instances {
        if !known_sources.contains(&i.source_id) {
            return Err(AppError::Validation(format!(
                "agent_instances[{}] 引用了不存在的来源: {}",
                i.id, i.source_id
            )));
        }
    }

    // v3：导航目标的类型与身份校验。
    // 校验分两层：
    // - 伪造/损坏（拒绝）：类型非法、agent_session 身份为空、会话 ID 不过白名单；
    // - 历史失效（接受）：来源/会话在文件与本地库都不存在（如删除来源后才做的备份）。
    //   agent_source_id/agent_session_id 没有外键约束，目标行保留后由 UI 如实显示
    //   `unavailable`，用户可解除或重新关联——合法备份绝不因此整体恢复失败。
    const NAV_TYPES: &[&str] = &["application", "url", "file", "directory", "agent_session"];
    let mut known_sessions: std::collections::HashSet<(String, String)> = db
        .with_conn(|conn| {
            let mut stmt = conn.prepare("SELECT source_id, external_id FROM agent_sessions")?;
            let rows =
                stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
        })?
        .into_iter()
        .collect();
    for s in &parsed.sessions {
        known_sessions.insert((s.source_id.clone(), s.external_id.clone()));
    }
    let mut stale_agent_targets: usize = 0;
    for t in &parsed.nav_targets {
        if !NAV_TYPES.contains(&t.target_type.as_str()) {
            return Err(AppError::Validation(format!(
                "navigation_targets[{}] 目标类型非法: {}",
                t.id, t.target_type
            )));
        }
        if t.target_type == "agent_session" {
            if t.agent_source_id.trim().is_empty() || t.agent_session_id.trim().is_empty() {
                return Err(AppError::Validation(format!(
                    "navigation_targets[{}] 是 Agent 会话目标，但缺少来源或会话 ID",
                    t.id
                )));
            }
            // 会话 ID 白名单（与保存/执行路径一致）：不过白名单的必然是伪造数据
            if let Err(e) = crate::agents::validate_session_id(&t.agent_session_id) {
                return Err(AppError::Validation(format!(
                    "navigation_targets[{}] 会话 ID 非法: {}",
                    t.id, e
                )));
            }
            let stale = !known_sources.contains(&t.agent_source_id)
                || !known_sessions
                    .contains(&(t.agent_source_id.clone(), t.agent_session_id.clone()));
            if stale {
                stale_agent_targets += 1;
                tracing::info!(
                    "导航目标 {} 指向的 Agent 会话 {}/{} 已不存在，保留为失效引用（恢复后显示 unavailable）",
                    t.id,
                    t.agent_source_id,
                    t.agent_session_id
                );
            }
        }
    }
    if stale_agent_targets > 0 {
        tracing::info!(
            "共 {} 个 Agent 会话导航目标为历史失效引用，已按策略保留",
            stale_agent_targets
        );
    }
    // v3：任务 ↔ 目标关联的引用完整性（导入后工作区配置不能指向已不存在的行）
    for l in &parsed.task_nav_targets {
        if !task_ids.contains(&l.task_id) {
            return Err(AppError::Validation(format!(
                "task_navigation_targets[{}] 引用了不存在的任务: {}",
                l.id, l.task_id
            )));
        }
        if !nav_target_ids.contains(&l.target_id) {
            return Err(AppError::Validation(format!(
                "task_navigation_targets[{}] 引用了不存在的导航目标: {}",
                l.id, l.target_id
            )));
        }
        if !["reselect", "focus_app", "launch"].contains(&l.window_fallback.as_str()) {
            return Err(AppError::Validation(format!(
                "关联 {} 的窗口降级策略无效",
                l.id
            )));
        }
        if let Some(raw) = &l.window_identity {
            let m: crate::navigation::window_manager::WindowMemory = serde_json::from_str(raw)
                .map_err(|_| AppError::Validation(format!("关联 {} 的窗口身份无效", l.id)))?;
            let target = parsed
                .nav_targets
                .iter()
                .find(|t| t.id == l.target_id)
                .unwrap();
            if target.target_type != "application"
                || m.origin != crate::navigation::window_manager::MemoryOrigin::User
                || m.exe_path.is_empty()
                || !m.exe_path.eq_ignore_ascii_case(&target.exe_path)
                || m.class_name.is_empty()
                || m.title.is_empty()
            {
                return Err(AppError::Validation(format!(
                    "关联 {} 的窗口身份与应用不一致",
                    l.id
                )));
            }
        }
    }
    for r in &parsed.runs {
        if !session_ids.contains(&r.session_id) {
            if version == 1 {
                // v1 旧格式没有 agent_sessions：为孤儿 run 合成占位会话
                if !known_sources.contains(&r.source_id) {
                    return Err(AppError::Validation(format!(
                        "agent_runs[{}] 引用了不存在的来源: {}",
                        r.id, r.source_id
                    )));
                }
                continue;
            }
            return Err(AppError::Validation(format!(
                "agent_runs[{}] 引用了不存在的 agent_sessions: {}（v2 文件必须携带完整会话表）",
                r.id, r.session_id
            )));
        }
    }
    if version == 1 && !parsed.runs.is_empty() {
        // 为每个孤儿 session_id 合成占位会话（id 必须等于 run.session_id 以满足外键）
        let mut synthesized: std::collections::HashMap<String, SessionRow> =
            std::collections::HashMap::new();
        for r in &parsed.runs {
            if session_ids.contains(&r.session_id) {
                continue;
            }
            let entry = synthesized
                .entry(r.session_id.clone())
                .or_insert_with(|| SessionRow {
                    id: r.session_id.clone(),
                    source_id: r.source_id.clone(),
                    external_id: format!("recovered-{}", r.session_id),
                    title: "v1 导出恢复的会话".into(),
                    status: "idle".into(),
                    first_seen_at: r.started_at.clone(),
                    last_seen_at: r.updated_at.clone(),
                    last_run_id: None,
                    instance_id: None,
                    origin: "real".into(),
                });
            if r.updated_at > entry.last_seen_at {
                entry.last_seen_at = r.updated_at.clone();
            }
        }
        let count = synthesized.len();
        parsed.sessions.extend(synthesized.into_values());
        tracing::info!("v1 导出兼容：合成了 {} 个占位会话", count);
    }

    // 设置：必须是对象；键在应用时校验
    if !parsed.settings.is_empty() {
        for (k, v) in &parsed.settings {
            if crate::commands::backup::EXCLUDED_SETTINGS.contains(&k.as_str()) {
                continue; // 本机安全项与恢复内部标记不导入
            }
            // 已知键校验类型/范围；未知键（更老/更新版本）跳过不报错
            if let Err(e) = crate::commands::settings::validate_setting(k, v) {
                if !matches!(e, AppError::Validation(ref m) if m.starts_with("未知设置键")) {
                    return Err(AppError::Validation(format!(
                        "settings.{} 不合法: {}",
                        k, e
                    )));
                }
            }
        }
    }
    Ok(parsed)
}

pub(super) fn json_to_sql_value(value: &serde_json::Value) -> AppResult<rusqlite::types::Value> {
    use rusqlite::types::Value;
    Ok(match value {
        serde_json::Value::Null => Value::Null,
        serde_json::Value::Bool(b) => Value::Integer(i64::from(*b)),
        serde_json::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Value::Integer(i)
            } else if let Some(u) = n.as_u64() {
                if u > i64::MAX as u64 {
                    return Err(AppError::Validation("数值超出 SQLite INTEGER 范围".into()));
                }
                Value::Integer(u as i64)
            } else {
                Value::Real(
                    n.as_f64()
                        .ok_or_else(|| AppError::Validation("数值无法转换为 SQLite REAL".into()))?,
                )
            }
        }
        serde_json::Value::String(s) => Value::Text(s.clone()),
        serde_json::Value::Object(obj) => {
            use base64::Engine as _;
            let b64 = obj
                .get("$blob_b64")
                .and_then(|v| v.as_str())
                .ok_or_else(|| AppError::Validation("不支持的对象值".into()))?;
            Value::Blob(
                base64::engine::general_purpose::STANDARD
                    .decode(b64)
                    .map_err(|_| AppError::Validation("Base64 数据非法".into()))?,
            )
        }
        serde_json::Value::Array(_) => return Err(AppError::Validation("不支持的数组值".into())),
    })
}

/// 事件唯一性冲突映射：把 SQLite 的约束错误还原成用户可读的重复提示。
///
/// 事件 id 与 dedupe_key 的唯一性由表结构自己保证（`agent_events.id` 主键 +
/// `idx_events_dedupe` 唯一索引），插入时命中约束即等价于「文件内重复」：
/// 导入前刚清空过 agent_events，库内不会有同 id 的历史行。
pub(super) fn map_event_constraint_error(
    conn: &rusqlite::Connection,
    err: rusqlite::Error,
    id: &str,
) -> AppError {
    let is_unique = match &err {
        rusqlite::Error::SqliteFailure(e, _) => e.code == rusqlite::ErrorCode::ConstraintViolation,
        _ => false,
    };
    if !is_unique {
        return err.into();
    }
    let dup_id = conn
        .query_row(
            "SELECT 1 FROM agent_events WHERE id = ?1",
            rusqlite::params![id],
            |_| Ok(()),
        )
        .is_ok();
    if dup_id {
        AppError::Validation("agent_events 存在重复 id".into())
    } else {
        AppError::Validation("agent_events 存在重复 dedupe_key".into())
    }
}

/// 导入前预检（不写库）：供恢复状态机在生成恢复点之前验证数据。
/// 返回解析结果，恢复流程可直接复用，避免对同一份大备份解析两次。
pub(crate) fn validate_import(db: &Db, data: &serde_json::Value) -> AppResult<ParsedImport> {
    parse_and_validate(db, data)
}

/// 分块备份的预检：元信息在 `data`，业务表行在 `rows_dir/<table>.jsonl`。
pub(crate) fn validate_bundle(
    db: &Db,
    data: &serde_json::Value,
    rows_dir: &Path,
) -> AppResult<ParsedImport> {
    parse_and_validate_src(db, data, SectionSource::Dir(rows_dir))
}

pub(super) fn parse_and_validate(db: &Db, data: &serde_json::Value) -> AppResult<ParsedImport> {
    parse_and_validate_src(db, data, SectionSource::Value(data))
}

#[cfg(test)]
mod browser_group_import_tests {
    use super::*;

    fn backup_with_groups(first: &str, second: &str) -> serde_json::Value {
        serde_json::json!({
            "app": "task-dock",
            "version": 1,
            "browser_groups": [
                {"id": "a", "name": first, "created_at": "before", "updated_at": "before"},
                {"id": "b", "name": second, "created_at": "before", "updated_at": "before"}
            ],
        })
    }

    #[test]
    fn rejects_duplicate_browser_group_names_before_restore() {
        let db = Db::open_in_memory().unwrap();
        for (first, second) in [("Work", "work"), ("Ärger", "ärger"), ("开发", " 开发 ")] {
            let result = validate_import(&db, &backup_with_groups(first, second));
            assert!(matches!(
                result,
                Err(AppError::Validation(ref message)) if message.contains("browser_groups[b]")
            ));
        }
    }

    #[test]
    fn accepts_distinct_browser_group_names_and_legacy_payload_without_groups() {
        let db = Db::open_in_memory().unwrap();
        let distinct = validate_import(&db, &backup_with_groups("开发", "Test")).unwrap();
        assert_eq!(distinct.browser_groups.len(), 2);
        let legacy = serde_json::json!({"app": "task-dock", "version": 1});
        assert!(validate_import(&db, &legacy)
            .unwrap()
            .browser_groups
            .is_empty());
    }

}

#[cfg(test)]
mod local_novel_pending_import_tests {
    use super::*;
    #[test]
    fn foreign_novel_pending_sections_must_be_empty_not_even_accepted_as_restore_intents(){
        let db=Db::open_in_memory().unwrap();
        for name in ["novel_pending_origin","novel_pending_operations"] {
            let mut data=serde_json::json!({"registry":[],"manifest_version":6});
            data[name]=serde_json::json!([]);
            assert!(parse_extended(&db,&data,SectionSource::Value(&data)).is_ok());
            data[name]=serde_json::json!([{"synthetic":"other-machine"}]);
            assert!(matches!(parse_extended(&db,&data,SectionSource::Value(&data)),Err(AppError::Validation(_))));
        }
    }
}
