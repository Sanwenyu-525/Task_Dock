//! 受控 OLE 数据对象测试。

use std::path::PathBuf;
use std::sync::Arc;

use windows::Win32::System::Ole::{OleInitialize, OleUninitialize};

use crate::dragdrop::classify::Classification;
use crate::dragdrop::codes;
use crate::dragdrop::ole_test_source as src;
use crate::dragdrop::MAX_ITEMS;
use crate::dragdrop::MAX_VIRTUAL_FILE_BYTES;
use crate::dragdrop::MAX_VIRTUAL_TOTAL_BYTES;

use super::super::{
    classify, collect_virtual, probe_facts, read_image, read_stream_to_file, ImageSource,
    PayloadFailure, Pending, ProbeDepth,
};

/// 每个测试线程独立初始化 COM（GIT / CoCreateInstance 需要）。
struct ComGuard {
    uninit: bool,
}

impl ComGuard {
    fn new() -> Self {
        // GIT（CLSID_StdGlobalInterfaceTable）需要 OLE 初始化，而不只是
        // CoInitializeEx：只初始化 COM 时 CoCreateInstance 会返回一个
        // 不支持 IGlobalInterfaceTable 的对象（实测 E_NOINTERFACE）。
        // 生产进程由 tao 在主线程调用 OleInitialize，所以真实环境可用。
        let hr = unsafe { OleInitialize(None) };
        Self { uninit: hr.is_ok() }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.uninit {
            unsafe { OleUninitialize() };
        }
    }
}

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("taskdock-ole-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn path(&self) -> &std::path::Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn 受控_ole_git_可创建() {
    let _com = ComGuard::new();
    // 这一条直接钉住 CLSID_StdGlobalInterfaceTable。写成错误值
    // （例如 0000033C）时 CoCreateInstance 返回 E_NOINTERFACE，
    // git() 恒为 None，所有虚拟文件都会读失败且没有明确诊断。
    assert!(
        super::super::git().is_some(),
        "GIT 创建失败：虚拟文件流无法跨线程读取"
    );
}

#[test]
fn 受控_ole_纯文本被识别为文本() {
    let _com = ComGuard::new();
    let obj = src::text("来自网页的一段文本");
    let facts = probe_facts(&obj, ProbeDepth::Full);
    assert_eq!(facts.text.as_deref(), Some("来自网页的一段文本"));
    match classify(&facts) {
        Classification::Text(text) => assert_eq!(text, "来自网页的一段文本"),
        other => panic!("分类错误: {other:?}"),
    }
}

