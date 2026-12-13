//! NtCreateFile(FILE_CREATE) 原子创建并返回句柄；发布/清理不重新解析源路径。
//! ABI 与常量全部使用 windows-sys，支持 Windows 用户态 ntdll，不调用内核驱动接口。

use std::fs::File;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::path::Path;
use std::ptr::{null, null_mut};

use windows_sys::Wdk::Foundation::OBJECT_ATTRIBUTES;
use windows_sys::Wdk::Storage::FileSystem::{
    NtCreateFile, FILE_CREATE, FILE_DIRECTORY_FILE, FILE_NON_DIRECTORY_FILE, FILE_OPEN,
    FILE_OPEN_REPARSE_POINT, FILE_SYNCHRONOUS_IO_NONALERT,
};
use windows_sys::Win32::Foundation::{
    RtlNtStatusToDosError, OBJ_CASE_INSENSITIVE, OBJ_DONT_REPARSE, UNICODE_STRING,
};
use windows_sys::Win32::Storage::FileSystem::{
    FileDispositionInfo, FileRenameInfo, SetFileInformationByHandle, DELETE,
    FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_NORMAL, FILE_DISPOSITION_INFO, FILE_GENERIC_READ,
    FILE_GENERIC_WRITE, FILE_RENAME_INFO, FILE_SHARE_READ,
};

pub(super) fn create(parent: &File, name: &str, directory: bool) -> io::Result<File> {
    open_relative(parent, name, directory, true, true)
}

/// 相对已锁父目录重开叶子，不跟随重解析点；可选 DELETE 用于身份复核后的回滚。
pub(super) fn open_existing(
    parent: &File,
    name: &str,
    directory: bool,
    delete: bool,
) -> io::Result<File> {
    open_relative(parent, name, directory, false, delete)
}

fn open_relative(
    parent: &File,
    name: &str,
    directory: bool,
    create: bool,
    delete: bool,
) -> io::Result<File> {
    let mut wide: Vec<u16> = name.encode_utf16().collect();
    let string = UNICODE_STRING {
        Length: (wide.len() * 2) as u16,
        MaximumLength: (wide.len() * 2) as u16,
        Buffer: wide.as_mut_ptr(),
    };
    let attributes = OBJECT_ATTRIBUTES {
        Length: std::mem::size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: parent.as_raw_handle() as _,
        ObjectName: &string,
        Attributes: OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE,
        SecurityDescriptor: null(),
        SecurityQualityOfService: null(),
    };
    let mut handle = null_mut();
    let mut status_block = std::mem::MaybeUninit::zeroed();
    // FILE_CREATE 拒绝任何既有条目；同一系统调用建立唯一对象及不共享 DELETE 的句柄。
    let status = unsafe {
        NtCreateFile(
            &mut handle,
            FILE_GENERIC_READ
                | if delete { DELETE } else { 0 }
                | if create && !directory {
                    FILE_GENERIC_WRITE
                } else {
                    0
                },
            &attributes,
            status_block.as_mut_ptr(),
            null(),
            if directory {
                FILE_ATTRIBUTE_DIRECTORY
            } else {
                FILE_ATTRIBUTE_NORMAL
            },
            FILE_SHARE_READ,
            if create { FILE_CREATE } else { FILE_OPEN },
            FILE_SYNCHRONOUS_IO_NONALERT
                | if !create {
                    FILE_OPEN_REPARSE_POINT
                } else if directory {
                    FILE_DIRECTORY_FILE
                } else {
                    FILE_NON_DIRECTORY_FILE
                },
            null(),
            0,
        )
    };
    if status < 0 {
        return Err(io::Error::from_raw_os_error(
            unsafe { RtlNtStatusToDosError(status) } as i32,
        ));
    }
    Ok(unsafe { File::from_raw_handle(handle as _) })
}

pub(super) fn rename(file: &File, target: &Path) -> io::Result<()> {
    let wide: Vec<u16> = target.as_os_str().encode_wide().collect();
    let offset = std::mem::offset_of!(FILE_RENAME_INFO, FileName);
    // FileNameLength 不含 NUL，但 Win32 转换层仍会读取尾部终止符。
    let length = offset + (wide.len() + 1) * 2;
    // usize backing 保证 FILE_RENAME_INFO 的指针/联合体字段对齐。
    let mut buffer = vec![0usize; length.div_ceil(std::mem::size_of::<usize>())];
    let info = buffer.as_mut_ptr() as *mut FILE_RENAME_INFO;
    unsafe {
        (*info).Anonymous.ReplaceIfExists = false;
        (*info).RootDirectory = null_mut();
        (*info).FileNameLength = (wide.len() * 2) as u32;
        std::ptr::copy_nonoverlapping(wide.as_ptr(), (*info).FileName.as_mut_ptr(), wide.len());
        if SetFileInformationByHandle(
            file.as_raw_handle() as _,
            FileRenameInfo,
            info as _,
            length as u32,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}

pub(super) fn delete(file: &File) -> io::Result<()> {
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    if unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle() as _,
            FileDispositionInfo,
            &disposition as *const _ as _,
            std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
