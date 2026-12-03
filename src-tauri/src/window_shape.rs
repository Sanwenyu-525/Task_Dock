//! 窗口外形（2026-11-01 二轮整改）：主窗**原生圆角区域 + CSS 抗锯齿边缘**，
//! 胶囊与弹窗沿用各自独立的 Win32 区域。
//!
//! 本应用是 `decorations:false` + `transparent:true` + `shadow:false` 的无边框窗口。
//! 真机证据（`tmp/acceptance/window-corner-unification/`，含非激活态灰底截图）确认：
//! - **整窗矩形区域**（`CreateRectRgn`）+ DWM `DONOTROUND` 时，窗口非激活后
//!   WebView2 会在窗口矩形内回填不透明底色（实测纯白 255,255,255）：CSS 渐变仍是
//!   圆角，但四角露出**矩形白色/浅灰三角**。在纯白/纯黑桌面上几乎不可见，在灰底与
//!   浅灰底上明显；这是「CSS 圆角 + 直角原生窗口」的伪修复，不能接受。
//! - DWM 原生圆角半径固定为 8 DIP（`DWMWCP_ROUND`），无法配置成设计要求的
//!   18/20 CSS px；`DWMWCP_ROUNDSMALL` 更小，因此不能直接改用 DWM 圆角。
//! - `SetWindowRgn` 的区域是二值裁剪，无法抗锯齿；主窗因此**逐行构造 CSS 圆角的
//!   像素支撑形状**（`css_support_left()` + 行矩形并集）：覆盖所有被 CSS 触及的
//!   像素（含极低 alpha 的抗锯齿外沿），但排除完全透明像素。这样既保留 CSS 平滑
//!   弧线，又不会让非激活态的白色回填从透明像素露出，也不产生多余命中。
//!
//! 因此主窗（完整主界面）的外形策略是：
//! 1. 主窗设置**圆角** `SetWindowRgn`（逐行像素支撑形状），让原生窗口形状本身
//!    是圆角，且与 CSS 可见像素一一对应；
//! 2. DWM 角偏好设为 `DONOTROUND`（否则 8 DIP 系统弧会在自定义大圆角内再切一刀），
//!    并继续尝试 `DWMWA_BORDER_COLOR = NONE`（该属性在部分 23H2 机器上不可读/不可设，
//!    因此不依赖它；圆角区域会把矩形边框的角落裁掉）；
//! 3. CSS `border-radius` 只负责边缘抗锯齿，不再承担「遮盖直角」的职责。
//! 4. 停靠形态（胶囊 / 极简标签）**清除窗口边框样式**：深色系统主题下 Windows 11
//!    会沿带边框窗口绘制 1px 近白系统边框，翼片半透明尖端会把它透成锯齿白边；
//!    `DWMWA_BORDER_COLOR = NONE` 在 23H2 上是 no-op（改色后真机截图不变），
//!    因此停靠期直接去掉 `WS_CAPTION | WS_THICKFRAME`，解除停靠时精确还原
//!    （见 `set_borderless_frame`；实测窗口矩形与客户区尺寸不变）。
//!
//! 胶囊模式（轨道 / 面板）仍按独立几何裁剪：窗口矩形只露轨道或「轨道 ∪ 面板」，
//! 区域外的内容不绘制、也不接收鼠标；其几何与主窗独立。弹窗（右键菜单）继续用
//! 自己的圆角区域与半径。

pub(crate) use std::collections::{HashMap, HashSet};
pub(crate) use std::sync::atomic::{AtomicU32, Ordering};
pub(crate) use std::sync::{LazyLock, Mutex};

pub(crate) use tauri::{Runtime, WebviewWindow};

/// 当前圆角半径，存储为「逻辑像素 × 1000」的整数，避免浮点原子。
static RADIUS_MILLI: AtomicU32 = AtomicU32::new(18_000);

