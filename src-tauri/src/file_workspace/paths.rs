//! 路径校验与名称清洗。

use super::*;

pub(crate) fn attribute_names(attrs: u32) -> Vec<&'static str> {
    let mut names = Vec::new();
    if attrs & FILE_ATTRIBUTE_READONLY != 0 {
        names.push("readonly");
    }
    if attrs & FILE_ATTRIBUTE_HIDDEN != 0 {
        names.push("hidden");
    }
    if attrs & FILE_ATTRIBUTE_SYSTEM != 0 {
        names.push("system");
    }
    if attrs & FILE_ATTRIBUTE_DIRECTORY != 0 {
        names.push("directory");
    }
    if attrs & FILE_ATTRIBUTE_ARCHIVE != 0 {
        names.push("archive");
    }
    if attrs & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        names.push("reparse");
    }
    if attrs & FILE_ATTRIBUTE_COMPRESSED != 0 {
        names.push("compressed");
    }
    if attrs & FILE_ATTRIBUTE_ENCRYPTED != 0 {
        names.push("encrypted");
    }
    if attrs & FILE_ATTRIBUTE_OFFLINE != 0 {
        names.push("offline");
    }
    if attrs & FILE_ATTRIBUTE_SPARSE_FILE != 0 {
        names.push("sparse");
    }
    if attrs & FILE_ATTRIBUTE_TEMPORARY != 0 {
        names.push("temporary");
    }
    if names.is_empty() {
        // FILE_ATTRIBUTE_NORMAL(0x80) 只有在单独设置时才有意义；按结果兜底。
        names.push("normal");
    }
    names
}

/// SystemTime → Unix 毫秒（chrono 转换；失败返回 None 的分支由调用方 map 处理）。
pub(crate) fn unix_ms(t: std::time::SystemTime) -> i64 {
    chrono::DateTime::<chrono::Utc>::from(t).timestamp_millis()
}

// ── 路径与名称校验 ───────────────────────────────────────────────────────

/// Windows 路径词法规范化（不访问文件系统，比较与操作共用同一形态）：
/// - 拒绝设备路径 `\\.\`（文件管理器语义下无意义且危险）；
/// - 剥离 `\\?\` / `\\?\UNC\` verbatim 前缀（canonicalize 的产物还原为普通路径）；
/// - `/` 统一为 `\`、合并重复分隔符、去掉尾部 `\`（根除外）；
/// - 词法解析 `.` 与 `..`（越出根时停在根，不产生 ".." 分量）；
/// - 盘符统一大写；UNC 保持 `\\server\share\...` 结构（server/share 两段是基底）。
pub fn normalize_lexical(raw: &Path) -> PathBuf {
    let s = raw.to_string_lossy().trim().to_string();
    if s.is_empty() {
        return PathBuf::new();
    }
    // 前缀分类：verbatim UNC / verbatim 盘符 / 普通 UNC / 盘符。
    let (is_unc, body): (bool, String) = if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        (true, rest.to_string())
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        if rest.starts_with(r"\\") {
            (true, rest[2..].to_string())
        } else {
            (false, rest.to_string())
        }
    } else if let Some(rest) = s.strip_prefix(r"\\.\") {
        // 设备路径：保留原样返回（validate_abs_path 拒绝；这里不拼装）。
        return PathBuf::from(format!(r"\\.\{rest}"));
    } else if let Some(rest) = s.strip_prefix(r"\\") {
        (true, rest.to_string())
    } else {
        (false, s.clone())
    };
    let normalized_body = body.replace('/', "\\");
    let parts: Vec<&str> = normalized_body.split('\\').collect();
    if is_unc {
        // UNC：server 与 share 是根基底，`..` 不可越过。
        let mut base: Vec<String> = parts.iter().take(2).map(|p| (*p).to_string()).collect();
        let mut stack: Vec<String> = Vec::new();
        for part in parts.iter().skip(2) {
            match *part {
                "" | "." => {}
                ".." => {
                    stack.pop();
                }
                other => stack.push(other.to_string()),
            }
        }
        let mut out = String::from(r"\\");
        out.push_str(&base.remove(0));
        if let Some(share) = base.pop() {
            out.push('\\');
            out.push_str(&share);
            for seg in &stack {
                out.push('\\');
                out.push_str(seg);
            }
        }
        return PathBuf::from(out);
    }
    // 盘符路径：第一段若是 `C:` 形态则作为基底（`..` 不可越过盘符根）。
    let drive_base: Option<String> = parts.first().and_then(|p| {
        let b = p.as_bytes();
        if b.len() == 2 && b[1] == b':' && b[0].is_ascii_alphabetic() {
            Some(p.to_ascii_uppercase())
        } else {
            None
        }
    });
    let mut stack: Vec<String> = Vec::new();
    for part in parts.iter().skip(if drive_base.is_some() { 1 } else { 0 }) {
        match *part {
            "" | "." => {}
            ".." => {
                stack.pop(); // 空栈时停：`..` 越出根只停在根，不产生 ".." 分量
            }
            other => stack.push(other.to_string()),
        }
    }
    match drive_base {
        Some(drive) => {
            if stack.is_empty() {
                PathBuf::from(format!("{drive}\\"))
            } else {
                PathBuf::from(format!("{drive}\\{}", stack.join("\\")))
            }
        }
        None if stack.is_empty() => PathBuf::new(),
        None => PathBuf::from(stack.join("\\")),
    }
}

