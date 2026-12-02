//! 备份测试分片 02/06。

use super::*;

    #[test]
    fn novel_workspace_project_roundtrips_in_full_and_quick_backup() {
        use crate::commands::novel_story_planning::{
            node_plotlines_set_impl, outline_node_save_impl, plotline_save_impl,
            story_brief_save_impl, story_planning_snapshot_impl, NovelOutlineNodeDraft,
            NovelPlotlineDraft, NovelStoryBriefDraft,
        };
        use crate::commands::novel_timeline_scene::{
            event_presentation_save_impl, scene_links_set_impl, scene_planning_snapshot_impl,
            scene_save_impl, timeline_event_links_set_impl, timeline_event_save_impl,
            timeline_relation_save_impl, timeline_snapshot_impl, NovelEventLinkDraft,
            NovelEventPresentationDraft, NovelSceneLinkDraft, NovelScenePlanDraft,
            NovelTimelineEventDraft, NovelTimelineRelationDraft,
        };
        use crate::commands::novel_arcs_threads::{
            character_arc_node_save_impl, character_arc_save_impl, character_arc_snapshot_impl,
            relation_stage_save_impl, story_thread_links_set_impl, story_thread_save_impl,
            story_thread_snapshot_impl, NovelCharacterArcDraft, NovelCharacterArcNodeDraft,
            NovelRelationStageDraft, NovelStoryThreadDraft, NovelStoryThreadLinkDraft,
        };
        use crate::commands::novel_revisions::{
            review_issue_save_impl, review_round_save_impl, revision_create_impl,
            NovelManuscriptRevisionDraft, NovelReviewIssueDraft, NovelReviewRoundDraft,
        };
        use crate::commands::novel_workspace::novel_character_relation_save_impl;
        use crate::commands::project_workspace::{
            novel_chapter_get_impl, novel_chapter_list_impl, novel_chapter_save_content_impl,
            novel_chapter_save_impl, novel_volume_list_impl, novel_volume_save_impl,
            workspace_instance_get_impl, workspace_instance_save_impl, workspace_item_list_impl,
            workspace_item_save_impl, workspace_project_list_impl, workspace_project_save_impl,
            workspace_task_link_add_impl, workspace_task_link_list_impl,
        };

        let db = memdb();
        let now = now_iso();
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO tasks (id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at)
                 VALUES ('t-novel','写第一章','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();

        let project = workspace_project_save_impl(
            &db,
            None,
            "小说备份".into(),
            "novel".into(),
            Some("C:/novel".into()),
            None,
            Some("简介".into()),
        )
        .unwrap();
        workspace_instance_save_impl(
            &db,
            &project.id,
            "items".into(),
            Some(
                r#"{"version":1,"moduleOrder":["items","overview"],"hiddenModules":[],"activeModule":"items"}"#
                    .into(),
            ),
        )
        .unwrap();
        workspace_item_save_impl(
            &db,
            None,
            project.id.clone(),
            None,
            "第一章".into(),
            Some("chapter".into()),
            Some("doing".into()),
            Some(0),
            Some(r#"{"words":1200}"#.into()),
        )
        .unwrap();
        workspace_task_link_add_impl(&db, &project.id, "t-novel").unwrap();

        // B1（v58）：卷/章与正文也必须随备份完整往返。
        let volume = novel_volume_save_impl(
            &db,
            None,
            project.id.clone(),
            "第一卷".into(),
            None,
        )
        .unwrap();
        let chapter = novel_chapter_save_impl(
            &db,
            None,
            project.id.clone(),
            Some(volume.id.clone()),
            "第一章".into(),
            None,
        )
        .unwrap();
        let raw = "第一章正文\n第二段。";
        novel_chapter_save_content_impl(&db, &chapter.id, raw.to_string()).unwrap();

        // v102：企划、两层大纲、剧情线与节点关联也必须随备份往返，
        // 并验证节点父链与章节弱引用在恢复后仍然成立。
        story_brief_save_impl(
            &db,
            &project.id,
            NovelStoryBriefDraft {
                title: "长夜企划".into(),
                genre: vec!["奇幻".into()],
                audience: "青少年".into(),
                premise: "失忆少年寻找名字".into(),
                logline: String::new(),
                theme: String::new(),
                synopsis: String::new(),
                tone: String::new(),
                pov_strategy: String::new(),
                tense: String::new(),
                planned_deadline: Some("2027-06-30".into()),
                constraints: vec!["不写穿越".into()],
                status: "active".into(),
            },
        )
        .unwrap();
        let outline_root = outline_node_save_impl(
            &db,
            &project.id,
            None,
            NovelOutlineNodeDraft {
                parent_id: None,
                node_kind: "act".into(),
                title: "第一幕".into(),
                summary: String::new(),
                status: "planned".into(),
                target_chapter_id: None,
                sort_order: 0,
            },
        )
        .unwrap();
        let outline_child = outline_node_save_impl(
            &db,
            &project.id,
            None,
            NovelOutlineNodeDraft {
                parent_id: Some(outline_root.id.clone()),
                node_kind: "chapter_ref".into(),
                title: "第一章计划".into(),
                summary: "开场".into(),
                status: "drafting".into(),
                target_chapter_id: Some(chapter.id.clone()),
                sort_order: 0,
            },
        )
        .unwrap();
        let plotline = plotline_save_impl(
            &db,
            &project.id,
            None,
            NovelPlotlineDraft {
                name: "寻名主线".into(),
                kind: "main".into(),
                core_question: "他能找回名字吗？".into(),
                summary: String::new(),
                status: "active".into(),
                sort_order: 0,
            },
        )
        .unwrap();
        assert_eq!(
            node_plotlines_set_impl(
                &db,
                &project.id,
                &outline_child.id,
                vec![plotline.id.clone()],
            )
            .unwrap()
            .len(),
            1
        );

        // v103：时间线事件、锚点、硬关系、事件关联、叙事呈现与场景计划
        // 都必须随备份往返；恢复顺序必须保证章节先于场景、场景先于呈现。
        let event_absolute = timeline_event_save_impl(
            &db,
            &project.id,
            None,
            NovelTimelineEventDraft {
                title: "城门开战".into(),
                summary: "北门失守".into(),
                time_kind: "absolute".into(),
                start_value: "第一年冬".into(),
                end_value: String::new(),
                time_precision: "year".into(),
                calendar_ref: "北境历".into(),
                relative_anchor_event_id: None,
                relative_offset: String::new(),
                location_id: None,
                status: "confirmed".into(),
            },
        )
        .unwrap();
        let event_relative = timeline_event_save_impl(
            &db,
            &project.id,
            None,
            NovelTimelineEventDraft {
                title: "撤离渡口".into(),
                summary: "战后第三天".into(),
                time_kind: "relative".into(),
                start_value: String::new(),
                end_value: String::new(),
                time_precision: "day".into(),
                calendar_ref: String::new(),
                relative_anchor_event_id: Some(event_absolute.id.clone()),
                relative_offset: "三天后".into(),
                location_id: None,
                status: "planned".into(),
            },
        )
        .unwrap();
        timeline_relation_save_impl(
            &db,
            &project.id,
            None,
            NovelTimelineRelationDraft {
                from_event_id: event_absolute.id.clone(),
                to_event_id: event_relative.id.clone(),
                relation_type: "before".into(),
                hard_constraint: true,
                note: "撤离发生在城破之后".into(),
            },
        )
        .unwrap();
        assert_eq!(
            timeline_event_links_set_impl(
                &db,
                &project.id,
                &event_absolute.id,
                vec![NovelEventLinkDraft {
                    entity_type: "plotline".into(),
                    entity_id: plotline.id.clone(),
                    role: "主线转折".into(),
                    note: String::new(),
                }],
            )
            .unwrap()
            .len(),
            1
        );
        let scene_one = scene_save_impl(
            &db,
            &project.id,
            None,
            NovelScenePlanDraft {
                chapter_id: chapter.id.clone(),
                title: "北门夜战".into(),
                summary: "守军溃散".into(),
                sort_order: 0,
                scene_goal: "让主角失去退路".into(),
                conflict: "守门与逃生".into(),
                outcome: "城门失守".into(),
                pov_character_id: None,
                location_id: None,
                story_time_ref: "第一年冬".into(),
                target_word_count: 1500,
                emotional_start: "紧张".into(),
                emotional_end: "绝望".into(),
                status: "drafting".into(),
            },
        )
        .unwrap();
        scene_save_impl(
            &db,
            &project.id,
            None,
            NovelScenePlanDraft {
                chapter_id: chapter.id.clone(),
                title: "渡口余波".into(),
                summary: "撤离后的沉默".into(),
                sort_order: 1,
                scene_goal: "埋下归乡动机".into(),
                conflict: "去与留".into(),
                outcome: "决定南下".into(),
                pov_character_id: None,
                location_id: None,
                story_time_ref: "城破三天后".into(),
                target_word_count: 1200,
                emotional_start: "麻木".into(),
                emotional_end: "决意".into(),
                status: "planned".into(),
            },
        )
        .unwrap();
        assert_eq!(
            scene_links_set_impl(
                &db,
                &project.id,
                &scene_one.id,
                vec![
                    NovelSceneLinkDraft {
                        entity_type: "plotline".into(),
                        entity_id: plotline.id.clone(),
                        role: "主场景".into(),
                        note: String::new(),
                    },
                    NovelSceneLinkDraft {
                        entity_type: "timeline_event".into(),
                        entity_id: event_absolute.id.clone(),
                        role: String::new(),
                        note: String::new(),
                    },
                ],
            )
            .unwrap()
            .len(),
            2
        );
        event_presentation_save_impl(
            &db,
            &project.id,
            None,
            NovelEventPresentationDraft {
                event_id: event_absolute.id.clone(),
                chapter_id: chapter.id.clone(),
                scene_id: Some(scene_one.id.clone()),
                presentation_order: 0,
                presentation_mode: "present".into(),
                disclosure_level: "full".into(),
                note: String::new(),
            },
        )
        .unwrap();
        event_presentation_save_impl(
            &db,
            &project.id,
            None,
            NovelEventPresentationDraft {
                event_id: event_relative.id.clone(),
                chapter_id: chapter.id.clone(),
                scene_id: None,
                presentation_order: 1,
                presentation_mode: "flashback".into(),
                disclosure_level: "hint".into(),
                note: "读者先看到余波".into(),
            },
        )
        .unwrap();

        // v106：人物弧光/节点、关系阶段、Story Thread/关联/状态历史。
        // 关系阶段依赖关系主表的新复合唯一键；恢复顺序必须人物/关系先于阶段。
        db.with_conn(|conn| {
            let now = now_iso();
            for (id, name) in [("char-backup-a", "沈砚"), ("char-backup-b", "陆青")] {
                conn.execute(
                    "INSERT INTO novel_characters
                        (id, project_id, name, aliases, intro, appearance, background, motivation,
                         faction, status, notes, tags, sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, '', '', '', '', '', '', 'active', '', '[]', 0, ?4, ?4)",
                    rusqlite::params![id, project.id, name, now],
                )?;
            }
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
        let arc = character_arc_save_impl(
            &db,
            &project.id,
            None,
            NovelCharacterArcDraft {
                character_id: "char-backup-a".into(),
                title: "守城者".into(),
                premise: "从逃避到承担".into(),
                initial_belief: "不出头就能活".into(),
                initial_goal: "守住渡口".into(),
                inner_flaw: "把沉默当成安全".into(),
                key_challenge: "公开选择".into(),
                final_state: "主动守城".into(),
                status: "in_progress".into(),
                sort_order: 0,
            },
        )
        .unwrap();
        character_arc_node_save_impl(
            &db,
            &project.id,
            &arc.id,
            None,
            NovelCharacterArcNodeDraft {
                title: "拒绝出城".into(),
                node_kind: "turn".into(),
                description: "第一次选择".into(),
                chapter_id: Some(chapter.id.clone()),
                scene_id: Some(scene_one.id.clone()),
                timeline_event_id: Some(event_absolute.id.clone()),
                outline_node_id: Some(outline_child.id.clone()),
                sort_order: 0,
            },
        )
        .unwrap();
        let relation = novel_character_relation_save_impl(
            &db,
            None,
            project.id.clone(),
            "char-backup-a".into(),
            "char-backup-b".into(),
            "friend".into(),
            "同乡".into(),
        )
        .unwrap();
        relation_stage_save_impl(
            &db,
            &project.id,
            &relation.id,
            None,
            NovelRelationStageDraft {
                label: "并肩守城".into(),
                relation_type: "friend".into(),
                change_reason: "共同守城".into(),
                chapter_id: Some(chapter.id.clone()),
                scene_id: Some(scene_one.id.clone()),
                start_event_id: Some(event_absolute.id.clone()),
                end_event_id: None,
                effective_from: "第一年冬".into(),
                effective_to: String::new(),
                is_current: true,
                sort_order: 0,
            },
        )
        .unwrap();
        let thread = story_thread_save_impl(
            &db,
            &project.id,
            None,
            NovelStoryThreadDraft {
                thread_kind: "foreshadow".into(),
                title: "城门的断箭".into(),
                description: "第一章埋下".into(),
                status: "planted".into(),
                importance: 4,
                expected_payoff: "终章城门回收".into(),
                actual_payoff: String::new(),
                status_reason: String::new(),
            },
        )
        .unwrap();
        assert_eq!(
            story_thread_links_set_impl(
                &db,
                &project.id,
                &thread.id,
                vec![
                    NovelStoryThreadLinkDraft {
                        role: "setup".into(),
                        target_type: "chapter".into(),
                        target_id: chapter.id.clone(),
                        note: String::new(),
                    },
                    NovelStoryThreadLinkDraft {
                        role: "expected_payoff".into(),
                        target_type: "chapter".into(),
                        target_id: chapter.id.clone(),
                        note: String::new(),
                    },
                    NovelStoryThreadLinkDraft {
                        role: "actual_payoff".into(),
                        target_type: "scene".into(),
                        target_id: scene_one.id.clone(),
                        note: String::new(),
                    },
                    NovelStoryThreadLinkDraft {
                        role: "related".into(),
                        target_type: "plotline".into(),
                        target_id: plotline.id.clone(),
                        note: String::new(),
                    },
                ],
            )
            .unwrap()
            .len(),
            4
        );
        story_thread_save_impl(
            &db,
            &project.id,
            Some(thread.id.clone()),
            NovelStoryThreadDraft {
                thread_kind: "foreshadow".into(),
                title: "城门的断箭".into(),
                description: "第一章埋下".into(),
                status: "partially_resolved".into(),
                importance: 4,
                expected_payoff: "终章城门回收".into(),
                actual_payoff: "只找到半截".into(),
                status_reason: "第二章找到断箭".into(),
            },
        )
        .unwrap();

        // v107：正文快照、审校轮次、问题与状态历史也必须随全量/快速备份往返。
        let revision = revision_create_impl(
            &db,
            &project.id,
            &chapter.id,
            NovelManuscriptRevisionDraft {
                source: "manual".into(),
                note: "第一章定稿".into(),
            },
        )
        .unwrap();
        let round = review_round_save_impl(
            &db,
            &project.id,
            None,
            NovelReviewRoundDraft {
                name: "备份审校轮".into(),
                goal: "检查连续性".into(),
                scope_kind: "chapter".into(),
                scope_volume_id: None,
                scope_chapter_id: Some(chapter.id.clone()),
                scope_scene_id: None,
                dimensions: vec!["结构".into()],
                status: "planned".into(),
            },
        )
        .unwrap();
        review_issue_save_impl(
            &db,
            &project.id,
            None,
            NovelReviewIssueDraft {
                round_id: round.id.clone(),
                issue_type: "continuity".into(),
                severity: "high".into(),
                title: "断箭位置前后不一致".into(),
                description: "第一章在城门，第二章变成渡口".into(),
                status: "open".into(),
                chapter_id: Some(chapter.id.clone()),
                scene_id: Some(scene_one.id.clone()),
                revision_id: Some(revision.id.clone()),
                evidence: "第一章正文".into(),
                suggested_action: "统一为城门".into(),
                source: "human".into(),
                source_detail: String::new(),
                status_reason: String::new(),
            },
        )
        .unwrap();

        for kind in [BackupKind::Full, BackupKind::Quick] {
            let (_, read, dir) = write_then_read(&db, kind);
            for (table, expected) in [
                ("workspace_projects", 1),
                ("workspace_instances", 1),
                ("workspace_items", 1),
                ("workspace_task_links", 1),
                ("novel_volumes", 1),
                ("novel_chapters", 1),
                ("novel_story_briefs", 1),
                ("novel_outline_nodes", 2),
                ("novel_plotlines", 1),
                ("novel_outline_node_plotlines", 1),
                ("novel_scene_plans", 2),
                ("novel_scene_links", 2),
                ("novel_timeline_events", 2),
                ("novel_timeline_event_links", 1),
                ("novel_timeline_event_relations", 1),
                ("novel_event_presentations", 2),
                ("novel_character_arcs", 1),
                ("novel_character_arc_nodes", 1),
                ("novel_relation_stages", 1),
                ("novel_story_threads", 1),
                ("novel_story_thread_links", 4),
                ("novel_story_thread_status_history", 2),
                ("novel_manuscript_revisions", 1),
                ("novel_review_rounds", 1),
                ("novel_review_issues", 1),
                ("novel_review_issue_history", 1),
            ] {
                assert_eq!(
                    spilled_rows(&read, table).len(),
                    expected,
                    "{:?} 备份缺少 novel 项目数据（{}）",
                    kind,
                    table
                );
            }

            let dst = memdb();
            import_read(&dst, &read).unwrap();
            let restored = workspace_project_list_impl(&dst, None).unwrap();
            assert_eq!(restored.len(), 1, "{:?} 恢复后项目丢失", kind);
            assert_eq!(restored[0].kind, "novel", "{:?} 恢复后类型必须仍是 novel", kind);
            assert_eq!(restored[0].name, "小说备份");
            assert_eq!(restored[0].note, "简介");
            assert_eq!(restored[0].item_count, 1);
            assert_eq!(restored[0].task_link_count, 1);

            let instance = workspace_instance_get_impl(&dst, &restored[0].id).unwrap();
            assert_eq!(instance.active_module, "items", "布局与当前模块必须还原");
            assert_eq!(workspace_item_list_impl(&dst, &restored[0].id).unwrap().len(), 1);
            assert_eq!(
                workspace_task_link_list_impl(&dst, &restored[0].id).unwrap().len(),
                1,
                "{:?} 恢复后任务关联丢失",
                kind
            );

            // B1：卷/章 meta 与正文逐字还原（恢复顺序必须卷先于章）。
            let restored_volumes = novel_volume_list_impl(&dst, &restored[0].id).unwrap();
            assert_eq!(restored_volumes.len(), 1, "{:?} 恢复后卷丢失", kind);
            assert_eq!(restored_volumes[0].title, "第一卷");
            let restored_chapters = novel_chapter_list_impl(&dst, &restored[0].id).unwrap();
            assert_eq!(restored_chapters.len(), 1, "{:?} 恢复后章节丢失", kind);
            assert_eq!(restored_chapters[0].title, "第一章");
            assert_eq!(
                restored_chapters[0].volume_id.as_deref(),
                Some(restored_volumes[0].id.as_str()),
                "{:?} 恢复后章节与卷的关系丢失",
                kind
            );
            let restored_chapter = novel_chapter_get_impl(&dst, &restored_chapters[0].id).unwrap();
            assert_eq!(restored_chapter.content, raw, "{:?} 恢复后正文不得改变", kind);
            assert_eq!(restored_chapter.summary.word_count, 9, "{:?} 字数必须还原", kind);

            // v102：故事规划快照完整恢复，父子关系与章节弱引用不丢。
            let planning = story_planning_snapshot_impl(&dst, &restored[0].id).unwrap();
            let restored_brief = planning.brief.expect("恢复后企划丢失");
            assert_eq!(restored_brief.title, "长夜企划");
            assert_eq!(restored_brief.genre, vec!["奇幻"]);
            assert_eq!(
                restored_brief.planned_deadline.as_deref(),
                Some("2027-06-30")
            );
            assert_eq!(planning.nodes.len(), 2, "{:?} 恢复后大纲节点丢失", kind);
            let restored_root = planning
                .nodes
                .iter()
                .find(|node| node.title == "第一幕")
                .expect("恢复后顶层节点丢失");
            assert_eq!(restored_root.parent_id, None);
            let restored_child = planning
                .nodes
                .iter()
                .find(|node| node.title == "第一章计划")
                .expect("恢复后子节点丢失");
            assert_eq!(
                restored_child.parent_id.as_deref(),
                Some(restored_root.id.as_str()),
                "{:?} 恢复后大纲父链丢失",
                kind
            );
            assert_eq!(
                restored_child.target_chapter_id.as_deref(),
                Some(restored_chapters[0].id.as_str()),
                "{:?} 恢复后章节弱引用丢失",
                kind
            );
            assert_eq!(planning.plotlines.len(), 1, "{:?} 恢复后剧情线丢失", kind);
            assert_eq!(planning.plotlines[0].name, "寻名主线");
            assert_eq!(
                planning.node_plotlines.len(),
                1,
                "{:?} 恢复后节点/剧情线关联丢失",
                kind
            );
            assert_eq!(
                planning.node_plotlines[0].plotline_id.as_str(),
                planning.plotlines[0].id.as_str()
            );

            // v103：时间线锚点、硬关系、事件关联与叙事呈现逐项还原。
            let timeline = timeline_snapshot_impl(&dst, &restored[0].id).unwrap();
            assert_eq!(timeline.events.len(), 2, "{:?} 恢复后时间事件丢失", kind);
            let restored_absolute = timeline
                .events
                .iter()
                .find(|event| event.title == "城门开战")
                .expect("恢复后绝对时间事件丢失");
            assert_eq!(restored_absolute.start_value, "第一年冬");
            assert_eq!(restored_absolute.calendar_ref, "北境历");
            let restored_relative = timeline
                .events
                .iter()
                .find(|event| event.title == "撤离渡口")
                .expect("恢复后相对时间事件丢失");
            assert_eq!(
                restored_relative
                    .relative_anchor_event_id
                    .as_deref(),
                Some(restored_absolute.id.as_str()),
                "{:?} 恢复后相对锚点丢失",
                kind
            );
            assert_eq!(restored_relative.relative_offset, "三天后");
            assert_eq!(
                timeline.relations.len(),
                1,
                "{:?} 恢复后事件关系丢失",
                kind
            );
            assert_eq!(timeline.relations[0].relation_type, "before");
            assert!(timeline.relations[0].hard_constraint);
            assert_eq!(
                timeline.event_links.len(),
                1,
                "{:?} 恢复后事件关联丢失",
                kind
            );
            assert_eq!(timeline.event_links[0].entity_id, plotline.id);
            assert_eq!(
                timeline.presentations.len(),
                2,
                "{:?} 恢复后叙事呈现丢失",
                kind
            );
            // 故事时间与叙事顺序是独立字段：呈现顺序为 1 的事件仍可早于/晚于任意故事时间。
            let flashback = timeline
                .presentations
                .iter()
                .find(|item| item.presentation_order == 1)
                .expect("恢复后闪回呈现丢失");
            assert_eq!(flashback.presentation_mode, "flashback");
            assert_eq!(flashback.disclosure_level, "hint");

            let scenes = scene_planning_snapshot_impl(&dst, &restored[0].id).unwrap();
            assert_eq!(scenes.scenes.len(), 2, "{:?} 恢复后场景丢失", kind);
            assert_eq!(scenes.links.len(), 2, "{:?} 恢复后场景关联丢失", kind);
            let restored_scene = scenes
                .scenes
                .iter()
                .find(|scene| scene.title == "北门夜战")
                .expect("恢复后场景丢失");
            assert_eq!(restored_scene.sort_order, 0);
            assert_eq!(restored_scene.target_word_count, 1500);
            assert_eq!(
                restored_scene.chapter_id.as_str(),
                restored_chapters[0].id.as_str(),
                "{:?} 恢复后场景章节归属丢失",
                kind
            );
            let present = timeline
                .presentations
                .iter()
                .find(|item| item.presentation_order == 0)
                .expect("恢复后顺叙呈现丢失");
            assert_eq!(
                present.scene_id.as_deref(),
                Some(restored_scene.id.as_str()),
                "{:?} 恢复后呈现的场景引用丢失",
                kind
            );

            // v106：弧光/节点、关系阶段、Story Thread 关联与状态历史逐项还原。
            let arcs = character_arc_snapshot_impl(&dst, &restored[0].id).unwrap();
            assert_eq!(arcs.arcs.len(), 1, "{:?} 恢复后人物弧光丢失", kind);
            let restored_arc = &arcs.arcs[0];
            assert_eq!(restored_arc.title, "守城者");
            assert_eq!(restored_arc.character_name, "沈砚");
            assert_eq!(restored_arc.status, "in_progress");
            assert_eq!(arcs.nodes.len(), 1, "{:?} 恢复后弧光节点丢失", kind);
            let restored_node = &arcs.nodes[0];
            assert_eq!(restored_node.title, "拒绝出城");
            assert_eq!(
                restored_node.chapter_id.as_deref(),
                Some(restored_chapters[0].id.as_str()),
                "{:?} 恢复后弧光节点章节引用丢失",
                kind
            );
            assert_eq!(
                restored_node.scene_id.as_deref(),
                Some(restored_scene.id.as_str()),
                "{:?} 恢复后弧光节点场景引用丢失",
                kind
            );
            assert_eq!(arcs.relation_stages.len(), 1, "{:?} 恢复后关系阶段丢失", kind);
            let restored_stage = &arcs.relation_stages[0];
            assert_eq!(restored_stage.label, "并肩守城");
            assert_eq!(restored_stage.from_name, "沈砚");
            assert_eq!(restored_stage.to_name, "陆青");
            assert!(restored_stage.is_current);
            assert_eq!(
                restored_stage.start_event_id.as_deref(),
                Some(restored_absolute.id.as_str()),
                "{:?} 恢复后关系阶段事件引用丢失",
                kind
            );

            let threads = story_thread_snapshot_impl(&dst, &restored[0].id).unwrap();
            assert_eq!(threads.threads.len(), 1, "{:?} 恢复后 Story Thread 丢失", kind);
            let restored_thread = &threads.threads[0];
            assert_eq!(restored_thread.title, "城门的断箭");
            assert_eq!(restored_thread.status, "partially_resolved");
            assert_eq!(restored_thread.importance, 4);
            assert_eq!(threads.links.len(), 4, "{:?} 恢复后 Thread 关联丢失", kind);
            let actual = threads
                .links
                .iter()
                .find(|link| link.role == "actual_payoff")
                .expect("恢复后实际回收关联丢失");
            assert_eq!(actual.target_type, "scene");
            assert_eq!(actual.target_name, "北门夜战");
            assert!(!actual.invalid);
            assert_eq!(
                threads.status_history.len(),
                2,
                "{:?} 恢复后状态历史丢失",
                kind
            );
            let last_status = threads
                .status_history
                .iter()
                .max_by_key(|entry| entry.changed_at.clone())
                .expect("恢复后最新状态历史丢失");
            assert_eq!(last_status.from_status, "planted");
            assert_eq!(last_status.to_status, "partially_resolved");
            assert_eq!(last_status.reason, "第二章找到断箭");
            std::fs::remove_dir_all(dir).ok();
        }
    }
