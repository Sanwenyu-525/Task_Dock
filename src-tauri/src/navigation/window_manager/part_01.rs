use super::*;

/// 一个可交互顶层窗口的快照（HWND 以整数传递，避免跨 FFI 持有指针）。
#[derive(Debug, Clone, Serialize)]
pub struct WindowInfo {
    pub hwnd: isize,
    pub pid: u32,
    pub title: String,
    pub class_name: String,
    pub is_minimized: bool,
    /// 所属进程 exe 完整路径（小写；查询失败为 None）
    pub exe_path: Option<String>,
}

/// 焦点控制结果：Confirmed = 前台句柄已核实；Unverified = API 接受请求但未能在
/// 超时内核实（动画/抢焦点等），调用方可如实标注验证级别。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FocusOutcome {
    Confirmed,
    Unverified,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DockWindowAction { Minimized, Focused }

pub fn dock_should_minimize(may_minimize: bool, actual_foreground: bool, iconic: bool) -> bool {
    may_minimize && actual_foreground && !iconic
}

/// 窗口记忆的来源。
///
/// - `User`：用户在窗口选择器里**显式指定**的窗口身份。即便「记住窗口」偏好
///   关闭，导航也必须优先尊重它——绝不允许用「标题最长」冒充用户的选择。
/// - `Auto`：焦点定位成功后自动记录的身份，仅在 `nav_remember_window` 开启时使用。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryOrigin {
    User,
    #[default]
    Auto,
}

/// 用户上次选择的窗口身份。
///
/// **刻意不保存 HWND**：句柄在窗口关闭、进程重启、DWM 重连后都会失效，
/// 存下来的数字下次几乎必然指向别的窗口（甚至别的进程）——那是最坏的一种
/// "看起来记住了，实际点错窗口"。这里只存稳定特征：窗口类名 + 标题 + 来源。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize)]
pub struct WindowMemory {
    pub class_name: String,
    pub title: String,
    /// 旧记忆不含路径；新记忆用路径进一步约束窗口身份。
    #[serde(default)]
    pub exe_path: String,
    /// 身份来源（旧数据无此字段 → Auto：旧版本只有自动记忆一种来源）。
    #[serde(default)]
    pub origin: MemoryOrigin,
}

impl WindowMemory {
    pub fn from_window(w: &WindowInfo) -> Self {
        Self {
            class_name: w.class_name.clone(),
            title: w.title.clone(),
            exe_path: w.exe_path.clone().unwrap_or_default(),
            origin: MemoryOrigin::Auto,
        }
    }

    pub(crate) fn from_window_with_origin(w: &WindowInfo, origin: MemoryOrigin) -> Self {
        Self {
            class_name: w.class_name.clone(),
            title: w.title.clone(),
            exe_path: w.exe_path.clone().unwrap_or_default(),
            origin,
        }
    }
}

/// 在候选窗口里挑一个：优先命中记忆，否则取标题最长（信息量最大）的。
///
/// 显式选择只接受唯一的完整匹配；自动记忆可按类名及最长标题降级。
/// 这个函数是纯函数，多窗口选择行为因此可以被单测直接验证。
pub fn pick_window<'a>(
    windows: &'a [WindowInfo],
    remembered: Option<&WindowMemory>,
) -> Option<&'a WindowInfo> {
    if windows.is_empty() {
        return None;
    }
    if let Some(m) = remembered {
        let mut exact = windows.iter().filter(|w| {
            w.class_name == m.class_name
                && w.title == m.title
                && (m.exe_path.is_empty()
                    || w.exe_path
                        .as_deref()
                        .is_some_and(|p| p.eq_ignore_ascii_case(&m.exe_path)))
        });
        if let Some(w) = exact.next().filter(|_| exact.next().is_none()) {
            return Some(w);
        }
        if m.origin == MemoryOrigin::User {
            return None;
        }
        if let Some(w) = windows.iter().find(|w| w.class_name == m.class_name) {
            return Some(w);
        }
    }
    windows.iter().max_by_key(|w| w.title.chars().count())
}

