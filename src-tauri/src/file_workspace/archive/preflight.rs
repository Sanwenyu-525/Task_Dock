//! 在 ZIP crate 分配中央目录元数据之前，先限制原始条目数和中央目录大小。
//! 这里只读取固定 footer，不替代 ZIP crate 的格式、local header 与 CRC 验证。

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

use super::{invalid, AppResult, MAX_ENTRIES};

fn u16_at(bytes: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes(bytes[offset..offset + 2].try_into().unwrap())
}
fn u32_at(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}
fn u64_at(bytes: &[u8], offset: usize) -> u64 {
    u64::from_le_bytes(bytes[offset..offset + 8].try_into().unwrap())
}

pub(super) fn check(file: &mut File) -> AppResult<()> {
    let length = file.metadata()?.len();
    let tail_length = length.min(65_557) as usize;
    file.seek(SeekFrom::End(-(tail_length as i64)))?;
    let mut tail = vec![0u8; tail_length];
    file.read_exact(&mut tail)?;
    let position = (0..tail_length.saturating_sub(21))
        .rev()
        .find(|offset| {
            tail[*offset..].starts_with(b"PK\x05\x06")
                && *offset + 22 + u16_at(&tail, *offset + 20) as usize == tail_length
        })
        .ok_or_else(|| invalid("ZIP 结束记录缺失或存在不支持的尾随数据"))?;
    let end = length - tail_length as u64 + position as u64;
    let eocd = &tail[position..];
    if u16_at(eocd, 4) != 0 || u16_at(eocd, 6) != 0 || u16_at(eocd, 8) != u16_at(eocd, 10) {
        return Err(invalid("不支持分卷 ZIP"));
    }
    let mut count = u16_at(eocd, 10) as u64;
    let mut size = u32_at(eocd, 12) as u64;
    let mut start = u32_at(eocd, 16) as u64;
    let mut boundary = end;
    let mut locator = [0u8; 20];
    if end >= 20 {
        file.seek(SeekFrom::Start(end - 20))?;
        file.read_exact(&mut locator)?;
    }
    if locator.starts_with(b"PK\x06\x07")
        || count == u16::MAX as u64
        || size == u32::MAX as u64
        || start == u32::MAX as u64
    {
        if end < 20 {
            return Err(invalid("ZIP64 定位记录缺失"));
        }
        if !locator.starts_with(b"PK\x06\x07")
            || u32_at(&locator, 4) != 0
            || u32_at(&locator, 16) != 1
        {
            return Err(invalid("ZIP64 定位记录无效或为分卷归档"));
        }
        boundary = u64_at(&locator, 8);
        if boundary > end - 20 || end - 20 - boundary > 1024 * 1024 {
            return Err(invalid("ZIP64 元数据超过安全上限"));
        }
        file.seek(SeekFrom::Start(boundary))?;
        let mut footer = [0u8; 56];
        file.read_exact(&mut footer)?;
        let record_size = u64_at(&footer, 4);
        if !footer.starts_with(b"PK\x06\x06")
            || record_size < 44
            || boundary
                .checked_add(12)
                .and_then(|v| v.checked_add(record_size))
                != Some(end - 20)
            || u32_at(&footer, 16) != 0
            || u32_at(&footer, 20) != 0
            || u64_at(&footer, 24) != u64_at(&footer, 32)
        {
            return Err(invalid("ZIP64 结束记录无效"));
        }
        count = u64_at(&footer, 32);
        size = u64_at(&footer, 40);
        start = u64_at(&footer, 48);
    }
    if count > MAX_ENTRIES as u64
        || size > 16 * 1024 * 1024
        || count.saturating_mul(46) > size
        || start.checked_add(size) != Some(boundary)
    {
        return Err(invalid("ZIP 中央目录无效或超过条目/16 MiB 元数据上限"));
    }
    file.rewind()?;
    let mut signature = [0u8; 4];
    file.read_exact(&mut signature)?;
    if (count > 0 && signature != *b"PK\x03\x04")
        || (count == 0 && signature != *b"PK\x05\x06" && signature != *b"PK\x06\x06")
    {
        return Err(invalid("不支持带自解压前缀的 ZIP"));
    }
    file.rewind()?;
    Ok(())
}
