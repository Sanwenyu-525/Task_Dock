//! Change metadata is a cache key and race detector, never a substitute for hashing file bytes.
use super::files::modified_stamp;
use crate::error::{AppError, AppResult};
use std::fs::File;

#[derive(PartialEq, Eq)]
pub(super) struct FileIdentity {
    pub value: String,
    pub reusable: bool,
}

pub(super) fn snapshot(file: &File) -> AppResult<FileIdentity> {
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(AppError::Validation("构建产物必须是普通文件".into()));
    }
    let modified = modified_stamp(&metadata)?;
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            FileBasicInfo, FileIdInfo, GetFileInformationByHandleEx, FILE_BASIC_INFO, FILE_ID_INFO,
        };
        let mut id = std::mem::MaybeUninit::<FILE_ID_INFO>::zeroed();
        let mut basic = std::mem::MaybeUninit::<FILE_BASIC_INFO>::zeroed();
        // The OS fills both structures for this same retained file handle.
        let ok = unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileIdInfo,
                id.as_mut_ptr().cast(),
                std::mem::size_of::<FILE_ID_INFO>() as u32,
            ) != 0
                && GetFileInformationByHandleEx(
                    file.as_raw_handle(),
                    FileBasicInfo,
                    basic.as_mut_ptr().cast(),
                    std::mem::size_of::<FILE_BASIC_INFO>() as u32,
                ) != 0
        };
        if !ok {
            return Err(AppError::Unavailable(
                "文件系统无法提供可靠的产物身份".into(),
            ));
        }
        let (id, basic) = unsafe { (id.assume_init(), basic.assume_init()) };
        if basic.FileAttributes & 0x400 != 0 {
            return Err(AppError::Forbidden("构建产物不能是 reparse point".into()));
        }
        let journal = file_usn(file, &id.FileId.Identifier);
        return Ok(FileIdentity {
            value: serde_json::to_string(&(
                "windows-file-v3",
                id.VolumeSerialNumber,
                id.FileId.Identifier,
                basic.CreationTime,
                basic.ChangeTime,
                metadata.len(),
                modified,
                journal,
            ))?,
            reusable: journal.is_some(),
        });
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        return Ok(FileIdentity {
            value: serde_json::to_string(&(
                "unix-file-v2",
                metadata.dev(),
                metadata.ino(),
                metadata.ctime(),
                metadata.ctime_nsec(),
                metadata.len(),
                modified,
            ))?,
            reusable: true,
        });
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = modified;
        Err(AppError::Unavailable(
            "当前平台无法提供可靠的产物身份".into(),
        ))
    }
}

#[cfg(windows)]
fn file_usn(file: &File, expected_id: &[u8; 16]) -> Option<(u16, i64)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::IO::DeviceIoControl;
    // FSCTL_READ_FILE_USN_DATA from winioctl.h; this avoids adding the Ioctl feature.
    const READ_FILE_USN_DATA: u32 = 590059;
    // READ_FILE_USN_DATA { MinMajorVersion: 2, MaxMajorVersion: 3 } in little endian.
    let input = [2u8, 0, 3, 0];
    let mut output = [0u8; 4096];
    let mut returned = 0u32;
    let ok = unsafe {
        DeviceIoControl(
            file.as_raw_handle(),
            READ_FILE_USN_DATA,
            input.as_ptr().cast(),
            input.len() as u32,
            output.as_mut_ptr().cast(),
            output.len() as u32,
            &mut returned,
            std::ptr::null_mut(),
        )
    };
    if ok == 0 || returned as usize > output.len() {
        return None;
    }
    parse_usn(&output[..returned as usize], expected_id)
}

