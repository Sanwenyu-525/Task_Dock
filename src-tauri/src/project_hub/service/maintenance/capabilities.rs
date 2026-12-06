//! 项目能力需求的正式维护（v126）。
//!
//! 严格区分两张表（`docs/project-hub/13-项目管理业务闭环规范.md` §2）：
//!
//! - `project_capabilities`：**全局能力定义**，跨项目共享（`UNIQUE(name, category)`）。
//! - `project_capability_requirements`：**项目 × 能力**的需求关系（`UNIQUE(project_id, capability_id)`）。
//!
//! 硬约束：
//! 1. 删除需求**不删**能力定义（其他项目可能正在引用）。
//! 2. 删除需求时在同一事务内清理本项目的**私有**资源关联
//!    （`scope='project' AND project_id=?`）；`scope='global'` 的共享关联保留，
//!    它对其他项目可见。
//! 3. 任何写操作校验需求行归属当前项目，跨项目 → `Forbidden`。
//! 4. **不改** `project_capabilities.mastery`：掌握度是全局属性，
//!    本项目不得污染其他项目视图。

use super::*;

// ── 输入 ────────────────────────────────────────────────────────────

/// 创建能力需求：描述「能力定义 + 需求关系」。
///
/// 能力定义按 `(name, category)` 复用既有行（与 `creation/plan.rs` 同一实现），
/// 不存在才新建。
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityRequirementInput {
    pub name: String,
    #[serde(default = "default_capability_category")]
    pub category: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_necessity")]
    pub necessity: String,
    #[serde(default = "default_target_level")]
    pub target_level: String,
    /// 评估等级；`None` = 尚未评估（与 `unknown` 语义不同）。
    pub assessment_level: Option<String>,
    /// `open` / `resolved` / `waived`；缺省 `open`。
    pub status: Option<String>,
    #[serde(default)]
    pub impact: String,
    #[serde(default)]
    pub alternative: String,
    /// 所属阶段；`None` = 全项目需求。
    pub phase_id: Option<String>,
    pub sort_order: Option<i64>,
}

/// 需求补丁。`capabilityId` **不在补丁里**：换能力 = 删除旧需求 + 新建需求，
/// 避免资源关联跟着错位。
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityRequirementPatch {
    pub expected_revision: i64,
    pub necessity: Option<String>,
    pub target_level: Option<String>,
    /// 三态：`None` = 保持；`Some(None)` = 置为未评估；`Some(Some(v))` = 设置。
    #[serde(default, deserialize_with = "double_option")]
    pub assessment_level: Option<Option<String>>,
    pub status: Option<String>,
    pub impact: Option<String>,
    pub alternative: Option<String>,
    /// 三态：`None` = 保持；`Some(None)` = 置为全项目需求。
    #[serde(default, deserialize_with = "double_option")]
    pub phase_id: Option<Option<String>>,
    pub sort_order: Option<i64>,
}

impl CapabilityRequirementPatch {
    fn is_empty(&self) -> bool {
        self.necessity.is_none()
            && self.target_level.is_none()
            && self.assessment_level.is_none()
            && self.status.is_none()
            && self.impact.is_none()
            && self.alternative.is_none()
            && self.phase_id.is_none()
            && self.sort_order.is_none()
    }
}

/// 删除结果：如实返回被清理的本项目私有资源关联数。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityRequirementDeleteOutcome {
    pub removed: i64,
    /// 被清理的**本项目私有**关联数；共享关联（`scope='global'`）不在其中。
    pub removed_project_links: i64,
    /// 能力定义是否仍存在（恒为 true：能力库是共享资产，绝不随需求删除）。
    pub capability_definition_kept: bool,
}

fn double_option<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

// ── 读取 ────────────────────────────────────────────────────────────

