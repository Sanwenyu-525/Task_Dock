//! 直接调用真实 Windows 文件系统验证元数据保留和部分替换恢复。

use super::tests::TestDir;
use super::*;

#[test]
fn save_preserves_zone_identifier_and_named_streams() {
    let root = TestDir::new();
    let path = root.file("chapter.txt", b"original");
    let zone = format!("{path}:Zone.Identifier");
    let custom = format!("{path}:taskdock-test");
    fs::write(&zone, b"[ZoneTransfer]\r\nZoneId=3\r\n").unwrap();
    fs::write(&custom, b"extra stream").unwrap();
    let opened = read_file(&path, &[]).unwrap();
    let saved = save_file(&path, &STANDARD.encode("changed"), &opened.revision, &[]).unwrap();
    assert_eq!(fs::read(&zone).unwrap(), b"[ZoneTransfer]\r\nZoneId=3\r\n");
    assert_eq!(fs::read(&custom).unwrap(), b"extra stream");
    let again = save_file(
        &path,
        &STANDARD.encode("changed again"),
        &saved.revision.unwrap(),
        &[],
    )
    .unwrap();
    assert_eq!(
        Some(read_file(&path, &[]).unwrap().revision),
        again.revision
    );
    root.assert_only("chapter.txt");
}

fn descriptor(path: &str) -> Vec<u8> {
    use windows_sys::Win32::Security::{GetFileSecurityW, DACL_SECURITY_INFORMATION};
    let wide: Vec<u16> = path.encode_utf16().chain([0]).collect();
    let mut needed = 0;
    unsafe {
        GetFileSecurityW(
            wide.as_ptr(),
            DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            0,
            &mut needed,
        );
    }
    assert!(needed > 0);
    let mut bytes = vec![0; needed as usize];
    assert_ne!(
        unsafe {
            GetFileSecurityW(
                wide.as_ptr(),
                DACL_SECURITY_INFORMATION,
                bytes.as_mut_ptr() as _,
                needed,
                &mut needed,
            )
        },
        0
    );
    bytes
}

fn access_signature(mut bytes: Vec<u8>) -> (u16, Vec<Vec<u8>>) {
    use windows_sys::Win32::Security::{
        GetAce, GetSecurityDescriptorControl, GetSecurityDescriptorDacl, ACE_HEADER, INHERITED_ACE,
        SE_DACL_PROTECTED,
    };
    let mut control = 0;
    let mut revision = 0;
    let mut present = 0;
    let mut defaulted = 0;
    let mut dacl = std::ptr::null_mut();
    assert_ne!(
        unsafe {
            GetSecurityDescriptorControl(bytes.as_mut_ptr() as _, &mut control, &mut revision)
        },
        0
    );
    assert_ne!(
        unsafe {
            GetSecurityDescriptorDacl(
                bytes.as_mut_ptr() as _,
                &mut present,
                &mut dacl,
                &mut defaulted,
            )
        },
        0
    );
    assert_ne!(present, 0);
    assert!(!dacl.is_null());
    let mut aces = Vec::new();
    for index in 0..unsafe { (*dacl).AceCount } {
        let mut ace = std::ptr::null_mut();
        assert_ne!(unsafe { GetAce(dacl, index as u32, &mut ace) }, 0);
        let header = unsafe { &*(ace as *const ACE_HEADER) };
        let mut data =
            unsafe { std::slice::from_raw_parts(ace as *const u8, header.AceSize as usize) }
                .to_vec();
        // ReplaceFile 可将受保护 DACL 的继承 ACE 规范为显式 ACE；权限内容和保护位必须相同。
        data[1] &= !(INHERITED_ACE as u8);
        aces.push(data);
    }
    (control & SE_DACL_PROTECTED, aces)
}

#[test]
fn save_preserves_custom_protected_dacl() {
    use windows_sys::Win32::Security::{
        SetFileSecurityW, SetSecurityDescriptorControl, DACL_SECURITY_INFORMATION,
        PROTECTED_DACL_SECURITY_INFORMATION, SE_DACL_PROTECTED,
    };
    let root = TestDir::new();
    let path = root.file("chapter.txt", b"original");
    let mut original = descriptor(&path);
    assert_ne!(
        unsafe {
            SetSecurityDescriptorControl(
                original.as_mut_ptr() as _,
                SE_DACL_PROTECTED,
                SE_DACL_PROTECTED,
            )
        },
        0
    );
    let wide: Vec<u16> = path.encode_utf16().chain([0]).collect();
    assert_ne!(
        unsafe {
            SetFileSecurityW(
                wide.as_ptr(),
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                original.as_mut_ptr() as _,
            )
        },
        0
    );
    let before = descriptor(&path);
    let source = platform::open_source(Path::new(&path), true).unwrap();
    let staged = PreparedFile::new(Path::new(&path), b"staged", &source).unwrap();
    assert_eq!(
        access_signature(descriptor(&staged.0.to_string_lossy())),
        access_signature(before.clone())
    );
    drop(staged);
    drop(source);
    let opened = read_file(&path, &[]).unwrap();
    save_file(&path, &STANDARD.encode("changed"), &opened.revision, &[]).unwrap();
    assert_eq!(
        access_signature(descriptor(&path)),
        access_signature(before)
    );
    root.assert_only("chapter.txt");
}