/// 胶囊轨道区域相对 CSS 翼片轮廓的固定**外扩**（物理像素）。
///
/// `SetWindowRgn` 是二值裁剪，没有抗锯齿；翼片曲线由 SVG 绘制，区域沿法线外扩后
/// 硬边落在 CSS 轮廓之外的透明像素上，GDI 硬边不可见。
///
/// **不能用它给圆角矩形（面板 / 极简标签）的半径做内收**：凸圆角上半径越小，
/// 区域在角部反而越靠外（成为 CSS 弧的超集），会把圆角外的背景露成缺口
/// （2026-11-08 面板右上角、2026-11-09 极简标签「外面多一层」是同一个根因）。
/// 主窗不使用这个固定值，而是用 `main_region_rgn()` 的逐行像素支撑形状
/// （见该函数文档）。
const REGION_AA_INSET: i32 = 2;
/// 同一 HWND 的重入应用请求：必须保留调用方原始的目标类型与逻辑半径，
/// 补偿重算不得回落到主窗默认形态（右键菜单是 Popup/16px，不是 Main/18px）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct PendingShape {
    target: ShapeTarget,
    /// 逻辑半径 × 1000；用整数保存，重入还原时不丢精度。
    radius_milli: u32,
    /// 角部曲线指数 × 1000（2 = 圆弧，4 = 苹果式连续圆角）；整数保存同理。
    corner_milli: u32,
}

/// 按 **HWND** 串行化 `SetWindowRgn`：同窗口重入只记录最新请求（保留 target/radius），
/// 不同窗口各自独立进入，不互相阻塞、不互相覆盖。
#[derive(Default)]
struct ApplyGate {
    applying: HashSet<isize>,
    pending: HashMap<isize, PendingShape>,
}

impl ApplyGate {
    /// 进入应用临界区；返回 `false` 表示同 hwnd 正在应用，调用方应 `defer` 后返回。
    fn try_enter(&mut self, hwnd: isize) -> bool {
        self.applying.insert(hwnd)
    }

    /// 重入请求按 hwnd 覆盖为最新参数；窗口对象仍由外层闭包持有。
    fn defer(&mut self, hwnd: isize, shape: PendingShape) {
        self.pending.insert(hwnd, shape);
    }

    fn take(&mut self, hwnd: isize) -> Option<PendingShape> {
        self.pending.remove(&hwnd)
    }

    fn leave(&mut self, hwnd: isize) {
        self.applying.remove(&hwnd);
    }

    /// 窗口销毁清理：进行中标记与未决请求都不得跨 HWND 复用残留。
    fn forget(&mut self, hwnd: isize) {
        self.applying.remove(&hwnd);
        self.pending.remove(&hwnd);
    }
}

static GATE: LazyLock<Mutex<ApplyGate>> = LazyLock::new(|| Mutex::new(ApplyGate::default()));

fn gate() -> std::sync::MutexGuard<'static, ApplyGate> {
    GATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// 逻辑半径 → milli 整数（与 `set_radius` 同一夹取规则：非法值回退 18）。
fn radius_milli(logical_radius: f64) -> u32 {
    let r = if logical_radius.is_finite() {
        logical_radius.clamp(0.0, 40.0)
    } else {
        18.0
    };
    (r * 1000.0).round() as u32
}

/// 角部曲线指数 → milli 整数。2 是 WebView2 一直以来的圆弧行为（默认、兼容口径），
/// 4 是与 CSS `corner-shape: superellipse(2)`（K=2 ⇒ n=4）对齐的连续圆角。超出 2–6 或非法值一律
/// 回退 2：宁可退化成普通圆角，也不写出与 CSS 不一致的区域（会露白/切边）。
fn corner_milli(exponent: f64) -> u32 {
    let n = if exponent.is_finite() {
        exponent.clamp(2.0, 6.0)
    } else {
        2.0
    };
    (n * 1000.0).round() as u32
}

/// 指数 milli → 浮点（只保留一位小数精度，避免区域随浮点噪声反复重建）。
fn corner_exponent(corner_milli_value: u32) -> f64 {
    f64::from(corner_milli_value) / 1000.0
}