/// 读取需求行（含能力定义字段），供写后回读与归属校验。
fn load_requirement_row(
    conn: &Connection,
    requirement_id: &str,
) -> AppResult<Option<ProjectCapabilityRequirement>> {
    conn.query_row(
        "SELECT r.id, c.id, c.name, c.category, c.description, c.mastery,
                r.necessity, r.target_level, r.assessment_level, r.status, r.impact,
                r.alternative, r.phase_id,
                (SELECT COUNT(*) FROM capability_resource_links l
                  WHERE l.capability_id = c.id
                    AND (l.project_id = r.project_id OR l.scope = 'global')),
                (SELECT COUNT(*) FROM capability_resource_links l
                  WHERE l.capability_id = c.id AND l.availability = 'available'
                    AND (l.project_id = r.project_id OR l.scope = 'global')),
                (SELECT COUNT(*) FROM capability_resource_links l
                  WHERE l.capability_id = c.id AND l.last_checked_at IS NOT NULL
                    AND (l.project_id = r.project_id OR l.scope = 'global')),
                r.revision
         FROM project_capability_requirements r
         JOIN project_capabilities c ON c.id = r.capability_id
         WHERE r.id = ?1",
        params![requirement_id],
        |r| {
            Ok(ProjectCapabilityRequirement {
                id: r.get(0)?,
                capability_id: r.get(1)?,
                name: r.get(2)?,
                category: r.get(3)?,
                description: r.get(4)?,
                mastery: r.get(5)?,
                necessity: r.get(6)?,
                target_level: r.get(7)?,
                assessment_level: r.get(8)?,
                status: r.get(9)?,
                impact: r.get(10)?,
                alternative: r.get(11)?,
                phase_id: r.get(12)?,
                resource_count: r.get(13)?,
                available_resource_count: r.get(14)?,
                verified_resource_count: r.get(15)?,
                revision: r.get(16)?,
                capability_reused: false,
            })
        },
    )
    .optional()
    .map_err(AppError::from)
}

/// 读取需求并校验归属当前项目。
fn load_owned_requirement(
    conn: &Connection,
    project_id: &str,
    requirement_id: &str,
) -> AppResult<ProjectCapabilityRequirement> {
    let requirement = load_requirement_row(conn, requirement_id)?
        .ok_or_else(|| AppError::NotFound("能力需求不存在或已删除".into()))?;
    let owner: String = conn.query_row(
        "SELECT project_id FROM project_capability_requirements WHERE id = ?1",
        params![requirement_id],
        |r| r.get(0),
    )?;
    if owner != project_id {
        return Err(AppError::Forbidden(
            "该能力需求不属于当前项目，拒绝操作".into(),
        ));
    }
    Ok(requirement)
}

// ── 写入内核 ────────────────────────────────────────────────────────