#[cfg(windows)]
fn parse_usn(bytes: &[u8], expected_id: &[u8; 16]) -> Option<(u16, i64)> {
    let length = u32::from_le_bytes(bytes.get(..4)?.try_into().ok()?) as usize;
    let major = u16::from_le_bytes(bytes.get(4..6)?.try_into().ok()?);
    let minor = u16::from_le_bytes(bytes.get(6..8)?.try_into().ok()?);
    let (header, id_length, usn_offset, name_length_offset) = match major {
        2 => (60usize, 8, 24, 56),
        3 => (76usize, 16, 40, 72),
        _ => return None,
    };
    if minor != 0 || length < header || length > bytes.len() {
        return None;
    }
    let file_id = bytes.get(8..8 + id_length)?;
    if file_id != &expected_id[..id_length]
        || (major == 2 && expected_id[8..].iter().any(|byte| *byte != 0))
    {
        return None;
    }
    let name_length = u16::from_le_bytes(
        bytes
            .get(name_length_offset..name_length_offset + 2)?
            .try_into()
            .ok()?,
    ) as usize;
    let name_offset = u16::from_le_bytes(
        bytes
            .get(name_length_offset + 2..name_length_offset + 4)?
            .try_into()
            .ok()?,
    ) as usize;
    if name_length % 2 != 0
        || name_offset % 2 != 0
        || name_offset < header
        || name_offset.checked_add(name_length)? > length
    {
        return None;
    }
    let usn = i64::from_le_bytes(bytes.get(usn_offset..usn_offset + 8)?.try_into().ok()?);
    (usn > 0).then_some((major, usn))
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    fn record(major: u16) -> (Vec<u8>, [u8; 16]) {
        let (header, id_length, usn_offset, name_length_offset) = if major == 2 {
            (60usize, 8, 24, 56)
        } else {
            (76usize, 16, 40, 72)
        };
        let mut id = [0u8; 16];
        id[..id_length].fill(7);
        let mut bytes = vec![0u8; header + 4];
        bytes[..4].copy_from_slice(&((header + 4) as u32).to_le_bytes());
        bytes[4..6].copy_from_slice(&major.to_le_bytes());
        bytes[8..8 + id_length].copy_from_slice(&id[..id_length]);
        bytes[usn_offset..usn_offset + 8].copy_from_slice(&42i64.to_le_bytes());
        bytes[name_length_offset..name_length_offset + 2].copy_from_slice(&2u16.to_le_bytes());
        bytes[name_length_offset + 2..name_length_offset + 4]
            .copy_from_slice(&(header as u16).to_le_bytes());
        bytes[header..header + 2].copy_from_slice(&[b'x', 0]);
        (bytes, id)
    }

    #[test]
    fn usn_v2_and_v3_are_validated_before_reuse_is_allowed() {
        for major in [2u16, 3] {
            let (valid, id) = record(major);
            assert_eq!(parse_usn(&valid, &id), Some((major, 42)));
            assert!(parse_usn(&valid[..7], &id).is_none());
            let mut invalid = valid.clone();
            invalid[..4].copy_from_slice(&(valid.len() as u32 + 1).to_le_bytes());
            assert!(parse_usn(&invalid, &id).is_none());
            invalid = valid.clone();
            invalid[4..6].copy_from_slice(&4u16.to_le_bytes());
            assert!(parse_usn(&invalid, &id).is_none());
            invalid = valid.clone();
            invalid[8] ^= 1;
            assert!(parse_usn(&invalid, &id).is_none());
            let (usn_offset, name_length_offset) = if major == 2 { (24, 56) } else { (40, 72) };
            for usn in [0i64, -1] {
                invalid = valid.clone();
                invalid[usn_offset..usn_offset + 8].copy_from_slice(&usn.to_le_bytes());
                assert!(parse_usn(&invalid, &id).is_none());
            }
            invalid = valid.clone();
            invalid[name_length_offset..name_length_offset + 2]
                .copy_from_slice(&1u16.to_le_bytes());
            assert!(parse_usn(&invalid, &id).is_none());
            invalid = valid.clone();
            invalid[name_length_offset + 2..name_length_offset + 4]
                .copy_from_slice(&65534u16.to_le_bytes());
            assert!(parse_usn(&invalid, &id).is_none());
        }
    }

    #[test]
    fn timestamp_suppressed_same_length_write_cannot_reuse_an_old_content_proof() {
        use super::super::files::prepare_artifact;
        use sha2::{Digest, Sha256};
        use std::io::Write;
        use std::os::windows::io::AsRawHandle;
        use std::sync::atomic::AtomicBool;
        use windows_sys::Win32::Storage::FileSystem::{
            FileBasicInfo, SetFileInformationByHandle, FILE_BASIC_INFO,
        };
        let parent = std::env::var_os("TASK_DOCK_USN_SMOKE_ROOT")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let root = parent.join(format!("taskdock-usn-smoke-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("candidate.bin");
        std::fs::write(&path, b"same length candidate A").unwrap();
        let prepared = prepare_artifact(root.to_str().unwrap(), path.to_str().unwrap()).unwrap();
        let before_identity = prepared.identity.clone();
        let before_reusable = prepared.reusable;
        let before = snapshot(&File::open(&path).unwrap()).unwrap();
        let before_value: serde_json::Value = serde_json::from_str(&before.value).unwrap();
        let original = prepared.observe(&AtomicBool::new(false)).unwrap();
        let original_sha = original.sha256.clone();
        assert_eq!(original.reusable, before_reusable);
        drop(original);

        // This ordinary writable fixture handle suppresses its own timestamp updates.
        // It needs no administrator access and modifies only the uniquely named test file.
        let mut writer = File::options().read(true).write(true).open(&path).unwrap();
        let suppress = FILE_BASIC_INFO {
            LastAccessTime: -1,
            LastWriteTime: -1,
            ChangeTime: -1,
            ..Default::default()
        };
        let ok = unsafe {
            SetFileInformationByHandle(
                writer.as_raw_handle(),
                FileBasicInfo,
                (&suppress as *const FILE_BASIC_INFO).cast(),
                std::mem::size_of::<FILE_BASIC_INFO>() as u32,
            )
        };
        assert_ne!(
            ok,
            0,
            "cannot suppress this fixture handle's timestamps: {}",
            std::io::Error::last_os_error()
        );
        writer.write_all(b"same length candidate B").unwrap();
        writer.sync_all().unwrap();
        drop(writer);

        let after = snapshot(&File::open(&path).unwrap()).unwrap();
        let after_value: serde_json::Value = serde_json::from_str(&after.value).unwrap();
        assert_eq!(
            before_value[4], after_value[4],
            "ChangeTime suppression must really take effect"
        );
        assert_eq!(
            before_value[5], after_value[5],
            "the file length must be unchanged"
        );
        assert_eq!(
            before_value[6], after_value[6],
            "mtime suppression must really take effect"
        );
        let prepared = prepare_artifact(root.to_str().unwrap(), path.to_str().unwrap()).unwrap();
        assert!(
            !prepared.reusable || prepared.identity != before_identity,
            "a reusable snapshot must include a changed kernel USN"
        );
        if before_reusable && prepared.reusable {
            assert_ne!(before_value[7], after_value[7]);
        }
        let current = prepared.observe(&AtomicBool::new(false)).unwrap();
        assert_ne!(current.sha256, original_sha);
        assert_eq!(
            current.sha256,
            format!("{:x}", Sha256::digest(b"same length candidate B"))
        );
        println!("USN_SMOKE volume={} supported_before={} supported_after={} before_usn={} after_usn={} timestamps_preserved=true actual_sha_changed=true",
            root.ancestors().last().unwrap().display(), before_reusable, current.reusable, before_value[7], after_value[7]);
        drop(current);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
}
