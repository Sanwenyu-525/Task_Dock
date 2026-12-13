//! 解压直接独占最终目录。仅保留根、当前祖先及当前文件句柄；关闭对象记入身份台账。

use std::collections::HashMap;
use std::fs::File;
use std::path::{Component, Path, PathBuf};

use super::super::identity::{identity_of_handle, FileIdentity};
use super::{
    invalid, io_at, platform, staging_windows as native, AppResult, MAX_DEPTH, MAX_ENTRIES,
};

pub(super) struct Created {
    pub(super) path: PathBuf,
    pub(super) identity: FileIdentity,
    pub(super) digest: Option<[u8; 32]>,
}

#[cfg(test)]
mod budget_tests {
    use super::*;

    #[test]
    fn exhausted_path_budget_rejects_and_removes_the_new_unrecorded_directory() {
        let parent = std::env::temp_dir().join(format!(
            "taskdock-extract-budget-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir(&parent).unwrap();
        let mut output = ExtractionOutput::create(&parent, "budget").unwrap();
        let path = output.path.clone();
        output.path_bytes = 16 * 1024 * 1024;
        let result = output.directory(Path::new("new-directory"));
        assert!(result.is_err());
        assert!(output.finish(result).is_err());
        assert!(!path.exists());
        std::fs::remove_dir(parent).unwrap();
    }
}

pub(super) struct ExtractionOutput {
    pub(super) path: PathBuf,
    pub(super) root: File,
    pub(super) root_identity: FileIdentity,
    pub(super) records: Vec<Created>,
    pub(super) directories: HashMap<PathBuf, FileIdentity>,
    path_bytes: usize,
    pub(super) armed: bool,
    _parents: Vec<File>,
}

pub(super) fn same_object(actual: &FileIdentity, expected: &FileIdentity) -> bool {
    actual.stable
        && expected.stable
        && actual.volume_serial == expected.volume_serial
        && actual.file_index == expected.file_index
}

pub(super) fn identity(file: &File) -> AppResult<FileIdentity> {
    identity_of_handle(file).map_err(|error| io_at("extract.read-output-identity", error))
}

fn component_name(component: Component<'_>) -> AppResult<String> {
    let Component::Normal(name) = component else {
        return Err(invalid("解压输出路径必须是安全相对路径"));
    };
    let name = name
        .to_str()
        .ok_or_else(|| invalid("解压输出名称不是 Unicode"))?;
    super::validation::component(name)?;
    Ok(name.to_string())
}

impl ExtractionOutput {
    pub(super) fn create(parent: &Path, name: &str) -> AppResult<Self> {
        let parents = platform::lock_directories(parent)?;
        let parent_handle = parents.last().ok_or_else(|| invalid("解压父目录缺失"))?;
        for number in 1..=10_000 {
            let candidate = if number == 1 {
                name.to_string()
            } else {
                format!("{name} ({number})")
            };
            super::validation::component(&candidate)?;
            let root = match native::create(parent_handle, &candidate, true) {
                Ok(root) => root,
                Err(error)
                    if super::staging::target_collision(&parent.join(&candidate), &error) =>
                {
                    continue
                }
                Err(error) => return Err(io_at("extract.reserve-final-directory", error)),
            };
            let root_identity = match identity(&root) {
                Ok(value) => value,
                Err(error) => {
                    let _ = native::delete(&root);
                    return Err(error);
                }
            };
            return Ok(Self {
                path: parent.join(candidate),
                root,
                root_identity,
                records: Vec::new(),
                directories: HashMap::new(),
                path_bytes: 0,
                armed: true,
                _parents: parents,
            });
        }
        Err(invalid("同名解压目录过多"))
    }

    fn record(
        &mut self,
        path: PathBuf,
        identity: FileIdentity,
        digest: Option<[u8; 32]>,
    ) -> AppResult<()> {
        let bytes = path.to_string_lossy().len();
        if self.records.len() >= MAX_ENTRIES * 4 || self.path_bytes + bytes > 16 * 1024 * 1024 {
            return Err(invalid("解压回滚台账超过安全预算"));
        }
        self.path_bytes += bytes;
        self.records.push(Created {
            path,
            identity,
            digest,
        });
        Ok(())
    }

    /// 每层仅持一个当前目录句柄，返回时至多 64 个；既有目录必须属于本次台账。
    pub(super) fn ancestors(&mut self, relative: &Path, create: bool) -> AppResult<Vec<File>> {
        let root_metadata = self
            .root
            .metadata()
            .map_err(|error| io_at("extract.verify-root-directory", error))?;
        if !root_metadata.is_dir()
            || platform::reparse(&root_metadata)
            || !same_object(&identity(&self.root)?, &self.root_identity)
        {
            return Err(invalid("解压根目录身份变化，拒绝继续操作"));
        }
        let mut guards = Vec::new();
        let mut path = PathBuf::new();
        for component in relative.components() {
            if guards.len() >= MAX_DEPTH {
                return Err(invalid("解压目录层级超过上限"));
            }
            let name = component_name(component)?;
            path.push(&name);
            let parent = guards.last().unwrap_or(&self.root);
            let handle = if let Some(expected) = self.directories.get(&path) {
                let handle = native::open_existing(parent, &name, true, false)
                    .map_err(|error| io_at("extract.reopen-owned-ancestor", error))?;
                let metadata = handle
                    .metadata()
                    .map_err(|error| io_at("extract.inspect-owned-ancestor", error))?;
                if !metadata.is_dir()
                    || platform::reparse(&metadata)
                    || !same_object(&identity(&handle)?, expected)
                {
                    return Err(invalid("解压目录身份变化，拒绝继续写入或清理"));
                }
                handle
            } else if create {
                let handle = native::create(parent, &name, true)
                    .map_err(|error| io_at("extract.create-owned-directory", error))?;
                let created = match identity(&handle) {
                    Ok(value) => value,
                    Err(error) => {
                        let _ = native::delete(&handle);
                        return Err(error);
                    }
                };
                if let Err(error) = self.record(path.clone(), created, None) {
                    let _ = native::delete(&handle);
                    return Err(error);
                }
                self.directories.insert(path.clone(), created);
                handle
            } else {
                return Err(invalid("目录不在本次解压台账中"));
            };
            guards.push(handle);
        }
        Ok(guards)
    }

    pub(super) fn directory(&mut self, relative: &Path) -> AppResult<()> {
        self.ancestors(relative, true).map(|_| ())
    }

    pub(super) fn write_file(
        &mut self,
        relative: &Path,
        write: impl FnOnce(&mut File) -> AppResult<[u8; 32]>,
    ) -> AppResult<()> {
        let guards = self.ancestors(relative.parent().unwrap_or_else(|| Path::new("")), true)?;
        let name = relative
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| invalid("解压文件名称无效"))?;
        super::validation::component(name)?;
        let mut handle = native::create(guards.last().unwrap_or(&self.root), name, false)
            .map_err(|error| io_at("extract.create-output-file", error))?;
        let created = match identity(&handle) {
            Ok(value) => value,
            Err(error) => {
                let _ = native::delete(&handle);
                return Err(error);
            }
        };
        let digest = match write(&mut handle) {
            Ok(digest) => digest,
            Err(error) => {
                if !same_object(&identity(&handle)?, &created) {
                    return Err(invalid("写入失败后的输出身份不一致，保留现场"));
                }
                native::delete(&handle)
                    .map_err(|cleanup| io_at("extract.cleanup-current-output-file", cleanup))?;
                return Err(error);
            }
        };
        let completed = identity(&handle)?;
        if let Err(error) = self.record(relative.to_path_buf(), completed, Some(digest)) {
            let _ = native::delete(&handle);
            return Err(error);
        }
        drop(handle);
        // 最后写句柄关闭后再取 mtime，避免 Windows 延迟落盘时间导致误判；原创建身份必须一致。
        let handle = native::open_existing(guards.last().unwrap_or(&self.root), name, false, false)
            .map_err(|error| io_at("extract.capture-closed-output-version", error))?;
        let closed = identity(&handle)?;
        if !same_object(&closed, &created) || closed.size != completed.size {
            return Err(invalid("解压输出在关闭后被替换或修改"));
        }
        self.records.last_mut().unwrap().identity = closed;
        Ok(())
    }
}
