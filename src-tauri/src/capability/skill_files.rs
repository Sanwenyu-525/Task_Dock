//! v118 Skill 安装实例的完整目录索引、安全读取、SKILL.md 文档解析/保存与自定义根。
//!
//! 安全边界：
//! - 索引只读：不执行任何脚本，不跟随根外符号链接；
//! - 内容读取只接受 installationId + 相对路径，拒绝绝对路径、`..`、盘符/UNC、
//!   根外符号链接逃逸；
//! - 文本有大小上限；图片仅返回受支持栅格 data URL；SVG/HTML 不作为可信 DOM；
//!   二进制/不支持格式返回真实 reason，不伪造预览。

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use base64::Engine as _;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::file_workspace::{validate_abs_path, validate_dir};

use super::{content_hash, now_iso};

/// 单文件文本预览上限（512 KiB）。
pub const MAX_TEXT_BYTES: usize = 512 * 1024;
/// 图片 data URL 上限（2 MiB）。
const MAX_IMAGE_BYTES: u64 = 2 * 1024 * 1024;
/// 单个安装实例索引文件数上限（防止异常目录撑爆索引；不做前 60 截断）。
const MAX_INDEX_FILES: usize = 5000;
const MAX_INDEX_DEPTH: usize = 12;

// ── 契约类型 ──────────────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFileQuery {
    pub installation_id: String,
    pub relative_dir: Option<String>,
    pub offset: Option<usize>,
    pub limit: Option<usize>,
    pub query: Option<String>,
    pub category: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFileNode {
    pub relative_path: String,
    pub name: String,
    pub is_dir: bool,
    pub size_bytes: i64,
    pub modified_at: Option<String>,
    pub category: String,
    pub child_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFilePage {
    pub installation_id: String,
    pub relative_dir: String,
    pub nodes: Vec<SkillFileNode>,
    pub total: i64,
    pub offset: usize,
    pub limit: usize,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFileContent {
    pub installation_id: String,
    pub relative_path: String,
    pub kind: String,
    pub language: String,
    pub mime: String,
    pub size_bytes: i64,
    pub modified_at: Option<String>,
    pub content: String,
    pub truncated: bool,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontmatterField {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillDocument {
    pub installation_id: String,
    pub name: String,
    pub raw_content: String,
    pub body: String,
    pub frontmatter: String,
    pub frontmatter_fields: Vec<FrontmatterField>,
    pub parse_error: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillCustomRoot {
    pub id: String,
    pub path: String,
    pub enabled: bool,
    pub created_at: String,
    pub updated_at: String,
}

// ── 路径安全 ──────────────────────────────────────────────────────

fn path_key(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/").to_ascii_lowercase()
}

/// 词法 + 真实路径双重校验：`target` 必须仍在 `root` 内；拒绝绝对路径、`..`、
/// 盘符/UNC 与根外符号链接。
fn ensure_inside(root: &Path, target: &Path) -> AppResult<()> {
    let root_norm = crate::file_workspace::normalize_lexical(root);
    let target_norm = crate::file_workspace::normalize_lexical(target);
    let outer = path_key(&root_norm);
    let inner = path_key(&target_norm);
    if inner != outer && !inner.starts_with(&format!("{outer}/")) {
        return Err(AppError::Forbidden(format!(
            "路径越出安装根目录: {}",
            target.display()
        )));
    }
    // 符号链接逃逸：真实路径（重解析点被解析后）必须仍在根内。
    if let Ok(root_real) = std::fs::canonicalize(root) {
        if let Ok(target_real) = std::fs::canonicalize(target) {
            let outer_real = path_key(&root_real);
            let inner_real = path_key(&target_real);
            if inner_real != outer_real && !inner_real.starts_with(&format!("{outer_real}/")) {
                return Err(AppError::Forbidden(
                    "符号链接逃逸出安装根目录，已拒绝".into(),
                ));
            }
        }
    }
    Ok(())
}

/// 在安装根内拼接相对路径；任何越界输入直接拒绝。
pub fn safe_join(root: &Path, relative: &str) -> AppResult<PathBuf> {
    let rel = relative.trim();
    if rel.is_empty() {
        return Err(AppError::Validation("相对路径为空".into()));
    }
    let candidate = Path::new(rel);
    if candidate.is_absolute() {
        return Err(AppError::Forbidden("拒绝绝对路径".into()));
    }
    if rel.starts_with(r"\\") || rel.contains(":\\") || rel.starts_with("\\\\?\\") {
        return Err(AppError::Forbidden("拒绝盘符/UNC 路径".into()));
    }
    let joined = root.join(rel);
    ensure_inside(root, &joined)?;
    Ok(joined)
}

// ── 目录索引 ──────────────────────────────────────────────────────

fn script_ext(ext: &str) -> bool {
    matches!(
        ext,
        "ps1"
            | "bat"
            | "cmd"
            | "sh"
            | "bash"
            | "zsh"
            | "py"
            | "js"
            | "mjs"
            | "cjs"
            | "ts"
            | "vbs"
            | "exe"
            | "dll"
            | "com"
            | "rb"
            | "pl"
            | "php"
    )
}

/// 按路径约定分类：SKILL.md=manifest；scripts/ 或脚本扩展名=script；
/// references/=reference；prompts/=prompt；assets/=asset；其它=other。
pub fn category_for(rel: &str) -> &'static str {
    let lower = rel.to_ascii_lowercase();
    if lower == "skill.md" {
        return "manifest";
    }
    if lower.starts_with("scripts/") {
        return "script";
    }
    if let Some(ext) = Path::new(&lower)
        .extension()
        .map(|e| e.to_string_lossy().to_string())
    {
        if script_ext(&ext) {
            return "script";
        }
    }
    if lower.starts_with("references/") {
        return "reference";
    }
    if lower.starts_with("prompts/") {
        return "prompt";
    }
    if lower.starts_with("assets/") {
        return "asset";
    }
    "other"
}

struct IndexEntry {
    rel: String,
    is_dir: bool,
    size: i64,
    modified: Option<String>,
    category: String,
    file_hash: String,
}

fn walk_dir(root: &Path, dir: &Path, depth: usize, out: &mut Vec<IndexEntry>) -> AppResult<()> {
    if depth > MAX_INDEX_DEPTH || out.len() >= MAX_INDEX_FILES {
        return Ok(());
    }
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) => {
            return Err(AppError::NotFound(format!(
                "目录不可读取: {}（{e}）",
                dir.display()
            )))
        }
    };
    for entry in entries.flatten() {
        if out.len() >= MAX_INDEX_FILES {
            break;
        }
        let ft = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        // 不跟随任何符号链接（根外/根内一律跳过，避免链接逃逸）。
        if ft.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        let rel = path
            .strip_prefix(root)
            .map(|r| r.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|_| name.clone());
        let meta = entry.metadata().ok();
        let modified = meta.as_ref().and_then(|m| m.modified().ok()).and_then(|m| {
            m.duration_since(std::time::UNIX_EPOCH).ok().map(|d| {
                chrono::DateTime::<chrono::Utc>::from_timestamp(
                    d.as_secs() as i64,
                    d.subsec_nanos(),
                )
                .unwrap_or_default()
                .to_rfc3339()
            })
        });
        if ft.is_dir() {
            out.push(IndexEntry {
                rel: rel.clone(),
                is_dir: true,
                size: 0,
                modified: modified.clone(),
                category: "other".into(),
                file_hash: String::new(),
            });
            walk_dir(root, &path, depth + 1, out)?;
        } else if ft.is_file() {
            let size = meta.as_ref().map(|m| m.len() as i64).unwrap_or(0);
            let bytes = std::fs::read(&path).unwrap_or_default();
            let file_hash = content_hash(&bytes);
            let category = category_for(&rel).to_string();
            out.push(IndexEntry {
                rel,
                is_dir: false,
                size,
                modified,
                category,
                file_hash,
            });
        }
    }
    Ok(())
}

pub struct IndexOutcome {
    pub file_count: i64,
    pub manifest_hash: String,
    pub package_hash: String,
}

/// 重建单个安装实例的文件索引；返回文件数与内容身份哈希。
pub fn index_installation(
    conn: &Connection,
    installation_id: &str,
    dir: &Path,
) -> AppResult<IndexOutcome> {
    let mut entries: Vec<IndexEntry> = Vec::new();
    walk_dir(dir, dir, 0, &mut entries)?;

    conn.execute(
        "DELETE FROM capability_skill_files WHERE installation_id=?1",
        [installation_id],
    )?;
    for entry in &entries {
        conn.execute(
            "INSERT INTO capability_skill_files \
             (installation_id, relative_path, is_dir, size_bytes, modified_at, category, file_hash) \
             VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![
                installation_id,
                entry.rel,
                i64::from(entry.is_dir),
                entry.size,
                entry.modified,
                entry.category,
                entry.file_hash
            ],
        )?;
    }

    // manifest_hash = SKILL.md 原始字节 SHA-256；缺失为空串。
    let manifest_hash = match std::fs::read(dir.join("SKILL.md")) {
        Ok(bytes) => content_hash(&bytes),
        Err(_) => String::new(),
    };

    // package_hash = 规范化相对路径 + 单文件哈希 + 大小的稳定摘要（BTreeMap 排序）。
    let mut tree: BTreeMap<&str, (&str, i64)> = BTreeMap::new();
    let mut file_count = 0i64;
    for e in &entries {
        if !e.is_dir {
            file_count += 1;
            tree.insert(&e.rel, (&e.file_hash, e.size));
        }
    }
    let mut digest_input = String::new();
    for (rel, (hash, size)) in &tree {
        digest_input.push_str(&format!("{rel}|{hash}|{size}\n"));
    }
    let package_hash = content_hash(digest_input.as_bytes());

    Ok(IndexOutcome {
        file_count,
        manifest_hash,
        package_hash,
    })
}

// ── 安装实例行读取 ──────────────────────────────────────────────────

struct InstallRow {
    pub id: String,
    pub name: String,
    pub source_path: String,
    pub source_kind: String,
    pub missing: i64,
}

fn load_install(conn: &Connection, installation_id: &str) -> AppResult<InstallRow> {
    let row = conn
        .query_row(
            "SELECT id, name, source_path, source_kind, missing FROM capability_skills WHERE id=?1",
            [installation_id],
            |r| {
                Ok(InstallRow {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    source_path: r.get(2)?,
                    source_kind: r.get(3)?,
                    missing: r.get(4)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("Skill 安装实例不存在: {installation_id}")))?;
    Ok(row)
}

// ── 文件列表分页 ────────────────────────────────────────────────────

pub fn list_files(db: &Db, query: &SkillFileQuery) -> AppResult<SkillFilePage> {
    let dir = query.relative_dir.clone().unwrap_or_default();
    let dir = dir.trim_matches('/').to_string();
    let offset = query.offset.unwrap_or(0);
    let limit = query.limit.unwrap_or(50).clamp(1, 500);
    let needle = query
        .query
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(|v| v.to_ascii_lowercase());
    let category = query.category.as_deref().filter(|v| !v.is_empty());

    db.with_read(|conn| {
        let _row = load_install(conn, &query.installation_id)?;

        // 直接子节点：父目录等于 relativeDir。
        let mut stmt = conn.prepare(
            "SELECT relative_path, is_dir, size_bytes, modified_at, category, file_hash \
             FROM capability_skill_files WHERE installation_id=?1",
        )?;
        let rows = stmt.query_map([&query.installation_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, String>(4)?,
            ))
        })?;
        let mut all: Vec<(String, i64, i64, Option<String>, String)> = Vec::new();
        for row in rows {
            all.push(row?);
        }

        let parent_of = |rel: &str| -> String {
            rel.rsplit_once('/')
                .map(|(p, _)| p.to_string())
                .unwrap_or_default()
        };

        let mut matched: Vec<(String, i64, i64, Option<String>, String)> = Vec::new();
        for (rel, is_dir, size, modified, category_row) in &all {
            if parent_of(rel) != dir {
                continue;
            }
            if let Some(cat) = category {
                if cat != category_row {
                    continue;
                }
            }
            if let Some(n) = &needle {
                let name = rel.rsplit_once('/').map(|(_, n)| n).unwrap_or(rel);
                if !name.to_ascii_lowercase().contains(n) {
                    continue;
                }
            }
            matched.push((
                rel.clone(),
                *is_dir,
                *size,
                modified.clone(),
                category_row.clone(),
            ));
        }
        matched.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));

        let total = matched.len() as i64;
        let page: Vec<_> = matched.into_iter().skip(offset).take(limit).collect();
        // has_more 必须基于本页实际返回条数，不能用匹配总数，否则第一页就会误判为最后一页。
        let page_count = page.len();

        // 子节点计数。
        let child_count = |rel: &str| -> i64 {
            let prefix = format!("{rel}/");
            all.iter().filter(|(r, ..)| r.starts_with(&prefix)).count() as i64
        };

        let nodes = page
            .into_iter()
            .map(|(rel, is_dir, size, modified, category)| {
                let name = rel
                    .rsplit_once('/')
                    .map(|(_, n)| n)
                    .unwrap_or(&rel)
                    .to_string();
                let child = child_count(&rel);
                SkillFileNode {
                    relative_path: rel,
                    name,
                    is_dir: is_dir != 0,
                    size_bytes: size,
                    modified_at: modified,
                    category,
                    child_count: child,
                }
            })
            .collect();

        Ok(SkillFilePage {
            installation_id: query.installation_id.clone(),
            relative_dir: dir,
            nodes,
            total,
            offset,
            limit,
            has_more: offset + page_count < total as usize,
        })
    })
}