pub fn memory_map(db: &Db) -> serde_json::Map<String, serde_json::Value> {
    db.get_setting(WINDOW_MEMORY_KEY)
        .ok()
        .flatten()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

/// 读取某目标的窗口记忆（无记忆 / 数据损坏 → None，绝不猜测）。
pub fn load_memory(db: &Db, target_id: &str) -> Option<WindowMemory> {
    memory_map(db)
        .get(target_id)
        .and_then(|v| serde_json::from_value(v.clone()).ok())
}

/// 记录一次成功的窗口定位（仅在 nav_remember_window 开启时由 router 调用；来源=auto）。
pub fn save_memory(db: &Db, target_id: &str, w: &WindowInfo) -> crate::error::AppResult<()> {
    save_memory_with_origin(db, target_id, w, MemoryOrigin::Auto)
}

/// 记录用户显式指定的窗口身份（AppPicker 挑选窗口时调用；来源=user）。
///
/// 显式选择不受 nav_remember_window 偏好限制：用户亲手挑的窗口，下次导航必须
/// 优先找它，找不到也要如实反馈，而不是拿"标题最长"的窗口冒充。
pub fn save_user_memory(db: &Db, target_id: &str, w: &WindowInfo) -> crate::error::AppResult<()> {
    save_memory_with_origin(db, target_id, w, MemoryOrigin::User)
}

pub fn save_memory_with_origin(
    db: &Db,
    target_id: &str,
    w: &WindowInfo,
    origin: MemoryOrigin,
) -> crate::error::AppResult<()> {
    use rusqlite::OptionalExtension;
    db.with_conn(|conn| {
        let raw: Option<String> = conn.query_row(
            "SELECT value FROM application_settings WHERE key = ?1",
            [WINDOW_MEMORY_KEY], |r| r.get(0),
        ).optional()?;
        let mut map = raw.and_then(|v| serde_json::from_str::<serde_json::Value>(&v).ok())
            .and_then(|v| v.as_object().cloned()).unwrap_or_default();
        let current = map.get(target_id).and_then(|v| serde_json::from_value::<WindowMemory>(v.clone()).ok());
        if origin == MemoryOrigin::Auto && current.is_some_and(|m| m.origin == MemoryOrigin::User) {
            return Ok(());
        }
        map.insert(target_id.to_string(), serde_json::to_value(WindowMemory::from_window_with_origin(w, origin))?);
        conn.execute(
            "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            rusqlite::params![WINDOW_MEMORY_KEY, serde_json::to_string(&map)?, crate::agents::now_iso()],
        )?;
        Ok(())
    })
}

/// 清除某目标的窗口记忆（目标删除 / 用户重置时调用）。
pub fn forget_memory(db: &Db, target_id: &str) -> crate::error::AppResult<()> {
    use rusqlite::OptionalExtension;
    db.with_conn(|conn| {
        let raw: Option<String> = conn
            .query_row(
                "SELECT value FROM application_settings WHERE key = ?1",
                [WINDOW_MEMORY_KEY],
                |r| r.get(0),
            )
            .optional()?;
        let mut map = raw
            .and_then(|v| serde_json::from_str::<serde_json::Value>(&v).ok())
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        if map.remove(target_id).is_some() {
            conn.execute(
                "UPDATE application_settings SET value = ?1, updated_at = ?2 WHERE key = ?3",
                rusqlite::params![
                    serde_json::to_string(&map)?,
                    crate::agents::now_iso(),
                    WINDOW_MEMORY_KEY
                ],
            )?;
        }
        Ok(())
    })
}

#[derive(Debug)]
pub enum FocusError {
    WindowVanished,
    RestoreFailed,
    ForegroundDenied,
}

impl FocusError {
    pub fn reason_cn(&self) -> &'static str {
        match self {
            FocusError::WindowVanished => "窗口已关闭（句柄失效）",
            FocusError::RestoreFailed => "恢复最小化窗口失败",
            FocusError::ForegroundDenied => {
                "Windows 前台锁定拒绝了切换（目标窗口可能已高亮但未置前）"
            }
        }
    }
}

