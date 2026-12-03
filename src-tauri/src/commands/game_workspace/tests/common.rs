//! 文件工作空间测试共享夹具。

use super::*;

pub(crate) fn memdb() -> Db {
    Db::open_in_memory().unwrap()
}

pub(crate) fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "td-game-g1-{}-{}",
        tag,
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).expect("创建临时目录");
    dir
}

pub(crate) fn make_game_project(
    db: &Db,
    name: &str,
    root: Option<&Path>,
) -> crate::commands::project_workspace::WorkspaceProject {
    workspace_project_save_impl(
        db,
        None,
        name.to_string(),
        "game".to_string(),
        root.map(|p| p.to_string_lossy().into_owned()),
        None,
        None,
    )
    .expect("创建游戏项目")
}

/// 构造最小但结构真实的 Unity / Godot / 自定义 / 空目录 fixtures。
pub(crate) fn write_fixture(dir: &Path, kind: &str) {
    match kind {
        "unity" => {
            std::fs::create_dir_all(dir.join("ProjectSettings")).unwrap();
            std::fs::create_dir_all(dir.join("Assets")).unwrap();
            std::fs::create_dir_all(dir.join("Packages")).unwrap();
            std::fs::write(
                dir.join("ProjectSettings").join("ProjectVersion.txt"),
                "m_EditorVersion: 2022.3.10f1\n",
            )
            .unwrap();
            std::fs::write(dir.join("Packages").join("manifest.json"), "{}").unwrap();
        }
        "godot" => {
            std::fs::create_dir_all(dir.join(".godot")).unwrap();
            std::fs::write(
                dir.join("project.godot"),
                "[application]\nconfig_version=5\n",
            )
            .unwrap();
        }
        "unreal" => {
            std::fs::create_dir_all(dir.join("Content")).unwrap();
            std::fs::create_dir_all(dir.join("Config")).unwrap();
            std::fs::write(dir.join("MyGame.uproject"), "{}").unwrap();
            std::fs::write(dir.join("Config").join("DefaultEngine.ini"), "[]").unwrap();
        }
        "custom" => {
            std::fs::write(dir.join("README.txt"), "自定义游戏工程").unwrap();
        }
        _ => {}
    }
}
