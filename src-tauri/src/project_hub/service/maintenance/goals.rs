//! 结构化项目目标的正式维护（v126）。
//!
//! 复用 v78 既有 `project_goals` 表，**不新建目标表**。此前该表只有创建流程
//! （`creation/plan.rs::insert_initial_plan_tx`）写入，没有任何独立 CRUD。
//!
//! 边界（`docs/project-hub/13-项目管理业务闭环规范.md` §1）：
//! - 项目根目标（`workspace_projects.goal`）**不在这里**编辑，唯一入口是项目设置。
//! - `source` 不可修改：历史来源（`user` / `template` / `inferred`）不可伪造。
//! - 删除目标按既有 DDL 的 `parent_id ON DELETE CASCADE` 级联删除子目标，
//!   因此删除前必须先统计并返回级联数量，让界面能显式告知用户。
//! - 父子关系必须同项目、无自引用、无环。

use super::*;

// ── 输入 ────────────────────────────────────────────────────────────

/// 新增目标输入。
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GoalInput {
    pub title: String,
    #[serde(default)]
    pub note: String,
    /// `goal` / `subgoal`；缺省 `goal`。
    pub kind: Option<String>,
    #[serde(default)]
    pub metric: String,
    pub target_value: Option<f64>,
    #[serde(default)]
    pub unit: String,
    /// `active` / `achieved` / `dropped`；缺省 `active`。
    pub status: Option<String>,
    /// 父目标 ID；`None` = 顶层目标。
    pub parent_id: Option<String>,
    /// 显式排序；`None` = 取同项目 `MAX(sort_order) + 1`。
    pub sort_order: Option<i64>,
    /// `P0` / `P1` / `P2`；缺省 `P1`（v164）。
    pub priority: Option<String>,
    /// 目标日期（v164）；`None` = 尚未设定。
    pub target_date: Option<String>,
    /// 当前值（v164）；`None` = 尚未记录。
    pub current_value: Option<f64>,
    /// 研发生命周期阶段 key（v164）；空串 / `None` = 不关联。
    pub lifecycle_stage_key: Option<String>,
    /// 关联玩家需求 ID（弱引用，创建时整体写入）；缺省空。
    #[serde(default)]
    pub requirement_ids: Vec<String>,
    /// 关联制作事项 ID（弱引用，创建时整体写入）；缺省空。
    #[serde(default)]
    pub item_ids: Vec<String>,
}

/// 目标补丁：`None` = 保持原值。`expected_revision` 是版本令牌，不算字段。
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GoalPatch {
    pub expected_revision: i64,
    pub title: Option<String>,
    pub note: Option<String>,
    pub kind: Option<String>,
    pub metric: Option<String>,
    /// 三态：`None` = 保持；`Some(None)` = 清空；`Some(Some(v))` = 设置。
    #[serde(default, deserialize_with = "double_option")]
    pub target_value: Option<Option<f64>>,
    pub unit: Option<String>,
    pub status: Option<String>,
    /// 三态：`None` = 保持；`Some(None)` = 设为顶层；`Some(Some(id))` = 设置父目标。
    #[serde(default, deserialize_with = "double_option")]
    pub parent_id: Option<Option<String>>,
    pub sort_order: Option<i64>,
    /// 优先级（v164）：`None` = 保持。
    pub priority: Option<String>,
    /// 目标日期（v164）三态：`None` = 保持；`Some(None)` = 清空；`Some(Some(v))` = 设置。
    #[serde(default, deserialize_with = "double_option")]
    pub target_date: Option<Option<String>>,
    /// 当前值三态：`None` = 保持；`Some(None)` = 清空；`Some(Some(v))` = 设置。
    #[serde(default, deserialize_with = "double_option")]
    pub current_value: Option<Option<f64>>,
    /// 研发阶段 key（v164）：`None` = 保持；空串 = 取消关联。
    pub lifecycle_stage_key: Option<String>,
    /// 关联玩家需求：`None` = 保持；`Some(list)` = 整体替换（显式空数组 = 全部解除）。
    pub requirement_ids: Option<Vec<String>>,
    /// 关联制作事项：语义同上。
    pub item_ids: Option<Vec<String>>,
}

