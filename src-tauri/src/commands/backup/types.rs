//! 备份来源、写入结果与读取快照类型。

use super::*;

/// 备份来源目录：归档、剪贴板资产、暂存架托管文件、语音包资产与用户配置。
#[derive(Debug, Clone, Copy, Default)]
pub struct BackupSources<'a> {
    pub archive_dir: Option<&'a Path>,
    pub clipboard_dir: Option<&'a Path>,
    /// 文件暂存架托管根目录（data_dir/shelf）；None = 不打包托管副本
    pub shelf_dir: Option<&'a Path>,
    /// 应用数据目录：读取 `preferences.json` / `hotkeys.json` 写入可选 config 记录，
    /// 并据此定位 `collab-assets/`（协作中心图片资产）。
    /// None = 不打包用户配置与协作资产（旧调用方/单元测试保持原有行为）。
    pub data_dir: Option<&'a Path>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BackupKind {
    Quick,
    Full,
}

impl BackupKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Quick => "quick",
            Self::Full => "full",
        }
    }

    pub fn from_full_flag(full: Option<bool>) -> Self {
        if full.unwrap_or(false) {
            Self::Full
        } else {
            Self::Quick
        }
    }

    pub fn is_full(self) -> bool {
        matches!(self, Self::Full)
    }
}

#[derive(Debug, Clone)]
pub struct BackupWriteResult {
    pub path: PathBuf,
    pub kind: &'static str,
    pub partial: bool,
    pub bytes: u64,
    pub sha256: String,
    pub counts: serde_json::Value,
    /// 是否打包含快捷键/语言/微件布局的可选 config 记录。
    pub config_included: bool,
    /// 配置读取/归一化警告（未知动作、损坏文件等）；不影响数据备份成功。
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct StagedArchive {
    pub name: String,
    pub path: PathBuf,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone)]
pub struct StagedAsset {
    /// 相对剪贴板根目录的路径（images/... 或 thumbs/...）
    pub rel: String,
    pub path: PathBuf,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug)]
pub struct ReadBackup {
    /// 仅元信息与设置（不含业务表行）：行数据按表落到 `rows_dir`，避免整包 JSON 树常驻。
    pub data: serde_json::Value,
    /// 每张表一个 JSONL 文件（`<table>.jsonl`）；空表也保留文件以表达「显式存在」。
    pub rows_dir: PathBuf,
    pub kind: String,
    pub partial: bool,
    pub counts: serde_json::Value,
    pub archives: Vec<StagedArchive>,
    pub assets: Vec<StagedAsset>,
    /// 新格式 bundle 明确携带扩展模块（剪贴板/工作现场/行动中心）。
    pub extended: bool,
    /// 来源备份是否已对剪贴板段做 BEK 加密；false 表示旧明文/本机 CEK 形态，
    /// 导入加密库时必须走 `normalize_clipboard_for_restore` 的一次性迁移。
    pub clipboard_sealed: bool,
    pub manifest_version: i64,
    /// header 内可选的用户配置（快捷键/语言/微件）；旧备份为 None。
    pub config: Option<crate::user_preferences::BundleConfig>,
    /// 配置解析/归一化警告（不阻断恢复）。
    pub warnings: Vec<String>,
}

pub fn sha_hex(hasher: Sha256) -> String {
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect()
}

/// 原子替换：目标存在先轮换，替换失败恢复旧文件；旧文件永不先删。
pub(crate) fn commit_file(tmp: &Path, target: &Path) -> AppResult<()> {
    if !target.exists() {
        std::fs::rename(tmp, target)?;
        return Ok(());
    }
    // 目标是目录时绝不能轮换：否则用户的目录会被改名让位给备份文件。
    if target.is_dir() {
        return Err(AppError::Validation(format!(
            "备份目标是已存在的目录，拒绝覆盖: {}",
            target.display()
        )));
    }
    let backup = target.with_extension(format!(
        "previous-{}",
        &uuid::Uuid::new_v4().to_string()[..8]
    ));
    std::fs::rename(target, &backup)?;
    if let Err(e) = std::fs::rename(tmp, target) {
        let _ = std::fs::rename(&backup, target);
        return Err(e.into());
    }
    let _ = std::fs::remove_file(&backup);
    Ok(())
}

pub struct BundleWriter {
    pub path: PathBuf,
    pub file: BufWriter<File>,
    pub hasher: Sha256,
    pub bytes: u64,
}

impl BundleWriter {
    pub fn create(path: &Path) -> AppResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let file = File::create(path)?;
        Ok(Self {
            path: path.to_path_buf(),
            file: BufWriter::new(file),
            hasher: Sha256::new(),
            bytes: 0,
        })
    }

    pub fn line<T: Serialize>(&mut self, value: &T) -> AppResult<()> {
        let mut buf = serde_json::to_vec(value)?;
        buf.push(b'\n');
        if buf.len() > MAX_LINE_BYTES {
            return Err(AppError::Validation(format!(
                "备份记录行超过 {} 字节上限",
                MAX_LINE_BYTES
            )));
        }
        self.hasher.update(&buf);
        self.file.write_all(&buf)?;
        self.bytes += buf.len() as u64;
        Ok(())
    }

    pub fn finish(mut self, footer: &serde_json::Value, sha256: &str) -> AppResult<(u64, String)> {
        let mut value = footer.clone();
        if let Some(obj) = value.as_object_mut() {
            obj.insert("sha256".into(), serde_json::Value::String(sha256.into()));
            obj.insert(
                "algorithm".into(),
                serde_json::Value::String("sha256".into()),
            );
        }
        let mut buf = serde_json::to_vec(&value)?;
        buf.push(b'\n');
        self.file.write_all(&buf)?;
        self.file.flush()?;
        self.file.get_ref().sync_all()?;
        Ok((self.bytes, sha256.to_string()))
    }

    pub fn abort(self) {
        drop(self.file);
        let _ = std::fs::remove_file(&self.path);
    }
}
