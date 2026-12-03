//! 真机联调（显式启用）：直接调用 command 层，验证真实 ADB/scrcpy 会话闭环。
//!
//! 默认不执行，避免 CI/无设备环境误跑。显式运行：
//! `TASK_DOCK_VD_LIVE=1 cargo test --test virtual_display_live -- --nocapture`
//!
//! 覆盖：工具链/设备、可启动应用枚举、镜像启动→running→定位→截图→关闭、
//! 虚拟屏启动→running→关闭、并发/重复创建拦截、参数注入拒绝。
//! 不覆盖：物理触控、锁屏/解锁、中英文输入（需人工验收）。

use std::thread::sleep;
use std::time::{Duration, Instant};

use task_dock_lib::commands::virtual_display as vd;

fn live_enabled() -> bool {
    std::env::var("TASK_DOCK_VD_LIVE").ok().as_deref() == Some("1")
}

/// command 层 `vd_start` 需要 `AppHandle` 触发投屏控制栏挂载。
/// 真机联调使用真实 Tauri 应用句柄；没有事件循环时控制栏会按既有超时降级，
/// 不影响会话启动、截图与回收的主体断言。
fn test_app() -> tauri::AppHandle {
    tauri::Builder::default()
        .build(tauri::generate_context!())
        .expect("构建真机联调 AppHandle")
        .handle()
        .clone()
}

fn online_device() -> Option<vd::VdDevice> {
    let list = vd::vd_devices().expect("vd_devices");
    list.devices
        .into_iter()
        .find(|device| device.state == "device")
}

fn wait_for(id: &str, wanted: &[&str], timeout: Duration) -> vd::VdSession {
    let deadline = Instant::now() + timeout;
    let mut last: Option<vd::VdSession> = None;
    loop {
        let sessions = vd::vd_sessions().expect("vd_sessions");
        if let Some(session) = sessions.iter().find(|session| session.id == id) {
            last = Some(session.clone());
            if wanted.contains(&session.status.as_str()) {
                return session.clone();
            }
            if matches!(
                session.status.as_str(),
                "error" | "disconnected" | "stopped"
            ) {
                panic!("会话提前结束: {session:?}");
            }
        }
        if Instant::now() >= deadline {
            panic!("等待 {wanted:?} 超时，最后状态: {last:?}");
        }
        sleep(Duration::from_millis(150));
    }
}

fn wait_gone(id: &str, timeout: Duration) {
    let deadline = Instant::now() + timeout;
    loop {
        let sessions = vd::vd_sessions().expect("vd_sessions");
        let still_active = sessions
            .iter()
            .any(|session| session.id == id && session.alive);
        if !still_active {
            return;
        }
        if Instant::now() >= deadline {
            panic!("会话未在 {timeout:?} 内回收: {sessions:?}");
        }
        sleep(Duration::from_millis(150));
    }
}

fn capture_with_retry(id: &str) -> vd::VdScreenshot {
    // 虚拟屏刚进入 running 时首帧可能仍是空白背景：等到画面有内容再判定，
    // 否则「截图成功」只证明拿到一张 PNG，不能证明截到了应用画面。
    sleep(Duration::from_millis(700));
    for attempt in 0..8 {
        match vd::vd_screenshot(id.to_string()) {
            Ok(shot) => {
                let bytes = std::fs::read(&shot.path).expect("读取截图文件");
                assert!(
                    bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
                    "截图不是 PNG: {}",
                    shot.path
                );
                assert!(shot.width > 0 && shot.height > 0);
                let colors = png_distinct_colors(&shot.path);
                if colors >= 8 {
                    eprintln!("截图采样颜色数: {colors}");
                    return shot;
                }
                if attempt < 7 {
                    eprintln!("截图内容为空（采样颜色数 {colors}），600ms 后重试…");
                    sleep(Duration::from_millis(600));
                } else {
                    panic!("截图连续 8 次为空（采样颜色数 {colors}）: {}", shot.path);
                }
            }
            Err(err) if attempt < 7 => {
                eprintln!("截图第 {} 次失败（{}），重试…", attempt + 1, err);
                sleep(Duration::from_millis(600));
            }
            Err(err) => panic!("截图失败: {err}"),
        }
    }
    unreachable!()
}

/// 解码 PNG 并按步长采样，返回不同颜色数量；用于区分「应用画面」与空白帧。
fn png_distinct_colors(path: &str) -> usize {
    use std::collections::HashSet;
    let file = std::fs::File::open(path).expect("打开截图");
    let decoder = png::Decoder::new(std::io::BufReader::new(file));
    let mut reader = decoder.read_info().expect("PNG 头");
    let mut buf = vec![0u8; reader.output_buffer_size().expect("截图缓冲区")];
    let info = reader.next_frame(&mut buf).expect("PNG 帧");
    let samples = info.color_type.samples();
    let stride = (info.width as usize * samples).max(1);
    let mut colors = HashSet::new();
    for y in (0..info.height as usize).step_by(7) {
        let row = y * stride;
        for x in (0..info.width as usize).step_by(11) {
            let at = row + x * samples;
            colors.insert(buf[at..at + samples].to_vec());
        }
    }
    colors.len()
}

