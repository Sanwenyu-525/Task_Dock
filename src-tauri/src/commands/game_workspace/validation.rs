//! 公共校验、归属门禁与引擎探测。

use super::*;

// ── 公共校验与门禁 ─────────────────────────────────────────────────────

pub(crate) fn validate_text(
    value: &str,
    field: &str,
    max_chars: usize,
    allow_empty: bool,
) -> AppResult<String> {
    let value = value.trim();
    if value.is_empty() && !allow_empty {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    if value.chars().count() > max_chars {
        return Err(AppError::Validation(format!(
            "{field}超过 {max_chars} 字符"
        )));
    }
    if value.chars().any(|c| c.is_control()) {
        return Err(AppError::Validation(format!("{field}含非法控制字符")));
    }
    Ok(value.to_string())
}

pub(crate) fn validate_enum(value: &str, field: &str, allowed: &[&str]) -> AppResult<String> {
    let value = value.trim();
    if allowed.contains(&value) {
        Ok(value.to_string())
    } else {
        Err(AppError::Validation(format!(
            "{field}只允许 {} 之一，收到 {:?}",
            allowed.join(" | "),
            value
        )))
    }
}

pub(crate) fn normalize_optional_id(raw: Option<String>, field: &str) -> AppResult<Option<String>> {
    match raw {
        None => Ok(None),
        Some(value) => {
            let value = value.trim();
            if value.is_empty() {
                Ok(None)
            } else if value.chars().count() > 64 || value.chars().any(|c| c.is_control()) {
                Err(AppError::Validation(format!("{field}格式非法")))
            } else {
                Ok(Some(value.to_string()))
            }
        }
    }
}

/// 空串 = 未设置路径；非空必须是绝对路径。
pub(crate) fn validate_optional_path(raw: Option<String>, field: &str) -> AppResult<String> {
    let raw = raw.unwrap_or_default();
    let raw = raw.trim().to_string();
    if raw.is_empty() {
        return Ok(String::new());
    }
    if raw.chars().count() > MAX_PATH_CHARS || raw.chars().any(|c| c.is_control()) {
        return Err(AppError::Validation(format!("{field}非法")));
    }
    let p = normalize_lexical(Path::new(&raw));
    if !p.is_absolute() {
        return Err(AppError::Validation(format!("{field}必须是绝对路径")));
    }
    Ok(p.to_string_lossy().into_owned())
}

pub(crate) fn project_kind_status(
    conn: &Connection,
    project_id: &str,
) -> AppResult<(String, String)> {
    conn.query_row(
        "SELECT kind, status FROM workspace_projects WHERE id = ?1",
        params![project_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("工作空间项目不存在: {project_id}")))
}

/// 游戏项目统一门禁：`kind = game`；`require_active` 为 true 时还要求 `status = active`
/// （写入）。读取允许归档项目，保证归档后资源与记录仍可查看。
pub(crate) fn ensure_game_project(
    conn: &Connection,
    project_id: &str,
    require_active: bool,
) -> AppResult<()> {
    let (kind, status) = project_kind_status(conn, project_id)?;
    if kind != "game" {
        return Err(AppError::Validation("该操作仅对游戏项目开放".to_string()));
    }
    if require_active && status != "active" {
        return Err(AppError::Validation(
            "项目已归档，游戏资源与构建记录只读；恢复为进行中后才能修改".to_string(),
        ));
    }
    Ok(())
}

/// 弱引用事项必须属于同一项目（防跨项目绑定）；事项不存在时拒绝。
pub(crate) fn ensure_item_belongs(
    conn: &Connection,
    project_id: &str,
    item_id: Option<&str>,
) -> AppResult<()> {
    let Some(item_id) = item_id else {
        return Ok(());
    };
    let owner: Option<String> = conn
        .query_row(
            "SELECT project_id FROM workspace_items WHERE id = ?1",
            params![item_id],
            |r| r.get(0),
        )
        .optional()?;
    match owner {
        Some(owner) if owner == project_id => Ok(()),
        Some(_) => Err(AppError::Validation("关联事项不属于当前项目".into())),
        None => Err(AppError::NotFound(format!("关联事项不存在: {item_id}"))),
    }
}

/// 弱引用目标是否仍存在；未关联（None）视为无失效。表名为内部常量，不拼接外部输入。
pub(crate) fn weak_ref_exists(conn: &Connection, table: &str, id: Option<&str>) -> bool {
    match id {
        None => true,
        Some(id) => conn
            .query_row(
                &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE id = ?1)"),
                params![id],
                |r| r.get(0),
            )
            .unwrap_or(false),
    }
}