impl GoalPatch {
    fn is_empty(&self) -> bool {
        self.title.is_none()
            && self.note.is_none()
            && self.kind.is_none()
            && self.metric.is_none()
            && self.target_value.is_none()
            && self.unit.is_none()
            && self.status.is_none()
            && self.parent_id.is_none()
            && self.sort_order.is_none()
            && self.priority.is_none()
            && self.target_date.is_none()
            && self.current_value.is_none()
            && self.lifecycle_stage_key.is_none()
            && self.requirement_ids.is_none()
            && self.item_ids.is_none()
    }
}

/// 删除结果：显式返回级联删除的子目标数量，供界面确认与提示。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GoalDeleteOutcome {
    pub removed: i64,
    pub cascaded_children: i64,
}

/// `Option<Option<T>>` 的反序列化：区分「字段缺省」与「显式 null」。
fn double_option<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

// ── 读取 ────────────────────────────────────────────────────────────

pub fn load_goal_row(conn: &Connection, goal_id: &str) -> AppResult<Option<ProjectGoal>> {
    let row = conn
        .query_row(
            "SELECT id, parent_id, title, note, kind, metric, target_value, unit, status, source,
                    sort_order, revision, priority, target_date, current_value, lifecycle_stage_key,
                    created_at, updated_at
             FROM project_goals WHERE id = ?1",
            params![goal_id],
            |r| {
                Ok(ProjectGoal {
                    id: r.get(0)?,
                    parent_id: r.get(1)?,
                    title: r.get(2)?,
                    note: r.get(3)?,
                    kind: r.get(4)?,
                    metric: r.get(5)?,
                    target_value: r.get(6)?,
                    unit: r.get(7)?,
                    status: r.get(8)?,
                    source: r.get(9)?,
                    sort_order: r.get(10)?,
                    revision: r.get(11)?,
                    priority: r.get(12)?,
                    target_date: r.get(13)?,
                    current_value: r.get(14)?,
                    lifecycle_stage_key: r.get(15)?,
                    created_at: r.get(16)?,
                    updated_at: r.get(17)?,
                    links: Vec::new(),
                })
            },
        )
        .optional()?;
    let Some(mut goal) = row else {
        return Ok(None);
    };
    goal.links = load_goal_links(conn, &goal.id)?;
    Ok(Some(goal))
}