pub fn cache_cell() -> &'static Mutex<(Instant, Vec<WindowInfo>)> {
    use std::sync::OnceLock;
    static CELL: OnceLock<Mutex<(Instant, Vec<WindowInfo>)>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new((Instant::now() - WINDOW_CACHE_TTL, Vec::new())))
}

/// 枚举可交互顶层窗口（TTL 缓存内直接复用）。
pub fn top_windows() -> Vec<WindowInfo> {
    {
        let guard = cache_cell().lock().unwrap();
        if guard.0.elapsed() < WINDOW_CACHE_TTL {
            return guard.1.clone();
        }
    }
    let fresh = enumerate_now();
    *cache_cell().lock().unwrap() = (Instant::now(), fresh.clone());
    fresh
}

/// 强制绕过缓存枚举。
pub fn top_windows_force() -> Vec<WindowInfo> {
    let fresh = enumerate_now();
    *cache_cell().lock().unwrap() = (Instant::now(), fresh.clone());
    fresh
}

/// Dock icon operations cannot treat a failed enumeration as an empty app.
pub fn top_windows_for_dock() -> Result<Vec<WindowInfo>, String> {
    let fresh = enumerate_checked()?;
    *cache_cell().lock().unwrap_or_else(|e| e.into_inner()) = (Instant::now(), fresh.clone());
    Ok(fresh)
}

pub fn dock_window_click(expected: &WindowInfo, may_minimize: bool) -> Result<DockWindowAction, String> {
    dock_window_click_impl(expected, may_minimize)
}

/// 按 exe 完整路径（大小写不敏感）找窗口。
pub fn windows_for_exe(exe: &str) -> Vec<WindowInfo> {
    let want = exe.trim().to_ascii_lowercase();
    if want.is_empty() {
        return Vec::new();
    }
    top_windows()
        .into_iter()
        .filter(|w| w.exe_path.as_deref() == Some(want.as_str()))
        .collect()
}

/// 按标题子串（大小写不敏感）找窗口。
///
/// 仅用于诊断/调试；导航**不得**直接用标题决定唤醒对象（见 `windows_for_identity`）。
pub fn windows_for_title(hint: &str) -> Vec<WindowInfo> {
    let h = hint.trim().to_ascii_lowercase();
    if h.is_empty() {
        return Vec::new();
    }
    top_windows()
        .into_iter()
        .filter(|w| w.title.to_ascii_lowercase().contains(&h))
        .collect()
}

/// 纯函数：从窗口快照中筛出「属于目标软件身份」的窗口。
///
/// 判定顺序：进程可执行路径直接命中 → 窗口 PID 属于目标进程树（`related`）。
/// `title_hint` 只在这款软件存在多个可交互窗口时做二次收窄；它绝不能把
/// 其他应用的窗口拉进候选集（跨应用同名标题的根因就在这里）。
pub fn select_identity_windows(
    windows: &[WindowInfo],
    target_exe: &str,
    related: &HashSet<u32>,
    title_hint: Option<&str>,
) -> Vec<WindowInfo> {
    let want = target_exe.trim().to_ascii_lowercase();
    if want.is_empty() {
        return Vec::new();
    }
    let matched: Vec<WindowInfo> = windows
        .iter()
        .filter(|w| {
            w.exe_path
                .as_deref()
                .is_some_and(|p| p.eq_ignore_ascii_case(&want))
                || related.contains(&w.pid)
        })
        .cloned()
        .collect();
    let hint = title_hint.unwrap_or("").trim().to_ascii_lowercase();
    if hint.is_empty() || matched.len() <= 1 {
        return matched;
    }
    let narrowed: Vec<WindowInfo> = matched
        .iter()
        .filter(|w| w.title.to_ascii_lowercase().contains(&hint))
        .cloned()
        .collect();
    if narrowed.is_empty() {
        matched
    } else {
        narrowed
    }
}

/// 按「进程身份优先、标题二次过滤」找目标软件的窗口。
///
/// 多进程宿主（微信/QQ/酷狗等）的窗口可能由子进程持有，因此除 exe 路径
/// 直接命中外，还接受目标进程树中的窗口；跨应用的同名窗口会被排除。
pub fn windows_for_identity(exe: &str, title_hint: Option<&str>) -> Vec<WindowInfo> {
    let want = exe.trim().to_ascii_lowercase();
    if want.is_empty() {
        return Vec::new();
    }
    let related = identity_pids(&want);
    select_identity_windows(&top_windows(), &want, &related, title_hint)
}