// ── 文件内容安全读取 ────────────────────────────────────────────────

fn ext_of(name: &str) -> String {
    Path::new(name)
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default()
}

fn sniff_image(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("image/png");
    }
    if bytes.len() >= 3 && &bytes[..3] == b"\xFF\xD8\xFF" {
        return Some("image/jpeg");
    }
    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

const CODE_EXTS: &[&str] = &[
    "rs", "py", "js", "mjs", "cjs", "ts", "tsx", "jsx", "sh", "bash", "zsh", "ps1", "bat", "cmd",
    "sql", "json", "yaml", "yml", "toml", "xml", "css", "go", "rb", "pl", "php",
];
const TEXT_EXTS: &[&str] = &["txt", "csv", "log", "ini", "conf", "mdx"];

pub fn read_file_content(
    db: &Db,
    installation_id: &str,
    relative_path: &str,
) -> AppResult<SkillFileContent> {
    let row = db.with_read(|conn| load_install(conn, installation_id))?;
    let root = PathBuf::from(&row.source_path);
    let target = safe_join(&root, relative_path)?;

    let meta = match std::fs::metadata(&target) {
        Ok(m) => m,
        Err(e) => {
            return Err(AppError::NotFound(format!(
                "文件不可访问: {}（{e}）",
                target.display()
            )))
        }
    };
    if meta.is_dir() {
        return Err(AppError::Validation("目标是目录，请选择文件".into()));
    }
    let size = meta.len();
    let modified = meta.modified().ok().and_then(|m| {
        m.duration_since(std::time::UNIX_EPOCH).ok().map(|d| {
            chrono::DateTime::<chrono::Utc>::from_timestamp(d.as_secs() as i64, d.subsec_nanos())
                .unwrap_or_default()
                .to_rfc3339()
        })
    });
    let bytes = std::fs::read(&target)
        .map_err(|e| AppError::NotFound(format!("读取文件失败: {}（{e}）", target.display())))?;
    let ext = ext_of(relative_path);
    let rel_lower = relative_path.to_ascii_lowercase();

    // SVG / HTML 不作为可信 DOM 执行，不返回可渲染内容。
    if ext == "svg" || ext == "html" || ext == "htm" {
        return Ok(SkillFileContent {
            installation_id: installation_id.to_string(),
            relative_path: relative_path.to_string(),
            kind: "unsupported".into(),
            language: String::new(),
            mime: String::new(),
            size_bytes: size as i64,
            modified_at: modified,
            content: String::new(),
            truncated: false,
            reason: format!("{} 不作为可信 DOM 预览", ext.to_uppercase()),
        });
    }

    // 栅格图片：校验魔数后返回 data URL。
    if let Some(mime) = sniff_image(&bytes) {
        if size > MAX_IMAGE_BYTES {
            return Ok(SkillFileContent {
                installation_id: installation_id.to_string(),
                relative_path: relative_path.to_string(),
                kind: "unsupported".into(),
                language: String::new(),
                mime: mime.to_string(),
                size_bytes: size as i64,
                modified_at: modified,
                content: String::new(),
                truncated: false,
                reason: "图片超过 2 MiB 预览上限".into(),
            });
        }
        let data_url = format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        );
        return Ok(SkillFileContent {
            installation_id: installation_id.to_string(),
            relative_path: relative_path.to_string(),
            kind: "image".into(),
            language: String::new(),
            mime: mime.to_string(),
            size_bytes: size as i64,
            modified_at: modified,
            content: data_url,
            truncated: false,
            reason: String::new(),
        });
    }

    // 文本 / 代码 / Markdown。
    let is_markdown = ext == "md" || rel_lower == "skill.md";
    let is_code = CODE_EXTS.contains(&ext.as_str());
    let is_text = TEXT_EXTS.contains(&ext.as_str());
    if is_markdown || is_code || is_text {
        let truncated = bytes.len() > MAX_TEXT_BYTES;
        let body: String = if truncated {
            String::from_utf8_lossy(&bytes[..MAX_TEXT_BYTES])
        } else {
            String::from_utf8_lossy(&bytes)
        }
        .into_owned();
        let (kind, language) = if is_markdown {
            ("markdown", "markdown")
        } else if is_code {
            ("code", ext.as_str())
        } else {
            ("text", "text")
        };
        return Ok(SkillFileContent {
            installation_id: installation_id.to_string(),
            relative_path: relative_path.to_string(),
            kind: kind.into(),
            language: language.into(),
            mime: "text/plain".into(),
            size_bytes: size as i64,
            modified_at: modified,
            content: body,
            truncated,
            reason: String::new(),
        });
    }

    // 其余：二进制或不支持格式，给真实原因，不伪造预览。
    let (kind, reason): (&str, String) = if bytes.is_empty() {
        ("binary", "空文件".to_string())
    } else if ext.is_empty() {
        ("unsupported", "无扩展名的未知格式".to_string())
    } else {
        ("binary", format!("二进制/不支持格式 .{ext}"))
    };
    Ok(SkillFileContent {
        installation_id: installation_id.to_string(),
        relative_path: relative_path.to_string(),
        kind: kind.into(),
        language: String::new(),
        mime: String::new(),
        size_bytes: size as i64,
        modified_at: modified,
        content: String::new(),
        truncated: false,
        reason: reason.into(),
    })
}

