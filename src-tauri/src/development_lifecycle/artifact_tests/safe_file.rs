//! 文件在已校验目录内打开。Windows 持有禁止改名的目录句柄，Unix 逐段使用 openat。
use serde::de::DeserializeOwned;
use std::{
    fs::File,
    io::{self, Read},
    path::Path,
};

const MAX_JSON: u64 = 2 * 1024 * 1024;
const MAX_SOURCES: usize = 100;

fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "构建文件路径、内容或句柄身份不可验证",
    )
}

pub(super) fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !name.ends_with(['.', ' '])
        && !name
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\' | ':'))
}

pub(super) struct Directory {
    #[cfg(windows)]
    path: std::path::PathBuf,
    #[cfg(windows)]
    parents: Vec<File>,
    #[cfg(unix)]
    handle: File,
}

impl Directory {
    pub(super) fn child(self, name: &str) -> io::Result<Self> {
        if !safe_name(name) {
            return Err(invalid());
        }
        self.child_component(name)
    }

    fn child_component(mut self, name: &str) -> io::Result<Self> {
        #[cfg(windows)]
        {
            self.path.push(name);
            self.parents.push(open_windows(&self.path, true)?);
        }
        #[cfg(unix)]
        {
            use rustix::fs::{openat, Mode, OFlags};
            self.handle = openat(
                &self.handle,
                name,
                OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
                Mode::empty(),
            )?
            .into();
        }
        Ok(self)
    }

    pub(super) fn open(path: &Path) -> io::Result<Self> {
        if !path.is_absolute() {
            return Err(invalid());
        }
        #[cfg(windows)]
        return Ok(Self {
            path: path.to_owned(),
            parents: vec![open_windows(path, true)?],
        });
        #[cfg(unix)]
        {
            use rustix::fs::{open, Mode, OFlags};
            use std::path::Component;
            let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
            let mut dir = Self {
                handle: open("/", flags, Mode::empty())?.into(),
            };
            for component in path.components() {
                match component {
                    Component::RootDir => {}
                    Component::Normal(part) => {
                        dir = dir.child(part.to_str().ok_or_else(invalid)?)?
                    }
                    _ => return Err(invalid()),
                }
            }
            Ok(dir)
        }
        #[cfg(not(any(windows, unix)))]
        Err(invalid())
    }

    pub(super) fn file(&self, name: &str) -> io::Result<File> {
        if !safe_name(name) {
            return Err(invalid());
        }
        self.file_component(name)
    }

    fn file_component(&self, name: &str) -> io::Result<File> {
        #[cfg(windows)]
        {
            let file = open_windows(&self.path.join(name), false)?;
            self.check_parents()?;
            return Ok(file);
        }
        #[cfg(unix)]
        {
            use rustix::fs::{openat, Mode, OFlags};
            let file = File::from(openat(
                &self.handle,
                name,
                OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
                Mode::empty(),
            )?);
            if !file.metadata()?.is_file() {
                return Err(invalid());
            }
            Ok(file)
        }
        #[cfg(not(any(windows, unix)))]
        Err(invalid())
    }

    pub(super) fn json<T: DeserializeOwned>(&self, name: &str) -> io::Result<(T, String, File)> {
        let mut file = self.file(name)?;
        let before = file.metadata()?;
        if before.len() > MAX_JSON {
            return Err(invalid());
        }
        let mut bytes = Vec::new();
        (&mut file).take(MAX_JSON + 1).read_to_end(&mut bytes)?;
        check_read(&file, &before, bytes.len() as u64)?;
        let value = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
        Ok((value, crate::collab::util::sha256_bytes(&bytes), file))
    }

    #[cfg(windows)]
    fn check_parents(&self) -> io::Result<()> {
        for (file, path) in self.parents.iter().rev().zip(self.path.ancestors()) {
            verify_path(file, path)?;
        }
        Ok(())
    }