/// 绝对路径校验 + 词法规范化：所有文件操作与比较统一使用规范化结果，
/// 使 `C:\a\..\protected` 这类穿越写法在比较与操作前就被解析为真实形态。
pub fn validate_abs_path(raw: &str) -> AppResult<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("路径为空".into()));
    }
    if trimmed.chars().count() > 4096 {
        return Err(AppError::Validation("路径过长".into()));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(AppError::Validation("路径含非法控制字符".into()));
    }
    if trimmed.starts_with(r"\\.\") || trimmed.starts_with(r"\\??\") {
        return Err(AppError::Validation("不支持设备路径".into()));
    }
    let p = normalize_lexical(Path::new(trimmed));
    if !p.is_absolute() {
        return Err(AppError::Validation("必须是绝对路径".into()));
    }
    Ok(p)
}

/// 是否为「根」（盘符根 / UNC share 根）：这类路径绝不允许删除。
pub(crate) fn is_root_path(path: &Path) -> bool {
    let n = normalize_lexical(path);
    if n.as_os_str().is_empty() {
        return true;
    }
    match n.parent() {
        None => true,
        Some(par) => par == n,
    }
}

/// 比较键：词法规范化 + 小写 + 统一去尾分隔符（根 "C:\" → "c:"）。
/// 边界安全：`C:\AppData` 与 `C:\AppDataBackup` 的键互不为前缀（比较带 `\` 边界）。
pub(crate) fn path_key(path: &Path) -> String {
    let mut s = normalize_lexical(path)
        .to_string_lossy()
        .to_ascii_lowercase();
    while s.len() > 1 && s.ends_with('\\') {
        s.pop();
    }
    // 根 "c:" 与 UNC "\\\\srv\\share" 保持无尾分隔符形态。
    s
}

/// 校验「已存在的目录」；不存在/不是目录分别报错（前端按错误类型提示失效目录）。
pub fn validate_dir(path: &Path) -> AppResult<PathBuf> {
    let meta = fs::metadata(path)
        .map_err(|e| AppError::NotFound(format!("目录不可访问: {}（{e}）", path.display())))?;
    if !meta.is_dir() {
        return Err(AppError::Validation(format!(
            "不是目录: {}",
            path.display()
        )));
    }
    Ok(path.to_path_buf())
}

/// Windows 保留设备名（不含扩展名判断前的主名）。
const RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// 名称清洗（单路径分量）：禁止分隔符/保留名/`.`/`..`/结尾点空格；不做路径拼接安全假设。
pub fn sanitize_name(raw: &str) -> AppResult<String> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(AppError::Validation("名称不能为空".into()));
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(AppError::Validation(format!(
            "名称超过 {MAX_NAME_CHARS} 字符"
        )));
    }
    if name == "." || name == ".." {
        return Err(AppError::Validation("名称不能是 . 或 ..".into()));
    }
    if name.chars().any(|c| {
        c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
    }) {
        return Err(AppError::Validation("名称含非法字符".into()));
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return Err(AppError::Validation("名称不能以点或空格结尾".into()));
    }
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    if RESERVED_NAMES.contains(&stem.as_str()) {
        return Err(AppError::Validation(format!(
            "名称是 Windows 保留名: {stem}"
        )));
    }
    Ok(name.to_string())
}

/// 路径是否位于 root 之内（含相等）。词法规范化 + 分量边界比较：
/// `C:\AppData` 与 `C:\AppDataBackup` 互不匹配；`/`、`..`、大小写、重复分隔符先归一。
pub(crate) fn is_under(path: &Path, root: &Path) -> bool {
    let inner = path_key(path);
    let outer = path_key(root);
    inner == outer || inner.starts_with(&format!("{outer}\\"))
}

/// 解析真实路径（junction/symlink 防绕过）：对已存在的最深祖先 canonicalize
/// （重解析点在此被解析为真实目标），不存在的尾部保持词法形式拼接。
/// 结果可能带 `\\?\` 前缀——比较统一走 path_key（会剥离）。
pub(crate) fn real_path(path: &Path) -> PathBuf {
    if let Ok(real) = fs::canonicalize(path) {
        return real;
    }
    let mut cur = path.to_path_buf();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    loop {
        match cur.parent() {
            Some(par) if par != cur => {
                if let Some(name) = cur.file_name() {
                    tail.push(name.to_os_string());
                }
                cur = par.to_path_buf();
            }
            _ => break,
        }
    }
    let mut real = fs::canonicalize(&cur).unwrap_or(cur);
    for part in tail.into_iter().rev() {
        real.push(part);
    }
    real
}

/// 确认路径不在任何受保护目录内（删除/移动目标、复制目标等写入侧调用）。
/// 两道检查：①词法路径（规范化 + 边界）；②真实路径（junction/symlink 指进
/// 保护目录的绕过写法）。TOCTOU 说明：预检查无法完全消除「检查后目录被换成
/// junction」的窗口；递归层对重解析点不跟随、深度/总量有界构成第二道防线，
/// 完全消除需 open-by-handle +FILE_FLAG_OPEN_REPARSE_POINT（后续工作）。
pub fn ensure_not_protected(path: &Path, protected: &[PathBuf]) -> AppResult<()> {
    for root in protected {
        if is_under(path, root) {
            return Err(AppError::Validation(format!(
                "不允许操作 TaskDock 数据目录内部: {}",
                path.display()
            )));
        }
    }
    let real = real_path(path);
    for root in protected {
        // 受保护根本身也可能经链接/短路径给出：同样取真实路径再比较。
        if is_under(&real, &real_path(root)) {
            return Err(AppError::Validation(format!(
                "路径经链接指向受保护目录，拒绝操作: {}",
                path.display()
            )));
        }
    }
    Ok(())
}