#[test]
fn live_mirror_and_virtual_session_roundtrip() {
    if !live_enabled() {
        eprintln!("跳过真机联调：设置 TASK_DOCK_VD_LIVE=1 启用");
        return;
    }
    let probe = vd::vd_probe().expect("vd_probe");
    assert!(probe.adb_path.is_some(), "未找到 adb: {probe:?}");
    assert!(probe.scrcpy_path.is_some(), "未找到 scrcpy: {probe:?}");
    assert!(probe.supports_new_display, "scrcpy 不支持 --new-display");
    let device = online_device().expect("没有在线的 ADB 设备");
    eprintln!(
        "设备: model={:?} connection={} transports={}",
        device.model,
        device.connection,
        device.transports.len()
    );
    let app = test_app();

    // 可启动应用枚举：com.android.settings 应存在且未被标记为无入口。
    let apps = vd::vd_list_apps(device.serial.clone(), Some(false)).expect("vd_list_apps");
    assert!(!apps.apps.is_empty(), "应用列表为空");
    assert!(apps.device_uid == device.uid, "设备身份不一致");
    let settings = apps
        .apps
        .iter()
        .find(|app| app.package == "com.android.settings")
        .expect("缺少 com.android.settings");
    assert_ne!(settings.launchable, Some(false));

    // 参数注入/非法尺寸在启动前拒绝。
    assert!(vd::vd_start(
        app.clone(),
        device.serial.clone(),
        "virtual".into(),
        Some("--help".into()),
        None,
        None,
        None
    )
    .is_err());
    assert!(vd::vd_start(
        app.clone(),
        device.serial.clone(),
        "virtual".into(),
        Some("com.android.settings".into()),
        Some("100x100".into()),
        None,
        None
    )
    .is_err());

    // 屏幕镜像：running → 定位 → 截图 → 关闭。
    let mirror = vd::vd_start(
        app.clone(),
        device.serial.clone(),
        "mirror".into(),
        None,
        None,
        Some(false),
        Some(false),
    )
    .expect("启动镜像");
    let running = wait_for(&mirror.id, &["running"], Duration::from_secs(25));
    assert_eq!(running.mode, "mirror");
    assert!(running.alive);

    // 同设备重复镜像应被拦截。
    let duplicate = vd::vd_start(
        app.clone(),
        device.serial.clone(),
        "mirror".into(),
        None,
        None,
        Some(false),
        Some(false),
    );
    assert!(duplicate.is_err(), "重复启动未被拦截: {duplicate:?}");

    let focus = vd::vd_focus(mirror.id.clone()).expect("定位镜像窗口");
    assert!(focus.found, "未找到镜像窗口");
    let shot = capture_with_retry(&mirror.id);
    eprintln!("镜像截图: {} {}x{}", shot.path, shot.width, shot.height);

    assert!(vd::vd_stop(mirror.id.clone()).expect("关闭镜像"));
    wait_gone(&mirror.id, Duration::from_secs(12));

    // 独立虚拟屏：running → 截图 → 关闭。
    let virtual_session = vd::vd_start(
        app.clone(),
        device.serial.clone(),
        "virtual".into(),
        Some("com.android.settings".into()),
        Some("1080x1920/384".into()),
        Some(false),
        Some(false),
    )
    .expect("启动虚拟屏");
    let running = wait_for(&virtual_session.id, &["running"], Duration::from_secs(30));
    assert_eq!(running.mode, "virtual");
    assert_eq!(running.package.as_deref(), Some("com.android.settings"));
    assert!(
        !running.title.contains("com.android.settings"),
        "会话标题不应使用完整包名: {}",
        running.title
    );
    assert!(
        matches!(running.stage.as_str(), "ready" | "video"),
        "虚拟屏 stage={}",
        running.stage
    );
    let shot = capture_with_retry(&virtual_session.id);
    eprintln!("虚拟屏截图: {} {}x{}", shot.path, shot.width, shot.height);

    // 第二个虚拟屏：不同应用、显式开启多会话。验证两个会话可并存、可单独关闭。
    let second_package = apps
        .apps
        .iter()
        .find(|app| {
            app.package != "com.android.settings"
                && app.launchable == Some(true)
                && app.package != "com.android.shell"
        })
        .map(|app| app.package.clone());
    if let Some(package) = second_package {
        let second = vd::vd_start(
            app.clone(),
            device.serial.clone(),
            "virtual".into(),
            Some(package.clone()),
            Some("1080x1920/384".into()),
            Some(false),
            Some(true),
        )
        .expect("启动第二个虚拟屏");
        let second_running = wait_for(&second.id, &["running"], Duration::from_secs(30));
        assert_eq!(second_running.mode, "virtual");
        assert_eq!(second_running.package.as_deref(), Some(package.as_str()));

        let all = vd::vd_sessions().expect("读取双会话");
        let active = all
            .iter()
            .filter(|session| {
                session.serial == device.serial
                    && matches!(session.status.as_str(), "starting" | "running")
            })
            .count();
        assert!(active >= 2, "双虚拟屏未同时运行: {all:?}");

        // 单独关闭第一个，第二个必须保持运行。
        assert!(vd::vd_stop(virtual_session.id.clone()).expect("关闭第一个虚拟屏"));
        wait_gone(&virtual_session.id, Duration::from_secs(12));
        let remaining = vd::vd_sessions()
            .expect("关闭第一个后读取会话")
            .into_iter()
            .find(|session| session.id == second.id)
            .expect("第二个会话不应被连带关闭");
        assert!(
            matches!(
                remaining.status.as_str(),
                "running" | "starting" | "stopping"
            ),
            "第二个会话状态异常: {remaining:?}"
        );

        assert!(vd::vd_stop(second.id.clone()).expect("关闭第二个虚拟屏"));
        wait_gone(&second.id, Duration::from_secs(12));
    } else {
        eprintln!("没有第二个可启动应用，跳过双虚拟屏并发验证");
        assert!(vd::vd_stop(virtual_session.id.clone()).expect("关闭虚拟屏"));
        wait_gone(&virtual_session.id, Duration::from_secs(12));
    }

    eprintln!("真机联调完成：镜像与虚拟屏均已启动、截图并回收");
}