pub fn create_capability_requirement_tx(
    conn: &Connection,
    project_id: &str,
    input: &CapabilityRequirementInput,
) -> AppResult<ProjectCapabilityRequirement> {
    require_writable_project(conn, project_id)?;
    let name = clean_text(&input.name, "能力名称", MAX_NAME, false)?;
    let category = clean_enum(&input.category, "能力分类", CAPABILITY_CATEGORIES)?;
    let description = clean_text(&input.description, "能力说明", MAX_DESCRIPTION, true)?;
    let necessity = clean_enum(&input.necessity, "能力必要性", NECESSITIES)?;
    let target_level = clean_enum(&input.target_level, "目标能力水平", LEVELS)?;
    let assessment_level = match input.assessment_level.as_deref() {
        Some(value) if !value.trim().is_empty() => {
            Some(clean_enum(value, "当前评估等级", LEVELS)?)
        }
        _ => None,
    };
    let status = clean_enum(
        input.status.as_deref().unwrap_or("open"),
        "能力需求状态",
        REQUIREMENT_STATUSES,
    )?;
    let impact = clean_text(&input.impact, "能力影响", MAX_DESCRIPTION, true)?;
    let alternative = clean_text(&input.alternative, "替代方案", MAX_DESCRIPTION, true)?;
    let phase_id = require_phase_in_project(conn, project_id, input.phase_id.as_deref())?;

    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM project_capability_requirements WHERE project_id = ?1",
        params![project_id],
        |r| r.get(0),
    )?;
    if total >= MAX_PROJECT_REQUIREMENTS {
        return Err(AppError::Validation(format!(
            "项目能力需求数量已达上限（{MAX_PROJECT_REQUIREMENTS}）"
        )));
    }

    let now = now_iso();
    // 能力定义按 (name, category) 复用既有行；不存在才新建。
    //
    // 共享定义的语义：既有行的说明是**全局事实**，不能被某个项目的输入静默覆盖
    // （旧的 `INSERT OR IGNORE` 会把用户输入直接丢掉）。因此：
    // - 复用且输入的说明为空 / 与现有说明一致 → 正常复用；
    // - 复用时输入了不同说明 → `Validation` 并回显现有说明，让用户明确选择；
    // - 只有新建定义时，输入说明才会写入。
    let existing_definition: Option<(String, String)> = conn
        .query_row(
            "SELECT id, description FROM project_capabilities
             WHERE name = ?1 AND category = ?2",
            params![name, category],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?;
    let (capability_id, capability_reused) = match existing_definition {
        Some((existing_id, existing_description)) => {
            if !description.is_empty() && description != existing_description {
                return Err(AppError::Validation(format!(
                    "能力定义「{name}」（{category}）已存在，其说明为共享定义：\
                     「{existing_description}」。本次输入的说明不会覆盖它；\
                     如需复用请留空说明或填写相同内容"
                )));
            }
            (existing_id, true)
        }
        None => {
            let new_id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO project_capabilities
                 (id, name, category, description, mastery, mastery_note, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 'unknown', '', ?5, ?5)",
                params![new_id, name, category, description, now],
            )?;
            (new_id, false)
        }
    };

    // 同一 (project_id, capability_id) 只能有一条需求；命中唯一约束要显式报冲突。
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM project_capability_requirements
             WHERE project_id = ?1 AND capability_id = ?2",
            params![project_id, capability_id],
            |r| r.get(0),
        )
        .optional()?;
    if existing.is_some() {
        return Err(AppError::Conflict(format!(
            "本项目已存在能力需求「{name}」（{category}），不能重复创建"
        )));
    }

    let sort_order = match input.sort_order {
        Some(value) => value,
        None => conn.query_row(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM project_capability_requirements
             WHERE project_id = ?1",
            params![project_id],
            |r| r.get(0),
        )?,
    };

    let requirement_id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO project_capability_requirements
         (id, project_id, capability_id, phase_id, necessity, target_level,
          assessment_level, status, impact, alternative, source, sort_order,
          created_at, updated_at, revision)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'user', ?11, ?12, ?12, 1)",
        params![
            requirement_id,
            project_id,
            capability_id,
            phase_id,
            necessity,
            target_level,
            assessment_level,
            status,
            impact,
            alternative,
            sort_order,
            now
        ],
    )?;
    append_project_event(
        conn,
        project_id,
        "capability_requirement_created",
        &format!("新增能力需求「{name}」"),
        serde_json::json!({
            "requirementId": requirement_id,
            "capabilityId": capability_id,
            "name": name,
            "category": category,
            "capabilityReused": capability_reused,
        }),
    )?;
    let mut row = load_requirement_row(conn, &requirement_id)?
        .ok_or_else(|| AppError::NotFound("能力需求写入后不可读".into()))?;
    // 只有创建结果需要告诉调用方「是否复用」：界面据此如实说明，而不是假装写入了新说明。
    row.capability_reused = capability_reused;
    Ok(row)
}

pub fn update_capability_requirement_tx(
    conn: &Connection,
    project_id: &str,
    requirement_id: &str,
    patch: &CapabilityRequirementPatch,
) -> AppResult<ProjectCapabilityRequirement> {
    require_writable_project(conn, project_id)?;
    if patch.is_empty() {
        return Err(AppError::Validation("没有可更新的字段".into()));
    }
    let current = load_owned_requirement(conn, project_id, requirement_id)?;
    check_row_revision(
        conn,
        "project_capability_requirements",
        requirement_id,
        patch.expected_revision,
    )?;

    let necessity = match patch.necessity.as_deref() {
        Some(value) => clean_enum(value, "能力必要性", NECESSITIES)?,
        None => current.necessity.clone(),
    };
    let target_level = match patch.target_level.as_deref() {
        Some(value) => clean_enum(value, "目标能力水平", LEVELS)?,
        None => current.target_level.clone(),
    };
    let assessment_level = match &patch.assessment_level {
        Some(Some(value)) => Some(clean_enum(value, "当前评估等级", LEVELS)?),
        Some(None) => None,
        None => current.assessment_level.clone(),
    };
    let status = match patch.status.as_deref() {
        Some(value) => clean_enum(value, "能力需求状态", REQUIREMENT_STATUSES)?,
        None => current.status.clone(),
    };
    let impact = match patch.impact.as_deref() {
        Some(value) => clean_text(value, "能力影响", MAX_DESCRIPTION, true)?,
        None => current.impact.clone(),
    };
    let alternative = match patch.alternative.as_deref() {
        Some(value) => clean_text(value, "替代方案", MAX_DESCRIPTION, true)?,
        None => current.alternative.clone(),
    };
    let phase_id = match &patch.phase_id {
        Some(Some(raw)) => require_phase_in_project(conn, project_id, Some(raw.as_str()))?,
        Some(None) => None,
        None => current.phase_id.clone(),
    };
    // 读模型不暴露 sort_order（排序由 SQL 决定），这里单独读当前值再合并补丁。
    let current_sort_order: i64 = conn.query_row(
        "SELECT sort_order FROM project_capability_requirements WHERE id = ?1",
        params![requirement_id],
        |r| r.get(0),
    )?;
    let sort_order = patch.sort_order.unwrap_or(current_sort_order);

    conn.execute(
        "UPDATE project_capability_requirements
         SET phase_id = ?2, necessity = ?3, target_level = ?4, assessment_level = ?5,
             status = ?6, impact = ?7, alternative = ?8, sort_order = ?9,
             updated_at = ?10, revision = revision + 1
         WHERE id = ?1",
        params![
            requirement_id,
            phase_id,
            necessity,
            target_level,
            assessment_level,
            status,
            impact,
            alternative,
            sort_order,
            now_iso()
        ],
    )?;
    append_project_event(
        conn,
        project_id,
        "capability_requirement_updated",
        &format!("修改能力需求「{}」", current.name),
        serde_json::json!({
            "requirementId": requirement_id,
            "capabilityId": current.capability_id,
            "fromNecessity": current.necessity,
            "toNecessity": necessity,
            "fromAssessment": current.assessment_level,
            "toAssessment": assessment_level,
        }),
    )?;
    load_requirement_row(conn, requirement_id)?
        .ok_or_else(|| AppError::NotFound("能力需求更新后不可读".into()))
}