/// 一次成功应用的区域参数。hwnd/尺寸/DPI/半径任一变化都必须重做。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct RegionStamp {
    hwnd: isize,
    width: u32,
    height: u32,
    /// 实际写入的物理区域半径（0 = 直角矩形区域）。
    radius: u32,
    scale_milli: u32,
    /// 角部曲线数学指数 n × 1000（2 = 圆弧，4 = 苹果式超椭圆/CSS K=2）。与半径一起决定区域内容，
    /// 切换预设导致曲线变化时必须重建，否则会留下"圆角 vs 连续圆角"的错位。
    corner: u32,
}

/// 一次成功应用的**胶囊**区域参数。胶囊区域不是圆角矩形，半径档位对它是无意义的；
/// 真正决定区域内容的是胶囊参数、物理尺寸与 DPI。与 `RegionStamp` 分开记录，
/// 避免整窗/胶囊两种形态在同一次尺寸下互相误命中。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct CapsuleStamp {
    hwnd: isize,
    width: u32,
    height: u32,
    scale_milli: u32,
    params: CapsuleParams,
}

/// 应用对象：完整主窗与独立弹窗（右键菜单）。两者都使用「CSS 圆角像素支撑
/// 形状」区域，可见轮廓由 WebView2 的 CSS 抗锯齿弧定义；区域只负责把完全
/// 透明的像素移出窗口（裁剪与命中），不再用 GDI 硬边椭圆。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ShapeTarget {
    Main,
    Popup,
}

/// 按 **HWND** 管理的区域缓存（v0.6 整改）：主窗与右键菜单弹窗各自维护
/// 圆角参数，交错 resize / 不同半径 / DPI 变化互不污染。
#[derive(Default)]
struct RegionCache {
    stamps: HashMap<isize, RegionStamp>,
    /// 胶囊区域最近一次成功应用的参数（按 hwnd）。命中也必须回读校验后才跳过重设。
    capsule_stamps: HashMap<isize, CapsuleStamp>,
    /// 每窗口最近一次 pass 的物理尺寸（仅用于判断稳定性，不参与缓存命中）。
    last_pass_size: HashMap<isize, (i32, i32)>,
}

impl RegionCache {
    fn new() -> Self {
        Self::default()
    }

    /// 该 stamp 是否与上次成功应用一致（只比对同 hwnd 的记录）。
    fn is_current(&self, stamp: &RegionStamp) -> bool {
        self.stamps.get(&stamp.hwnd) == Some(stamp)
    }

    fn update(&mut self, stamp: RegionStamp) {
        self.stamps.insert(stamp.hwnd, stamp);
    }

    fn capsule_is_current(&self, stamp: &CapsuleStamp) -> bool {
        self.capsule_stamps.get(&stamp.hwnd) == Some(stamp)
    }

    fn update_capsule(&mut self, stamp: CapsuleStamp) {
        self.capsule_stamps.insert(stamp.hwnd, stamp);
    }

    fn last_pass_size(&self, hwnd: isize) -> Option<(i32, i32)> {
        self.last_pass_size.get(&hwnd).copied()
    }

    fn set_last_pass_size(&mut self, hwnd: isize, size: (i32, i32)) {
        self.last_pass_size.insert(hwnd, size);
    }

    /// 窗口销毁时清理对应记录，防止句柄复用后误判「已应用」。
    fn forget(&mut self, hwnd: isize) {
        self.stamps.remove(&hwnd);
        self.capsule_stamps.remove(&hwnd);
        self.last_pass_size.remove(&hwnd);
    }
}

static REGIONS: LazyLock<Mutex<RegionCache>> = LazyLock::new(|| Mutex::new(RegionCache::new()));

