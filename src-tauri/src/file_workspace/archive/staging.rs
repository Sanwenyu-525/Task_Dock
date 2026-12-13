use std::fs::{self, File};
use std::path::{Path, PathBuf};

use super::{at_stage, invalid, io_at, platform, AppError, AppResult};

fn target_exists(target: &Path) -> std::io::Result<bool> {
    match fs::symlink_metadata(target) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

pub(super) fn target_collision(target: &Path, error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::AlreadyExists
        || matches!(error.raw_os_error(), Some(80 | 183))
        // Windows 对已有非空/占用目录也可能返回 AccessDenied/SharingViolation。
        // 只有重新确认候选存在才当作碰撞；缺失或不可确认时保留真实权限失败。
        || (matches!(error.raw_os_error(), Some(5 | 32)) && matches!(target_exists(target), Ok(true)))
}

/// 创建即持有不共享 DELETE 的句柄；发布和删除始终作用于这个对象。
pub(super) struct Staging {
    pub(super) path: PathBuf,
    handle: File,
    armed: bool,
    _parents: Vec<File>,
}

impl Staging {
    fn create(parent: &Path) -> AppResult<Self> {
        #[cfg(windows)]
        {
            let parents = platform::lock_directories(parent)
                .map_err(|error| at_stage("staging.lock-parent", error))?;
            let name = format!(".taskdock-archive-{}", uuid::Uuid::new_v4().simple());
            let handle = super::staging_windows::create(
                parents.last().ok_or_else(|| invalid("暂存父目录缺失"))?,
                &name,
                false,
            )
            .map_err(|error| io_at("staging.create-file", error))?;
            Ok(Self {
                path: parent.join(name),
                handle,
                armed: true,
                _parents: parents,
            })
        }
        #[cfg(not(windows))]
        {
            let _ = parent;
            Err(invalid("当前平台不支持归档的安全暂存与无覆盖发布"))
        }
    }

    pub(super) fn file(parent: &Path) -> AppResult<(Self, File)> {
        let staging = Self::create(parent)?;
        let file = staging
            .handle
            .try_clone()
            .map_err(|error| io_at("staging.clone-handle", error))?;
        Ok((staging, file))
    }

    pub(super) fn publish(&mut self, parent: &Path, name: &str) -> AppResult<PathBuf> {
        let stem = Path::new(name)
            .file_stem()
            .and_then(|value| value.to_str())
            .unwrap_or(name);
        let extension = Path::new(name)
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| format!(".{value}"))
            .unwrap_or_default();
        for number in 1..=10_000 {
            let candidate = if number == 1 {
                name.to_string()
            } else {
                format!("{stem} ({number}){extension}")
            };
            super::validation::component(&candidate)?;
            let target = parent.join(candidate);
            if target_exists(&target).map_err(|error| io_at("publish.inspect-candidate", error))? {
                continue;
            }
            #[cfg(windows)]
            let outcome = super::staging_windows::rename(&self.handle, &target);
            #[cfg(not(windows))]
            let outcome: std::io::Result<()> = Err(std::io::Error::new(
                std::io::ErrorKind::Unsupported,
                "不支持安全发布",
            ));
            match outcome {
                Ok(()) => {
                    // 旧随机名称现在可以被其他人重用；从此绝不查询或删除旧名。
                    self.armed = false;
                    return Ok(target);
                }
                Err(error) if target_collision(&target, &error) => continue,
                Err(error) => return Err(io_at("publish.rename-held-object", error)),
            }
        }
        Err(invalid("同名归档过多，无法生成可用名称"))
    }

    fn cleanup(&self) -> std::io::Result<()> {
        #[cfg(windows)]
        {
            super::staging_windows::delete(&self.handle)
        }
        #[cfg(not(windows))]
        {
            Err(std::io::Error::new(
                std::io::ErrorKind::Unsupported,
                "不支持安全清理",
            ))
        }
    }

    pub(super) fn finish<T>(mut self, result: AppResult<T>) -> AppResult<T> {
        if !self.armed {
            return result;
        }
        let cleanup = self.cleanup();
        self.armed = false;
        match cleanup {
            Ok(()) => result,
            Err(error) => Err(AppError::Io(std::io::Error::new(
                error.kind(),
                format!("归档[cleanup]：暂存清理失败，已保留本次暂存对象（{error}）"),
            ))),
        }
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        if self.armed {
            let _ = self.cleanup();
        }
    }
}