/// 对已按 exe 路径确认身份的窗口，再用标题提示做二次收窄（无命中则保持原集合）。
pub fn prefer_title_hint(windows: Vec<WindowInfo>, title_hint: &str) -> Vec<WindowInfo> {
    let hint = title_hint.trim().to_ascii_lowercase();
    if hint.is_empty() || windows.len() <= 1 {
        return windows;
    }
    let narrowed: Vec<WindowInfo> = windows
        .iter()
        .filter(|w| w.title.to_ascii_lowercase().contains(&hint))
        .cloned()
        .collect();
    if narrowed.is_empty() {
        windows
    } else {
        narrowed
    }
}

/// 校验某个窗口是否确实属于目标软件（用户选窗口/任务关联窗口时使用）。
pub fn window_belongs_to_target(w: &WindowInfo, target_exe: &str) -> bool {
    let want = target_exe.trim().to_ascii_lowercase();
    if want.is_empty() {
        return false;
    }
    if w.exe_path
        .as_deref()
        .is_some_and(|p| p.eq_ignore_ascii_case(&want))
    {
        return true;
    }
    identity_pids(&want).contains(&w.pid)
}

/// 等待某个 exe（含其子进程）的可交互窗口出现（启动后确认用）。
pub fn wait_for_window_by_exe(exe: &str, timeout: Duration) -> Option<WindowInfo> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        let wins = windows_for_identity(exe, None);
        if let Some(w) = wins.into_iter().max_by_key(|w| w.title.chars().count()) {
            return Some(w);
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    None
}

/// 当前属于某个进程树（含 root 自身）的可交互窗口。
/// 用于确认「新启动的交互式 CLI 是否真的拿到了终端窗口」。
pub fn windows_for_pid_tree(root_pid: u32) -> Vec<WindowInfo> {
    if root_pid == 0 {
        return Vec::new();
    }
    let related = descendant_pids(root_pid);
    top_windows_force()
        .into_iter()
        .filter(|w| related.contains(&w.pid))
        .collect()
}

/// 把窗口带到前台：校验句柄有效 → 恢复最小化 → 置前 → 核实前台句柄。
/// 任一步被拒返回准确原因；绝不把「API 拒绝」报成成功。
pub fn focus_window(hwnd: isize) -> Result<FocusOutcome, FocusError> {
    focus_window_impl(hwnd)
}

/// 立即请求把窗口激活到前台（不等待核实、不轮询、不模拟按键）。
///
/// 返回 `true` 表示系统接受了激活请求（或窗口已在前台）。调用方若需要
/// 「已确认在前台」，自行做有界核实；不要在命令线程里长等待。
pub fn activate_window_now(hwnd: isize) -> bool {
    imp::activate_window_now_impl(hwnd)
}

/// 用 AttachThreadInput 正规路径把窗口带到前台，不先裸调 `SetForegroundWindow`。
///
/// 裸调用被前台锁拒绝时，Windows 会改为闪烁该窗口的任务栏按钮，Win11 会留下
/// 红橙色背板直到用户点击窗口。本进程唤回自己的窗口（如工作台）时走本入口，
/// 返回 `true` 表示系统接受了前台请求（或窗口已在前台）。
pub fn activate_window_without_flash(hwnd: isize) -> bool {
    imp::activate_without_flash_impl(hwnd)
}

/// 单个窗口的关闭结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CloseWindowOutcome {
    pub hwnd: isize,
    pub title: String,
    /// true only after an accepted close and confirmed same-window disappearance/hide.
    pub closed: bool,
}

/// 优雅关闭一组窗口：逐个投递 `WM_CLOSE`（等价用户点标题栏 ×），不抢焦点、
/// 不动光标、不结束进程；随后有界轮询核实句柄是否消失。调用方必须在调用前
/// The candidate identity must be captured before target selection.
pub(crate) fn close_windows(windows: &[CloseCandidate]) -> Vec<CloseWindowOutcome> {
    close_windows_impl(windows)
}