// ── 分类胶囊几何常量（CSS px）────────────────────────────────
//
// 与前端 `src/lib/capsuleLayout.ts` 是**跨端契约**（两端各有单测锁定同一组
// 数字）：轨道（rail）竖排分类导航 + 右侧功能面板，折叠时窗口只露出轨道，
// 展开时露出「轨道 ∪ 面板」的联合区域。窗口本身在停靠期间**不移动、不缩放**，
// 因此不存在"鼠标跨越胶囊与面板时命中区跟着窗口跑"的抖动来源。
//
// 2026-11-09 起面板宽度可在停靠期拖拽（280–480 CSS px）。窗口按**最大宽度**
// 预留容器（前端 `capsuleContainerSize`），拖拽只改区域与 CSS 变量，不触发
// 原生 resize；`CapsuleParams.panel_w_css` 是当前宽度，参与区域缓存失效判定。

/// 功能面板默认宽（设置里没有记录时的设计基准）。
pub const CAPSULE_PANEL_WIDTH_CSS: u32 = 340;
/// 功能面板宽下限（与前端 `PANEL_MIN_WIDTH_CSS` 同步）。
pub const CAPSULE_PANEL_MIN_WIDTH_CSS: u32 = 280;
/// 功能面板宽上限（与前端 `PANEL_MAX_WIDTH_CSS` 同步）。
pub const CAPSULE_PANEL_MAX_WIDTH_CSS: u32 = 480;
/// 功能面板高（不随宽度拖拽变化）。
pub const CAPSULE_PANEL_HEIGHT_CSS: u32 = 440;

/// 面板宽度收敛：取整到 CSS 整数像素后钳制到 [MIN, MAX]。
///
/// 区域按 `round(css × scale)` 换算物理像素；CSS 若带小数，两端换算可能各取
/// 各的整（1px 错位）。非法值（0）回落到默认宽度，由调用方再走一次 clamp。
pub fn clamp_capsule_panel_width(css: u32) -> u32 {
    if css == 0 {
        return CAPSULE_PANEL_WIDTH_CSS;
    }
    css.clamp(CAPSULE_PANEL_MIN_WIDTH_CSS, CAPSULE_PANEL_MAX_WIDTH_CSS)
}
/// 轨道与面板之间的间隙（视觉分隔，区域上不连通）。
pub const CAPSULE_GAP_CSS: u32 = 8;
/// 面板圆角（轨道为全圆角 = 厚度/2）。
pub const CAPSULE_PANEL_RADIUS_CSS: u32 = 24;

/// Edge Tab（极简吸附标签）厚度/宽度（垂直于停靠边，CSS px）。
pub const CAPSULE_TAB_WIDTH_CSS: u32 = 10;
/// Edge Tab 长度（沿边方向，CSS px）。
pub const CAPSULE_TAB_HEIGHT_CSS: u32 = 46;
/// Edge Tab 靠屏幕内侧的圆角（CSS px；贴屏一侧保持直角）。
pub const CAPSULE_TAB_RADIUS_CSS: u32 = 8;

/// 胶囊区域参数（Smart Dock Capsule）。
/// 数值与前端 `src/lib/capsuleLayout.ts` 保持一致（跨端契约，两端单测锁定）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CapsuleParams {
    /// 停靠边：0=left 1=right 2=top 3=bottom
    pub edge: u8,
    /// 轨道厚度（CSS px）
    pub thickness_css: u32,
    /// 轨道长度（CSS px，沿边方向）
    pub length_css: u32,
    /// 功能面板当前宽度（CSS px，280–480）；0 = 使用默认宽度 340
    pub panel_w_css: u32,
    /// true = 展开态（轨道 ∪ 面板）；false = 折叠态（仅轨道）
    pub expanded: bool,
    /// true = Edge Tab（仅露出贴边的极简标签；优先于 expanded）
    pub tab: bool,
}

/// 胶囊模式按 **hwnd** 绑定：只作用于主窗口，右键菜单弹窗
/// （apply_with_radius）不受影响。None = 正常整窗圆角区域。
struct CapsuleState {
    hwnd: isize,
    params: CapsuleParams,
}

static CAPSULE: LazyLock<Mutex<Option<CapsuleState>>> = LazyLock::new(|| Mutex::new(None));

