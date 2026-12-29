use super::*;
use serde_json::Value;
use std::collections::BTreeSet;

fn canonical(value: Value) -> Value {
    match value {
        Value::Object(values) => {
            let ordered: std::collections::BTreeMap<_, _> = values
                .into_iter()
                .map(|(key, value)| (key, canonical(value)))
                .collect();
            Value::Object(ordered.into_iter().collect())
        }
        Value::Array(values) => Value::Array(values.into_iter().map(canonical).collect()),
        other => other,
    }
}

/// 只对既有八条规则真实读取的结构字段取指纹，不持久化整个结构。
pub(super) fn structure_hash(data: &ContinuityData, rules: &[ContinuityObservationRule]) -> AppResult<String> {
    let mut normalized = canonical(serde_json::to_value(data)?);
    // 仅为依赖精度和历法的 v2 规则补充时钟字段。其他规则沿用原有指纹，旧观察仍可复核。
    if rules.iter().any(|rule| rule.id == interval_time::RULE && rule.version >= 2) {
        let clocks: std::collections::BTreeMap<_, _> = data.events.iter()
            .filter(|(_, event)| event.time_kind == "interval")
            .map(|(id, event)| (id, (&event.time_precision, &event.calendar_ref)))
            .collect();
        normalized["interval_clocks"] = serde_json::to_value(clocks)?;
    }
    if rules.iter().any(|rule| rule.id == interval_time::ORDER_RULE && rule.version >= 2) {
        let clocks: std::collections::BTreeMap<_, _> = data.relations.iter()
            .filter(|r| r.hard_constraint && matches!(r.relation_type.as_str(), "before" | "after"))
            .flat_map(|r| [&r.from_event_id, &r.to_event_id])
            .filter_map(|id| data.events.get(id).map(|e| (id, (&e.time_precision, &e.calendar_ref))))
            .collect();
        normalized["order_clocks"] = serde_json::to_value(clocks)?;
    }
    // 仅这些外层集合无序；scene_event_links 的二元组内部仍保留方向。
    for field in [
        "links",
        "relations",
        "presentations",
        "scene_event_links",
        "characters",
        "plotlines",
    ] {
        if let Some(Value::Array(values)) = normalized.get_mut(field) {
            values.sort_by_cached_key(Value::to_string);
        }
    }
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&normalized)?)
    ))
}

pub(super) fn chapter_baselines(
    conn: &Connection,
    project: &str,
    chapter_ids: &BTreeSet<String>,
) -> AppResult<Vec<ContinuityObservationChapterBaseline>> {
    let mut out = Vec::new();
    for id in chapter_ids {
        let row = conn
            .query_row(
                "SELECT content_sha256, CASE WHEN content_sha256 IS NULL THEN content ELSE '' END,
             updated_at FROM novel_active_chapters WHERE project_id=?1 AND id=?2",
                params![project, id],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()?;
        let (content_sha256, revision) =
            match row {
                Some((hash, content, updated)) => (
                    Some(hash.unwrap_or_else(|| {
                        crate::commands::novel_revisions::content_hash(&content)
                    })),
                    Some(crate::commands::novel_revisions::chapter_version(
                        conn, id, &updated,
                    )?),
                ),
                None => (None, None),
            };
        out.push(ContinuityObservationChapterBaseline {
            chapter_id: id.clone(),
            available: content_sha256.is_some(),
            content_sha256,
            revision,
        });
    }
    Ok(out)
}

pub(super) fn observed_chapters(
    data: &ContinuityData,
    scope_kind: &str,
    scope_id: Option<&str>,
    findings: &[NovelContinuityFinding],
) -> BTreeSet<String> {
    let mut ids = BTreeSet::new();
    let mut add_scene = |id: &str| {
        if let Some(scene) = data.scenes.get(id) {
            ids.insert(scene.chapter_id.clone());
        }
    };
    if scope_kind == "scene" {
        if let Some(id) = scope_id {
            add_scene(id);
        }
    }
    for finding in findings {
        if let Some(id) = finding.scope_scene_id.as_deref() {
            add_scene(id);
        }
        if finding.target_type == "scene" {
            add_scene(&finding.target_id);
        }
        for evidence in &finding.evidence {
            if evidence.ref_type == "scene" {
                add_scene(&evidence.ref_id);
            }
        }
    }
    if scope_kind == "chapter" {
        if let Some(id) = scope_id {
            ids.insert(id.into());
        }
    }
    for finding in findings {
        if let Some(id) = &finding.scope_chapter_id {
            ids.insert(id.clone());
        }
        if finding.target_type == "chapter" {
            ids.insert(finding.target_id.clone());
        }
        for evidence in &finding.evidence {
            if evidence.ref_type == "chapter" {
                ids.insert(evidence.ref_id.clone());
            }
        }
        if event_scope_rule(&finding.rule_id) {
            let events=std::iter::once(finding.target_id.as_str()).chain(
                finding.evidence.iter().filter(|e| e.ref_type=="timeline_event").map(|e| e.ref_id.as_str()));
            for event_id in events {
                if let Some(positions)=data.event_positions.get(event_id) {
                    ids.extend(positions.iter().map(|(chapter,_)| chapter.clone()));
                }
            }
        }
    }
    ids
}

pub(super) fn require_current_baseline(
    conn: &Connection,
    project: &str,
    baseline: &ContinuityObservationBaseline,
    data: &ContinuityData,
) -> AppResult<()> {
    if baseline.version != 1
        || baseline.rules.is_empty()
        || !matches!(
            baseline.coverage.as_str(),
            "structured_rules" | "ai_suggestion"
        )
    {
        return Err(AppError::Validation(
            "连续性观察基线版本或检查覆盖无效".into(),
        ));
    }
    scope_name(data, &baseline.scope_kind, baseline.scope_id.as_deref())?;
    for rule in &baseline.rules {
        let valid = if baseline.coverage == "ai_suggestion" {
            rule.id == AI_RULE_ID && rule.version == AI_RULE_VERSION
        } else {
            rule_def(&rule.id).is_some_and(|current| current.version == rule.version)
        };
        if !valid {
            return Err(AppError::Conflict(
                "检查规则已变化，请重新检查后复核".into(),
            ));
        }
    }
    let ids = baseline
        .chapters
        .iter()
        .map(|row| row.chapter_id.clone())
        .collect();
    if structure_hash(data, &baseline.rules)? != baseline.structure_sha256
        || chapter_baselines(conn, project, &ids)? != baseline.chapters
    {
        return Err(AppError::Conflict(
            "正文或结构事实已变化，请重新检查后复核".into(),
        ));
    }
    Ok(())
}
