//! 备份读取与校验：完整性、结构与引用。

use super::*;

/// section 行的快速解析：行内容保留原始 JSON 文本（不构造中间 Value 树）。
///
/// 十万级行的 section 每行 500 条，逐行构造 Value 再重写是分块备份的主要开销；
/// 这里借 `RawValue` 直接借用原始文本，落盘时原样写出。
#[derive(serde::Deserialize)]
pub struct RawSectionLine<'a> {
    #[serde(borrow)]
    table: &'a str,
    #[serde(borrow)]
    rows: Vec<&'a serde_json::value::RawValue>,
}

/// 解析 section 行的快速路径；形状不标准时返回 None，由调用方回退到通用解析。
pub fn parse_raw_section(line: &str) -> Option<RawSectionLine<'_>> {
    serde_json::from_str::<RawSectionLine>(line).ok()
}

/// 按原始文本判定记录类型。
///
/// 分块备份由本模块写出，`record` 永远是第一个字段且不含转义；
/// 判定不出来（外来文件、字段顺序不同）时返回 None，由调用方回退到通用解析。
pub fn peek_record(line: &str) -> Option<&str> {
    let rest = line.strip_prefix("{\"record\":\"")?;
    let end = rest.find('"')?;
    Some(&rest[..end])
}

pub fn read_bundle_impl(
    path: &Path,
    staging_dir: &Path,
    rows_dir: &Path,
    materialize: bool,
    secret: Option<&str>,
    recovery: Option<&str>,
) -> AppResult<ReadBackup> {
    // 重试用同一行目录时必须先清空：残留的旧表文件会被误读成这次备份的行。
    if rows_dir.exists() {
        std::fs::remove_dir_all(rows_dir)?;
    }
    let file = File::open(path)?;
    let mut reader = BufReader::with_capacity(1024 * 1024, file);
    let mut hasher = Sha256::new();
    let mut header: Option<serde_json::Value> = None;
    let mut section_counts: HashMap<String, usize> = HashMap::new();
    let mut section_writers: HashMap<String, BufWriter<File>> = HashMap::new();
    let mut settings = serde_json::Map::new();
    let mut sinks: HashMap<String, ArchiveSink> = HashMap::new();
    let mut staged: Vec<StagedArchive> = Vec::new();
    let mut asset_sinks: HashMap<String, AssetSink> = HashMap::new();
    let mut staged_assets: Vec<StagedAsset> = Vec::new();
    let mut integrity: Option<serde_json::Value> = None;
    let mut sealed_seen = false;
    // 密封备份的 BEK 与 backup_id：`clipboard_sealed` 必须先于 `asset_sealed` 出现，
    // 后续资产分块复用同一把密钥，避免每个文件重复走 Argon2 解封。
    let mut sealed_bek: Option<Zeroizing<[u8; 32]>> = None;
    let mut sealed_backup_id: Option<String> = None;
    let mut line_no = 0usize;
    let mut line_buf: Vec<u8> = Vec::new();

    loop {
        if !read_line_limited(&mut reader, MAX_LINE_BYTES, line_no + 1, &mut line_buf)? {
            break;
        }
        line_no += 1;
        if line_buf.iter().all(|b| b.is_ascii_whitespace()) {
            continue;
        }
        let line = line_str(&line_buf, line_no)?;
        if integrity.is_some() {
            return Err(AppError::Validation(
                "备份完整性校验行之后存在多余数据（文件可能被追加）".into(),
            ));
        }
        // 快路径：section 行的行内容按原始 JSON 文本捕获，
        // 省掉「整行 Value 树 + 每行重写」的一次全量分配与转义。
        // 记录类型按原始文本判定；判定不了或形状不标准时回退到通用解析。
        if peek_record(line) == Some("section") {
            if let Some(parsed) = parse_raw_section(line) {
                if parsed.table != "settings" {
                    if header.is_none() {
                        return Err(AppError::Validation("备份缺少头记录".into()));
                    }
                    if table_rule(parsed.table).is_none() {
                        return Err(AppError::Validation(format!(
                            "备份包含未登记的数据表 {}（拒绝静默丢失或覆盖）",
                            parsed.table
                        )));
                    }
                    hasher.update(line.as_bytes());
                    std::fs::create_dir_all(rows_dir)?;
                    if !section_writers.contains_key(parsed.table) {
                        // 空 section 也创建文件：完整扩展模块必须能区分「空表」与「缺表」
                        let file = File::create(rows_dir.join(format!("{}.jsonl", parsed.table)))?;
                        section_writers.insert(
                            parsed.table.to_string(),
                            BufWriter::with_capacity(1024 * 1024, file),
                        );
                    }
                    let sink = section_writers.get_mut(parsed.table).expect("刚插入");
                    for row in &parsed.rows {
                        sink.write_all(row.get().as_bytes())?;
                        sink.write_all(b"\n")?;
                    }
                    *section_counts.entry(parsed.table.to_string()).or_insert(0) +=
                        parsed.rows.len();
                    continue;
                }
            }
        }
        let value: serde_json::Value = serde_json::from_str(line.trim_end()).map_err(|e| {
            AppError::Validation(format!("备份第 {} 行不是合法 JSON: {}", line_no, e))
        })?;
        let record = value
            .get("record")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AppError::Validation(format!("备份第 {} 行缺少 record", line_no)))?
            .to_string();
        if record == "integrity" {
            let expect = value
                .get("sha256")
                .and_then(|v| v.as_str())
                .ok_or_else(|| AppError::Validation("完整性行缺少 sha256".into()))?;
            let got = sha_hex(hasher.clone());
            if !expect.eq_ignore_ascii_case(&got) {
                return Err(AppError::Validation(
                    "备份完整性校验失败：内容哈希不一致（文件损坏或被修改）".into(),
                ));
            }
            integrity = Some(value);
            continue;
        }
        hasher.update(line.as_bytes());
        match record.as_str() {
            "header" => {
                if header.is_some() || line_no != 1 {
                    return Err(AppError::Validation("备份头必须且只能出现在第一行".into()));
                }
                if value.get("app").and_then(|v| v.as_str()) != Some("task-dock")
                    || value.get("format").and_then(|v| v.as_str()) != Some(BUNDLE_FORMAT)
                {
                    return Err(AppError::Validation("不是 Task Dock 分块备份文件".into()));
                }
                let bv = value
                    .get("bundle_version")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                if bv != BUNDLE_VERSION {
                    return Err(AppError::Validation(format!(
                        "不支持的备份容器版本: {}",
                        bv
                    )));
                }
                let ev = value
                    .get("export_version")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                if !(1..=data::EXPORT_VERSION).contains(&ev) {
                    return Err(AppError::Validation(format!("不支持的数据版本: {}", ev)));
                }
                header = Some(value);
            }
            "section" => {
                if header.is_none() {
                    return Err(AppError::Validation("备份缺少头记录".into()));
                }
                let table = value
                    .get("table")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| AppError::Validation("section 缺少 table".into()))?;
                if table == "settings" {
                    if let Some(obj) = value.get("value").and_then(|v| v.as_object()) {
                        settings = obj.clone();
                    }
                    continue;
                }
                if table_rule(table).is_none() {
                    return Err(AppError::Validation(format!(
                        "备份包含未登记的数据表 {}（拒绝静默丢失或覆盖）",
                        table
                    )));
                }
                let rows = value
                    .get("rows")
                    .and_then(|v| v.as_array())
                    .ok_or_else(|| AppError::Validation(format!("{} section 缺少 rows", table)))?;
                std::fs::create_dir_all(rows_dir)?;
                if !section_writers.contains_key(table) {
                    // 空 section 也创建文件：完整扩展模块必须能区分「空表」与「缺表」
                    let file = File::create(rows_dir.join(format!("{}.jsonl", table)))?;
                    section_writers.insert(
                        table.to_string(),
                        BufWriter::with_capacity(1024 * 1024, file),
                    );
                }
                let sink = section_writers.get_mut(table).expect("刚插入");
                for row in rows {
                    serde_json::to_writer(&mut *sink, row).map_err(|e| {
                        AppError::Validation(format!(
                            "备份第 {} 行 {} 表数据无法写入暂存: {}",
                            line_no, table, e
                        ))
                    })?;
                    sink.write_all(b"\n")?;
                }
                *section_counts.entry(table.to_string()).or_insert(0) += rows.len();
            }
            "archive" => {
                if header.is_none() {
                    return Err(AppError::Validation("备份缺少头记录".into()));
                }
                let name = value
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                if unsafe_archive_name(name) {
                    return Err(AppError::Validation(format!("非法归档文件名: {}", name)));
                }
                let size = value.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                let sha = value
                    .get("sha256")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                let chunk = value.get("chunk").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                let content = value.get("data").and_then(|v| v.as_str()).unwrap_or("");
                let sink = match sinks.get_mut(name) {
                    Some(s) if chunk == s.next_chunk => s,
                    Some(_) => {
                        return Err(AppError::Validation(format!("归档 {} 分块顺序错误", name)))
                    }
                    None => {
                        if chunk != 0 {
                            return Err(AppError::Validation(format!("归档 {} 缺少首块", name)));
                        }
                        if staged.iter().any(|a| a.name == name) {
                            return Err(AppError::Validation(format!(
                                "归档 {} 重复出现（文件名冲突）",
                                name
                            )));
                        }
                        let (dest, file) = if materialize {
                            std::fs::create_dir_all(staging_dir)?;
                            let dest = staging_dir.join(name);
                            let f = File::create(&dest)?;
                            (dest, Some(BufWriter::new(f)))
                        } else {
                            (PathBuf::new(), None)
                        };
                        sinks.insert(
                            name.to_string(),
                            ArchiveSink {
                                name: name.to_string(),
                                path: dest,
                                expected_size: size,
                                expected_sha: sha.to_string(),
                                file,
                                hasher: Sha256::new(),
                                next_chunk: 0,
                                written: 0,
                            },
                        );
                        sinks.get_mut(name).expect("刚插入")
                    }
                };
                if let Some(file) = sink.file.as_mut() {
                    file.write_all(content.as_bytes())?;
                }
                sink.hasher.update(content.as_bytes());
                sink.written += content.len() as u64;
                sink.next_chunk += 1;
                if sink.written > sink.expected_size {
                    return Err(AppError::Validation(format!(
                        "归档 {} 写入超过声明大小",
                        sink.name
                    )));
                }
                if sink.written == sink.expected_size {
                    let sink = sinks.remove(name).expect("存在");
                    sink.finish(&mut staged)?;
                }
            }
            "asset" => {
                if header.is_none() {
                    return Err(AppError::Validation("备份缺少头记录".into()));
                }
                let rel = value
                    .get("path")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                safe_asset_rel(rel)?;
                let size = value.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                let sha = value
                    .get("sha256")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                if sha.len() != 64 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
                    return Err(AppError::Validation(format!(
                        "剪贴板资产 {} 缺少有效 SHA-256",
                        rel
                    )));
                }
                let chunk = value.get("chunk").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                let content = value.get("data").and_then(|v| v.as_str()).unwrap_or("");
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(content)
                    .map_err(|_| {
                        AppError::Validation(format!("剪贴板资产 {} 的 Base64 数据非法", rel))
                    })?;
                ingest_asset_chunk(
                    &mut asset_sinks,
                    &mut staged_assets,
                    staging_dir,
                    materialize,
                    rel,
                    size,
                    sha,
                    chunk,
                    &bytes,
                )?;
            }
            "asset_sealed" => {
                if header.is_none() {
                    return Err(AppError::Validation("备份缺少头记录".into()));
                }
                let bek = sealed_bek.as_ref().ok_or_else(|| {
                    AppError::Validation("备份含加密剪贴板资产，但缺少剪贴板加密记录".into())
                })?;
                let backup_id = sealed_backup_id.as_deref().ok_or_else(|| {
                    AppError::Validation("备份缺少剪贴板加密记录，无法绑定资产密钥".into())
                })?;
                let rel = value
                    .get("path")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                safe_asset_rel(rel)?;
                let size = value.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                let sha = value
                    .get("sha256")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                if sha.len() != 64 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
                    return Err(AppError::Validation(format!(
                        "剪贴板资产 {} 缺少有效 SHA-256",
                        rel
                    )));
                }
                let chunk = value.get("chunk").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                let sealed: backup_crypto::SealedSection =
                    serde_json::from_value(value.get("sealed").cloned().unwrap_or_default())
                        .map_err(|e| {
                            AppError::Validation(format!(
                                "剪贴板资产 {} 的加密分块损坏: {}",
                                rel, e
                            ))
                        })?;
                let aad = sealed_asset_aad(backup_id, rel, chunk);
                let plain = backup_crypto::open_section(&**bek, &aad, &sealed)?;
                ingest_asset_chunk(
                    &mut asset_sinks,
                    &mut staged_assets,
                    staging_dir,
                    materialize,
                    rel,
                    size,
                    sha,
                    chunk,
                    &plain,
                )?;
            }
            "clipboard_sealed" => {
                if header.is_none() {
                    return Err(AppError::Validation("备份缺少头记录".into()));
                }
                if sealed_seen {
                    return Err(AppError::Validation(
                        "备份含多条剪贴板加密记录（拒绝重复覆盖）".into(),
                    ));
                }
                sealed_seen = true;
                let sealed_in: ClipboardSealedIn = serde_json::from_value(value).map_err(|e| {
                    AppError::Validation(format!("剪贴板加密记录损坏: {}", e))
                })?;
                sealed_in.envelope.validate()?;
                let bek = match (secret, recovery) {
                    (Some(password), _) => {
                        backup_crypto::unwrap_with_password(&sealed_in.envelope, password)?
                    }
                    (None, Some(code)) => {
                        backup_crypto::unwrap_with_recovery(&sealed_in.envelope, code)?
                    }
                    (None, None) => {
                        return Err(AppError::PermissionRequired(
                            "该备份的剪贴板段已加密，需要输入备份口令或恢复密钥后才能恢复".into(),
                        ))
                    }
                };
                let aad = backup_crypto::section_aad(
                    &sealed_in.envelope.backup_id,
                    backup_crypto::SECTION_CLIPBOARD,
                );
                let plain = backup_crypto::open_section(&bek, &aad, &sealed_in.payload)?;
                let payload: SealedClipboardPayload =
                    serde_json::from_slice(&plain).map_err(|e| {
                        AppError::Validation(format!("剪贴板加密段解析失败: {}", e))
                    })?;
                sealed_backup_id = Some(sealed_in.envelope.backup_id.clone());
                sealed_bek = Some(bek);
                std::fs::create_dir_all(rows_dir)?;
                for entry in payload.tables {
                    let rule = table_rule(&entry.table).ok_or_else(|| {
                        AppError::Validation(format!(
                            "剪贴板加密段包含未登记的数据表 {}（拒绝静默丢失或覆盖）",
                            entry.table
                        ))
                    })?;
                    if rule.class != "clipboard" {
                        return Err(AppError::Validation(format!(
                            "剪贴板加密段包含非剪贴板数据表 {}",
                            entry.table
                        )));
                    }
                    if section_writers.contains_key(&entry.table) {
                        return Err(AppError::Validation(format!(
                            "数据表 {} 在备份中出现多次",
                            entry.table
                        )));
                    }
                    let file = File::create(rows_dir.join(format!("{}.jsonl", entry.table)))?;
                    let mut sink = BufWriter::with_capacity(1024 * 1024, file);
                    for row in &entry.rows {
                        serde_json::to_writer(&mut sink, row).map_err(|e| {
                            AppError::Validation(format!(
                                "剪贴板加密段 {} 表数据无法写入暂存: {}",
                                entry.table, e
                            ))
                        })?;
                        sink.write_all(b"\n")?;
                    }
                    let count = entry.rows.len();
                    section_counts.insert(entry.table.clone(), count);
                    section_writers.insert(entry.table, sink);
                }
            }
            other => return Err(AppError::Validation(format!("未知备份记录类型: {}", other))),
        }
    }

    for (table, writer) in section_writers.iter_mut() {
        writer
            .flush()
            .map_err(|e| AppError::Validation(format!("{} 表数据写入暂存失败: {}", table, e)))?;
    }
    section_writers.clear();

    let header = header.ok_or_else(|| AppError::Validation("备份文件为空".into()))?;
    let integrity = integrity
        .ok_or_else(|| AppError::Validation("备份文件不完整（缺少完整性校验行）".into()))?;
    if !sinks.is_empty() {
        return Err(AppError::Validation(format!(
            "备份不完整：{} 个归档分块缺失",
            sinks.len()
        )));
    }
    if !asset_sinks.is_empty() {
        return Err(AppError::Validation(format!(
            "备份不完整：{} 个剪贴板资产分块缺失",
            asset_sinks.len()
        )));
    }
    let manifest_version = header
        .get("manifest_version")
        .and_then(|v| v.as_i64())
        .unwrap_or(1);
    if manifest_version > MANIFEST_VERSION {
        return Err(AppError::Validation(format!(
            "备份清单版本 {} 高于当前支持的 {}，请升级应用后再恢复",
            manifest_version, MANIFEST_VERSION
        )));
    }
    let extended = header
        .get("extended_modules")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    // 可选用户配置：旧备份没有该字段 → None（本机配置保持不变）。
    // 单字段损坏只跳过该部分并产生 warning，绝不因此拒绝整个备份。
    let (config, config_warnings) = match header.get("config") {
        None | Some(serde_json::Value::Null) => (None, Vec::new()),
        Some(value) => crate::user_preferences::parse_bundle_config(value),
    };
    // 行数与完整性行一致，防止“合法哈希 + 截断 section”的自洽文件
    let counts = integrity
        .get("counts")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    for rule in BACKUP_TABLES {
        let table = rule.table;
        if table == "application_settings" {
            if let Some(expect) = counts.get(table).and_then(|v| v.as_i64()) {
                if expect != settings.len() as i64 {
                    return Err(AppError::Validation(format!(
                        "设置项数与完整性记录不一致：期望 {}，实际 {}",
                        expect,
                        settings.len()
                    )));
                }
            }
            continue;
        }
        if rule.extended && !extended {
            continue;
        }
        if rule.extended && !section_counts.contains_key(table) && counts.get(table).is_some() {
            return Err(AppError::Validation(format!(
                "备份缺少扩展数据表 {}（新格式备份必须完整声明）",
                table
            )));
        }
        let actual = section_counts.get(table).copied().unwrap_or(0) as i64;
        let expect = counts.get(table).and_then(|v| v.as_i64()).unwrap_or(-1);
        if expect >= 0 && expect != actual {
            return Err(AppError::Validation(format!(
                "{} 行数与完整性记录不一致：期望 {}，实际 {}",
                table, expect, actual
            )));
        }
    }

    // 资产校验：每个数据库引用必须有同名文件且大小/哈希一致；也不接受未引用的多余文件。
    // 暂存架托管文件带 `shelf/` 命名空间前缀，与剪贴板资产分开校验。
    let mut clip_assets = Vec::new();
    let mut shelf_staged = Vec::new();
    let mut voice_staged = Vec::new();
    let mut collab_staged = Vec::new();
    for asset in &staged_assets {
        if asset.rel.starts_with("shelf/") {
            shelf_staged.push(asset);
        } else if asset.rel.starts_with("voice/") {
            voice_staged.push(asset);
        } else if asset.rel.starts_with("collab/") {
            collab_staged.push(asset);
        } else {
            clip_assets.push(asset);
        }
    }
    let mut asset_by_rel: HashMap<&str, &StagedAsset> = HashMap::new();
    for asset in &clip_assets {
        asset_by_rel.insert(asset.rel.as_str(), asset);
    }
    // 协作可视化资产：每行必须对应一个文件（大小/SHA-256 一致），也不接受多余文件。
    if !collab_staged.is_empty() {
        let mut by_rel: HashMap<String, &StagedAsset> = HashMap::new();
        for asset in &collab_staged {
            by_rel.insert(asset.rel.clone(), asset);
        }
        let mut seen: HashSet<String> = HashSet::new();
        for_each_spilled_row(rows_dir, "collab_visual_assets", |index, row| {
            let project = row
                .get("project_id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| {
                    AppError::Validation(format!(
                        "collab_visual_assets 第 {} 行缺少 project_id",
                        index + 1
                    ))
                })?;
            let path = row.get("path").and_then(|v| v.as_str()).ok_or_else(|| {
                AppError::Validation(format!(
                    "collab_visual_assets 第 {} 行缺少 path",
                    index + 1
                ))
            })?;
            let file = Path::new(path)
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or_else(|| {
                    AppError::Validation(format!(
                        "collab_visual_assets 第 {} 行路径非法",
                        index + 1
                    ))
                })?;
            let rel = format!(
                "collab/{}/{}",
                crate::collab::util::sanitize_filename(project),
                file
            );
            let asset = by_rel.get(&rel).ok_or_else(|| {
                AppError::Validation(format!("备份缺少协作资产文件: {rel}"))
            })?;
            let expect_sha = row.get("sha256").and_then(|v| v.as_str()).unwrap_or("");
            if expect_sha != asset.sha256 {
                return Err(AppError::Validation(format!(
                    "协作资产 {rel} 的 SHA-256 与数据库记录不一致"
                )));
            }
            if let Some(expected) = row.get("size_bytes").and_then(|v| v.as_i64()) {
                if expected >= 0 && expected as u64 != asset.size {
                    return Err(AppError::Validation(format!(
                        "协作资产 {rel} 大小与数据库记录不一致：记录 {}，实际 {}",
                        expected, asset.size
                    )));
                }
            }
            seen.insert(rel);
            Ok(())
        })?;
        for asset in &collab_staged {
            if !seen.contains(&asset.rel) {
                return Err(AppError::Validation(format!(
                    "备份包含未被数据库引用的协作资产: {}",
                    asset.rel
                )));
            }
        }
    }
    let mut referenced: HashSet<String> = HashSet::new();
    if extended {
        for_each_spilled_row(rows_dir, "clipboard_assets", |index, row| {
            let raw = row.get("path").and_then(|v| v.as_str()).ok_or_else(|| {
                AppError::Validation(format!("clipboard_assets 第 {} 行缺少 path", index + 1))
            })?;
            safe_asset_rel(raw)?;
            let asset = asset_by_rel
                .get(raw)
                .ok_or_else(|| AppError::Validation(format!("备份缺少剪贴板资产文件: {}", raw)))?;
            if let Some(expected) = row.get("byte_size").and_then(|v| v.as_i64()) {
                if expected > 0 && expected as u64 != asset.size {
                    return Err(AppError::Validation(format!(
                        "剪贴板资产 {} 大小与数据库记录不一致：记录 {}，实际 {}",
                        raw, expected, asset.size
                    )));
                }
            }
            referenced.insert(raw.to_string());
            Ok(())
        })?;
        for asset in &clip_assets {
            if !referenced.contains(&asset.rel) {
                return Err(AppError::Validation(format!(
                    "备份包含未被数据库引用的剪贴板资产: {}",
                    asset.rel
                )));
            }
        }
        // 暂存架托管文件：引用集合 = 全部 managed_path + 图片条目的确定性缩略图。
        let mut shelf_expected: HashMap<String, i64> = HashMap::new();
        for_each_spilled_row(rows_dir, "shelf_items", |index, row| {
            let id = row
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| {
                    AppError::Validation(format!("shelf_items 第 {} 行缺少 id", index + 1))
                })?
                .to_string();
            if let Some(mp) = row.get("managed_path").and_then(|v| v.as_str()) {
                if !mp.is_empty() {
                    safe_shelf_rel(mp)?;
                    let size = row.get("byte_size").and_then(|v| v.as_i64()).unwrap_or(0);
                    shelf_expected.insert(format!("shelf/{}", mp), size);
                }
            }
            let kind = row.get("kind").and_then(|v| v.as_str()).unwrap_or("");
            if kind == "image" {
                shelf_expected.insert(format!("shelf/thumbs/{}.png", id), 0);
            }
            Ok(())
        })?;
        for asset in &shelf_staged {
            let expected = *shelf_expected.get(asset.rel.as_str()).ok_or_else(|| {
                AppError::Validation(format!(
                    "备份包含未被数据库引用的暂存架托管文件: {}",
                    asset.rel
                ))
            })?;
            if expected > 0 && expected as u64 != asset.size {
                return Err(AppError::Validation(format!(
                    "暂存架托管文件 {} 大小与数据库记录不一致：记录 {}，实际 {}",
                    asset.rel, expected, asset.size
                )));
            }
        }
        let mut voice_expected: HashMap<String, (u64, String)> = HashMap::new();
        for_each_spilled_row(rows_dir, "voice_assets", |index, row| {
            let sha = row.get("sha256").and_then(|v| v.as_str()).ok_or_else(|| {
                AppError::Validation(format!("voice_assets 第 {} 行缺少 sha256", index + 1))
            })?;
            let media_type = row
                .get("media_type")
                .and_then(|v| v.as_str())
                .ok_or_else(|| {
                    AppError::Validation(format!("voice_assets 第 {} 行缺少 media_type", index + 1))
                })?;
            let rel = crate::audio::voice_packs::voice_asset_rel(sha, media_type)?;
            let size = row
                .get("size_bytes")
                .and_then(|v| {
                    v.as_u64()
                        .or_else(|| v.as_i64().and_then(|n| u64::try_from(n).ok()))
                })
                .ok_or_else(|| {
                    AppError::Validation(format!(
                        "voice_assets 第 {} 行 size_bytes 非法",
                        index + 1
                    ))
                })?;
            if voice_expected
                .insert(rel.clone(), (size, sha.to_string()))
                .is_some()
            {
                return Err(AppError::Validation(format!(
                    "voice_assets 存在重复文件摘要: {}",
                    rel
                )));
            }
            Ok(())
        })?;
        let mut seen_voice = HashSet::new();
        for asset in &voice_staged {
            let (expected_size, expected_sha) =
                voice_expected.get(&asset.rel).ok_or_else(|| {
                    AppError::Validation(format!("备份包含未被数据库登记的语音资产: {}", asset.rel))
                })?;
            let filename_sha = asset
                .rel
                .strip_prefix("voice/")
                .and_then(|name| name.rsplit_once('.').map(|(sha, _)| sha))
                .unwrap_or_default();
            if *expected_size != asset.size
                || expected_sha != filename_sha
                || asset.sha256 != expected_sha.as_str()
            {
                return Err(AppError::Validation(format!(
                    "语音资产 {} 与数据库摘要或大小不一致",
                    asset.rel
                )));
            }
            seen_voice.insert(asset.rel.as_str());
        }
        for rel in voice_expected.keys() {
            if !seen_voice.contains(rel.as_str()) {
                return Err(AppError::Validation(format!(
                    "备份缺少语音资产文件: {}",
                    rel
                )));
            }
        }
        // 计数只针对剪贴板资产：暂存架/语音/协作资产各有独立命名空间与独立计数键。
        // 旧版本写入端曾把三类资产合并进 `assets`/`asset_bytes`（读取端仍按分类核对），
        // 这里同时接受该历史口径，避免旧备份在升级后被判损坏。
        let advertised = counts.get("assets").and_then(|v| v.as_i64()).unwrap_or(-1);
        let all_asset_count = (clip_assets.len() + shelf_staged.len() + voice_staged.len()) as i64;
        if advertised >= 0 && advertised != clip_assets.len() as i64 && advertised != all_asset_count
        {
            return Err(AppError::Validation(format!(
                "资产数量与完整性记录不一致：期望 {}，实际 {}",
                advertised,
                clip_assets.len()
            )));
        }
        let advertised_bytes = counts
            .get("asset_bytes")
            .and_then(|v| v.as_u64())
            .unwrap_or(u64::MAX);
        let actual_bytes: u64 = clip_assets.iter().map(|a| a.size).sum();
        let all_asset_bytes: u64 = staged_assets.iter().map(|a| a.size).sum();
        if advertised_bytes != u64::MAX
            && advertised_bytes != actual_bytes
            && advertised_bytes != all_asset_bytes
        {
            return Err(AppError::Validation(format!(
                "资产总字节与完整性记录不一致：期望 {}，实际 {}",
                advertised_bytes, actual_bytes
            )));
        }
        let advertised_collab = counts
            .get("collab_assets")
            .and_then(|v| v.as_i64())
            .unwrap_or(-1);
        if advertised_collab >= 0 && advertised_collab != collab_staged.len() as i64 {
            return Err(AppError::Validation(format!(
                "协作资产数量与完整性记录不一致：期望 {}，实际 {}",
                advertised_collab,
                collab_staged.len()
            )));
        }
        let advertised_collab_bytes = counts
            .get("collab_asset_bytes")
            .and_then(|v| v.as_u64())
            .unwrap_or(u64::MAX);
        let actual_collab_bytes: u64 = collab_staged.iter().map(|a| a.size).sum();
        if advertised_collab_bytes != u64::MAX && advertised_collab_bytes != actual_collab_bytes {
            return Err(AppError::Validation(format!(
                "协作资产总字节与完整性记录不一致：期望 {}，实际 {}",
                advertised_collab_bytes, actual_collab_bytes
            )));
        }
    } else if !staged_assets.is_empty() {
        return Err(AppError::Validation(
            "旧格式备份不应包含剪贴板资产记录".into(),
        ));
    }

    // 内存中只保留元信息与设置；业务表行已按表落到 rows_dir。
    let data = serde_json::json!({
        "app": "task-dock",
        "version": header.get("export_version").and_then(|v| v.as_i64()).unwrap_or(0),
        "exported_at": header.get("exported_at").cloned().unwrap_or(serde_json::Value::Null),
        "backup_kind": header.get("backup_kind").cloned().unwrap_or(serde_json::Value::Null),
        "partial": header.get("partial").cloned().unwrap_or(serde_json::Value::Bool(true)),
        "manifest_version": manifest_version,
        "extended_modules": extended,
        "config_included": config.is_some(),
        // registry 头透传：导入侧以「导出时的表注册表」校验扩展模块完整性，
        // 旧备份（registry 无新表）不会因新版新增扩展表被误判为不完整。
        "registry": header.get("registry").cloned().unwrap_or(serde_json::Value::Null),
        "bundle_payload_sha256": integrity.get("sha256").cloned().unwrap_or(serde_json::Value::Null),
        "asset_manifest": serde_json::Value::Array(
            staged_assets
                .iter()
                .map(|a| {
                    serde_json::json!({
                        "path": a.rel,
                        "size": a.size,
                        "sha256": a.sha256,
                    })
                })
                .collect(),
        ),
        "settings": serde_json::Value::Object(settings),
    });
    Ok(ReadBackup {
        data,
        rows_dir: rows_dir.to_path_buf(),
        kind: header
            .get("backup_kind")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
            .to_string(),
        partial: header
            .get("partial")
            .and_then(|v| v.as_bool())
            .unwrap_or(true),
        counts,
        archives: staged,
        assets: staged_assets,
        extended,
        clipboard_sealed: header
            .get("clipboard_sealed")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        manifest_version,
        config,
        warnings: config_warnings,
    })
}