    pub(super) fn directories(&self) -> io::Result<(Vec<String>, bool)> {
        let mut names = Vec::new();
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
            let entries = std::fs::read_dir(&self.path)?;
            self.check_parents()?;
            for (index, entry) in entries.enumerate() {
                let entry = entry?;
                if index == MAX_SOURCES {
                    return Ok((names, true));
                }
                let meta = entry.metadata()?;
                if meta.is_dir() && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
                    names.push(entry.file_name().into_string().map_err(|_| invalid())?);
                }
            }
        }
        #[cfg(unix)]
        {
            use rustix::fs::{statat, AtFlags, Dir, FileType};
            let mut count = 0;
            for entry in Dir::read_from(&self.handle)? {
                let entry = entry?;
                let name = entry.file_name();
                if matches!(name.to_bytes(), b"." | b"..") {
                    continue;
                }
                if count == MAX_SOURCES {
                    return Ok((names, true));
                }
                count += 1;
                let meta = statat(&self.handle, name, AtFlags::SYMLINK_NOFOLLOW)?;
                if FileType::from_raw_mode(meta.st_mode) == FileType::Directory {
                    names.push(name.to_str().map_err(|_| invalid())?.to_owned());
                }
            }
        }
        Ok((names, false))
    }
}

/// Open a known canonical managed file through the same directory handles.
/// Artifact callers retain their existing strict safe_name policy. Managed
/// evidence filenames are already present on disk and can be Unicode-heavy
/// (Windows counts UTF-16, not UTF-8 bytes); validate only safe physical
/// components after canonical strip_prefix rather than importing the artifact
/// name-length limit. No arbitrary path is exposed to IPC.
pub(in crate::development_lifecycle) fn with_rooted_file<T>(
    root: &Path, canonical: &Path, bytes: u64, read: impl FnOnce(&mut File) -> T,
) -> io::Result<T> {
    use std::path::Component;
    let relative = canonical.strip_prefix(root).map_err(|_| invalid())?;
    let mut components = relative.components().peekable();
    let mut directory = Directory::open(root)?;
    while let Some(component) = components.next() {
        let Component::Normal(name) = component else { return Err(invalid()) };
        let name = name.to_str().ok_or_else(invalid)?;
        if name.is_empty() || name.ends_with(['.', ' '])
            || name.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | ':'))
        {
            return Err(invalid());
        }
        if components.peek().is_some() {
            directory = directory.child_component(name)?;
            continue;
        }
        let mut file = directory.file_component(name)?;
        let before = file.metadata()?;
        if before.len() != bytes {
            return Err(invalid());
        }
        let result = read(&mut file);
        check_read(&file, &before, bytes)?;
        #[cfg(windows)]
        {
            directory.check_parents()?;
            verify_path(&file, canonical)?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let after_path = directory.file_component(name)?.metadata()?;
            if before.dev() != after_path.dev() || before.ino() != after_path.ino() {
                return Err(invalid());
            }
        }
        return Ok(result);
    }
    Err(invalid())
}

pub(super) fn check_read(file: &File, before: &std::fs::Metadata, bytes: u64) -> io::Result<()> {
    let after = file.metadata()?;
    if before.len() != bytes || after.len() != bytes || before.modified()? != after.modified()? {
        return Err(invalid());
    }
    Ok(())
}

#[cfg(windows)]
fn verify_path(file: &File, path: &Path) -> io::Result<()> {
    use crate::fs_safety::{final_path_for_handle, normalized_windows_path};
    use std::os::windows::io::AsRawHandle;
    let actual = final_path_for_handle(file.as_raw_handle() as _).ok_or_else(invalid)?;
    if normalized_windows_path(&actual) != normalized_windows_path(path) {
        return Err(invalid());
    }
    Ok(())
}

#[cfg(windows)]
fn open_windows(path: &Path, directory: bool) -> io::Result<File> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_READ_ATTRIBUTES, FILE_SHARE_READ,
    };
    let mut options = File::options();
    let mut flags = FILE_FLAG_OPEN_REPARSE_POINT;
    if directory {
        options.access_mode(FILE_READ_ATTRIBUTES);
        flags |= FILE_FLAG_BACKUP_SEMANTICS;
    } else {
        options.read(true);
    }
    let file = options
        .share_mode(FILE_SHARE_READ)
        .custom_flags(flags)
        .open(path)?;
    let meta = file.metadata()?;
    verify_path(&file, path)?;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (directory && !meta.is_dir())
        || (!directory && !meta.is_file())
    {
        return Err(invalid());
    }
    Ok(file)
}
