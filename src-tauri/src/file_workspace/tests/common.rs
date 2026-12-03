//! 文件工作空间测试共享夹具。

use super::*;

/// 每个测试独占的临时根目录（编号递增，进程退出由系统清理）。
pub(crate) fn temp_root(tag: &str) -> PathBuf {
    static SEQ: OnceLock<Mutex<HashMap<String, u32>>> = OnceLock::new();
    let seq = SEQ.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = seq.lock().unwrap();
    let counter = guard.entry(tag.to_string()).or_insert(0);
    *counter += 1;
    let dir = std::env::temp_dir().join(format!(
        "taskdock-fw-test-{}-{}-{}",
        tag,
        std::process::id(),
        *counter
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

pub(crate) fn protected() -> Vec<PathBuf> {
    vec![std::env::temp_dir().join("taskdock-fw-protected")]
}

/// 测试辅助：把文件标记为 Windows 隐藏属性（FILE_ATTRIBUTE_HIDDEN）。
#[cfg(windows)]
pub(crate) fn mark_hidden(path: &Path) {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN};
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    unsafe {
        let _ = SetFileAttributesW(PCWSTR(wide.as_ptr()), FILE_ATTRIBUTE_HIDDEN);
    }
}

/// 跨多页遍历：聚合各页并集，断言不重不漏、has_more 收敛、停滞不变量成立。
/// 生产上限为 MAX_LIST_ENTRIES=8000 / MAX_SCAN_PER_PAGE=16000；这里注入等比缩小的
/// 内部参数（4 / 8），真实遍历等价于 7999/8000/8001/12000/16000/16001/24000/32000
/// 量级的多页边界，避免真造数万文件。
pub(crate) fn traverse_paged(
    root: &Path,
    show_hidden: bool,
    max_entries: usize,
    max_scan: usize,
) -> (Vec<String>, Vec<usize>, usize) {
    let mut offset = 0usize;
    let mut seen: Vec<String> = Vec::new();
    let mut next_offsets: Vec<usize> = Vec::new();
    let mut rounds = 0;
    loop {
        let page = list_dir_with_limits(root, show_hidden, offset, max_entries, max_scan).unwrap();
        // 契约 2/3：scanned 恒 >= offset；nextOffset 显式等于 scanned。
        assert!(page.scanned >= offset, "scanned 不得回退到 offset 之前");
        assert_eq!(page.next_offset, page.scanned);
        if page.has_more {
            // 契约 3：has_more=true 时 nextOffset 必须 > offset（否则前端停滞）。
            assert!(page.next_offset > offset, "分页停滞：nextOffset 未推进");
        }
        for e in &page.entries {
            seen.push(e.name.clone());
        }
        next_offsets.push(page.next_offset);
        rounds += 1;
        offset = page.next_offset;
        if !page.has_more {
            break;
        }
        assert!(rounds < 100, "分页不收敛");
    }
    (seen, next_offsets, rounds)
}

// ── 回收站三态判定（新增，替代「读取错误即成功」）────────────────────

/// 回收站专项测试目录：唯一前缀 + uuid，绝不与既有测试目录/用户目录混用。
pub(crate) fn recycle_temp_root(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "taskdock-fw-recycle-{tag}-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

pub(crate) fn paths_of(files: &[PathBuf]) -> Vec<String> {
    files
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

pub(crate) fn make_junction(link: &Path, target: &Path) -> bool {
    let _ = fs::remove_dir_all(link);
    std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}