// ── SKILL.md 文档解析 / 保存 ────────────────────────────────────────

pub struct ParsedDoc {
    pub body: String,
    pub frontmatter: String,
    pub fields: Vec<FrontmatterField>,
    pub parse_error: String,
    pub has_frontmatter: bool,
}

/// 极简 Frontmatter 解析：`---` 之间的 YAML 原样保留；单行 `key: value` 提取字段。
/// 不引入 YAML 依赖；未识别字段不丢弃（保留在 frontmatter 原文中）。
pub fn parse_document(raw: &str) -> ParsedDoc {
    let text = raw.strip_prefix('\u{FEFF}').unwrap_or(raw);
    let mut fields = Vec::new();
    let mut parse_error = String::new();
    let mut frontmatter = String::new();
    let mut body = text.to_string();
    let mut has_frontmatter = false;

    if let Some(rest) = text.strip_prefix("---") {
        let rest = rest
            .strip_prefix('\n')
            .or_else(|| rest.strip_prefix("\r\n"));
        if let Some(rest) = rest {
            if let Some(end) = rest.find("\n---").or_else(|| rest.find("\r\n---")) {
                let header = &rest[..end];
                frontmatter = header.trim_end_matches(['\n', '\r']).to_string();
                has_frontmatter = true;
                for line in header.lines() {
                    let Some((key, value)) = line.split_once(':') else {
                        continue;
                    };
                    let key = key.trim().to_string();
                    let value = value
                        .trim()
                        .trim_matches('"')
                        .trim_matches('\'')
                        .to_string();
                    if !key.is_empty() {
                        fields.push(FrontmatterField { key, value });
                    }
                }
                let after = &rest[end + 4..];
                body = after.trim_start_matches(['\n', '\r']).to_string();
            } else {
                parse_error = "Frontmatter 缺少闭合 ---".into();
                body = rest.trim_start_matches(['\n', '\r']).to_string();
            }
        }
    } else if !text.trim().is_empty() {
        parse_error = "缺少 Frontmatter（--- 块）".into();
    }

    ParsedDoc {
        body,
        frontmatter,
        fields,
        parse_error,
        has_frontmatter,
    }
}