/// Uncached close-only snapshot retaining the original identity.
pub(crate) fn close_candidates() -> Result<Vec<CloseCandidate>, String> { enumerate_close_candidates() }

/// Fresh qualification for a framed running row; never enrich a previously
/// displayed row with this identity: use the returned row and token together.
pub(crate) fn qualify_running_window(hwnd: isize) -> Option<CloseCandidate> {
    qualify_visible_window(hwnd)
}

pub(crate) fn qualified_dock_window_click(candidate: &CloseCandidate, may_minimize: bool) -> Result<DockWindowAction, String> {
    qualified_dock_window_click_impl(candidate, may_minimize)
}

// Discovery through process trees or launcher names does not authorize closing
// independently hosted windows. Match the original qualified owner's path only.
pub(super) fn select_exact_close_candidates(candidates: Vec<CloseCandidate>, exe: &str, title_hint: Option<&str>) -> Result<Vec<CloseCandidate>, String> {
    let want = exe.trim().replace('/', "\\");
    let mut matched: Vec<_> = candidates.into_iter().filter(|c| {
        !want.is_empty() && c.identity.exe_path.eq_ignore_ascii_case(&want)
    }).collect();
    if matched.is_empty() {
        return Err("暂无可核对的窗口；独立宿主或启动器关联窗口请从应用内关闭".into());
    }
    let hint = title_hint.unwrap_or("").trim().to_ascii_lowercase();
    if !hint.is_empty() && matched.len() > 1
        && matched.iter().any(|c| c.window.title.to_ascii_lowercase().contains(&hint)) {
        matched.retain(|c| c.window.title.to_ascii_lowercase().contains(&hint));
    }
    Ok(matched)
}

pub(crate) fn close_candidates_for_identity(exe: &str, title_hint: Option<&str>) -> Result<Vec<CloseCandidate>, String> {
    select_exact_close_candidates(close_candidates()?, exe, title_hint)
}

pub(crate) fn close_candidates_for_family(family: &str) -> Result<Vec<CloseCandidate>, String> {
    let family = family.trim().to_ascii_lowercase();
    if family.is_empty() { return Ok(Vec::new()); }
    Ok(close_candidates()?.into_iter().filter(|c| {
        c.window.exe_path.as_deref().is_some_and(|exe| exe_matches_uwp_family(exe, &family))
            || aumid_family_of_pid(c.window.pid).as_deref() == Some(family.as_str())
    }).collect())
}

/// 单个进程的结束结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KillProcessOutcome {
    pub pid: u32,
    /// true = TerminateProcess 已受理；false = 打开句柄被拒（权限/保护进程）、
    /// 竞争中已退出，或该 PID 是本进程（绝不自杀）。
    pub killed: bool,
}

/// 按进程身份枚举 PID：自身或任意祖先进程的 exe 路径 == target（含多进程
/// 宿主的子进程）。返回值升序去重；仅在用户已确认强制结束时使用。
pub fn pids_for_identity(target_exe: &str) -> Vec<u32> {
    if target_exe.trim().is_empty() {
        return Vec::new();
    }
    let mut pids: Vec<u32> = identity_pids(target_exe.trim()).into_iter().collect();
    pids.sort_unstable();
    pids
}

/// 强制结束一组进程：`OpenProcess(PROCESS_TERMINATE)` + `TerminateProcess`。
/// 这是破坏性动作（不经过应用的退出/保存流程），调用方必须先取得用户确认；
/// 失败的 PID 如实上报，不重试、不假装成功。
pub fn kill_processes(pids: &[u32]) -> Vec<KillProcessOutcome> {
    kill_processes_impl(pids)
}

/// 一次枚举内判定多个 exe 身份各自「是否存在属于它的可交互窗口」：
/// 窗口 exe 直接命中，或窗口 PID 的祖先链上有 exe 命中（多进程宿主
/// （微信/QQ/酷狗等）的窗口常由子进程持有）。
/// 与 `windows_for_identity` / close / kill 同一套身份语义——运行态检测
/// 若只做 exe 直配，会漏判子进程窗口，导致徽标与「关闭窗口」入口丢失。
/// 返回值按入参原键返回；枚举与进程快照各只做一次，祖先 exe 查询带记忆化。
pub fn identity_has_window(exe_keys: &[String]) -> std::collections::HashMap<String, bool> {
    identity_has_window_impl(exe_keys)
}

