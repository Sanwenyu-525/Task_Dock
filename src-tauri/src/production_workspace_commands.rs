//! 专业工作空间的桌面 IPC 在编译期并入统一的 Tauri handler。

macro_rules! with_production_workspace_commands {
    ($($other:tt)*) => {
        tauri::generate_handler![
            commands::novel_candidates::novel_candidate_get,
            commands::novel_candidates::novel_candidate_save,
            commands::novel_candidates::novel_candidate_adopt,
            commands::novel_exports_ipc::novel_export_create,
            commands::novel_exports_ipc::novel_export_list,
            commands::novel_exports_ipc::novel_export_get,
            commands::novel_exports_ipc::novel_export_open,
            // 游戏 G1（v60）：引擎识别 / 资源 / 构建 / 测试
            commands::game_workspace::game_project_detect,
            commands::game_workspace::game_project_facts_get,
            commands::game_workspace::game_project_facts_save,
            commands::game_workspace::game_asset_list,
            commands::game_workspace::game_asset_save,
            commands::game_workspace::game_asset_relocate,
            commands::game_workspace::game_asset_delete,
            commands::game_workspace::game_build_list,
            commands::game_workspace::game_build_save,
            commands::game_workspace::game_build_delete,
            commands::game_workspace::game_test_list,
            commands::game_workspace::game_test_save,
            commands::game_workspace::game_test_delete,
            // 游戏项目中枢摘要
            commands::game_workspace::game_overview_stats,
            commands::game_workspace::game_lifecycle_get,
            commands::game_workspace::game_lifecycle_apply,
            commands::game_workspace::game_lifecycle_history,
            // AI 漫剧 C1（v61）：剧集 / 分镜 / 角色 / 场景 / 素材版本
            commands::comic_workspace::comic_episode_list,
            commands::comic_workspace::comic_episode_get,
            commands::comic_workspace::comic_episode_production_check,
            commands::comic_workspace::comic_episode_save,
            commands::comic_workspace::comic_episode_delete,
            commands::comic_workspace::comic_episode_reorder,
            commands::comic_workspace::comic_shot_list,
            commands::comic_workspace::comic_shot_get,
            commands::comic_workspace::comic_shot_save,
            commands::comic_workspace::comic_shot_delete,
            commands::comic_workspace::comic_shot_reorder,
            commands::comic_workspace::comic_character_list,
            commands::comic_workspace::comic_character_save,
            commands::comic_workspace::comic_character_delete,
            commands::comic_workspace::comic_scene_list,
            commands::comic_workspace::comic_scene_save,
            commands::comic_workspace::comic_scene_delete,
            commands::comic_workspace::comic_media_list,
            commands::comic_workspace::comic_media_import,
            commands::comic_workspace::comic_media_save,
            commands::comic_workspace::comic_media_adopt,
            commands::comic_workspace::comic_media_delete,
            // AI 漫剧 C3（v96）：每集角色形象覆盖 / 提示词不可变版本 / Skill 快照 / 生成追溯
            commands::comic_workspace::comic_episode_character_override_list,
            commands::comic_workspace::comic_episode_character_override_save,
            commands::comic_workspace::comic_episode_character_override_delete,
            commands::comic_workspace::comic_prompt_template_list,
            commands::comic_workspace::comic_prompt_template_save,
            commands::comic_workspace::comic_prompt_version_list,
            commands::comic_workspace::comic_prompt_version_create,
            commands::comic_workspace::comic_prompt_version_set_default,
            commands::comic_workspace::comic_prompt_context_get,
            commands::comic_workspace::comic_prompt_render,
            commands::comic_workspace::comic_skill_snapshot_capture,
            commands::comic_workspace::comic_skill_snapshot_list,
            commands::comic_workspace::comic_skill_snapshot_get,
            commands::comic_workspace::comic_generation_record_create,
            commands::comic_workspace::comic_generation_record_list,
            // 漫剧项目中枢摘要（只读聚合，不加载剧集/分镜/素材行）
            commands::comic_workspace::comic_overview_stats,
            $($other)*
        ]
    };
}

pub(crate) use with_production_workspace_commands;
