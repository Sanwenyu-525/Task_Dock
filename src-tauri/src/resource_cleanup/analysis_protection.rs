//! 只读空间扫描也遵守文件工作区应用数据目录边界。
use crate::{error::AppResult, file_workspace as fw};
use std::path::{Path, PathBuf};

pub(super) struct ScanScope {
    root: PathBuf,
    real_root: PathBuf,
    protected: Vec<PathBuf>,
    real_protected: Vec<PathBuf>,
}

impl ScanScope {
    pub(super) fn new(root: &Path, protected: &[PathBuf]) -> AppResult<Self> {
        fw::ensure_not_protected(root, protected)?;
        Ok(Self {
            root: root.to_path_buf(),
            real_root: fw::real_path(root),
            protected: protected.to_vec(),
            real_protected: protected.iter().map(|path| fw::real_path(path)).collect(),
        })
    }

    /// 把扫描根的 junction 祖先解析一次；后代仍在原显示路径下返回。
    pub(super) fn excludes(&self, path: &Path) -> bool {
        let mapped = path
            .strip_prefix(&self.root)
            .map(|relative| self.real_root.join(relative))
            .unwrap_or_else(|_| fw::real_path(path));
        self.protected.iter().any(|root| fw::is_under(path, root))
            || self
                .real_protected
                .iter()
                .any(|root| fw::is_under(&mapped, root))
    }

    /// 目录排队期间可能改变，打开前再次核对真实路径。
    pub(super) fn excludes_current_dir(&self, path: &Path) -> bool {
        self.excludes(path) || fw::ensure_not_protected(path, &self.protected).is_err()
    }
}