pub(crate) fn ensure_build_belongs(
    conn: &Connection,
    project_id: &str,
    build_id: Option<&str>,
) -> AppResult<()> {
    let Some(build_id) = build_id else {
        return Ok(());
    };
    let owner: Option<String> = conn
        .query_row(
            "SELECT project_id FROM game_builds WHERE id = ?1",
            params![build_id],
            |r| r.get(0),
        )
        .optional()?;
    match owner {
        Some(owner) if owner == project_id => Ok(()),
        Some(_) => Err(AppError::Validation("关联构建不属于当前项目".into())),
        None => Err(AppError::NotFound(format!("关联构建不存在: {build_id}"))),
    }
}

// ── 文件特征识别（只读扫描，不执行任何外部命令）─────────────────────────

pub(crate) fn has_dir(root: &Path, name: &str) -> bool {
    root.join(name).is_dir()
}

pub(crate) fn has_file(root: &Path, rel: &str) -> bool {
    root.join(rel).is_file()
}

/// 从 Unity `ProjectSettings/ProjectVersion.txt` 解析编辑器版本号。
pub(crate) fn unity_version(project_version: &Path) -> String {
    let Ok(text) = std::fs::read_to_string(project_version) else {
        return String::new();
    };
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("m_EditorVersion:") {
            let v = rest.trim().to_string();
            if !v.is_empty() {
                return v;
            }
        }
    }
    String::new()
}

pub(crate) fn first_uproject(root: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(root).ok()?;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if entry.path().is_file() && name.ends_with(".uproject") {
            return Some(entry.path());
        }
    }
    None
}