pub fn read_document(db: &Db, installation_id: &str) -> AppResult<SkillDocument> {
    let row = db.with_read(|conn| load_install(conn, installation_id))?;
    let md = PathBuf::from(&row.source_path).join("SKILL.md");
    let raw = match std::fs::read_to_string(&md) {
        Ok(raw) => raw,
        Err(e) => {
            return Ok(SkillDocument {
                installation_id: installation_id.to_string(),
                name: row.name,
                raw_content: String::new(),
                body: String::new(),
                frontmatter: String::new(),
                frontmatter_fields: Vec::new(),
                parse_error: format!("SKILL.md 不可读取: {e}"),
            })
        }
    };
    let parsed = parse_document(&raw);
    Ok(SkillDocument {
        installation_id: installation_id.to_string(),
        name: row.name,
        raw_content: raw,
        body: parsed.body,
        frontmatter: parsed.frontmatter,
        frontmatter_fields: parsed.fields,
        parse_error: parsed.parse_error,
    })
}

/// 保存完整 raw 文本：必须保留原有 Frontmatter；被删除/破坏时拒绝，
/// 不允许用正文覆盖整个 SKILL.md。写入后重算 manifest/package 哈希与索引。
pub fn save_document(
    db: &Db,
    installation_id: &str,
    raw_content: &str,
) -> AppResult<super::skills::SkillSummary> {
    if raw_content.len() > MAX_TEXT_BYTES {
        return Err(AppError::Validation("SKILL.md 超过 512 KiB".into()));
    }
    let row = db.with_read(|conn| load_install(conn, installation_id))?;
    if row.missing != 0 {
        return Err(AppError::Validation("Skill 目录已丢失，无法编辑".into()));
    }
    let dir = PathBuf::from(&row.source_path);
    let md = dir.join("SKILL.md");

    // 原文件是否含 Frontmatter；原有 Frontmatter 不允许被删除/破坏。
    let original_had_frontmatter = match std::fs::read_to_string(&md) {
        Ok(original) => parse_document(&original).has_frontmatter,
        Err(_) => false,
    };
    let parsed = parse_document(raw_content);
    if original_had_frontmatter && !parsed.has_frontmatter {
        return Err(AppError::Validation(
            "保存被拒绝：原 SKILL.md 的 Frontmatter 已被删除或破坏，请保留 --- 块。".to_string(),
        ));
    }

    // 原子写：同目录临时文件 → 替换目标文件。
    let tmp = dir.join(format!(".SKILL.md.{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&tmp, raw_content)?;
    if std::fs::rename(&tmp, &md).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::Io(std::io::Error::other(
            "SKILL.md 写入失败（可能文件被占用）",
        )));
    }

    // 重算索引与内容身份哈希。
    let outcome = db.with_conn(|conn| index_installation(conn, &row.id, &dir))?;
    let frontmatter_json = serde_json::to_string(
        &parsed
            .fields
            .iter()
            .map(|f| (f.key.clone(), f.value.clone()))
            .collect::<BTreeMap<_, _>>(),
    )?;
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE capability_skills SET frontmatter_json=?2, parse_error=?3, \
             manifest_hash=?4, package_hash=?5, file_count=?6, content=?7, \
             missing=0, updated_at=?8 WHERE id=?1",
            params![
                row.id,
                frontmatter_json,
                parsed.parse_error,
                outcome.manifest_hash,
                outcome.package_hash,
                outcome.file_count,
                parsed.body,
                now_iso()
            ],
        )?;
        Ok::<_, AppError>(())
    })?;
    super::skills::summary_by_id(db, &row.id)
}

