//! 确定性/启发式规则候选构建。

use super::*;

pub(crate) struct Candidate {
    pub(crate) rule_id: String,
    pub(crate) rule_version: i64,
    pub(crate) rule_title: String,
    pub(crate) source: String,
    pub(crate) severity: String,
    pub(crate) confidence: f64,
    pub(crate) title: String,
    pub(crate) explanation: String,
    pub(crate) target_type: String,
    pub(crate) target_id: String,
    pub(crate) target_label: String,
    pub(crate) scope_chapter_id: Option<String>,
    pub(crate) scope_scene_id: Option<String>,
    pub(crate) fingerprint: String,
    pub(crate) evidence: Vec<NovelContinuityEvidenceDraft>,
}

pub(crate) fn evidence(
    ref_type: &str,
    ref_id: &str,
    role: &str,
    label: &str,
    excerpt: &str,
) -> NovelContinuityEvidenceDraft {
    NovelContinuityEvidenceDraft {
        ref_type: ref_type.into(),
        ref_id: ref_id.into(),
        role: role.into(),
        label: label.into(),
        excerpt: short_excerpt(excerpt),
    }
}

pub(crate) fn candidate(
    rule: &RuleDef,
    title: String,
    explanation: String,
    target_type: &str,
    target_id: &str,
    target_label: String,
    scope_chapter_id: Option<String>,
    scope_scene_id: Option<String>,
    dedupe_key: &str,
    evidence: Vec<NovelContinuityEvidenceDraft>,
) -> Candidate {
    Candidate {
        rule_id: rule.id.into(),
        rule_version: rule.version,
        rule_title: rule.title.into(),
        source: rule.source.into(),
        severity: rule.severity.into(),
        confidence: rule.confidence,
        title,
        explanation,
        target_type: target_type.into(),
        target_id: target_id.into(),
        target_label,
        scope_chapter_id,
        scope_scene_id,
        fingerprint: fingerprint(rule.id, target_type, target_id, dedupe_key),
        evidence,
    }
}