#[test]
fn partial_replace_failure_restores_original_without_overwrite() {
    let root = TestDir::new();
    let path = root.file("chapter.txt", b"original");
    let backup = root.0.join(".taskdock-test.recovery");
    fs::rename(&path, &backup).unwrap();
    let error = std::io::Error::from_raw_os_error(1177);
    assert!(platform::recover_failed_replace(&backup, Path::new(&path), error).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"original");
    assert!(!backup.exists());
    root.assert_only("chapter.txt");
}

#[test]
fn failed_recovery_never_overwrites_a_new_file_at_the_target() {
    let root = TestDir::new();
    let path = root.file("chapter.txt", b"new external file");
    let backup = root.0.join(".taskdock-test.recovery");
    fs::write(&backup, b"original").unwrap();
    let error = std::io::Error::from_raw_os_error(1177);
    let result = platform::recover_failed_replace(&backup, Path::new(&path), error);
    assert!(matches!(result, Err(AppError::Unavailable(_))));
    assert_eq!(fs::read(&path).unwrap(), b"new external file");
    assert_eq!(fs::read(&backup).unwrap(), b"original");
}

#[test]
fn successful_commit_with_unverifiable_revision_does_not_report_save_failure() {
    let root = TestDir::new();
    let path = root.file("chapter.txt", b"original");
    let opened = read_file(&path, &[]).unwrap();
    let saved = save_with_replace(
        &path,
        &STANDARD.encode("changed"),
        &opened.revision,
        &[],
        |temp, target| {
            let result = platform::replace(temp, target)?;
            // 模拟提交成功后外部软件立即移走文件；不能让调用者误以为旧文件仍在。
            fs::rename(target, target.with_file_name("moved.txt"))?;
            Ok(result)
        },
    )
    .unwrap();
    assert_eq!(saved.revision, None);
    assert_eq!(fs::read(root.0.join("moved.txt")).unwrap(), b"changed");
}

#[test]
fn exclusive_external_reader_causes_safe_failure_without_truncation() {
    use std::os::windows::fs::OpenOptionsExt;
    let root = TestDir::new();
    let path = root.file("chapter.txt", b"original");
    let opened = read_file(&path, &[]).unwrap();
    let locked = OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&path)
        .unwrap();
    assert!(save_file(&path, &STANDARD.encode("changed"), &opened.revision, &[]).is_err());
    drop(locked);
    assert_eq!(fs::read(&path).unwrap(), b"original");
    root.assert_only("chapter.txt");
}

#[test]
fn save_preserves_ntfs_compression() {
    use std::os::windows::fs::MetadataExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        COMPRESSION_FORMAT_DEFAULT, FILE_ATTRIBUTE_COMPRESSED,
    };
    use windows_sys::Win32::System::IO::DeviceIoControl;
    let root = TestDir::new();
    let path = root.file("chapter.txt", &vec![b'a'; 128 * 1024]);
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .open(&path)
        .unwrap();
    let mode = COMPRESSION_FORMAT_DEFAULT;
    let mut written = 0;
    // FSCTL_SET_COMPRESSION (winioctl.h)；不为此单项测试增加 Cargo feature。
    assert_ne!(
        unsafe {
            DeviceIoControl(
                file.as_raw_handle() as _,
                0x0009_c040,
                &mode as *const u16 as _,
                2,
                std::ptr::null_mut(),
                0,
                &mut written,
                std::ptr::null_mut(),
            )
        },
        0
    );
    drop(file);
    assert_ne!(
        fs::metadata(&path).unwrap().file_attributes() & FILE_ATTRIBUTE_COMPRESSED,
        0
    );
    let opened = read_file(&path, &[]).unwrap();
    save_file(
        &path,
        &STANDARD.encode(vec![b'b'; 64 * 1024]),
        &opened.revision,
        &[],
    )
    .unwrap();
    assert_ne!(
        fs::metadata(&path).unwrap().file_attributes() & FILE_ATTRIBUTE_COMPRESSED,
        0
    );
    root.assert_only("chapter.txt");
}