// ── 自定义根持久化 ──────────────────────────────────────────────────

fn row_to_root(row: &rusqlite::Row<'_>) -> rusqlite::Result<SkillCustomRoot> {
    Ok(SkillCustomRoot {
        id: row.get(0)?,
        path: row.get(1)?,
        enabled: row.get::<_, i64>(2)? != 0,
        created_at: row.get(3)?,
        updated_at: row.get(4)?,
    })
}

pub fn list_custom_roots(db: &Db) -> AppResult<Vec<SkillCustomRoot>> {
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, path, enabled, created_at, updated_at FROM capability_skill_custom_roots \
             ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], row_to_root)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
}

pub fn add_custom_root(db: &Db, raw_path: &str) -> AppResult<SkillCustomRoot> {
    let path = validate_dir(&validate_abs_path(raw_path)?)?;
    let now = now_iso();
    let id = uuid::Uuid::new_v4().to_string();
    db.with_transaction(|conn| {
        let exists: Option<String> = conn
            .query_row(
                "SELECT id FROM capability_skill_custom_roots WHERE path=?1",
                [path.to_string_lossy().to_string()],
                |r| r.get(0),
            )
            .optional()?;
        if exists.is_some() {
            return Err(AppError::Conflict("该目录已在自定义根列表中".into()));
        }
        conn.execute(
            "INSERT INTO capability_skill_custom_roots(id,path,enabled,created_at,updated_at) \
             VALUES (?1,?2,1,?3,?3)",
            params![id, path.to_string_lossy().to_string(), now],
        )?;
        conn.query_row(
            "SELECT id, path, enabled, created_at, updated_at FROM capability_skill_custom_roots WHERE id=?1",
            [id],
            row_to_root,
        )
        .map_err(AppError::from)
    })
}

