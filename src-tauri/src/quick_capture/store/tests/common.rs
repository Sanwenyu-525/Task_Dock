//! 快速捕获测试共享夹具。

use super::super::*;

pub(crate) fn temp_db(tag: &str) -> (std::path::PathBuf, Db) {
    let dir = std::env::temp_dir().join(format!("td-qc-{}-{}", tag, uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("创建临时目录失败");
    let db = Db::open(&dir.join("t.db")).expect("打开临时数据库失败");
    (dir, db)
}

/// 与临时目录配套的附件目录（删除/清空草稿需要它来回收文件）。
pub(crate) fn files_for(dir: &std::path::Path) -> CaptureFiles {
    CaptureFiles::new(dir.join("attachments")).expect("创建附件目录失败")
}

pub(crate) fn cleanup(dir: &std::path::Path) {
    let _ = std::fs::remove_dir_all(dir);
}

pub(crate) fn input(client_id: &str, kind: &str, content: &str) -> SubmitCaptureInput {
    SubmitCaptureInput {
        client_id: client_id.into(),
        kind: kind.into(),
        content: content.into(),
        url: None,
        note: None,
        attachment_ids: Vec::new(),
    }
}

/// 生成一张最小合法 PNG 的 base64（用于附件集成测试）。
pub(crate) fn png_base64(width: u32, height: u32) -> String {
    use base64::Engine as _;
    let rgba = vec![0x80u8; (width * height * 4) as usize];
    let png = crate::clipboard::image::encode_png(&rgba, width, height).expect("编码 PNG");
    base64::engine::general_purpose::STANDARD.encode(png)
}

pub(crate) fn count_rows(db: &Db, table: &str) -> i64 {
    db.with_read(|conn| {
        let n: i64 = conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?;
        Ok::<_, AppError>(n)
    })
    .expect("统计行数失败")
}