/// 「请求退出」的结果：进程走自己的退出路径后是否真的结束。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuitProcessesReport {
    /// 参与判定的目标进程数（剔除本进程）。
    pub process_total: usize,
    /// 有界等待内确认已退出的进程数。
    pub process_exited: usize,
    /// 成功投递 WM_QUIT 的线程数（无消息队列的线程投递失败，属正常）。
    pub posted_threads: usize,
}

/// 属于给定 PID 集合的全部线程 ID（系统级线程快照一次，升序去重）。
pub fn threads_of_pids(pids: &[u32]) -> Vec<u32> {
    threads_of_pids_impl(pids)
}

/// 向一组线程投递 `WM_QUIT`（应用自己的消息循环收到后走退出路径），
/// 返回成功投递数。跨进程投递合法；线程没有消息队列时投递失败，属正常。
pub fn post_quit_threads(tids: &[u32]) -> usize {
    post_quit_threads_impl(tids)
}

/// 有界等待一组进程退出，返回确认已退出的进程数。进程消失
/// （OpenProcess 报无效参数）视为已退出；打不开句柄（权限）按未退出处理。
pub fn wait_processes_exit(pids: &[u32], timeout: Duration) -> usize {
    wait_processes_exit_impl(pids, timeout)
}

/// 请求一组进程自行退出：向其全部线程投递 `WM_QUIT`，随后有界等待核实。
/// 这是「退出应用」语义——接近用户点托盘「退出」：应用走自己的保存/清理/
/// 移除托盘图标路径。不配合（自定义消息循环、保存弹窗）的进程如实报未退出，
/// 由调用方引导改用强制结束；绝不 TerminateProcess。本进程 PID 被剔除。
pub fn request_processes_quit(pids: &[u32]) -> QuitProcessesReport {
    request_processes_quit_impl(pids)
}

/// UWP 目标（AUMID 形如 `Family!App`）的包族名；非 UWP 键返回 None。
/// 打包应用的进程 exe 路径必含包族名（`...\WindowsApps\<family>\...`），
/// 因此族名可用于窗口与进程的身份匹配——这是 UWP 目标唯一的 exe 之外身份。
pub fn uwp_family(key: &str) -> Option<String> {
    let family = key.split('!').next()?.trim();
    if family.is_empty() || !key.contains('!') {
        return None;
    }
    Some(family.to_ascii_lowercase())
}