/// 删除能力需求：只删需求关系与本项目私有关联，**绝不**删除能力定义与资源本体。
pub fn delete_capability_requirement_tx(
    conn: &Connection,
    project_id: &str,
    requirement_id: &str,
    expected_revision: i64,
) -> AppResult<CapabilityRequirementDeleteOutcome> {
    require_writable_project(conn, project_id)?;
    let requirement = load_owned_requirement(conn, project_id, requirement_id)?;
    check_row_revision(
        conn,
        "project_capability_requirements",
        requirement_id,
        expected_revision,
    )?;

    // 只清理本项目**私有**关联；`scope='global'` 的共享关联对其他项目可见，必须保留。
    let removed_links = conn.execute(
        "DELETE FROM capability_resource_links
         WHERE project_id = ?1 AND capability_id = ?2 AND scope = 'project'",
        params![project_id, requirement.capability_id],
    )?;
    let removed = conn.execute(
        "DELETE FROM project_capability_requirements WHERE id = ?1 AND project_id = ?2",
        params![requirement_id, project_id],
    )?;

    // 能力定义必须仍在：这是本函数的核心不变量，写完立刻核实而不是假定。
    let definition_kept: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM project_capabilities WHERE id = ?1)",
        params![requirement.capability_id],
        |r| r.get(0),
    )?;
    if !definition_kept {
        return Err(AppError::Conflict(
            "能力定义意外缺失，已回滚本次删除".into(),
        ));
    }

    append_project_event(
        conn,
        project_id,
        "capability_requirement_deleted",
        &format!("删除能力需求「{}」（能力定义与共享资源保留）", requirement.name),
        serde_json::json!({
            "requirementId": requirement_id,
            "capabilityId": requirement.capability_id,
            "name": requirement.name,
            "removedProjectLinks": removed_links,
        }),
    )?;
    Ok(CapabilityRequirementDeleteOutcome {
        removed: removed as i64,
        removed_project_links: removed_links as i64,
        capability_definition_kept: definition_kept,
    })
}

// ── 对外服务入口 ────────────────────────────────────────────────────

pub fn create_capability_requirement(
    db: &Db,
    project_id: &str,
    input: CapabilityRequirementInput,
) -> AppResult<ProjectCapabilityRequirement> {
    db.with_transaction(|conn| create_capability_requirement_tx(conn, project_id, &input))
}

pub fn update_capability_requirement(
    db: &Db,
    project_id: &str,
    requirement_id: &str,
    patch: CapabilityRequirementPatch,
) -> AppResult<ProjectCapabilityRequirement> {
    db.with_transaction(|conn| {
        update_capability_requirement_tx(conn, project_id, requirement_id, &patch)
    })
}

pub fn delete_capability_requirement(
    db: &Db,
    project_id: &str,
    requirement_id: &str,
    expected_revision: i64,
) -> AppResult<CapabilityRequirementDeleteOutcome> {
    db.with_transaction(|conn| {
        delete_capability_requirement_tx(conn, project_id, requirement_id, expected_revision)
    })
}
