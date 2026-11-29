//! 临时诊断（不属于交付代码）：用真实 dev 数据复现「复制整组」的图片内嵌与格式写入结果。
//! 运行：cargo test --test probe_group_copy -- --nocapture
//! 该测试会覆盖当前系统剪贴板；结束后由外部脚本恢复快照。

use std::fs;
use std::sync::atomic::AtomicU32;

use task_dock_lib::clipboard::{engine, platform, store};
use task_dock_lib::clipboard::platform::ClipboardPayload;
use task_dock_lib::db::Db;

#[test]
fn probe_existing_two_image_group() {
    let src_root = std::path::Path::new(
        r"C:\Users\ASUS\AppData\Roaming\com.taskdock.desktop\dev-instance",
    );
    let group_id = "5de768b5-22eb-4972-bd3b-b7ad5bb7f2ac";
    let images = [
        "fa5af6f1-17a0-4354-9776-747ba1552832",
        "d8f16552-3532-4be5-8cce-2a44b3686a51",
    ];

    let tmp = std::env::temp_dir().join(format!("td-probe-group-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(tmp.join("images")).unwrap();
    fs::copy(src_root.join("task-dock.db"), tmp.join("task-dock.db")).unwrap();
    for sidecar in ["task-dock.db-wal", "task-dock.db-shm"] {
        let src = src_root.join(sidecar);
        if src.exists() {
            fs::copy(src, tmp.join(sidecar)).unwrap();
        }
    }
    for id in images {
        fs::copy(
            src_root.join("clipboard").join("images").join(format!("{id}.png")),
            tmp.join("images").join(format!("{id}.png")),
        )
        .unwrap();
    }

    let db = Db::open(&tmp.join("task-dock.db")).unwrap();
    let group = store::get_group(&db, group_id).unwrap();
    println!("group={} items={}", group.name, group.items.len());
    for item in &group.items {
        let png = store::image_png(&db, &tmp, &item.id);
        println!(
            "item id={} kind={} dims={:?}x{:?} png={:?}",
            item.id,
            item.kind,
            item.image_width,
            item.image_height,
            png.as_ref().map(|b| b.len())
        );
    }

    let (html, plain, warnings) =
        engine::group_rich_html(&group.items, &|id| store::image_png(&db, &tmp, id));
    println!(
        "html bytes={} plain bytes={} imgs={} warnings={:?}",
        html.len(),
        plain.len(),
        html.matches("<img ").count(),
        warnings
    );

    let payload = ClipboardPayload::Text {
        text: plain,
        html: Some(html),
    };
    let self_write = AtomicU32::new(platform::current_sequence());
    let outcome = platform::write_guarded_notifying(
        &payload,
        platform::WriteGuard::Unconditional,
        &self_write,
    )
    .unwrap();
    println!("write outcome={outcome:?}");

    match platform::read_clipboard(false) {
        platform::ClipboardRead::Content { content, .. } => {
            println!(
                "clipboard text={} html={} imgs={}",
                content.text.len(),
                content.html.len(),
                content.html.matches("<img ").count()
            );
        }
        other => println!("clipboard read={other:?}"),
    }
    let _ = fs::remove_dir_all(&tmp);
}