/// 启动器外壳 → 主程序家族名（`Qoder CN Launcher.exe` → `qoder cn`，
/// `DingtalkLauncher.exe` → `dingtalk`；无启动器词尾返回 None）。
///
/// 版本化安装的启动器拉起真正的主程序后自身退出，主程序的窗口与常驻进程
/// 不再属于启动器路径，父进程链也随启动器退出而断开：只按配置 exe 匹配会
/// 一直判「未运行」。这里用文件名词尾推导家族名做兜底身份。
///
/// 规则刻意保守：只接受完整词尾 `launcher` / `sclauncher`（可带数字后缀）
/// 且剩余名称含字母，不按任意子串裁剪，避免把普通应用误当成启动器。
pub fn launcher_family_stem(exe: &str) -> Option<String> {
    let trimmed = exe.trim();
    // AUMID 没有 exe 文件名语义，不做启动器推导
    if trimmed.is_empty() || trimmed.contains('!') {
        return None;
    }
    let stem = Path::new(trimmed)
        .file_stem()?
        .to_string_lossy()
        .to_ascii_lowercase();
    let stem = stem.trim_end_matches(|c: char| c.is_ascii_digit());
    // `ScLauncher` 是部分厂商的「快捷方式启动器」命名（如 QQ 的
    // `QQScLauncher.exe` → `QQ.exe`）；只按完整词尾匹配，避免把 `disc` 之类
    // 正常名称裁成过短前缀。
    let base = stem
        .strip_suffix("sclauncher")
        .or_else(|| stem.strip_suffix("launcher"))?;
    let base = base.trim_end_matches([' ', '.', '-', '_']).trim();
    if base.len() < 2 || !base.chars().any(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    Some(base.to_string())
}

#[cfg(windows)]
pub fn exe_stem_lower(path: &str) -> Option<String> {
    Path::new(path)
        .file_stem()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
}

/// 从 WindowsApps 安装路径推导包族名：
/// `...\WindowsApps\<Name>_<Version>_<Arch>__<PublisherId>\<exe>` → `<Name>_<PublisherId>`。
///
/// 打包应用的安装目录名包含版本/架构，直接拿族名做子串匹配永远不命中
/// （`Microsoft.WindowsTerminal_1.24.12741.0_x64__8wekyb3d8bbwe` 不包含
/// `microsoft.windowsterminal_8wekyb3d8bbwe`）。结构不符合标准包目录时返回 None，
/// 不做猜测。
pub fn package_family_from_windowsapps_exe(exe: &str) -> Option<String> {
    const MARKER: &str = "\\windowsapps\\";
    let lower = exe.trim().to_ascii_lowercase();
    let idx = lower.find(MARKER)?;
    let folder = lower[idx + MARKER.len()..].split('\\').next()?;
    let mut parts = folder.split('_');
    let name = parts.next()?;
    let version = parts.next()?;
    let arch = parts.next()?;
    let empty = parts.next()?;
    let publisher = parts.next()?;
    if name.is_empty() || publisher.is_empty() || !empty.is_empty() {
        return None;
    }
    if !version.as_bytes().first().is_some_and(u8::is_ascii_digit) {
        return None;
    }
    if !matches!(arch, "x64" | "x86" | "arm" | "arm64" | "neutral") {
        return None;
    }
    Some(format!("{name}_{publisher}"))
}

pub fn exe_matches_uwp_family(exe: &str, family: &str) -> bool {
    let exe = exe.trim().to_ascii_lowercase();
    let family = family.trim().to_ascii_lowercase();
    if family.is_empty() {
        return false;
    }
    exe.contains(&family)
        || package_family_from_windowsapps_exe(&exe).as_deref() == Some(family.as_str())
}

pub fn aumid_family(aumid: &str) -> Option<String> {
    let family = aumid.split('!').next()?.trim();
    if family.is_empty() {
        None
    } else {
        Some(family.to_ascii_lowercase())
    }
}

pub fn aumid_family_of_pid(pid: u32) -> Option<String> {
    aumid_of_pid(pid).and_then(|a| aumid_family(&a))
}

/// 纯函数：判定一组窗口各自是否属于给定 UWP 包族名。
/// 兼容两种路径形态：路径直接包含族名，或标准 WindowsApps 包目录（含版本/架构）。
pub fn windows_hit_families(
    windows: &[WindowInfo],
    families: &[String],
) -> std::collections::HashMap<String, bool> {
    let mut out: std::collections::HashMap<String, bool> = families
        .iter()
        .map(|f| (f.trim().to_ascii_lowercase(), false))
        .collect();
    for w in windows {
        if let Some(exe) = &w.exe_path {
            for (family, hit) in out.iter_mut() {
                if !*hit && exe_matches_uwp_family(exe, family) {
                    *hit = true;
                }
            }
        }
    }
    out
}

/// 按 UWP 包族名找窗口：窗口进程的 AUMID 是权威身份；exe 路径能直接证明
/// （WindowsApps 标准包目录或路径含族名）时也接受。
pub fn windows_for_family(family: &str) -> Vec<WindowInfo> {
    let family = family.trim().to_ascii_lowercase();
    if family.is_empty() {
        return Vec::new();
    }
    top_windows_force()
        .into_iter()
        .filter(|w| {
            let by_path = w
                .exe_path
                .as_deref()
                .is_some_and(|exe| exe_matches_uwp_family(exe, &family));
            by_path || aumid_family_of_pid(w.pid).as_deref() == Some(family.as_str())
        })
        .collect()
}

/// 给定 PID 集合并入其全部子进程后的去重升序集合。
/// UWP 目标没有 exe 身份，只能从窗口 PID 出发按进程树扩展操作对象。
pub fn pids_with_descendants(pids: &[u32]) -> Vec<u32> {
    pids_with_descendants_impl(pids)
}

/// exe 路径查询（按 PID；查询失败返回 None，绝不猜测）。
pub fn exe_path_of(pid: u32) -> Option<String> {
    exe_path_of_pid(pid)
}

/// 显示器工作区（物理像素，绝对屏幕坐标；已排除任务栏等保留区域）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MonitorWorkArea {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    /// 该显示器缩放（1.0 = 100%，1.5 = 150%）
    pub scale: f64,
}