/// 读取目标关联（弱引用）：标题按项目作用域解析，来源删除后为 `None`，不伪造。
pub fn load_goal_links(conn: &Connection, goal_id: &str) -> AppResult<Vec<ProjectGoalLink>> {
    let mut stmt = conn.prepare(
        "SELECT l.target_kind, l.target_id, l.created_at,
                CASE l.target_kind
                  WHEN 'requirement' THEN (
                    SELECT r.title FROM game_requirements r
                     WHERE r.id = l.target_id AND r.project_id = l.project_id)
                  WHEN 'item' THEN (
                    SELECT i.title FROM workspace_items i
                     WHERE i.id = l.target_id AND i.project_id = l.project_id)
                END AS resolved_title
           FROM project_goal_links l
          WHERE l.goal_id = ?1
          ORDER BY l.target_kind, l.created_at, l.target_id",
    )?;
    let rows = stmt.query_map(params![goal_id], |r| {
        Ok(ProjectGoalLink {
            target_kind: r.get(0)?,
            target_id: r.get(1)?,
            created_at: r.get(2)?,
            title: r.get(3)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
}

/// 清洗研发阶段 key：空串 = 不关联；非空必须在合法阶段枚举内。
fn clean_stage_key(raw: &str) -> AppResult<String> {
    let text = raw.trim();
    if text.is_empty() {
        return Ok(String::new());
    }
    clean_enum(text, "研发阶段", GOAL_LIFECYCLE_STAGES)
}

/// 单类关联上限：防止一个目标被塞进无界引用。
const MAX_GOAL_LINKS_PER_KIND: usize = 50;

/// 目标关联替换（调用方必须已在事务中）。
///
/// 只校验**本次新增**的引用：历史引用指向的来源即使已被删除，也不会因为用户
/// 改标题/状态而阻塞保存；界面会如实显示「来源已删除」，由用户决定是否移除。
fn replace_goal_links(
    conn: &Connection,
    project_id: &str,
    goal_id: &str,
    requirement_ids: Option<&Vec<String>>,
    item_ids: Option<&Vec<String>>,
) -> AppResult<()> {
    if requirement_ids.is_none() && item_ids.is_none() {
        return Ok(());
    }
    let existing = load_goal_links(conn, goal_id)?;
    let existing_pairs: std::collections::HashSet<(String, String)> = existing
        .iter()
        .map(|link| (link.target_kind.clone(), link.target_id.clone()))
        .collect();

    let mut wanted: Vec<(&str, String)> = Vec::new();
    if let Some(ids) = requirement_ids {
        if ids.len() > MAX_GOAL_LINKS_PER_KIND {
            return Err(AppError::Validation(format!(
                "关联玩家需求不能超过 {MAX_GOAL_LINKS_PER_KIND} 条"
            )));
        }
        for id in ids {
            let id = id.trim();
            if id.is_empty() {
                continue;
            }
            if !existing_pairs.contains(&("requirement".to_string(), id.to_string())) {
                let exists: Option<i64> = conn
                    .query_row(
                        "SELECT 1 FROM game_requirements WHERE id = ?1 AND project_id = ?2",
                        params![id, project_id],
                        |r| r.get(0),
                    )
                    .optional()?;
                if exists.is_none() {
                    return Err(AppError::Validation(
                        "关联的玩家需求不存在或不属于当前项目".into(),
                    ));
                }
            }
            wanted.push(("requirement", id.to_string()));
        }
    }
    if let Some(ids) = item_ids {
        if ids.len() > MAX_GOAL_LINKS_PER_KIND {
            return Err(AppError::Validation(format!(
                "关联制作事项不能超过 {MAX_GOAL_LINKS_PER_KIND} 条"
            )));
        }
        for id in ids {
            let id = id.trim();
            if id.is_empty() {
                continue;
            }
            if !existing_pairs.contains(&("item".to_string(), id.to_string())) {
                let exists: Option<i64> = conn
                    .query_row(
                        "SELECT 1 FROM workspace_items WHERE id = ?1 AND project_id = ?2",
                        params![id, project_id],
                        |r| r.get(0),
                    )
                    .optional()?;
                if exists.is_none() {
                    return Err(AppError::Validation(
                        "关联的制作事项不存在或不属于当前项目".into(),
                    ));
                }
            }
            wanted.push(("item", id.to_string()));
        }
    }

    // 先删不在新集合中的旧关联，再补新增；都带 project_id 守卫。
    // 只清理本次显式替换的类别：调用方只改需求关联时，制作事项关联必须原样保留。
    let replace_requirement = requirement_ids.is_some();
    let replace_item = item_ids.is_some();
    let wanted_set: std::collections::HashSet<(String, String)> = wanted
        .iter()
        .map(|(kind, id)| (kind.to_string(), id.clone()))
        .collect();
    for link in &existing {
        let pair = (link.target_kind.clone(), link.target_id.clone());
        let kind_replaced = match link.target_kind.as_str() {
            "requirement" => replace_requirement,
            "item" => replace_item,
            _ => false,
        };
        if kind_replaced && !wanted_set.contains(&pair) {
            conn.execute(
                "DELETE FROM project_goal_links
                  WHERE goal_id = ?1 AND target_kind = ?2 AND target_id = ?3 AND project_id = ?4",
                params![goal_id, link.target_kind, link.target_id, project_id],
            )?;
        }
    }
    let now = now_iso();
    for (kind, id) in wanted {
        if existing_pairs.contains(&(kind.to_string(), id.clone())) {
            continue;
        }
        conn.execute(
            "INSERT OR IGNORE INTO project_goal_links
             (project_id, goal_id, target_kind, target_id, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![project_id, goal_id, kind, id, now],
        )?;
    }
    Ok(())
}

/// 读取目标并校验归属：跨项目一律 `Forbidden`（不回显对方项目数据）。
fn load_owned_goal(conn: &Connection, project_id: &str, goal_id: &str) -> AppResult<ProjectGoal> {
    let goal = load_goal_row(conn, goal_id)?
        .ok_or_else(|| AppError::NotFound("目标不存在或已删除".into()))?;
    let owner: String = conn.query_row(
        "SELECT project_id FROM project_goals WHERE id = ?1",
        params![goal_id],
        |r| r.get(0),
    )?;
    if owner != project_id {
        return Err(AppError::Forbidden("该目标不属于当前项目，拒绝操作".into()));
    }
    Ok(goal)
}

/// 校验父目标：必须同项目、不能自引用、不能形成环。
///
/// 环检测沿 `parent_id` 向上走祖先链；深度上限 [`MAX_GOAL_DEPTH`] 同时防止
/// 历史脏数据里的超长链把检查变成无界循环。
fn require_valid_parent(
    conn: &Connection,
    project_id: &str,
    goal_id: Option<&str>,
    parent_id: &str,
) -> AppResult<String> {
    let parent_id = parent_id.trim();
    if parent_id.is_empty() {
        return Err(AppError::Validation("父目标 ID 不能为空".into()));
    }
    if Some(parent_id) == goal_id {
        return Err(AppError::Validation("目标不能把自己设为父目标".into()));
    }
    let owner: Option<String> = conn
        .query_row(
            "SELECT project_id FROM project_goals WHERE id = ?1",
            params![parent_id],
            |r| r.get(0),
        )
        .optional()?;
    match owner.as_deref() {
        None => return Err(AppError::Validation("父目标不存在或已删除".into())),
        Some(owner) if owner != project_id => {
            return Err(AppError::Validation(
                "父目标不属于当前项目，无法建立父子关系".into(),
            ))
        }
        Some(_) => {}
    }
    // 沿祖先链上溯：若遇到自身即成环；visited 防止脏数据环把校验变成无界循环。
    let mut visited = std::collections::HashSet::new();
    let mut cursor = Some(parent_id.to_string());
    let mut depth = 0usize;
    while let Some(current) = cursor {
        if !visited.insert(current.clone()) {
            return Err(AppError::Validation(
                "父目标链存在循环（历史数据异常），已拒绝".into(),
            ));
        }
        if Some(current.as_str()) == goal_id {
            return Err(AppError::Validation(
                "父子关系会形成循环，已拒绝".into(),
            ));
        }
        depth += 1;
        if depth > MAX_GOAL_DEPTH {
            return Err(AppError::Validation(
                "目标层级过深（超过 16 层），已拒绝".into(),
            ));
        }
        cursor = conn
            .query_row(
                "SELECT parent_id, project_id FROM project_goals WHERE id = ?1",
                params![current],
                |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?
            .and_then(|(parent, owner)| {
                if owner == project_id {
                    parent
                } else {
                    Some("__foreign__".to_string())
                }
            });
        if cursor.as_deref() == Some("__foreign__") {
            // 祖先链上出现别的项目的行：脏数据，明确拒绝而不是继续上溯。
            return Err(AppError::Validation(
                "父目标链包含其他项目的目标（历史数据异常），已拒绝".into(),
            ));
        }
    }
    Ok(parent_id.to_string())
}

/// 读取目标当前归属的项目；行不存在时返回 `None`。
/// 用于级联删除时区分「已被级联删除」与「归属异常」。
fn row_owner(conn: &Connection, id: &str) -> AppResult<Option<String>> {
    let mut stmt = conn.prepare("SELECT project_id FROM project_goals WHERE id = ?1")?;
    let mut rows = stmt.query(params![id])?;
    match rows.next()? {
        Some(row) => Ok(Some(row.get(0)?)),
        None => Ok(None),
    }
}

/// 统计并返回将被级联删除的子目标 ID（不含自身）。
///
/// 三条硬约束（第二轮验收）：
/// 1. **限定当前项目**：子行 `project_id` 必须是当前项目；跨项目子行直接中止删除，
///    不允许借 `ON DELETE CASCADE` 误删别的项目的目标。
/// 2. **visited 集合**：历史脏数据里的环（A→B→A）不能无限展开，也不能重复计数。
/// 3. 逐层展开而不是依赖外键隐式行为：删除前必须能准确告知用户。
fn collect_descendants(
    conn: &Connection,
    project_id: &str,
    goal_id: &str,
) -> AppResult<Vec<String>> {
    let mut visited = std::collections::HashSet::new();
    visited.insert(goal_id.to_string());
    let mut frontier = vec![goal_id.to_string()];
    let mut descendants: Vec<String> = Vec::new();
    let mut depth = 0usize;
    while !frontier.is_empty() {
        depth += 1;
        if depth > MAX_GOAL_DEPTH {
            // 环已在 visited 里被截断；这里只防异常层级本身。
            return Err(AppError::Conflict(
                "目标层级超过上限，数据异常，已中止删除".into(),
            ));
        }
        let mut next = Vec::new();
        for parent in &frontier {
            let mut stmt = conn.prepare(
                "SELECT id, project_id FROM project_goals WHERE parent_id = ?1
                 ORDER BY sort_order, created_at",
            )?;
            let rows = stmt.query_map(params![parent], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?;
            for row in rows {
                let (child, owner) = row?;
                if owner != project_id {
                    return Err(AppError::Conflict(
                        "级联树中存在属于其他项目的子目标（历史数据异常），\
                         已中止删除，未删除任何目标"
                            .into(),
                    ));
                }
                if !visited.insert(child.clone()) {
                    // 环：已见过，跳过，既不重复计数也不会死循环。
                    continue;
                }
                descendants.push(child.clone());
                next.push(child);
            }
        }
        frontier = next;
    }
    Ok(descendants)
}

// ── 写入内核（调用方必须已在事务中）────────────────────────────────

pub fn create_goal_tx(
    conn: &Connection,
    project_id: &str,
    input: &GoalInput,
) -> AppResult<ProjectGoal> {
    require_writable_project(conn, project_id)?;
    let title = clean_text(&input.title, "目标标题", MAX_NAME, false)?;
    let note = clean_text(&input.note, "目标说明", MAX_DESCRIPTION, true)?;
    let kind = clean_enum(input.kind.as_deref().unwrap_or("goal"), "目标类型", GOAL_KINDS)?;
    let status = clean_enum(
        input.status.as_deref().unwrap_or("active"),
        "目标状态",
        GOAL_STATUSES,
    )?;
    let metric = clean_text(&input.metric, "衡量指标", MAX_SHORT_TEXT, true)?;
    let unit = clean_text(&input.unit, "指标单位", MAX_SHORT_TEXT, true)?;
    let target_value = clean_optional_number(input.target_value, "目标值")?;
    let priority = clean_enum(
        input.priority.as_deref().unwrap_or("P1"),
        "目标优先级",
        GOAL_PRIORITIES,
    )?;
    let target_date = clean_date(input.target_date.clone(), "目标日期")?;
    let current_value = clean_optional_number(input.current_value, "当前值")?;
    let lifecycle_stage_key =
        clean_stage_key(input.lifecycle_stage_key.as_deref().unwrap_or(""))?;
    let parent_id = match input.parent_id.as_deref() {
        Some(raw) if !raw.trim().is_empty() => {
            Some(require_valid_parent(conn, project_id, None, raw)?)
        }
        _ => None,
    };

    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM project_goals WHERE project_id = ?1",
        params![project_id],
        |r| r.get(0),
    )?;
    if total >= MAX_PROJECT_GOALS {
        return Err(AppError::Validation(format!(
            "项目目标数量已达上限（{MAX_PROJECT_GOALS}）"
        )));
    }

    let sort_order = match input.sort_order {
        Some(value) => value,
        None => conn.query_row(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM project_goals WHERE project_id = ?1",
            params![project_id],
            |r| r.get(0),
        )?,
    };

    let goal_id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    conn.execute(
        "INSERT INTO project_goals
         (id, project_id, parent_id, title, note, kind, metric, target_value, unit,
          status, sort_order, source, created_at, updated_at, revision,
          priority, target_date, current_value, lifecycle_stage_key)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'user', ?12, ?12, 1,
                 ?13, ?14, ?15, ?16)",
        params![
            goal_id,
            project_id,
            parent_id,
            title,
            note,
            kind,
            metric,
            target_value,
            unit,
            status,
            sort_order,
            now,
            priority,
            target_date,
            current_value,
            lifecycle_stage_key
        ],
    )?;
    replace_goal_links(
        conn,
        project_id,
        &goal_id,
        Some(&input.requirement_ids),
        Some(&input.item_ids),
    )?;
    append_project_event(
        conn,
        project_id,
        "goal_created",
        &format!("新增目标「{title}」"),
        serde_json::json!({
            "goalId": goal_id,
            "title": title,
            "parentId": parent_id,
            "priority": priority,
            "lifecycleStageKey": lifecycle_stage_key,
            "requirementLinks": input.requirement_ids.len(),
            "itemLinks": input.item_ids.len(),
        }),
    )?;
    load_goal_row(conn, &goal_id)?.ok_or_else(|| AppError::NotFound("目标写入后不可读".into()))
}

pub fn update_goal_tx(
    conn: &Connection,
    project_id: &str,
    goal_id: &str,
    patch: &GoalPatch,
) -> AppResult<ProjectGoal> {
    require_writable_project(conn, project_id)?;
    if patch.is_empty() {
        return Err(AppError::Validation("没有可更新的字段".into()));
    }
    let current = load_owned_goal(conn, project_id, goal_id)?;
    check_row_revision(conn, "project_goals", goal_id, patch.expected_revision)?;

    let title = match patch.title.as_deref() {
        Some(value) => clean_text(value, "目标标题", MAX_NAME, false)?,
        None => current.title.clone(),
    };
    let note = match patch.note.as_deref() {
        Some(value) => clean_text(value, "目标说明", MAX_DESCRIPTION, true)?,
        None => current.note.clone(),
    };
    let kind = match patch.kind.as_deref() {
        Some(value) => clean_enum(value, "目标类型", GOAL_KINDS)?,
        None => current.kind.clone(),
    };
    let status = match patch.status.as_deref() {
        Some(value) => clean_enum(value, "目标状态", GOAL_STATUSES)?,
        None => current.status.clone(),
    };
    let metric = match patch.metric.as_deref() {
        Some(value) => clean_text(value, "衡量指标", MAX_SHORT_TEXT, true)?,
        None => current.metric.clone(),
    };
    let unit = match patch.unit.as_deref() {
        Some(value) => clean_text(value, "指标单位", MAX_SHORT_TEXT, true)?,
        None => current.unit.clone(),
    };
    let target_value = match &patch.target_value {
        Some(value) => clean_optional_number(*value, "目标值")?,
        None => current.target_value,
    };
    let priority = match patch.priority.as_deref() {
        Some(value) => clean_enum(value, "目标优先级", GOAL_PRIORITIES)?,
        None => current.priority.clone(),
    };
    let target_date = match &patch.target_date {
        Some(value) => clean_date(value.clone(), "目标日期")?,
        None => current.target_date.clone(),
    };
    let current_value = match &patch.current_value {
        Some(value) => clean_optional_number(*value, "当前值")?,
        None => current.current_value,
    };
    let lifecycle_stage_key = match patch.lifecycle_stage_key.as_deref() {
        Some(value) => clean_stage_key(value)?,
        None => current.lifecycle_stage_key.clone(),
    };
    let parent_id = match &patch.parent_id {
        Some(Some(raw)) => Some(require_valid_parent(conn, project_id, Some(goal_id), raw)?),
        Some(None) => None,
        None => current.parent_id.clone(),
    };
    let sort_order = patch.sort_order.unwrap_or(current.sort_order);

    conn.execute(
        "UPDATE project_goals
         SET parent_id = ?2, title = ?3, note = ?4, kind = ?5, metric = ?6,
             target_value = ?7, unit = ?8, status = ?9, sort_order = ?10,
             updated_at = ?11, revision = revision + 1,
             priority = ?12, target_date = ?13, current_value = ?14, lifecycle_stage_key = ?15
         WHERE id = ?1",
        params![
            goal_id,
            parent_id,
            title,
            note,
            kind,
            metric,
            target_value,
            unit,
            status,
            sort_order,
            now_iso(),
            priority,
            target_date,
            current_value,
            lifecycle_stage_key
        ],
    )?;
    replace_goal_links(
        conn,
        project_id,
        goal_id,
        patch.requirement_ids.as_ref(),
        patch.item_ids.as_ref(),
    )?;
    append_project_event(
        conn,
        project_id,
        "goal_updated",
        &format!("修改目标「{title}」"),
        serde_json::json!({
            "goalId": goal_id,
            "fromStatus": current.status,
            "toStatus": status,
            "priority": priority,
            "targetDate": target_date,
            "lifecycleStageKey": lifecycle_stage_key,
        }),
    )?;
    load_goal_row(conn, goal_id)?.ok_or_else(|| AppError::NotFound("目标更新后不可读".into()))
}

pub fn delete_goal_tx(
    conn: &Connection,
    project_id: &str,
    goal_id: &str,
    expected_revision: i64,
) -> AppResult<GoalDeleteOutcome> {
    require_writable_project(conn, project_id)?;
    let goal = load_owned_goal(conn, project_id, goal_id)?;
    check_row_revision(conn, "project_goals", goal_id, expected_revision)?;

    // 先算出整棵级联树并校验归属：跨项目子行或异常环直接中止，不进入删除。
    let descendants = collect_descendants(conn, project_id, goal_id)?;
    let cascaded = descendants.len() as i64;

    // 明确按「子 → 父」逐个删除，每一条都带 project_id 守卫：
    // - 不依赖外键级联是否开启，返回的级联数量与实际一致；
    // - 即使历史数据异常，也不可能删掉别的项目的行。
    // 环数据（A 的父是 B、B 的父是 A）下，先删子目标会经外键级联把待删的自身一并带走，
    // 因此 rows==0 只有在「该行确实已不存在」时才允许，不能据此误判归属异常。
    for id in descendants.iter().rev() {
        let rows = conn.execute(
            "DELETE FROM project_goals WHERE id = ?1 AND project_id = ?2",
            params![id, project_id],
        )?;
        if rows == 0 {
            match row_owner(conn, id)? {
                // 已被本事务内的级联删除，计入 cascaded 总数，不重复删。
                None => continue,
                Some(owner) => {
                    return Err(AppError::Conflict(format!(
                        "级联删除过程中发现目标 {id} 归属异常（当前项目 {owner}），已回滚本次删除"
                    )));
                }
            }
        }
    }
    // `removed` 沿用既有契约：只表示**自身**这一行（子目标另行以 cascadedChildren 报告）。
    let rows = conn.execute(
        "DELETE FROM project_goals WHERE id = ?1 AND project_id = ?2",
        params![goal_id, project_id],
    )?;
    if rows != 1 {
        match row_owner(conn, goal_id)? {
            // 环数据下自身已被子目标的级联删除带走：结果上仍然是「自身 1 行已删除」。
            None => {}
            Some(owner) => {
                return Err(AppError::Conflict(format!(
                    "目标 {goal_id} 归属异常（当前项目 {owner}），已回滚本次删除"
                )));
            }
        }
    }
    // 删除后复核：整棵树（含自身）必须都不复存在，cascadedChildren 才可信。
    for id in descendants.iter().map(|s| s.as_str()).chain(std::iter::once(goal_id)) {
        if row_owner(conn, id)?.is_some() {
            return Err(AppError::Conflict(format!(
                "目标 {id} 未被删除，级联结果不完整，已回滚本次删除"
            )));
        }
    }
    let removed = 1i64;
    append_project_event(
        conn,
        project_id,
        "goal_deleted",
        &format!("删除目标「{}」及其 {cascaded} 个子目标", goal.title),
        serde_json::json!({
            "goalId": goal_id,
            "title": goal.title,
            "cascadedChildren": cascaded,
        }),
    )?;
    Ok(GoalDeleteOutcome {
        removed: removed as i64,
        cascaded_children: cascaded,
    })
}

// ── 对外服务入口 ────────────────────────────────────────────────────

pub fn create_goal(db: &Db, project_id: &str, input: GoalInput) -> AppResult<ProjectGoal> {
    db.with_transaction(|conn| create_goal_tx(conn, project_id, &input))
}

pub fn update_goal(
    db: &Db,
    project_id: &str,
    goal_id: &str,
    patch: GoalPatch,
) -> AppResult<ProjectGoal> {
    db.with_transaction(|conn| update_goal_tx(conn, project_id, goal_id, &patch))
}

pub fn delete_goal(
    db: &Db,
    project_id: &str,
    goal_id: &str,
    expected_revision: i64,
) -> AppResult<GoalDeleteOutcome> {
    db.with_transaction(|conn| delete_goal_tx(conn, project_id, goal_id, expected_revision))
}