/// 从 `*.uproject` JSON 提取 `EngineAssociation`（引擎版本/关联标识，可能是版本号或
/// 源码构建 GUID）；解析失败留空，不报错。
pub(crate) fn unreal_association(uproject: &Path) -> String {
    let Ok(text) = std::fs::read_to_string(uproject) else {
        return String::new();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return String::new();
    };
    match value.get("EngineAssociation") {
        Some(serde_json::Value::String(s)) => s.trim().to_string(),
        Some(serde_json::Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

pub(crate) fn dir_has_entry(root: &Path) -> bool {
    std::fs::read_dir(root)
        .map(|mut it| it.next().is_some())
        .unwrap_or(false)
}

pub(crate) struct EngineHit {
    engine: &'static str,
    version: String,
    evidence: Vec<String>,
}

/// 独立收集三种引擎的命中情况（互不短路），用于冲突告知；顺序即固定优先级。
pub(crate) fn detect_hits(root: &Path) -> Vec<EngineHit> {
    let mut hits = Vec::new();

    // Unity：ProjectSettings/ProjectVersion.txt 为权威特征。
    let unity_pv = root.join("ProjectSettings").join("ProjectVersion.txt");
    if unity_pv.is_file() {
        let mut evidence = vec!["ProjectSettings/ProjectVersion.txt".to_string()];
        if has_dir(root, "Assets") {
            evidence.push("Assets/".to_string());
        }
        if has_file(root, "Packages/manifest.json") {
            evidence.push("Packages/manifest.json".to_string());
        }
        hits.push(EngineHit {
            engine: "unity",
            version: unity_version(&unity_pv),
            evidence,
        });
    }

    // Unreal：根目录存在 *.uproject。
    if let Some(uproject) = first_uproject(root) {
        let mut evidence = vec![uproject
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "*.uproject".into())];
        if has_dir(root, "Content") {
            evidence.push("Content/".to_string());
        }
        if has_file(root, "Config/DefaultEngine.ini") {
            evidence.push("Config/DefaultEngine.ini".to_string());
        }
        hits.push(EngineHit {
            engine: "unreal",
            version: unreal_association(&uproject),
            evidence,
        });
    }

    // Godot：project.godot 为权威特征。
    if has_file(root, "project.godot") {
        let mut evidence = vec!["project.godot".to_string()];
        if has_dir(root, ".godot") {
            evidence.push(".godot/".to_string());
        }
        hits.push(EngineHit {
            engine: "godot",
            version: String::new(),
            evidence,
        });
    }

    hits
}

/// 按真实文件特征识别引擎；目录名不作为证据。
/// 返回 `(引擎, 版本, 胜出证据, 冲突特征)`。多引擎标记同时命中时，按固定优先级取首个作为
/// 建议引擎，其余命中特征进入 `conflicts` 告知前端，不得静默丢弃。
pub(crate) fn detect_engine(root: &Path) -> (String, String, Vec<String>, Vec<String>) {
    if !root.is_dir() {
        return ("unknown".into(), String::new(), Vec::new(), Vec::new());
    }

    let hits = detect_hits(root);
    match hits.len() {
        0 => {
            // 目录存在且有内容但无引擎特征 → 普通自定义游戏项目；空目录 → 未知。
            if dir_has_entry(root) {
                ("custom".into(), String::new(), Vec::new(), Vec::new())
            } else {
                ("unknown".into(), String::new(), Vec::new(), Vec::new())
            }
        }
        1 => {
            let hit = hits.into_iter().next().expect("hits 非空");
            (hit.engine.into(), hit.version, hit.evidence, Vec::new())
        }
        _ => {
            let primary = &hits[0];
            let conflicts: Vec<String> = hits[1..]
                .iter()
                .flat_map(|h| h.evidence.iter().map(|e| format!("{}: {}", h.engine, e)))
                .collect();
            (
                primary.engine.into(),
                primary.version.clone(),
                primary.evidence.clone(),
                conflicts,
            )
        }
    }
}

// ── 路径与元数据 ──────────────────────────────────────────────────────

pub(crate) fn path_exists(path: &str) -> bool {
    !path.is_empty() && Path::new(path).exists()
}

/// 计算与项目根目录的相对关系：根内给相对路径（`/` 分隔），根外标注 `outside`。
pub(crate) fn rel_and_location(root: Option<&Path>, abs: &Path) -> (String, String) {
    let Some(root) = root.filter(|r| r.is_dir()) else {
        return (String::new(), "outside".into());
    };
    let abs_n = normalize_lexical(abs);
    let root_n = normalize_lexical(root);
    match abs_n.strip_prefix(&root_n) {
        Ok(rel) if rel.as_os_str().is_empty() => (String::new(), "inside".into()),
        Ok(rel) => {
            let rel_str = rel
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            (rel_str, "inside".into())
        }
        Err(_) => (String::new(), "outside".into()),
    }
}

pub(crate) fn metadata_of(path: &Path) -> (i64, String) {
    let Ok(meta) = std::fs::metadata(path) else {
        return (0, String::new());
    };
    let size = meta.len() as i64;
    let modified = meta
        .modified()
        .ok()
        .map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339())
        .unwrap_or_default();
    (size, modified)
}

pub(crate) fn project_root(conn: &Connection, project_id: &str) -> AppResult<Option<PathBuf>> {
    let root: String = conn
        .query_row(
            "SELECT root_path FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("工作空间项目不存在: {project_id}")))?;
    if root.trim().is_empty() {
        Ok(None)
    } else {
        Ok(Some(PathBuf::from(root)))
    }
}