pub fn remove_custom_root(db: &Db, id: &str) -> AppResult<bool> {
    let n = db.with_conn(|conn| {
        let n = conn.execute(
            "DELETE FROM capability_skill_custom_roots WHERE id=?1",
            [id],
        )?;
        Ok::<_, AppError>(n)
    })?;
    Ok(n > 0)
}

pub fn set_custom_root_enabled(db: &Db, id: &str, enabled: bool) -> AppResult<SkillCustomRoot> {
    db.with_conn(|conn| {
        let n = conn.execute(
            "UPDATE capability_skill_custom_roots SET enabled=?2, updated_at=?3 WHERE id=?1",
            params![id, i64::from(enabled), now_iso()],
        )?;
        if n == 0 {
            return Err(AppError::NotFound(format!("自定义根不存在: {id}")));
        }
        conn.query_row(
            "SELECT id, path, enabled, created_at, updated_at FROM capability_skill_custom_roots WHERE id=?1",
            [id],
            row_to_root,
        )
        .map_err(AppError::from)
    })
}

// ── 受管导入：临时目录 → 校验 → 原子提交 → 失败补偿 ──────────────────

/// 校验导入源：SKILL.md 存在、Frontmatter 可解析、目录内无根外符号链接。
pub fn validate_import_source(source: &Path) -> AppResult<()> {
    let skill_md = source.join("SKILL.md");
    if !skill_md.is_file() {
        return Err(AppError::Validation(
            "所选目录不是 Skill：缺少 SKILL.md".into(),
        ));
    }
    let raw = std::fs::read_to_string(&skill_md)?;
    let parsed = parse_document(&raw);
    if !parsed.has_frontmatter || !parsed.parse_error.is_empty() {
        return Err(AppError::Validation(
            "SKILL.md Frontmatter 缺失或无法解析，拒绝导入".into(),
        ));
    }
    // 拒绝目录内任何符号链接（避免把根外链接带进受管副本）。
    let mut stack = vec![source.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let entries = std::fs::read_dir(&dir)?;
        for entry in entries.flatten() {
            let ft = entry.file_type()?;
            if ft.is_symlink() {
                return Err(AppError::Validation(
                    "Skill 目录包含符号链接，拒绝导入".into(),
                ));
            }
            if ft.is_dir() {
                stack.push(entry.path());
            }
        }
    }
    Ok(())
}