/// 设置/清除某窗口的胶囊区域模式（调用方负责随后在主线程 apply）。
///
/// v0.7 起**取消**了「窗口大部分可见 → 自动撤销胶囊」的自愈：
/// 新架构中窗口在停靠期间始终完整可见（贴边齐平、不再滑出屏幕），
/// 「大部分可见」是正常状态，旧自愈会把胶囊区域瞬间撤销成整窗矩形。
/// 取而代之的安全网是：区域由前端在停靠/解除/关闭吸附三条路径上显式设置，
/// 且窗口本身始终可见可点击（最坏情况是露出整窗而不是消失在屏外）。
pub fn set_capsule(hwnd: isize, params: Option<CapsuleParams>) {
    let mut cap = CAPSULE.lock().unwrap_or_else(|e| e.into_inner());
    *cap = params.map(|p| CapsuleState { hwnd, params: p });
}

fn capsule_for(hwnd: isize) -> Option<CapsuleParams> {
    let cap = CAPSULE.lock().unwrap_or_else(|e| e.into_inner());
    match *cap {
        Some(ref s) if s.hwnd == hwnd => Some(s.params),
        _ => None,
    }
}

// ── 停靠期窗口边框（系统白边，2026-11-08）──────────────────────
//
// 根因：Windows 11 会沿**带边框窗口**的矩形边缘绘制 1px 系统窗口边框；
// 深色系统主题下这条边框是近白色（真机 255,255,255）。胶囊/极简标签的可见
// 外形只由 WebView2 的 CSS 曲线定义，翼片贴边尖端是半透明的，系统边框会从
// 尖端逐行透出，形成用户截图中「沿翼片弧形收尾的锯齿白边」。
//
// `DWMWA_BORDER_COLOR = NONE` 在本机 23H2 上是 no-op（`DwmSetWindowAttribute`
// 返回 0，但 `DwmGetWindowAttribute` 仍 E_INVALIDARG，改红/改无颜色后截图不变）；
// 而 CSS 的尖端渐隐只能降低 WebView 内容的 alpha，无法遮住窗口边框本身。
//
// 因此停靠形态直接清掉窗口边框样式：胶囊容器按面板最大宽度预留
// （544×476 / 480×504），位置与尺寸由前端事务控制，停靠期只切区域；
// 实测清样式前后 `GetWindowRect` 与 `GetClientRect` 完全一致
// （505×595 @125%），WebView 内容不位移。
// 恢复完整窗时只还原进入停靠前记录的边框位，不碰 `WS_MAXIMIZEBOX` 等由
// `magnetic.rs` 独立管理的位。

mod apply;
mod capsule;
/// 停靠形态需要清除的边框位（`WS_CAPTION` 已包含 `WS_BORDER | WS_DLGFRAME`）。
mod frame;
mod geometry;

pub use apply::*;
pub use capsule::*;
pub use frame::*;
pub use geometry::*;

#[cfg(not(windows))]
pub fn apply<R: Runtime>(_win: &WebviewWindow<R>) -> bool {
    false
}

/// 非 Windows 平台的指定半径版本（与 apply 一样直接成功/忽略）。
#[cfg(not(windows))]
pub fn apply_with_radius<R: Runtime>(win: &WebviewWindow<R>, _logical_radius: f64) -> bool {
    apply(win)
}

/// 非 Windows 平台的连续圆角版本（角部曲线只影响 Windows 区域裁剪）。
#[cfg(not(windows))]
pub fn apply_with_corner_profile<R: Runtime>(
    win: &WebviewWindow<R>,
    _logical_radius: f64,
    _exponent: f64,
) -> bool {
    apply(win)
}

/// 在主线程上应用窗口外形（Win32 窗口操作必须走主线程），带超时保护。
pub fn apply_on_main_thread<R: Runtime>(win: &WebviewWindow<R>) -> bool {
    use std::sync::mpsc;

    let (tx, rx) = mpsc::channel();
    let w = win.clone();
    if win
        .run_on_main_thread(move || {
            let _ = tx.send(apply(&w));
        })
        .is_err()
    {
        return false;
    }
    rx.recv_timeout(std::time::Duration::from_secs(2))
        .unwrap_or(false)
}
