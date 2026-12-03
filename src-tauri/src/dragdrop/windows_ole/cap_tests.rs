//! 本地路径与虚拟文件上限测试。

use super::*;

fn paths(n: usize) -> Vec<String> {
    (0..n).map(|i| format!("C:\\tmp\\f{i}.txt")).collect()
}

/// 本地路径上限是 500（与暂存架单批上限、docs/DRAG_INPUT.md 一致），不是 32。
#[test]
fn local_paths_are_capped_at_500_not_32() {
    for n in [1usize, 32, 33, 100, 500] {
        let (items, dropped) = cap_local_paths(&paths(n));
        assert_eq!(items.len(), n, "{n} 个本地文件不得被截断");
        assert_eq!(dropped, 0);
    }
    let (items, dropped) = cap_local_paths(&paths(501));
    assert_eq!(items.len(), 500);
    assert_eq!(dropped, 1, "超过上限必须计入 skipped，不能静默丢弃");
}

/// 虚拟文件仍按 32 限制：修本地文件不能顺手放大虚拟文件上限。
#[test]
fn virtual_files_keep_the_32_item_cap() {
    assert_eq!(crate::dragdrop::MAX_ITEMS, 32);
    assert_eq!(crate::dragdrop::MAX_LOCAL_PATHS, 500);
}
