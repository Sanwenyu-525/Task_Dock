//! 漫剧测试共享夹具：项目、临时目录与验收基线数据。

use super::*;

pub(crate) fn create_comic_project(db: &Db, name: &str) -> WorkspaceProject {
    workspace_project_save_impl(
        db,
        None,
        name.to_string(),
        "ai_comic".into(),
        None,
        None,
        None,
    )
    .expect("创建漫剧项目")
}

pub(crate) fn temp_dir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "td-comic-{}-{}",
        tag,
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).expect("创建临时目录");
    dir
}

/// 构造验收基线：2 集、每集 3 镜头、3 角色、2 场景、2+ 素材版本。
///
/// 注意顺序：v96 起分镜角色必须在剧集出场名单内，因此先建角色，再用
/// `character_ids` 建剧集，最后建镜头。历史库由迁移回填，不依赖此顺序。
pub(crate) fn seed_fixture_data(db: &Db) -> FixtureIds {
    let project = create_comic_project(db, "测试漫剧");

    let c1 = comic_character_save_impl(
        db,
        None,
        project.id.clone(),
        "黑发少年".into(),
        "小前锋".into(),
        "196cm，25 号球衣".into(),
        None,
        None,
    )
    .unwrap();
    let c2 = comic_character_save_impl(
        db,
        None,
        project.id.clone(),
        "队友".into(),
        "后卫".into(),
        "组织进攻".into(),
        None,
        None,
    )
    .unwrap();
    let c3 = comic_character_save_impl(
        db,
        None,
        project.id.clone(),
        "对手队长".into(),
        "中锋".into(),
        "内线支柱".into(),
        None,
        None,
    )
    .unwrap();
    let s1 = comic_scene_save_impl(
        db,
        None,
        project.id.clone(),
        "篮球场".into(),
        "室内体育馆".into(),
        None,
        None,
    )
    .unwrap();
    let s2 = comic_scene_save_impl(
        db,
        None,
        project.id.clone(),
        "更衣室".into(),
        "赛后走廊".into(),
        None,
        None,
    )
    .unwrap();

    let roster = Some(vec![c1.id.clone(), c2.id.clone()]);
    let ep1 = comic_episode_save_impl(
        db,
        None,
        project.id.clone(),
        Some(1),
        "第一集".into(),
        "开场简介".into(),
        "第一场剧本正文。".into(),
        "scripting".to_string(),
        30,
        roster.clone(),
        None,
    )
    .unwrap();
    let ep2 = comic_episode_save_impl(
        db,
        None,
        project.id.clone(),
        Some(2),
        "第二集".into(),
        "中段简介".into(),
        "第二场剧本正文。".into(),
        "draft".to_string(),
        10,
        roster,
        None,
    )
    .unwrap();

    let mut shots = Vec::new();
    for (episode, label) in [(&ep1, "A"), (&ep2, "B")] {
        for i in 1..=3 {
            let shot = comic_shot_save_impl(
                db,
                None,
                project.id.clone(),
                episode.id.clone(),
                Some(i),
                format!("{label}-镜头{i}描述"),
                Some(vec![c1.id.clone(), c2.id.clone()]),
                Some(s1.id.clone()),
                format!("{label}-镜头{i}台词"),
                "中景".into(),
                "固定机位".into(),
                Some(3.5),
                "todo".to_string(),
                None,
                format!("{label}-镜头{i}备注"),
                None,
            )
            .unwrap();
            shots.push(shot);
        }
    }

    let v1 = comic_media_import_impl(
        db,
        None,
        project.id.clone(),
        Some(shots[0].id.clone()),
        None,
        None,
        "C:/fixtures/shot-a1-v1.png".into(),
        "image".to_string(),
        Some("v1".into()),
        Some("初稿构图".into()),
    )
    .unwrap();
    let v2 = comic_media_import_impl(
        db,
        None,
        project.id.clone(),
        Some(shots[0].id.clone()),
        None,
        None,
        "C:/fixtures/shot-a1-v2.png".into(),
        "image".to_string(),
        Some("v2".into()),
        Some("调整后".into()),
    )
    .unwrap();

    FixtureIds {
        project,
        episodes: vec![ep1, ep2],
        characters: vec![c1, c2, c3],
        scenes: vec![s1, s2],
        shots,
        versions: vec![v1, v2],
    }
}

pub(crate) struct FixtureIds {
    pub project: WorkspaceProject,
    pub episodes: Vec<ComicEpisode>,
    pub characters: Vec<ComicCharacter>,
    pub scenes: Vec<ComicScene>,
    pub shots: Vec<ComicShot>,
    pub versions: Vec<ComicMediaVersion>,
}

pub(crate) fn v1_isolated_dirs() -> (std::path::PathBuf, std::path::PathBuf) {
    let data = std::env::var("COMIC_V1_DATA_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| temp_dir("v1-data"));
    let fixtures = std::env::var("COMIC_V1_FIXTURE_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| temp_dir("v1-fixtures"));
    std::fs::remove_dir_all(&data).ok();
    std::fs::create_dir_all(&data).expect("创建隔离数据目录");
    std::fs::create_dir_all(&fixtures).expect("创建素材夹具目录");
    (data, fixtures)
}

pub(crate) fn write_v1_fixture(dir: &Path, name: &str, bytes: &[u8]) -> std::path::PathBuf {
    let path = dir.join(name);
    std::fs::write(&path, bytes).expect("写入素材夹具");
    path
}

pub(crate) fn save_override(
    db: &Db,
    project_id: &str,
    episode_id: &str,
    character_id: &str,
    role: &str,
    label: &str,
    appearance: &str,
    costume: &str,
    state: &str,
) -> ComicEpisodeCharacterOverride {
    comic_episode_character_override_save_impl(
        db,
        project_id,
        episode_id,
        character_id,
        role.to_string(),
        label.to_string(),
        appearance.to_string(),
        costume.to_string(),
        String::new(),
        state.to_string(),
        String::new(),
        String::new(),
    )
    .unwrap()
}

/// 带「本集视觉提示词补充」的形象覆盖（v99），用于验证补充只进本集上下文。
#[allow(clippy::too_many_arguments)]
pub(crate) fn save_override_with_visual(
    db: &Db,
    project_id: &str,
    episode_id: &str,
    character_id: &str,
    role: &str,
    label: &str,
    appearance: &str,
    costume: &str,
    visual_prompt: &str,
    state: &str,
) -> ComicEpisodeCharacterOverride {
    comic_episode_character_override_save_impl(
        db,
        project_id,
        episode_id,
        character_id,
        role.to_string(),
        label.to_string(),
        appearance.to_string(),
        costume.to_string(),
        String::new(),
        state.to_string(),
        visual_prompt.to_string(),
        String::new(),
    )
    .unwrap()
}