pub(crate) fn build_candidates(data: &ContinuityData, selected: &[&RuleDef]) -> Vec<Candidate> {
    let selected_ids: HashSet<&str> = selected.iter().map(|rule| rule.id).collect();
    let mut out = Vec::new();

    if selected_ids.contains("thread.resolved_without_actual") {
        let rule = rule_def("thread.resolved_without_actual").unwrap();
        for (thread_id, thread) in &data.threads {
            if thread.status != "resolved" {
                continue;
            }
            let has_actual = data.links.iter().any(|link| {
                link.thread_id == *thread_id
                    && link.role == "actual_payoff"
                    && data.thread_link_valid(link)
            });
            if has_actual {
                continue;
            }
            let mut refs = vec![evidence("thread", thread_id, "thread", &thread.title, "")];
            if let Some(link) = data
                .links
                .iter()
                .find(|link| link.thread_id == *thread_id && link.role == "actual_payoff")
            {
                refs.push(evidence(
                    "thread_link",
                    &link.id,
                    "actual_payoff",
                    "实际回收关联（目标已失效）",
                    "",
                ));
            }
            out.push(candidate(
                rule,
                format!("线索「{}」已标记回收但没有实际位置", thread.title),
                "Story Thread 状态为 resolved，但没有指向现存章节/场景/有效的实际回收关联。该状态与可定位证据不一致，需要作者补充位置或调整状态。".into(),
                "thread",
                thread_id,
                thread.title.clone(),
                None,
                None,
                "",
                refs,
            ));
        }
    }

    if selected_ids.contains("thread.expected_position_reached") {
        let rule = rule_def("thread.expected_position_reached").unwrap();
        for (thread_id, thread) in &data.threads {
            if matches!(thread.status.as_str(), "resolved" | "abandoned") {
                continue;
            }
            for link in data.links.iter().filter(|link| {
                link.thread_id == *thread_id
                    && link.role == "expected_payoff"
                    && data.thread_link_valid(link)
            }) {
                let (label, chapter_scope, scene_scope, reached) = match link.target_type.as_str() {
                    "chapter" => {
                        let chapter = data.chapters.get(&link.target_id);
                        (
                            chapter.map(|value| value.title.clone()).unwrap_or_default(),
                            Some(link.target_id.clone()),
                            None,
                            chapter.is_some_and(|value| value.words > 0),
                        )
                    }
                    "scene" => {
                        let scene = data.scenes.get(&link.target_id);
                        (
                            scene.map(|value| value.title.clone()).unwrap_or_default(),
                            scene.map(|value| value.chapter_id.clone()),
                            Some(link.target_id.clone()),
                            scene.is_some_and(|value| {
                                matches!(value.status.as_str(), "written" | "revised")
                            }),
                        )
                    }
                    _ => continue,
                };
                if !reached {
                    continue;
                }
                let mut refs = vec![evidence("thread", thread_id, "thread", &thread.title, "")];
                refs.push(evidence(
                    link.target_type.as_str(),
                    &link.target_id,
                    "expected_payoff",
                    &label,
                    "",
                ));
                out.push(candidate(
                    rule,
                    format!(
                        "预期回收位置「{}」已有正文，但线索仍为 {}",
                        if label.is_empty() {
                            &link.target_id
                        } else {
                            &label
                        },
                        thread.status
                    ),
                    "预期回收位置已经出现正文或场景已写出，Story Thread 仍处于未回收状态。可能是有意留待后文，也可能是状态未更新；请检查是否需要更新状态。".into(),
                    "thread",
                    thread_id,
                    thread.title.clone(),
                    chapter_scope,
                    scene_scope,
                    &format!("{}:{}", link.target_type, link.target_id),
                    refs,
                ));
            }
        }
    }

    if selected_ids.contains("thread.no_setup_position") {
        let rule = rule_def("thread.no_setup_position").unwrap();
        for (thread_id, thread) in &data.threads {
            if matches!(thread.status.as_str(), "resolved" | "abandoned") {
                continue;
            }
            let has_setup = data.links.iter().any(|link| {
                link.thread_id == *thread_id && link.role == "setup" && data.thread_link_valid(link)
            });
            if has_setup {
                continue;
            }
            out.push(candidate(
                rule,
                format!("线索「{}」没有设置位置", thread.title),
                "该条目仍处于未回收状态，但没有任何现存且可定位的 setup 关联。建议补充设置章节、场景或可追踪对象，或确认它是待规划条目。".into(),
                "thread",
                thread_id,
                thread.title.clone(),
                None,
                None,
                "",
                vec![evidence("thread", thread_id, "thread", &thread.title, "")],
            ));
        }
    }

    if selected_ids.contains("timeline.interval_end_before_start") {
        let rule = rule_def("timeline.interval_end_before_start").unwrap();
        for (event_id, event) in &data.events {
            if event.time_kind != "interval" {
                continue;
            }
            let Some(start) = parse_time_key(&event.start_value) else {
                continue;
            };
            let Some(end) = parse_time_key(&event.end_value) else {
                continue;
            };
            if end >= start {
                continue;
            }
            out.push(candidate(
                rule,
                format!("事件「{}」的时间区间倒置", event.title),
                format!(
                    "事件为区间时间，开始「{}」晚于结束「{}」。故事时间区间不成立；请确认是录入方向错误还是有意表达异常时间。",
                    event.start_value, event.end_value
                ),
                "timeline_event",
                event_id,
                event.title.clone(),
                data.chapter_scope_for_event(event_id),
                None,
                "",
                vec![evidence(
                    "timeline_event",
                    event_id,
                    "target",
                    &event.title,
                    &format!("{} → {}", event.start_value, event.end_value),
                )],
            ));
        }
    }

    if selected_ids.contains("timeline.hard_order_violation") {
        let rule = rule_def("timeline.hard_order_violation").unwrap();
        for relation in &data.relations {
            if !relation.hard_constraint
                || !matches!(relation.relation_type.as_str(), "before" | "after")
            {
                continue;
            }
            let Some(from) = data.events.get(&relation.from_event_id) else {
                continue;
            };
            let Some(to) = data.events.get(&relation.to_event_id) else {
                continue;
            };
            if !matches!(from.time_kind.as_str(), "absolute" | "interval")
                || !matches!(to.time_kind.as_str(), "absolute" | "interval")
            {
                continue;
            }
            let Some(from_start) = parse_time_key(&from.start_value) else {
                continue;
            };
            let Some(to_start) = parse_time_key(&to.start_value) else {
                continue;
            };
            let violated = if relation.relation_type == "before" {
                from_start >= to_start
            } else {
                from_start <= to_start
            };
            if !violated {
                continue;
            }
            out.push(candidate(
                rule,
                format!(
                    "硬约束「{}」与事件绝对时间冲突",
                    match relation.relation_type.as_str() {
                        "before" => "发生于之前",
                        "after" => "发生于之后",
                        _ => "顺序",
                    }
                ),
                format!(
                    "关系要求「{}」{}「{}」，但起始时间分别为「{}」和「{}」，与硬约束方向不一致。",
                    from.title,
                    if relation.relation_type == "before" {
                        "早于"
                    } else {
                        "晚于"
                    },
                    to.title,
                    from.start_value,
                    to.start_value
                ),
                "timeline_event",
                &relation.to_event_id,
                to.title.clone(),
                data.chapter_scope_for_event(&relation.to_event_id)
                    .or_else(|| data.chapter_scope_for_event(&relation.from_event_id)),
                None,
                &relation.id,
                vec![
                    evidence(
                        "timeline_relation",
                        &relation.id,
                        "relation",
                        "硬约束关系",
                        &relation.relation_type,
                    ),
                    evidence(
                        "timeline_event",
                        &relation.from_event_id,
                        "from_event",
                        &from.title,
                        &from.start_value,
                    ),
                    evidence(
                        "timeline_event",
                        &relation.to_event_id,
                        "to_event",
                        &to.title,
                        &to.start_value,
                    ),
                ],
            ));
        }
    }

    if selected_ids.contains("scene.event_location_conflict") {
        let rule = rule_def("scene.event_location_conflict").unwrap();
        for (scene_id, event_id) in &data.scene_event_links {
            let Some(scene) = data.scenes.get(scene_id) else {
                continue;
            };
            let Some(event) = data.events.get(event_id) else {
                continue;
            };
            let (Some(scene_location), Some(event_location)) =
                (scene.location_id.as_deref(), event.location_id.as_deref())
            else {
                continue;
            };
            if scene_location == event_location {
                continue;
            }
            let scene_location_name = data
                .locations
                .get(scene_location)
                .cloned()
                .unwrap_or_else(|| scene_location.to_string());
            let event_location_name = data
                .locations
                .get(event_location)
                .cloned()
                .unwrap_or_else(|| event_location.to_string());
            out.push(candidate(
                rule,
                format!(
                    "场景「{}」与事件「{}」的地点不一致",
                    scene.title, event.title
                ),
                format!(
                    "场景地点为「{}」，关联事件地点为「{}」。同一场景是否真的跨越两个地点需要作者确认；这是可能冲突，不是自动裁决。",
                    scene_location_name, event_location_name
                ),
                "scene",
                scene_id,
                scene.title.clone(),
                Some(scene.chapter_id.clone()),
                Some(scene_id.clone()),
                &format!("{scene_id}:{event_id}"),
                vec![
                    evidence(
                        "scene",
                        scene_id,
                        "scene",
                        &scene.title,
                        &scene_location_name,
                    ),
                    evidence(
                        "timeline_event",
                        event_id,
                        "event",
                        &event.title,
                        &event_location_name,
                    ),
                    evidence(
                        "worldview",
                        scene_location,
                        "scene_location",
                        &scene_location_name,
                        "",
                    ),
                    evidence(
                        "worldview",
                        event_location,
                        "event_location",
                        &event_location_name,
                        "",
                    ),
                ],
            ));
        }
    }

    if selected_ids.contains("presentation.scene_event_not_linked") {
        let rule = rule_def("presentation.scene_event_not_linked").unwrap();
        for presentation in &data.presentations {
            let Some(scene_id) = presentation.scene_id.as_deref() else {
                continue;
            };
            let Some(scene) = data.scenes.get(scene_id) else {
                continue;
            };
            let Some(event) = data.events.get(&presentation.event_id) else {
                continue;
            };
            if data
                .scene_event_links
                .contains(&(scene_id.to_string(), presentation.event_id.clone()))
            {
                continue;
            }
            out.push(candidate(
                rule,
                format!(
                    "呈现场景「{}」未关联事件「{}」",
                    scene.title, event.title
                ),
                "叙事呈现记录指向该场景，但场景关联列表没有这个事件。两条记录对同一场景的描述不一致，建议补齐关联或调整呈现场景。".into(),
                "presentation",
                &presentation.id,
                format!("事件《{}》在场景《{}》的呈现", event.title, scene.title),
                Some(presentation.chapter_id.clone()),
                Some(scene_id.to_string()),
                &presentation.id,
                vec![
                    evidence(
                        "presentation",
                        &presentation.id,
                        "presentation",
                        "叙事呈现",
                        "",
                    ),
                    evidence("scene", scene_id, "scene", &scene.title, ""),
                    evidence(
                        "timeline_event",
                        &presentation.event_id,
                        "event",
                        &event.title,
                        "",
                    ),
                ],
            ));
        }
    }

    if selected_ids.contains("event.relative_anchor_missing") {
        let rule = rule_def("event.relative_anchor_missing").unwrap();
        for (event_id, event) in &data.events {
            if event.time_kind == "relative" && event.relative_anchor_event_id.is_none() {
                out.push(candidate(
                    rule,
                    format!("事件「{}」的相对时间没有锚点", event.title),
                    "事件声明为相对时间，但锚点事件为空。相对偏移无法定位；请补充锚点或改为未知/绝对时间。".into(),
                    "timeline_event",
                    event_id,
                    event.title.clone(),
                    data.chapter_scope_for_event(event_id),
                    None,
                    "",
                    vec![evidence(
                        "timeline_event",
                        event_id,
                        "target",
                        &event.title,
                        "",
                    )],
                ));
            }
        }
    }

    out
}