/// 未密封的备份是否携带剪贴板行：需要提示用户这是一次性明文→本机密文迁移。
///
/// 只看头部的全库计数，不解析正文；计数为 0 或缺失时视为没有剪贴板数据，不做误导性提示。
pub fn clipboard_legacy_needs_migration(header: &serde_json::Value) -> bool {
    if header
        .get("clipboard_sealed")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return false;
    }
    let Some(counts) = header.get("totals").and_then(|v| v.as_object()) else {
        return false;
    };
    BACKUP_TABLES
        .iter()
        .filter(|rule| rule.class == "clipboard")
        .any(|rule| {
            counts
                .get(rule.table)
                .and_then(|v| v.as_i64())
                .unwrap_or(0)
                > 0
        })
}

/// 读取首行元信息（备份列表展示用；不校验整个文件）。
pub fn bundle_meta(path: &Path) -> Option<serde_json::Value> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let value: serde_json::Value = serde_json::from_str(line.trim_end()).ok()?;
    if value.get("format").and_then(|v| v.as_str()) != Some(BUNDLE_FORMAT) {
        return None;
    }
    Some(serde_json::json!({
        "format": "bundle",
        "kind": value.get("backup_kind").cloned().unwrap_or(serde_json::Value::Null),
        "partial": value.get("partial").cloned().unwrap_or(serde_json::Value::Bool(true)),
        "partial_reasons": value.get("partial_reasons").cloned().unwrap_or(serde_json::Value::Null),
        "truncated_tables": value.get("truncated_tables").cloned().unwrap_or(serde_json::Value::Null),
        "counts": value.get("totals").cloned().unwrap_or(serde_json::Value::Null),
        "manifest_version": value.get("manifest_version").cloned().unwrap_or(serde_json::Value::Null),
        "extended_modules": value.get("extended_modules").cloned().unwrap_or(serde_json::Value::Bool(false)),
        // 可选用户配置（快捷键 / 语言 / 微件布局）；旧备份缺省即 false。
        "config_included": value.get("config_included").cloned().unwrap_or(serde_json::Value::Bool(false)),
        // 剪贴板段是否加密：true 时恢复必须输入备份口令。
        "clipboard_sealed": value.get("clipboard_sealed").cloned().unwrap_or(serde_json::Value::Bool(false)),
        "clipboard_recovery_slot": value.get("clipboard_recovery_slot").cloned().unwrap_or(serde_json::Value::Bool(false)),
        "clipboard_assets_sealed": value.get("clipboard_assets_sealed").cloned().unwrap_or(serde_json::Value::Bool(false)),
        // 未密封且确有剪贴板行：导入时需要一次性明文→本机密文迁移提示。
        "clipboard_migration_required": clipboard_legacy_needs_migration(&value),
        "exported_at": value.get("exported_at").cloned().unwrap_or(serde_json::Value::Null),
    }))
}

/// 流式计算文件大小与 SHA-256（恢复续跑时校验目标文件是否已是提交内容）。
pub(crate) fn sha256_file(path: &Path) -> AppResult<(u64, String)> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1024 * 1024];
    let mut size = 0u64;
    loop {
        let n = std::io::Read::read(&mut file, &mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        size += n as u64;
    }
    Ok((size, sha_hex(hasher)))
}
