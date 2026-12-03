//! 暂存架单元测试：路径安全、生命周期、引用/托管、配额、清理、分组与备份。共享夹具。

use super::*;

pub(crate) struct TempRoot(pub(crate) PathBuf);

impl TempRoot {
    pub(crate) fn new() -> Self {
        let p = std::env::temp_dir().join(format!("td-shelf-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&p).unwrap();
        Self(p)
    }
    pub(crate) fn shelf(&self) -> PathBuf {
        self.0.join("shelf")
    }
}

impl Drop for TempRoot {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(crate) fn tiny_png() -> Vec<u8> {
    // 2x2 纯色 PNG（经剪贴板 image 模块编码，保证可解码）
    let rgba = vec![
        200u8, 30, 30, 255, 30, 200, 30, 255, 30, 30, 200, 255, 240, 240, 240, 255,
    ];
    crate::clipboard::image::encode_png(&rgba, 2, 2).unwrap()
}

pub(crate) fn write_source(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
    let p = dir.join(name);
    std::fs::write(&p, bytes).unwrap();
    p
}

#[cfg(windows)]
pub(crate) fn create_junction(link: &Path, target: &Path) {
    use std::os::windows::process::CommandExt;

    let command = format!("mklink /J \"{}\" \"{}\"", link.display(), target.display());
    let output = std::process::Command::new("cmd")
        .args(["/D", "/S", "/C"])
        .raw_arg(format!(" \"{command}\""))
        .output()
        .expect("cmd.exe 应可用于隔离目录 junction 测试");
    assert!(
        output.status.success(),
        "创建测试 junction 失败：{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

pub(crate) fn add_ref(db: &Db, root: &Path, src: &Path) -> ShelfItem {
    add_reference(db, root, &src.to_string_lossy(), "picker", None).unwrap()
}

// ── 跨卷移动：内容校验 / 部分删除 / 故障注入恢复 ─────────────

pub(crate) fn clear_faults() {
    fsops::test_support::clear();
}

pub(crate) fn insert_journal_row(
    db: &Db,
    item_id: &str,
    op: &str,
    phase: &str,
    src: &Path,
    dst: &Path,
) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO shelf_file_ops (id, item_id, op, phase, source, target, created_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                uuid::Uuid::new_v4().to_string(),
                item_id,
                op,
                phase,
                src.to_string_lossy(),
                dst.to_string_lossy(),
                now_iso()
            ],
        )?;
        Ok(())
    })
    .unwrap();
}

pub(crate) fn journal_count(db: &Db) -> i64 {
    db.with_read(|conn| {
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM shelf_file_ops", [], |r| r.get(0))?;
        Ok(n)
    })
    .unwrap()
}

pub(crate) fn tree_files(root: &Path) -> Vec<(String, Vec<u8>)> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            if entry.file_type().unwrap().is_dir() {
                stack.push(path);
            } else {
                let rel = path
                    .strip_prefix(root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                out.push((rel, std::fs::read(&path).unwrap()));
            }
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

// ── 收集箱文件投递（v35） ──────────────────────────────────

/// 建一个真实目标目录 + 目标配置。
pub(crate) fn add_target(
    db: &Db,
    root: &Path,
    base: &Path,
    name: &str,
    dir_name: &str,
) -> drop_targets::DropTarget {
    let dir = base.join(dir_name);
    std::fs::create_dir_all(&dir).unwrap();
    drop_targets::create(
        db,
        root,
        name,
        &dir.to_string_lossy(),
        true,
        "copy",
        "rename",
    )
    .unwrap()
}

// ── 排序边界（重复/不连续 sort_order） ──────────────────────

pub(crate) fn ids(list: &[drop_targets::DropTarget]) -> Vec<&str> {
    list.iter().map(|t| t.id.as_str()).collect()
}

/// 直接改库：模拟历史数据 / 备份导入后的 sort_order（create 永远分配 max+1）。
pub(crate) fn force_order(db: &Db, id: &str, sort: i64, created: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE shelf_drop_targets SET sort_order = ?1, created_at = ?2 WHERE id = ?3",
            params![sort, created, id],
        )?;
        Ok(())
    })
    .unwrap();
}

pub(crate) fn stored_orders(db: &Db) -> Vec<i64> {
    db.with_read(|conn| {
        let mut stmt =
            conn.prepare("SELECT sort_order FROM shelf_drop_targets ORDER BY sort_order ASC, created_at ASC, id ASC")?;
        let it = stmt.query_map([], |r| r.get::<_, i64>(0))?;
        it.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
    .unwrap()
}