#[test]
fn 受控_ole_html_提取纯文本与图片地址() {
    let _com = ComGuard::new();
    let obj = src::html(r#"<b>你好</b><img src="https://example.com/a.png">"#);
    let facts = probe_facts(&obj, ProbeDepth::Full);
    match classify(&facts) {
        Classification::Html { text, image_url } => {
            assert!(text.contains("你好"), "{text}");
            assert_eq!(image_url.as_deref(), Some("https://example.com/a.png"));
        }
        other => panic!("分类错误: {other:?}"),
    }
}

#[test]
fn 受控_ole_png_字节被解码并重新编码() {
    let _com = ComGuard::new();
    let rgba = vec![
        255u8, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
    ];
    let png = crate::clipboard::image::encode_png(&rgba, 2, 2).expect("encode png");
    let obj = src::png(png);
    let facts = probe_facts(&obj, ProbeDepth::Full);
    assert!(facts.has_png_bytes);
    assert!(matches!(
        classify(&facts),
        Classification::Image(ImageSource::Png)
    ));
    let (bytes, w, h) = read_image(&obj, ImageSource::Png).expect("read png");
    assert_eq!((w, h), (2, 2));
    assert!(bytes.starts_with(&[0x89, b'P', b'N', b'G']));
}

#[test]
fn 受控_ole_png_只提供_istream_时也能读取() {
    let _com = ComGuard::new();
    let rgba = vec![255u8, 0, 0, 255, 0, 255, 0, 255];
    let png = crate::clipboard::image::encode_png(&rgba, 2, 1).expect("encode png");
    let obj = src::png_stream(png);
    let facts = probe_facts(&obj, ProbeDepth::Full);
    assert!(facts.has_png_bytes);
    let (bytes, w, h) =
        read_image(&obj, ImageSource::Png).expect("ISTREAM PNG 必须能按实际 TYMED 读取");
    assert_eq!((w, h), (2, 1));
    assert!(bytes.starts_with(&[0x89, b'P', b'N', b'G']));
}

#[test]
fn 受控_ole_虚拟文件流写盘并清洗路径() {
    let _com = ComGuard::new();
    let obj = src::virtual_files(&[
        ("..\\..\\evil.txt".to_string(), b"evil-content".to_vec()),
        ("normal.pdf".to_string(), b"%PDF-1.4".to_vec()),
    ]);
    let facts = probe_facts(&obj, ProbeDepth::Full);
    assert_eq!(facts.file_descriptor_count, 2);
    assert!(matches!(
        classify(&facts),
        Classification::VirtualFiles { count: 2 }
    ));

    let dir = TempDir::new();
    let mut pending = Vec::new();
    let mut failures = Vec::new();
    let mut skipped = 0usize;
    collect_virtual(
        &obj,
        2,
        dir.path(),
        &mut pending,
        &mut failures,
        &mut skipped,
    );
    assert_eq!(pending.len(), 2, "failures={failures:?}");

    let mut staged: Vec<(String, u64, Vec<u8>)> = Vec::new();
    for (i, p) in pending.into_iter().enumerate() {
        match p {
            Pending::Stream {
                name,
                declared,
                cookie,
            } => {
                let (path, size) = read_stream_to_file(
                    dir.path(),
                    &format!("{:02}-{name}", i + 1),
                    declared,
                    cookie,
                    MAX_VIRTUAL_TOTAL_BYTES,
                    &std::sync::atomic::AtomicBool::new(false),
                )
                .expect("流的真实读取");
                let content = std::fs::read(&path).unwrap();
                assert_eq!(content.len() as u64, size);
                staged.push((name, size, content));
            }
            _ => panic!("虚拟文件必须是流"),
        }
    }
    assert_eq!(staged[0].0, "evil.txt", "路径分隔与上跳必须被清洗");
    assert_eq!(staged[0].2, b"evil-content");
    assert_eq!(staged[1].0, "normal.pdf");
    assert_eq!(staged[1].2, b"%PDF-1.4");
    assert!(staged
        .iter()
        .all(|(n, ..)| !n.contains("..") && !n.contains('\\') && !n.contains('/')));
}

#[test]
fn 受控_ole_描述符缓冲区大于上限时只读头部() {
    let _com = ComGuard::new();
    // 真实来源常把 HGLOBAL 分配得比 4 + 592×N 更大（尾部填充）。
    let obj = src::virtual_files_padded(&[("padded.bin".to_string(), vec![1, 2, 3])], 8192);
    let facts = probe_facts(&obj, ProbeDepth::Full);
    assert_eq!(facts.file_descriptor_count, 1, "必须只读头部而不是整块放弃");
    assert!(matches!(
        classify(&facts),
        Classification::VirtualFiles { count: 1 }
    ));
}

#[test]
fn 受控_ole_错误_tymed_不被当作内容() {
    let _com = ComGuard::new();
    let obj = src::text_with_wrong_tymed("不应被读取");
    let facts = probe_facts(&obj, ProbeDepth::Full);
    // 关键结论是「没有崩溃」：返回的 medium 声称 ISTREAM，
    // 生产代码若直接读 u.hGlobal 会解引用无效指针。
    assert!(facts.text.is_none(), "错误 TYMED 不得被当成 HGLOBAL");
}

#[test]
fn 受控_ole_流请求遇到_hglobal_时按内存块回退() {
    let _com = ComGuard::new();
    // 来源无视 TYMED：请求 ISTREAM 却返回 HGLOBAL（medium.tymed 如实为 HGLOBAL）。
    // 这是合法的「只支持内存块」来源，必须按字节读取，不能崩、也不能假装失败。
    let obj = src::virtual_files_wrong_tymed("a.txt");
    let dir = TempDir::new();
    let (staged, failures, _op) = run_staging(&obj, 1, dir.path());
    assert!(failures.is_empty(), "failures={failures:?}");
    assert_eq!(staged.len(), 1);
    assert_eq!(staged[0].0, "a.txt");
    assert_eq!(staged[0].1, b"data");
}

#[test]
fn 受控_ole_空_png_报无内容而不是超限() {
    let _com = ComGuard::new();
    let obj = src::png_empty();
    let err = read_image(&obj, ImageSource::Png).expect_err("空 PNG 不得成功");
    assert_eq!(
        err,
        codes::DRAG_NO_READABLE_CONTENT,
        "空块不是大小超限，错误码必须准确"
    );
}

#[test]
fn 图片读取错误码按原因区分() {
    use super::super::{image_read_error, HgError};
    assert_eq!(
        image_read_error(HgError::TooLarge),
        codes::DRAG_SIZE_LIMIT_EXCEEDED
    );
    assert_eq!(
        image_read_error(HgError::WrongTymed),
        codes::DRAG_PAYLOAD_INVALID
    );
    for error in [HgError::Unavailable, HgError::Empty, HgError::Failed] {
        assert_eq!(image_read_error(error), codes::DRAG_NO_READABLE_CONTENT);
    }
}

/// 跑完整链路：`collect_virtual` → `stage_pending`（含 GIT 流读取与清洗）。
/// 返回 (名字, 落盘内容) 与失败清单。
fn run_staging(
    obj: &windows::Win32::System::Com::IDataObject,
    expected: usize,
    dir: &std::path::Path,
) -> (
    Vec<(String, Vec<u8>)>,
    Vec<PayloadFailure>,
    Arc<crate::dragdrop::StagedOp>,
) {
    let (staged, failures, op, _) = run_staging_full(obj, expected, dir);
    (staged, failures, op)
}

/// 同 [`run_staging`]，额外返回 `skipped`（目录/空名/超限/读失败计数）。
fn run_staging_full(
    obj: &windows::Win32::System::Com::IDataObject,
    expected: usize,
    dir: &std::path::Path,
) -> (
    Vec<(String, Vec<u8>)>,
    Vec<PayloadFailure>,
    Arc<crate::dragdrop::StagedOp>,
    usize,
) {
    let view = crate::dragdrop::DragPayloadView::VirtualFiles {
        items: Vec::new(),
        count: expected,
    };
    let probe = crate::dragdrop::DragProbe::from_view(&view, Vec::new());
    let ds = crate::dragdrop::DragDropState::new(dir.to_path_buf());
    let op = ds.begin(probe, None, view);
    let mut pending = Vec::new();
    let mut failures = Vec::new();
    let mut skipped = 0usize;
    collect_virtual(
        obj,
        expected,
        &op.dir,
        &mut pending,
        &mut failures,
        &mut skipped,
    );
    let mut items = Vec::new();
    super::super::stage_pending(&op, &mut items, pending, &mut failures);
    let staged = items
        .iter()
        .filter_map(|item| match item {
            crate::dragdrop::StagedItem::Staged { path, name, .. } => {
                Some((name.clone(), std::fs::read(path).expect("落盘内容可读")))
            }
            _ => None,
        })
        .collect();
    (staged, failures, op, skipped)
}

#[test]
fn 受控_ole_单虚拟文件_hglobal_回退() {
    let _com = ComGuard::new();
    let obj = src::virtual_files_hglobal(&[("a.bin".to_string(), b"alpha".to_vec())]);
    let dir = TempDir::new();
    let (staged, failures, _op) = run_staging(&obj, 1, dir.path());
    assert!(failures.is_empty(), "failures={failures:?}");
    assert_eq!(staged.len(), 1);
    assert_eq!(staged[0].0, "a.bin");
    assert_eq!(staged[0].1, b"alpha");
}

#[test]
fn 受控_ole_多虚拟文件_hglobal_按索引取对内容() {
    let _com = ComGuard::new();
    let obj = src::virtual_files_hglobal(&[
        ("one.txt".to_string(), b"AAA".to_vec()),
        ("two.txt".to_string(), b"BBBB".to_vec()),
        ("three.txt".to_string(), b"CCCCC".to_vec()),
    ]);
    let dir = TempDir::new();
    let (staged, failures, _op) = run_staging(&obj, 3, dir.path());
    assert!(failures.is_empty(), "failures={failures:?}");
    assert_eq!(staged.len(), 3);
    // 内容与索引必须一一对应：回退时丢掉 lindex 会串内容或直接失败。
    assert_eq!(staged[0], ("one.txt".to_string(), b"AAA".to_vec()));
    assert_eq!(staged[1], ("two.txt".to_string(), b"BBBB".to_vec()));
    assert_eq!(staged[2], ("three.txt".to_string(), b"CCCCC".to_vec()));
}

#[test]
fn 受控_ole_流与内存混合来源各自读取() {
    let _com = ComGuard::new();
    let files = [
        ("stream.txt".to_string(), b"from-stream".to_vec()),
        ("memory.txt".to_string(), b"from-memory".to_vec()),
    ];
    for streams in [[true, false], [false, true]] {
        let obj = src::virtual_files_mixed(&files, &streams);
        let dir = TempDir::new();
        let (staged, failures, _op) = run_staging(&obj, 2, dir.path());
        assert!(failures.is_empty(), "{streams:?} failures={failures:?}");
        assert_eq!(
            staged[0],
            ("stream.txt".to_string(), b"from-stream".to_vec())
        );
        assert_eq!(
            staged[1],
            ("memory.txt".to_string(), b"from-memory".to_vec())
        );
    }
}

#[test]
fn 受控_ole_同时提供流与内存时优先使用流() {
    let _com = ComGuard::new();
    let obj = src::virtual_files_both(b"stream-content", b"global-content");
    let dir = TempDir::new();
    let mut pending = Vec::new();
    let mut failures = Vec::new();
    let mut skipped = 0usize;
    collect_virtual(
        &obj,
        1,
        dir.path(),
        &mut pending,
        &mut failures,
        &mut skipped,
    );
    assert!(failures.is_empty());
    match pending.remove(0) {
        Pending::Stream { cookie, .. } => super::super::revoke_cookie(cookie),
        _ => panic!("必须优先走 IStream，不能退回内存块"),
    }
    // 再跑一次完整链路，确认落盘的是流里的内容。
    let (staged, failures, _op) = run_staging(&obj, 1, dir.path());
    assert!(failures.is_empty());
    assert_eq!(staged[0].1, b"stream-content");
}

#[test]
fn 受控_ole_跳过目录后仍按原始索引读取() {
    let _com = ComGuard::new();
    // 原始第 0 项是目录，但仍给它一份**诱饵内容**；第 1/2 项才是文件。
    // 若实现用过滤后的下标，a.txt 会读到第 0 项的诱饵内容。
    let slots = [
        src::VirtualSlot::directory("folder", b"DIR-DECOY"),
        src::VirtualSlot::file("a.txt", b"A-CONTENT"),
        src::VirtualSlot::file("b.png", b"B-CONTENT"),
    ];
    let obj = src::virtual_files_slots(&slots);
    let dir = TempDir::new();
    let (staged, failures, _op, skipped) = run_staging_full(&obj, 3, dir.path());
    assert!(failures.is_empty(), "failures={failures:?}");
    assert_eq!(skipped, 1, "目录项必须计入 skipped");
    assert_eq!(
        staged,
        vec![
            ("a.txt".to_string(), b"A-CONTENT".to_vec()),
            ("b.png".to_string(), b"B-CONTENT".to_vec()),
        ],
        "目录的 FileContents 不得被读成 a.txt"
    );
    assert!(!staged
        .iter()
        .any(|(_, bytes)| bytes.as_slice() == b"DIR-DECOY"));
}

#[test]
fn 受控_ole_中间超限文件被跳过后后续仍按原始索引() {
    let _com = ComGuard::new();
    let slots = [
        src::VirtualSlot::file("first.txt", b"FIRST"),
        src::VirtualSlot::oversize("huge.bin", MAX_VIRTUAL_FILE_BYTES + 1, b"OVERSIZE-DECOY"),
        src::VirtualSlot::file("last.txt", b"LAST"),
    ];
    let obj = src::virtual_files_slots(&slots);
    let dir = TempDir::new();
    let (staged, failures, _op, skipped) = run_staging_full(&obj, 3, dir.path());
    assert!(failures.is_empty(), "failures={failures:?}");
    assert_eq!(skipped, 1, "超限项必须计入 skipped");
    assert_eq!(
        staged,
        vec![
            ("first.txt".to_string(), b"FIRST".to_vec()),
            ("last.txt".to_string(), b"LAST".to_vec()),
        ],
        "超限项不能串到后续文件，也不能读取它的内容"
    );
    assert!(!staged
        .iter()
        .any(|(_, bytes)| bytes.as_slice() == b"OVERSIZE-DECOY"));
}

#[test]
fn 受控_ole_连续无效条目后第一个有效项用原始索引() {
    let _com = ComGuard::new();
    let slots = [
        src::VirtualSlot::empty_name(b"EMPTY-DECOY"),
        src::VirtualSlot::directory("folder", b"DIR-DECOY"),
        src::VirtualSlot::file("only.txt", b"ONLY"),
    ];
    let obj = src::virtual_files_slots(&slots);
    let dir = TempDir::new();
    let (staged, failures, _op, skipped) = run_staging_full(&obj, 3, dir.path());
    assert!(failures.is_empty(), "failures={failures:?}");
    assert_eq!(skipped, 2);
    assert_eq!(
        staged,
        vec![("only.txt".to_string(), b"ONLY".to_vec())],
        "第 2 项必须用 lindex=2 读取"
    );
    assert!(!staged
        .iter()
        .any(|(_, bytes)| bytes.as_slice() == b"EMPTY-DECOY" || bytes.as_slice() == b"DIR-DECOY"));
}

#[test]
fn 受控_ole_首个有效项位于原始列表最后() {
    let _com = ComGuard::new();
    let slots = [
        src::VirtualSlot::directory("d0", b"X0"),
        src::VirtualSlot::directory("d1", b"X1"),
        src::VirtualSlot::directory("d2", b"X2"),
        src::VirtualSlot::file("tail.txt", b"TAIL"),
    ];
    let obj = src::virtual_files_slots(&slots);
    let dir = TempDir::new();
    let (staged, failures, _op, skipped) = run_staging_full(&obj, 4, dir.path());
    assert!(failures.is_empty(), "failures={failures:?}");
    assert_eq!(skipped, 3);
    assert_eq!(
        staged,
        vec![("tail.txt".to_string(), b"TAIL".to_vec())],
        "最后一个描述符必须用 lindex=3 读取"
    );
}

#[test]
fn 受控_ole_缺失索引按原始序号报告() {
    let _com = ComGuard::new();
    let slots = [
        src::VirtualSlot::file("ok.txt", b"OK"),
        src::VirtualSlot::missing("missing-1.txt"),
        src::VirtualSlot::missing("missing-2.txt"),
    ];
    let obj = src::virtual_files_slots(&slots);
    let dir = TempDir::new();
    let (staged, failures, _op, skipped) = run_staging_full(&obj, 3, dir.path());
    assert_eq!(staged, vec![("ok.txt".to_string(), b"OK".to_vec())]);
    assert_eq!(skipped, 2);
    assert_eq!(failures.len(), 2);
    assert!(failures
        .iter()
        .all(|f| f.code == codes::DRAG_VIRTUAL_INDEX_INVALID));
    assert!(
        failures[0].reason.contains("第 2 项"),
        "{}",
        failures[0].reason
    );
    assert!(
        failures[1].reason.contains("第 3 项"),
        "{}",
        failures[1].reason
    );
}

#[test]
fn 受控_ole_描述符截断不静默丢弃且报准确码() {
    let _com = ComGuard::new();
    // 头部声明 2 项，但只给 1 条 596 字节描述符（真实截断）。
    let mut group = Vec::new();
    group.extend_from_slice(&2u32.to_le_bytes());
    let one = {
        // 用 SDK 结构构造，长度不依赖生产常量。
        let mut fd = windows::Win32::UI::Shell::FILEDESCRIPTORW::default();
        fd.dwFlags = 0x44;
        fd.nFileSizeLow = 3;
        let mut name_units = [0u16; 260];
        for (slot, unit) in name_units.iter_mut().zip("a.txt".encode_utf16()) {
            *slot = unit;
        }
        fd.cFileName = name_units;
        let raw = unsafe {
            std::slice::from_raw_parts(
                &fd as *const _ as *const u8,
                std::mem::size_of::<windows::Win32::UI::Shell::FILEDESCRIPTORW>(),
            )
        };
        raw.to_vec()
    };
    group.extend_from_slice(&one);
    assert_eq!(one.len(), 592);
    assert_eq!(group.len(), 596);

    let obj = src::virtual_files_raw_group(group);
    let facts = probe_facts(&obj, ProbeDepth::Full);
    // 分类阶段只读数量头：不能因为正文损坏就静默变成「没有虚拟文件」。
    assert_eq!(facts.file_descriptor_count, 2);
    assert!(matches!(
        classify(&facts),
        Classification::VirtualFiles { count: 2 }
    ));

    let dir = TempDir::new();
    let mut pending = Vec::new();
    let mut failures = Vec::new();
    let mut skipped = 0usize;
    collect_virtual(
        &obj,
        2,
        dir.path(),
        &mut pending,
        &mut failures,
        &mut skipped,
    );
    assert!(pending.is_empty());
    assert_eq!(skipped, 2, "整组 2 项都不可用，skipped 不能只算 1");
    assert_eq!(failures.len(), 1);
    assert_eq!(failures[0].code, codes::DRAG_PAYLOAD_INVALID);
    assert!(
        failures[0].reason.contains("不完整"),
        "{}",
        failures[0].reason
    );
}

#[test]
fn 受控_ole_恶意数量在提示层收敛且报条数超限() {
    let _com = ComGuard::new();
    let obj = src::virtual_files_raw_group(u32::MAX.to_le_bytes().to_vec());
    let facts = probe_facts(&obj, ProbeDepth::Full);
    // 提示层不能显示 4294967295，先收敛到项目上限；Drop 阶段再明确拒绝。
    assert_eq!(facts.file_descriptor_count, MAX_ITEMS);

    let dir = TempDir::new();
    let mut pending = Vec::new();
    let mut failures = Vec::new();
    let mut skipped = 0usize;
    collect_virtual(
        &obj,
        facts.file_descriptor_count,
        dir.path(),
        &mut pending,
        &mut failures,
        &mut skipped,
    );
    assert!(pending.is_empty());
    assert_eq!(skipped, MAX_ITEMS);
    assert_eq!(failures.len(), 1);
    assert_eq!(failures[0].code, codes::DRAG_TOO_MANY_ITEMS);
}

#[test]
fn 受控_ole_部分索引缺失时如实报告() {
    let _com = ComGuard::new();
    let files = [
        ("ok.txt".to_string(), b"OK".to_vec()),
        ("missing.txt".to_string(), b"".to_vec()),
    ];
    let obj = src::virtual_files_partial(&files, 1);
    let dir = TempDir::new();
    let (staged, failures, _op) = run_staging(&obj, 2, dir.path());
    assert_eq!(staged.len(), 1, "能读的必须落盘");
    assert_eq!(staged[0], ("ok.txt".to_string(), b"OK".to_vec()));
    assert_eq!(failures.len(), 1, "缺索引的必须如实报告");
    assert_eq!(failures[0].code, codes::DRAG_VIRTUAL_INDEX_INVALID);
    assert_eq!(failures[0].format.as_deref(), Some("missing.txt"));
    assert!(
        failures[0].reason.contains("第 2 项"),
        "{}",
        failures[0].reason
    );
}

#[test]
fn 受控_ole_空内容明确失败且不残留() {
    let _com = ComGuard::new();
    let obj = src::virtual_files_empty("empty.bin");
    let dir = TempDir::new();
    let (staged, failures, op) = run_staging(&obj, 1, dir.path());
    assert!(staged.is_empty(), "空内容不得被当成成功");
    assert_eq!(failures.len(), 1);
    assert_eq!(failures[0].code, codes::DRAG_VIRTUAL_FILE_READ_FAILED);
    let leftovers = std::fs::read_dir(&op.dir)
        .map(|rd| rd.flatten().count())
        .unwrap_or(0);
    assert_eq!(leftovers, 0, "失败后不得残留正式文件或 .part");
}

#[test]
fn 受控_ole_内存内容超过安全上限被拒绝() {
    let _com = ComGuard::new();
    let obj = src::virtual_files_hglobal(&[("big.bin".to_string(), vec![7u8; 32])]);
    let contents = src::registered_id("FileContents");
    // 用小 cap 验证上限策略，避免真的分配 64MB。
    assert_eq!(
        unsafe { super::super::read_hglobal_index(&obj, contents, 0, 16) },
        Err(super::super::HgError::TooLarge)
    );
    assert_eq!(
        unsafe { super::super::read_hglobal_index(&obj, contents, 0, 64) }
            .expect("足够上限可读")
            .len(),
        32
    );
    // 旧实现的回退索引是 -1：多文件来源在这个索引上拿不到内容。
    // 这条断言直接钉住「回退必须带 lindex」。
    assert_eq!(
        unsafe { super::super::read_hglobal_index(&obj, contents, -1, 64) },
        Err(super::super::HgError::Unavailable)
    );
}

#[test]
fn 受控_ole_流读取中途取消也会清理分片() {
    let _com = ComGuard::new();
    // 128KB > 64KB 一块：第一次 Read 后把取消标记置位，第二次循环必须中止。
    let (obj, cancel) = src::virtual_files_cancel_on_first_read("big.bin", vec![9u8; 128 * 1024]);
    let dir = TempDir::new();
    let mut pending = Vec::new();
    let mut failures = Vec::new();
    let mut skipped = 0usize;
    collect_virtual(
        &obj,
        1,
        dir.path(),
        &mut pending,
        &mut failures,
        &mut skipped,
    );
    let Pending::Stream {
        declared, cookie, ..
    } = pending.remove(0)
    else {
        panic!("期望流");
    };
    let err = read_stream_to_file(
        dir.path(),
        "01-big.bin",
        declared,
        cookie,
        MAX_VIRTUAL_TOTAL_BYTES,
        &cancel,
    )
    .expect_err("中途取消必须中止");
    assert_eq!(err, codes::DRAG_OPERATION_EXPIRED);
    assert_eq!(
        std::fs::read_dir(dir.path())
            .map(|rd| rd.flatten().count())
            .unwrap_or(0),
        0,
        "中途取消不得残留 .part"
    );
}

#[test]
fn 受控_ole_hglobal_块大于声明大小时按声明截断() {
    let _com = ComGuard::new();
    let obj = src::virtual_files_hglobal_padded(&[("a.bin".to_string(), b"abc".to_vec())], 16);
    let dir = TempDir::new();
    let (staged, failures, _op) = run_staging(&obj, 1, dir.path());
    assert!(failures.is_empty(), "failures={failures:?}");
    assert_eq!(staged[0].1, b"abc", "不得把 HGLOBAL 尾部填充写进文件");
}

#[test]
fn 受控_ole_流读取可被取消且不残留分片() {
    let _com = ComGuard::new();
    let obj = src::virtual_files(&[("big.bin".to_string(), vec![1u8; 64 * 1024])]);
    let dir = TempDir::new();
    let mut pending = Vec::new();
    let mut failures = Vec::new();
    let mut skipped = 0usize;
    collect_virtual(
        &obj,
        1,
        dir.path(),
        &mut pending,
        &mut failures,
        &mut skipped,
    );
    let Pending::Stream {
        declared, cookie, ..
    } = pending.remove(0)
    else {
        panic!("期望流");
    };
    let cancel = std::sync::atomic::AtomicBool::new(true);
    let err = read_stream_to_file(
        dir.path(),
        "01-big.bin",
        declared,
        cookie,
        MAX_VIRTUAL_TOTAL_BYTES,
        &cancel,
    )
    .expect_err("取消后必须中止");
    assert_eq!(err, codes::DRAG_OPERATION_EXPIRED);
    let leftovers = std::fs::read_dir(dir.path())
        .map(|rd| rd.flatten().count())
        .unwrap_or(0);
    assert_eq!(leftovers, 0, "取消后不得留下半成品或 .part");
}

#[test]
fn 受控_ole_流读取超过本批额度时中止并清理() {
    let _com = ComGuard::new();
    let obj = src::virtual_files(&[("big.bin".to_string(), vec![7u8; 10])]);
    let dir = TempDir::new();
    let mut pending = Vec::new();
    let mut failures = Vec::new();
    let mut skipped = 0usize;
    collect_virtual(
        &obj,
        1,
        dir.path(),
        &mut pending,
        &mut failures,
        &mut skipped,
    );
    let Pending::Stream {
        declared, cookie, ..
    } = pending.remove(0)
    else {
        panic!("期望流");
    };
    let err = read_stream_to_file(
        dir.path(),
        "01-big.bin",
        declared,
        cookie,
        4,
        &std::sync::atomic::AtomicBool::new(false),
    )
    .expect_err("超过本批额度必须失败");
    assert_eq!(err, codes::DRAG_SIZE_LIMIT_EXCEEDED);
    assert!(!dir.path().join("01-big.bin").exists(), "不得留下半成品");
    let leftovers: Vec<_> = std::fs::read_dir(dir.path())
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().contains("taskdock-part"))
        .collect();
    assert!(leftovers.is_empty(), "不得残留 .part");
}
