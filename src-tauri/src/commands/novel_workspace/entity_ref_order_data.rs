//! 完整排序分组连接内核心，保持既有500项单次上限与分组校验。
use super::*;

#[allow(clippy::too_many_arguments)]
pub fn entity_ref_reorder_data_in_conn(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
    entity_type: &str,
    entity_kind: Option<&str>,
    ordered_ref_ids: &[String],
) -> AppResult<Vec<NovelEntityRef>> {
    let project_id = project_id.trim().to_string();
    let chapter_id = chapter_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    if chapter_id.is_empty() {
        return Err(AppError::Validation("章节不能为空".into()));
    }
    let entity_type = validate_enum(entity_type, "实体类型", ENTITY_TYPES)?;
    let entity_kind = match entity_type.as_str() {
        "worldview" => {
            let raw = entity_kind.map(|v| v.trim()).unwrap_or("");
            if raw.is_empty() {
                return Err(AppError::Validation(
                    "世界观引用重排必须指定设定类型".into(),
                ));
            }
            Some(validate_enum(raw, "世界观设定类型", WORLDVIEW_KINDS)?)
        }
        _ => {
            // 人物组不接受 kind：传了就说明调用方把分组口径理解错了，宁可直接拒绝。
            if entity_kind.map(|v| !v.trim().is_empty()).unwrap_or(false) {
                return Err(AppError::Validation("人物引用重排不使用设定类型".into()));
            }
            None
        }
    };

    let mut ids: Vec<String> = Vec::with_capacity(ordered_ref_ids.len());
    for raw in ordered_ref_ids {
        let id = raw.trim().to_string();
        if id.is_empty() {
            return Err(AppError::Validation("排序列表包含空引用 ID".into()));
        }
        if ids.contains(&id) {
            return Err(AppError::Validation("排序列表包含重复引用 ID".into()));
        }
        ids.push(id);
    }
    if ids.is_empty() {
        return Err(AppError::Validation("排序列表不能为空".into()));
    }
    if ids.len() > MAX_REF_GROUP {
        return Err(AppError::Validation(format!(
            "单个排序分组最多 {MAX_REF_GROUP} 条引用"
        )));
    }

    let group_label = ref_group_label(&entity_type, entity_kind.as_deref());

    ensure_novel_project(conn, &project_id, true)?;
    if owner_of_chapter(conn, &chapter_id)? != project_id {
        return Err(AppError::Validation("章节不属于当前项目".into()));
    }

    // 以数据库为唯一事实：先读出该分组现有成员，再与请求逐项比对。
    let existing = read_ref_group(
        conn,
        &project_id,
        &chapter_id,
        &entity_type,
        entity_kind.as_deref(),
    )?;
    if existing.len() != ids.len() {
        return Err(AppError::Validation(format!(
            "{group_label}排序请求缺少或多出成员（当前 {} 条，请求 {} 条）",
            existing.len(),
            ids.len()
        )));
    }
    for id in &ids {
        if !existing.iter().any(|row| &row.id == id) {
            return Err(AppError::Validation(format!(
                "引用不属于{group_label}，排序请求被拒绝"
            )));
        }
    }

    // 逐行复核归属：防止历史脏数据/伪造 ID 绕过上面的集合比对。
    for (index, id) in ids.iter().enumerate() {
        let scope: Option<(String, String, String, String)> = conn
            .query_row(
                "SELECT project_id, chapter_id, entity_type, entity_id
                     FROM novel_entity_refs WHERE id = ?1",
                params![id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()?;
        let Some((ref_project, ref_chapter, ref_type, ref_entity)) = scope else {
            return Err(AppError::NotFound("引用不存在或已被删除".into()));
        };
        if ref_project != project_id {
            return Err(AppError::Validation("引用不属于当前项目".into()));
        }
        if ref_chapter != chapter_id {
            return Err(AppError::Validation("引用不属于当前章节".into()));
        }
        if ref_type != entity_type {
            return Err(AppError::Validation("引用实体类型不一致".into()));
        }
        if let Some(kind) = entity_kind.as_deref() {
            let actual = kind_of_worldview(conn, &ref_entity)?;
            if actual != kind {
                return Err(AppError::Validation(format!(
                    "引用设定类型与{group_label}不一致"
                )));
            }
        }
        // 引用行与实体归属必须完全一致：项目 A 的引用不能指向项目 B 的人物/设定，
        // 否则重排会成功写入一批“悬空且跨项目”的引用，破坏项目数据边界。
        // 这里逐行复核实体存在性与 owner，和上面的 kind 校验互补。
        match ref_type.as_str() {
            "character" => {
                let owner = owner_of_character(conn, &ref_entity)?;
                if owner != project_id {
                    return Err(AppError::Validation(format!(
                        "引用指向的人物属于其他项目，{group_label}排序请求被拒绝"
                    )));
                }
            }
            "worldview" => {
                let owner = owner_of_worldview(conn, &ref_entity)?;
                if owner != project_id {
                    return Err(AppError::Validation(format!(
                        "引用指向的设定属于其他项目，{group_label}排序请求被拒绝"
                    )));
                }
            }
            _ => {
                return Err(AppError::Validation("引用实体类型不一致".into()));
            }
        }
        // 连续排序值：0..n-1，不留空洞，供前端按组直接展示。
        conn.execute(
            "UPDATE novel_entity_refs SET sort_order = ?2 WHERE id = ?1 AND project_id = ?3",
            params![id, index as i64, project_id],
        )?;
    }
    // 事务内读回：返回值就是提交后的真实顺序，前端不需要再发一次读取请求。
    read_ref_group(
        conn,
        &project_id,
        &chapter_id,
        &entity_type,
        entity_kind.as_deref(),
    )
}
