//! 剪贴板持久化测试共享夹具。

use super::super::*;
use crate::clipboard::CapturedImage;

pub(crate) struct TempRoot(pub(crate) PathBuf);
impl TempRoot {
    pub(crate) fn new() -> Self {
        let p = std::env::temp_dir().join(format!("td-clip-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&p).unwrap();
        Self(p)
    }
}
impl Drop for TempRoot {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
pub(crate) fn settings() -> Settings {
    Settings::default()
}
pub(crate) fn text_payload(text: &str) -> CapturedContent {
    CapturedContent {
        kind: "text".into(),
        text: text.into(),
        html: String::new(),
        preview: String::new(),
        file_paths: vec![],
        image: None,
        source_app: "notepad.exe".into(),
        source_title: "记事本".into(),
        source_kind: "owner".into(),
        byte_size: 0,
    }
}
pub(crate) fn raw_item_text(db: &Db, id: &str) -> String {
    raw_item_field(db, id, "text")
}
pub(crate) fn raw_item_field(db: &Db, id: &str, field: &str) -> String {
    db.with_conn(|conn| {
        Ok(conn.query_row(
            &format!("SELECT {field} FROM clipboard_items WHERE id = ?1"),
            params![id],
            |r| r.get::<_, String>(0),
        )?)
    })
    .unwrap()
}
pub(crate) fn seed_project(db: &Db, id: &str, name: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects
               (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
             VALUES (?1, ?2, 'general', 'active', '', NULL, '', '2026-11-23T00:00:00Z', '2026-11-23T00:00:00Z')",
            params![id, name],
        )?;
        Ok(())
    })
    .unwrap();
}
pub(crate) fn url_payload(url: &str) -> CapturedContent {
    CapturedContent {
        kind: "url".into(),
        text: url.into(),
        html: String::new(),
        preview: String::new(),
        file_paths: vec![],
        image: None,
        source_app: "chrome.exe".into(),
        source_title: "浏览器".into(),
        source_kind: "owner".into(),
        byte_size: 0,
    }
}
pub(crate) fn files_payload(paths: &[&str]) -> CapturedContent {
    CapturedContent {
        kind: "files".into(),
        text: String::new(),
        html: String::new(),
        preview: String::new(),
        file_paths: paths.iter().map(|p| p.to_string()).collect(),
        image: None,
        source_app: "explorer.exe".into(),
        source_title: "文件资源管理器".into(),
        source_kind: "owner".into(),
        byte_size: 0,
    }
}
pub(crate) fn from_unknown_source(mut p: CapturedContent) -> CapturedContent {
    p.source_app = String::new();
    p.source_title = String::new();
    p.source_kind = "unknown".into();
    p
}
pub(crate) fn image_payload(color: u8) -> CapturedContent {
    let (w, h) = (40u32, 30u32);
    let rgba: Vec<u8> = (0..(w * h))
        .flat_map(|i| [color, (i % 200) as u8, 90, 255])
        .collect();
    let img = CapturedImage {
        png: image::encode_png(&rgba, w, h).unwrap(),
        width: w,
        height: h,
        rgba,
    };
    CapturedContent {
        kind: "image".into(),
        text: String::new(),
        html: String::new(),
        preview: String::new(),
        file_paths: vec![],
        image: Some(img),
        source_app: "snippingtool.exe".into(),
        source_title: "截图工具".into(),
        source_kind: "owner".into(),
        byte_size: 0,
    }
}
pub(crate) fn solid_image(rgba_color: [u8; 4], w: u32, h: u32) -> CapturedContent {
    let rgba: Vec<u8> = rgba_color
        .iter()
        .copied()
        .cycle()
        .take((w * h * 4) as usize)
        .collect();
    let img = CapturedImage {
        png: image::encode_png(&rgba, w, h).unwrap(),
        width: w,
        height: h,
        rgba,
    };
    CapturedContent {
        kind: "image".into(),
        text: String::new(),
        html: String::new(),
        preview: String::new(),
        file_paths: vec![],
        image: Some(img),
        source_app: "snippingtool.exe".into(),
        source_title: "截图工具".into(),
        source_kind: "owner".into(),
        byte_size: 0,
    }
}
pub(crate) fn task(db: &Db, id: &str) {
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO tasks (id, title, created_at, updated_at) VALUES (?1, '任务', 'now', 'now')",
            params![id],
        )?;
        Ok(())
    })
    .unwrap();
}
pub(crate) fn continuation_snapshot(db: &Db) {
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO workspace_snapshots
            (id, name, note, source, item_count, created_at, updated_at)
            VALUES ('continuation', 'fixture', '', 'manual', 0, 'now', 'now')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
}
/// 来源三字段必须始终来自同一次采集：应用已识别时 kind 必须有效；
/// 应用未知时不得挂着标题或 owner/foreground 识别方式。
pub(crate) fn assert_source_consistent(item: &ClipboardItem, label: &str) {
    if source_app_is_known(&item.source_app) {
        assert!(
            source_kind_is_known(&item.source_kind),
            "{label}：已知应用 {} 的识别方式必须有效，实际 {:?}",
            item.source_app,
            item.source_kind
        );
    } else {
        assert!(
            item.source_title.is_empty(),
            "{label}：来源未知时不得保留标题 {:?}",
            item.source_title
        );
        assert!(
            matches!(item.source_kind.as_str(), "" | "unknown"),
            "{label}：来源未知时识别方式只能是空串或 unknown，实际 {:?}",
            item.source_kind
        );
    }
}
pub(crate) fn with_source(text: &str, app: &str, title: &str, kind: &str) -> CapturedContent {
    let mut p = text_payload(text);
    p.source_app = app.into();
    p.source_title = title.into();
    p.source_kind = kind.into();
    p
}
pub(crate) fn capture_ids(
    db: &Db,
    root: &Path,
    payloads: impl IntoIterator<Item = CapturedContent>,
    s: &Settings,
) -> Vec<String> {
    payloads
        .into_iter()
        .map(|p| record_capture(db, root, &p, s).unwrap().item.id)
        .collect()
}
pub(crate) fn cover_ids(groups: &[ClipboardGroup], group_id: &str) -> Vec<String> {
    groups
        .iter()
        .find(|g| g.id == group_id)
        .map(|g| g.cover_items.iter().map(|i| i.id.clone()).collect())
        .unwrap_or_default()
}
pub(crate) fn seed_job_with_items(
    db: &Db,
    root: &Path,
    s: &Settings,
    texts: &[&str],
    group_id: &str,
) -> (Vec<String>, String) {
    let ids: Vec<String> = texts
        .iter()
        .map(|t| {
            record_capture(db, root, &text_payload(t), s)
                .unwrap()
                .item
                .id
        })
        .collect();
    let job = create_paste_job(db, group_id, "记事本", "notepad.exe", &ids).unwrap();
    seed_paste_items(db, &job, &ids, 0).unwrap();
    (ids, job)
}
#[allow(clippy::too_many_arguments)]
pub(crate) fn set_job_row(
    db: &Db,
    job: &str,
    status: &str,
    sent: i64,
    remaining: &[String],
    uncertain: &[String],
    started_at: &str,
) {
    db.with_conn(|c| {
        c.execute(
            "UPDATE clipboard_paste_jobs SET status=?1, sent=?2, remaining_items=?3,
                uncertain_items=?4, started_at=?5, ended_at=NULL WHERE id=?6",
            params![
                status,
                sent,
                serde_json::to_string(remaining)?,
                serde_json::to_string(uncertain)?,
                started_at,
                job
            ],
        )?;
        Ok(())
    })
    .unwrap();
}