/// 导入失败补偿：清理暂存/残留目录（ best-effort，不吞原始错误）。
pub fn cleanup_staging(dir: &Path) {
    let _ = std::fs::remove_dir_all(dir);
}

/// 供测试与生命周期复用：收集目录内相对路径集合（不含符号链接）。
pub fn collect_rel_paths(dir: &Path) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(cur) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&cur) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            let rel = entry
                .path()
                .strip_prefix(dir)
                .map(|r| r.to_string_lossy().replace('\\', "/"))
                .unwrap_or_default();
            if ft.is_dir() {
                stack.push(entry.path());
            } else if !rel.is_empty() {
                out.insert(rel);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;
    use rusqlite::params;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("td-b-files-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_skill(dir: &Path, md: &str, extras: &[(String, String)]) -> PathBuf {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(dir.join("SKILL.md"), md).unwrap();
        for (rel, content) in extras {
            let target = dir.join(rel);
            std::fs::create_dir_all(target.parent().unwrap()).unwrap();
            std::fs::write(target, content).unwrap();
        }
        dir.to_path_buf()
    }

    fn seed_installation(db: &Db, dir: &Path, adapter: &str) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO capability_skills \
                 (id,name,description,source_kind,source_path,scope,project_id,enabled,risk_level,\
                  risk_notes,version,format_ok,content,content_hash,missing,last_seen_at,created_at,\
                  updated_at,adapter_id,source_root_id,source_scope,agent_load_state) \
                 VALUES (?1,'t','','discovered',?2,'global',NULL,1,'low','[]','1.0.0',1,'','',0,?3,?3,?3,?4,'r','user','unknown')",
                params![id, dir.to_string_lossy().to_string(), now, adapter],
            )?;
            let outcome = index_installation(conn, &id, dir)?;
            conn.execute(
                "UPDATE capability_skills SET manifest_hash=?2, package_hash=?3, package_id=?3, \
                 file_count=?4 WHERE id=?1",
                params![id, outcome.manifest_hash, outcome.package_hash, outcome.file_count],
            )?;
            Ok::<_, AppError>(id)
        })
        .unwrap()
    }

    #[test]
    fn indexes_categories_and_paginates_over_sixty_files_without_truncation() {
        let db = Db::open_in_memory().unwrap();
        let root = temp_dir("root");
        let mut extras: Vec<(String, String)> = vec![
            ("scripts/run.py".into(), "print(1)".into()),
            ("references/ref.md".into(), "# ref".into()),
            ("prompts/p.txt".into(), "prompt".into()),
            ("assets/logo.png".into(), "\u{89}PNG\r\n\u{1a}\n".into()),
        ];
        for i in 0..65 {
            extras.push((format!("extra/f{i}.md"), format!("body {i}")));
        }
        let dir = write_skill(
            &root.join("big"),
            "---\nname: Big\ndescription: 大目录\n---\n\n正文",
            &extras,
        );
        let id = seed_installation(&db, &dir, "claude-code");

        // 分类完整。
        let counts: Vec<(String, i64)> = db
            .with_read(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT category, COUNT(*) FROM capability_skill_files WHERE installation_id=?1 AND is_dir=0 GROUP BY category",
                )?;
                let rows = stmt.query_map([&id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
                Ok::<_, AppError>(rows.collect::<Result<Vec<_>, _>>()?)
            })
            .unwrap();
        let count_of = |cat: &str| {
            counts
                .iter()
                .find(|(c, _)| c == cat)
                .map(|(_, n)| *n)
                .unwrap_or(0)
        };
        assert_eq!(count_of("script"), 1);
        assert_eq!(count_of("reference"), 1);
        assert_eq!(count_of("prompt"), 1);
        assert_eq!(count_of("asset"), 1);
        assert_eq!(count_of("other"), 65);

        // extra/ 目录 65 个文件，分页完整覆盖，无 60 文件截断。
        let mut collected = 0usize;
        let mut offset = 0;
        loop {
            let page = list_files(
                &db,
                &SkillFileQuery {
                    installation_id: id.clone(),
                    relative_dir: Some("extra".into()),
                    offset: Some(offset),
                    limit: Some(20),
                    query: None,
                    category: None,
                },
            )
            .unwrap();
            assert_eq!(page.total, 65);
            collected += page.nodes.len();
            if !page.has_more {
                break;
            }
            offset += 20;
            assert!(offset <= 65);
        }
        assert_eq!(collected, 65);

        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rejects_traversal_absolute_unc_and_symlink_escape() {
        let db = Db::open_in_memory().unwrap();
        let root = temp_dir("root");
        let dir = write_skill(&root.join("s"), "---\nname: S\n---\n\n正文", &[]);
        let id = seed_installation(&db, &dir, "claude-code");

        assert!(read_file_content(&db, &id, "../outside.txt").is_err());
        assert!(read_file_content(&db, &id, "sub/../../escape").is_err());
        assert!(read_file_content(&db, &id, "C:\\Windows\\win.ini").is_err());
        assert!(read_file_content(&db, &id, "\\\\server\\share\\x.txt").is_err());

        // 符号链接逃逸：尽力创建；环境不允许创建链接时跳过该断言。
        let outside = temp_dir("outside");
        std::fs::write(outside.join("secret.txt"), "secret").unwrap();
        let link = dir.join("link");
        #[cfg(windows)]
        {
            use std::os::windows::fs::symlink_dir;
            if symlink_dir(&outside, &link).is_ok() {
                assert!(read_file_content(&db, &id, "link/secret.txt").is_err());
            }
        }

        std::fs::remove_dir_all(root).ok();
        std::fs::remove_dir_all(outside).ok();
    }

    #[test]
    fn document_preserves_frontmatter_and_rejects_destroying_it() {
        let db = Db::open_in_memory().unwrap();
        let root = temp_dir("root");
        let original = "---\nname: Keep\ndescription: 原始\nversion: 1.0.0\n---\n\n原始正文";
        let dir = write_skill(&root.join("d"), original, &[]);
        let id = seed_installation(&db, &dir, "claude-code");

        let doc = read_document(&db, &id).unwrap();
        assert!(doc.frontmatter.contains("name: Keep"));
        assert!(doc
            .frontmatter_fields
            .iter()
            .any(|f| f.key == "name" && f.value == "Keep"));

        // 保留 Frontmatter 的完整 raw 保存：成功，正文更新、Frontmatter 仍在。
        let updated = "---\nname: Keep\ndescription: 原始\nversion: 1.0.0\n---\n\n更新后的正文";
        save_document(&db, &id, updated).unwrap();
        let doc2 = read_document(&db, &id).unwrap();
        assert!(doc2.body.contains("更新后的正文"));
        assert!(doc2.frontmatter.contains("name: Keep"));

        // 破坏/删除 Frontmatter：拒绝，磁盘原文不变。
        let broken = "# 没有 Frontmatter 的正文";
        assert!(save_document(&db, &id, broken).is_err());
        let on_disk = std::fs::read_to_string(dir.join("SKILL.md")).unwrap();
        assert!(on_disk.contains("---"), "拒绝保存后磁盘原文不得被覆盖");

        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn invalid_import_source_is_rejected_and_staging_is_cleaned_up() {
        let root = temp_dir("import");
        // 缺少 SKILL.md：校验拒绝。
        std::fs::create_dir_all(root.join("broken")).unwrap();
        assert!(validate_import_source(&root.join("broken")).is_err());

        // 暂存目录失败补偿：cleanup_staging 必须移除残留。
        let staging = root.join("staging");
        std::fs::create_dir_all(staging.join("nested")).unwrap();
        std::fs::write(staging.join("nested/x.txt"), "x").unwrap();
        cleanup_staging(&staging);
        assert!(!staging.exists());

        // 合法源通过校验（Frontmatter 可解析、无符号链接）。
        let good = root.join("good");
        write_skill(&good, "---\nname: Good\n---\n\n正文", &[]);
        validate_import_source(&good).unwrap();

        std::fs::remove_dir_all(root).ok();
    }
}