/// 当前前台窗口句柄；0 表示无法取得（无桌面会话等）。
#[cfg(windows)]
pub fn foreground_window() -> isize {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    unsafe { GetForegroundWindow() as isize }
}

#[cfg(not(windows))]
pub fn foreground_window() -> isize {
    0
}

/// 当前前台窗口句柄：有效且不属于本进程时返回 Some。
///
/// 唤起快速捕获前记录它，用于关闭时恢复焦点；属于本进程（例如主窗口或
/// 捕获窗口自身）或无效时返回 None——调用方不得据此抢回焦点。
pub fn foreground_hwnd() -> Option<isize> {
    let hwnd = foreground_window();
    if hwnd == 0 || !window_is_valid(hwnd) {
        return None;
    }
    if window_pid(hwnd) == Some(std::process::id()) {
        return None;
    }
    Some(hwnd)
}

/// 窗口矩形中心（屏幕物理像素）；取不到矩形返回 None。
#[cfg(windows)]
pub fn window_center(hwnd: isize) -> Option<(f64, f64)> {
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetWindowRect, IsWindow};
    let h = hwnd as HWND;
    unsafe {
        if IsWindow(h) == 0 {
            return None;
        }
        let mut rect: RECT = std::mem::zeroed();
        if GetWindowRect(h, &mut rect) == 0 {
            return None;
        }
        Some((
            (rect.left as i64 + rect.right as i64) as f64 / 2.0,
            (rect.top as i64 + rect.bottom as i64) as f64 / 2.0,
        ))
    }
}

#[cfg(not(windows))]
pub fn window_center(_hwnd: isize) -> Option<(f64, f64)> {
    None
}

#[cfg(windows)]
pub fn window_is_valid(hwnd: isize) -> bool {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::IsWindow;
    unsafe { IsWindow(hwnd as HWND) != 0 }
}

#[cfg(not(windows))]
pub fn window_is_valid(_hwnd: isize) -> bool {
    false
}

#[cfg(windows)]
pub fn window_pid(hwnd: isize) -> Option<u32> {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;
    let mut pid: u32 = 0;
    unsafe {
        GetWindowThreadProcessId(hwnd as HWND, &mut pid);
    }
    if pid == 0 {
        None
    } else {
        Some(pid)
    }
}

#[cfg(not(windows))]
pub fn window_pid(_hwnd: isize) -> Option<u32> {
    None
}

/// 把 Tauri 显示器描述转成物理像素工作区（排除任务栏）。
pub fn monitor_work_area(monitor: &tauri::Monitor) -> MonitorWorkArea {
    let rect = monitor.work_area();
    MonitorWorkArea {
        x: rect.position.x,
        y: rect.position.y,
        w: rect.size.width as i32,
        h: rect.size.height as i32,
        scale: monitor.scale_factor(),
    }
}

/// 窗口所在显示器的工作区：以窗口矩形中心点做 `monitor_from_point`，
/// 与 Win32 `MonitorFromWindow`（最近显示器）语义一致，同时复用 Tauri 的
/// work_area 与 DPI 信息（不新增依赖）。
pub fn monitor_of_window(app: &tauri::AppHandle, hwnd: isize) -> Option<MonitorWorkArea> {
    let (cx, cy) = window_center(hwnd)?;
    let monitor = app.monitor_from_point(cx, cy).ok().flatten()?;
    Some(monitor_work_area(&monitor))
}
