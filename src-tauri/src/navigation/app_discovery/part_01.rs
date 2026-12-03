use super::*;

#[derive(Debug, Clone, Serialize)]
pub struct DiscoveredApp {
    /// 稳定应用身份：exe 绝对路径（小写）或 UWP AUMID
    pub app_key: String,
    pub display_name: String,
    /// browser | im | music | dev | file | uwp | other
    pub category: String,
    pub exe_path: String,
    pub launch_args: String,
    pub working_dir: String,
    pub app_user_model_id: String,
    /// 窗口标题提示（exe 无法唯一判定时的窗口匹配辅助，如「微信」）
    pub window_title_hint: String,
    /// startmenu | registry | uwp | known | app_paths
    pub source: String,
    /// normal（默认展示）| advanced（默认折叠，可在「显示高级项」查看）。
    /// 无效候选（卸载/安装例程等）不会进入扫描结果。
    #[serde(default)]
    pub tier: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AppScanResult {
    pub apps: Vec<DiscoveredApp>,
    pub scanned_at: String,
    pub duration_ms: u64,
    pub counts: HashMap<String, usize>,
    /// 来源级诊断（如 startmenu_truncated / uwp_scan_failed）：
    /// 用于区分「没有匹配」与「发现不完整」，不把扫描失败说成没有结果。
    #[serde(default)]
    pub diagnostics: HashMap<String, u32>,
    /// 本次扫描被取消（前端不再需要结果）。取消既不是完成也不是失败：
    /// `apps` 只含取消前已发现的部分结果，结果不写入扫描缓存。
    #[serde(default)]
    pub cancelled: bool,
}

/// 扫描进度的渐进事件负载（由 nav_scan_apps 分批推送，前端按 scan_id 过滤过期批次）。
#[derive(Debug, Clone, Serialize)]
pub struct AppScanBatch {
    pub scan_id: String,
    /// startmenu | known | app_paths | registry | uwp
    pub source: String,
    /// 本批新增（已按 app_key 去重）的应用
    pub apps: Vec<DiscoveredApp>,
    /// 含本批在内的累计发现数
    pub discovered: usize,
    /// 已**完成**的来源数：同一来源内的中间批次不会推进该计数
    pub sources_done: usize,
    pub sources_total: usize,
}

/// 一次扫描请求的取消标志。只置位、不阻塞，扫描线程在自己的检查点读取。
#[derive(Debug, Default)]
pub struct ScanCancel {
    flag: AtomicBool,
}

impl ScanCancel {
    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::Relaxed)
    }

    pub(crate) fn cancel(&self) {
        self.flag.store(true, Ordering::Relaxed);
    }
}

/// 取消注册表：在途扫描的令牌 + 先于扫描命令到达的取消意图。
///
/// 前端可能在同一帧里「发起扫描 → 立刻关闭页面」，此时 `nav_cancel_scan` 可能
/// 先于 `nav_scan_apps` 到达后端。丢弃这条取消会让后台白跑完 5 个来源，
/// 因此这里按 `scan_id`（每次请求唯一）暂存取消意图，扫描注册时立即生效。
pub struct CancelRegistry {
    active: HashMap<String, Arc<ScanCancel>>,
    pending: std::collections::VecDeque<String>,
}

pub fn cancel_registry() -> &'static Mutex<CancelRegistry> {
    static CELL: OnceLock<Mutex<CancelRegistry>> = OnceLock::new();
    CELL.get_or_init(|| {
        Mutex::new(CancelRegistry {
            active: HashMap::new(),
            pending: std::collections::VecDeque::new(),
        })
    })
}

/// 扫描请求的取消令牌守卫：注册后可被 `nav_cancel_scan` 命中，Drop 时注销。
///
/// 注册表以 `scan_id` 为键，一个请求一个令牌；扫描结束（成功/失败/取消）即移除，
/// 不产生常驻条目。空 `scan_id`（旧调用方未传）不注册，行为与改造前一致。
pub struct ScanGuard {
    scan_id: String,
    token: Arc<ScanCancel>,
}

impl ScanGuard {
    pub fn register(scan_id: &str) -> Option<Self> {
        let id = scan_id.trim();
        if id.is_empty() {
            return None;
        }
        let token = Arc::new(ScanCancel::default());
        let mut reg = cancel_registry().lock().unwrap();
        // 取消先到：注册即视为已取消，扫描在第一个检查点退出。
        if let Some(pos) = reg.pending.iter().position(|x| x == id) {
            reg.pending.remove(pos);
            token.cancel();
        }
        reg.active.insert(id.to_string(), token.clone());
        Some(Self {
            scan_id: id.to_string(),
            token,
        })
    }

    pub fn token(&self) -> &ScanCancel {
        &self.token
    }
}

impl Drop for ScanGuard {
    fn drop(&mut self) {
        if let Ok(mut reg) = cancel_registry().lock() {
            reg.active.remove(&self.scan_id);
        }
    }
}

/// 当前正在执行的扫描数量（生命周期探针；只读内存注册表，不扫描进程）。
pub fn active_scan_count() -> usize {
    cancel_registry()
        .lock()
        .map(|reg| reg.active.len())
        .unwrap_or(0)
}

/// 请求取消某次扫描：只置标志并立即返回，不在 IPC 线程等待扫描退出。
/// 返回 false 仅当 `scan_id` 为空；未知/已完成请求也会返回 true（记为待取消，
/// 由上限兜底），调用方仍必须以后端扫描结果的 `cancelled` 字段为准。
pub fn request_cancel(scan_id: &str) -> bool {
    let id = scan_id.trim();
    if id.is_empty() {
        return false;
    }
    let mut reg = cancel_registry().lock().unwrap();
    if let Some(token) = reg.active.get(id) {
        token.cancel();
        return true;
    }
    if !reg.pending.iter().any(|x| x == id) {
        if reg.pending.len() >= MAX_PENDING_CANCELS {
            reg.pending.pop_front();
        }
        reg.pending.push_back(id.to_string());
    }
    true
}

/// 应用运行状态（区分「进程在」与「有窗口」）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RunningState {
    NotRunning,
    /// 有进程但无可交互窗口（后台/托盘）
    ProcessOnly,
    /// 存在可交互窗口
    HasWindow,
}

pub fn cache_cell() -> &'static std::sync::Mutex<Option<(Instant, AppScanResult)>> {
    use std::sync::{Mutex, OnceLock};
    static CELL: OnceLock<Mutex<Option<(Instant, AppScanResult)>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(None))
}

/// 扫描已安装软件（TTL 内直接返回缓存；force 绕过）。
pub fn scan_installed_apps(force: bool) -> AppScanResult {
    scan_installed_apps_streaming(force, None, |_, _, _, _| {})
}

/// 渐进扫描：按来源推进，每完成一个来源（或来源内达到分块上限）就回调一批新增应用。
///
/// - `cancel` 为 `None` 时行为与旧版一致（不可取消）；
/// - 回调参数：`(本批新增, 来源, 累计发现数, 本来源是否已完成)`；
/// - 取消只停止后续来源与子进程，不 panic、不阻塞；取消结果 `cancelled = true`
///   且**不写入扫描缓存**，避免把半截结果当成完整扫描在 TTL 内复用。
/// - 缓存命中即时返回完整结果，不推送批次（也避免「来源 1/5」的误导性进度）。
pub fn scan_installed_apps_streaming<F>(
    force: bool,
    cancel: Option<&ScanCancel>,
    mut on_batch: F,
) -> AppScanResult
where
    F: FnMut(&[DiscoveredApp], &str, usize, bool),
{
    if cancel.map(|c| c.is_cancelled()).unwrap_or(false) {
        // 尚未开始就已被取消：不读缓存、不写缓存，也不推送任何批次。
        let mut diagnostics = HashMap::new();
        diagnostics.insert("scan_cancelled".to_string(), 1);
        return AppScanResult {
            apps: Vec::new(),
            scanned_at: crate::agents::now_iso(),
            duration_ms: 0,
            counts: HashMap::new(),
            diagnostics,
            cancelled: true,
        };
    }
    let cached = {
        let guard = cache_cell().lock().unwrap();
        match guard.as_ref() {
            Some((at, r)) if !force && at.elapsed() < SCAN_CACHE_TTL => Some(r.clone()),
            _ => None,
        }
    };
    if let Some(r) = cached {
        crate::navigation::app_icons::register_discovered(&r.apps);
        return r;
    }
    let started = Instant::now();
    let mut result = scan_now_streaming(cancel, &mut on_batch);
    result.duration_ms = started.elapsed().as_millis() as u64;
    result.scanned_at = crate::agents::now_iso();
    if result.cancelled {
        result.diagnostics.insert("scan_cancelled".into(), 1);
        // 取消：只追加登记，不清空旧登记，取消前已显示的图标仍可复用；
        // 也不写扫描缓存（下一次扫描必须重新执行，不能把半截结果当完整结果）。
        crate::navigation::app_icons::register_discovered_batch(&result.apps);
    } else {
        // 扫描结束后整体收敛身份登记（清掉已卸载应用），并用最终结果刷新缓存。
        crate::navigation::app_icons::register_discovered(&result.apps);
        *cache_cell().lock().unwrap() = Some((Instant::now(), result.clone()));
    }
    result
}

/// exe 文件名（小写、不含 .exe）→ 分类。
pub fn category_for_exe(exe_lower: &str) -> &'static str {
    let stem = Path::new(exe_lower)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let contains = |names: &[&str]| names.iter().any(|n| stem.contains(n));
    if contains(&[
        "chrome", "msedge", "firefox", "opera", "brave", "vivaldi", "browser",
    ]) {
        "browser"
    } else if contains(&[
        "wechat", "weixin", "qq", "dingtalk", "feishu", "lark", "telegram", "whatsapp", "tim",
        "discord", "slack",
    ]) {
        "im"
    } else if contains(&[
        "kugou",
        "cloudmusic",
        "qqmusic",
        "kwmusic",
        "spotify",
        "foobar",
        "potplayer",
        "vlc",
    ]) {
        "music"
    } else if contains(&[
        "code",
        "trae",
        "qoder",
        "cursor",
        "idea",
        "pycharm",
        "webstorm",
        "goland",
        "rustrover",
        "clion",
        "rider",
        "datagrip",
        "studio64",
        "sublime",
        "notepad++",
        "vim",
        "neovim",
        "emacs",
        "windsurf",
    ]) {
        "dev"
    } else if contains(&["explorer"]) {
        "file"
    } else {
        "other"
    }
}

/// 常用软件的窗口标题提示（中文应用 exe 名与显示名差异大，标题匹配更可靠）。
pub fn title_hint_for_exe(exe_lower: &str) -> &'static str {
    let stem = Path::new(exe_lower)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    if stem.contains("wechat") || stem.contains("weixin") {
        "微信"
    } else if stem == "qq" || stem.contains("tim") {
        "QQ"
    } else if stem.contains("kugou") {
        "酷狗"
    } else if stem.contains("cloudmusic") {
        "网易云音乐"
    } else if stem.contains("qqmusic") {
        "QQ音乐"
    } else if stem.contains("dingtalk") {
        "钉钉"
    } else if stem.contains("feishu") || stem.contains("lark") {
        "飞书"
    } else {
        ""
    }
}

/// 常用软件的常见安装位置（开始菜单缺失时的补充；只探测，不搜索）。
#[cfg(windows)]
pub fn known_app_candidates() -> Vec<(String, String)> {
    let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".into());
    let pf86 = std::env::var("ProgramFiles(x86)").unwrap_or_else(|_| pf.clone());
    let la = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let mut v: Vec<(String, String)> = vec![
        (
            format!("{}\\Google\\Chrome\\Application\\chrome.exe", pf),
            "Google Chrome".into(),
        ),
        (
            format!("{}\\Google\\Chrome\\Application\\chrome.exe", pf86),
            "Google Chrome".into(),
        ),
        (
            format!("{}\\Google\\Chrome\\Application\\chrome.exe", la),
            "Google Chrome".into(),
        ),
        (
            format!("{}\\Microsoft\\Edge\\Application\\msedge.exe", pf),
            "Microsoft Edge".into(),
        ),
        (
            format!("{}\\Microsoft\\Edge\\Application\\msedge.exe", pf86),
            "Microsoft Edge".into(),
        ),
        (
            format!("{}\\Mozilla Firefox\\firefox.exe", pf),
            "Firefox".into(),
        ),
        (
            format!("{}\\Microsoft VS Code\\Code.exe", pf),
            "Visual Studio Code".into(),
        ),
        (
            format!("{}\\Programs\\Microsoft VS Code\\Code.exe", la),
            "Visual Studio Code".into(),
        ),
    ];
    if let Some(p) = crate::agents::managed::find_exe(&["code", "code.cmd"]) {
        v.push((p.to_string_lossy().to_string(), "Visual Studio Code".into()));
    }
    v
}

/// 扫描期间的应用集合 + 分批推送。
///
/// 分块规则：跨来源按「来源完成」推进进度；来源内部每累积 [`SCAN_BATCH_CHUNK`] 条
/// 就先推送一批（`source_done = false`），避免某个来源一次涌入数百条。
/// 每批只含本批新增（全局按 app_key 去重），`discovered` 是本批为止的累计数。
pub struct ScanCollector<'a, F>
where
    F: FnMut(&[DiscoveredApp], &str, usize, bool),
{
    pub(crate) apps: Vec<DiscoveredApp>,
    source: &'static str,
    /// 当前来源第一条应用的下标（用于统计本来源新增数）。
    source_from: usize,
    /// 已推送到前端的条目数（`apps[..published]`）。
    published: usize,
    on_batch: &'a mut F,
    cancel: Option<&'a ScanCancel>,
}

impl<'a, F> ScanCollector<'a, F>
where
    F: FnMut(&[DiscoveredApp], &str, usize, bool),
{
    pub(crate) fn new(on_batch: &'a mut F, cancel: Option<&'a ScanCancel>) -> Self {
        Self {
            apps: Vec::new(),
            source: "startmenu",
            source_from: 0,
            published: 0,
            on_batch,
            cancel,
        }
    }

    pub(crate) fn cancelled(&self) -> bool {
        self.cancel.map(|c| c.is_cancelled()).unwrap_or(false)
    }

    pub(crate) fn cancel_token(&self) -> Option<&'a ScanCancel> {
        self.cancel
    }

    pub(crate) fn begin_source(&mut self, source: &'static str) {
        self.source = source;
        self.source_from = self.apps.len();
    }

    /// 推入一条候选（按 app_key 去重）；达到分块上限时先推送已有条目。
    pub(crate) fn push(&mut self, app: DiscoveredApp) {
        let before = self.apps.len();
        push_unique(&mut self.apps, app);
        if self.apps.len() > before && self.apps.len() - self.published >= SCAN_BATCH_CHUNK {
            self.flush(false);
        }
    }

    /// 结束当前来源：推送剩余条目；返回本来源新增数。
    ///
    /// `completed = false`（扫描中途被取消）时只把已发现的真实条目推出去，
    /// **不发送完成片**，因此不会推进前端的 `sources_done`。
    /// `completed = true` 时最后一片标记完成；若来源没有新增（或恰好整批完成），
    /// 补发一个空的完成片让进度前进。
    pub(crate) fn end_source(&mut self, completed: bool) -> usize {
        let added = self.apps.len() - self.source_from;
        self.flush(completed);
        self.source_from = self.apps.len();
        added
    }

    fn flush(&mut self, complete: bool) {
        let total = self.apps.len();
        let mut emitted_done = false;
        while self.published < total {
            let end = (self.published + SCAN_BATCH_CHUNK).min(total);
            // 先登记身份，保证前端收到批次后立即请求图标不会因「尚未登记」失败；
            // 扫描完成前不清空旧登记，避免重扫期间已有图标失效。
            crate::navigation::app_icons::register_discovered_batch(
                &self.apps[self.published..end],
            );
            let done = complete && end == total;
            (self.on_batch)(&self.apps[self.published..end], self.source, end, done);
            self.published = end;
            if done {
                emitted_done = true;
            }
        }
        if complete && !emitted_done {
            // 来源没有新增（或恰好整批完成）也要推送一次「来源完成」，
            // 让进度 sources_done 前进；批次可以为空。
            (self.on_batch)(&[], self.source, total, true);
        }
    }
}

/// 逐来源扫描：每完成一个来源（或来源内达到分块上限）即回调，
/// 最终按应用名（同名前缀按身份兜底）稳定排序返回权威结果。
#[cfg(windows)]
pub fn scan_now_streaming<F>(cancel: Option<&ScanCancel>, on_batch: &mut F) -> AppScanResult
where
    F: FnMut(&[DiscoveredApp], &str, usize, bool),
{
    let mut counts = HashMap::new();
    let mut diagnostics: HashMap<String, u32> = HashMap::new();
    let mut c = ScanCollector::new(on_batch, cancel);

    c.begin_source("startmenu");
    scan_start_menu(&mut c, &mut diagnostics);
    counts.insert("startmenu".into(), c.end_source(!c.cancelled()));

    // 每个来源开始前检查取消：取消后不再启动后续来源（尤其不再拉起 PowerShell）。
    if !c.cancelled() {
        c.begin_source("known");
        scan_known(&mut c);
        counts.insert("known".into(), c.end_source(!c.cancelled()));
    }
    if !c.cancelled() {
        c.begin_source("app_paths");
        scan_app_paths(&mut c, &mut diagnostics);
        counts.insert("app_paths".into(), c.end_source(!c.cancelled()));
    }
    if !c.cancelled() {
        c.begin_source("registry");
        scan_registry(&mut c, &mut diagnostics);
        counts.insert("registry".into(), c.end_source(!c.cancelled()));
    }
    if !c.cancelled() {
        c.begin_source("uwp");
        scan_uwp(&mut c, &mut diagnostics);
        counts.insert("uwp".into(), c.end_source(!c.cancelled()));
    }

    let cancelled = c.cancelled();
    let mut apps = c.apps;
    // 稳定顺序：名称（忽略大小写）优先，同名时按应用身份兜底，
    // 避免同名条目在不同扫描间顺序漂移。
    apps.sort_by(|a, b| {
        a.display_name
            .to_lowercase()
            .cmp(&b.display_name.to_lowercase())
            .then_with(|| a.app_key.cmp(&b.app_key))
    });
    AppScanResult {
        apps,
        scanned_at: String::new(),
        duration_ms: 0,
        counts,
        diagnostics,
        cancelled,
    }
}

#[cfg(not(windows))]
pub fn scan_now_streaming<F>(cancel: Option<&ScanCancel>, _on_batch: &mut F) -> AppScanResult
where
    F: FnMut(&[DiscoveredApp], &str, usize, bool),
{
    AppScanResult {
        apps: Vec::new(),
        scanned_at: String::new(),
        duration_ms: 0,
        counts: HashMap::new(),
        diagnostics: HashMap::new(),
        cancelled: cancel.map(|c| c.is_cancelled()).unwrap_or(false),
    }
}

/// 按 app_key 去重。同一身份下「普通项」优先于先到的「高级项」：
/// 例如开始菜单里先遍历到指向主程序的「卸载 Foo」快捷方式时，
/// 不能被它遮蔽随后发现的同名普通入口（否则应用在默认列表里直接消失）。
pub fn push_unique(apps: &mut Vec<DiscoveredApp>, a: DiscoveredApp) {
    if a.app_key.is_empty() {
        return;
    }
    if let Some(existing) = apps.iter_mut().find(|x| x.app_key == a.app_key) {
        if existing.tier == "advanced" && a.tier == "normal" {
            *existing = a;
        }
        return;
    }
    apps.push(a);
}

/// 可选来源读取失败的分类：`NotFound` 表示该项本来就不存在（例如从未安装过
/// 32 位应用、HKCU 下没有 App Paths、某台机器没有公共开始菜单目录），
/// 属于**正常缺失**，不说明本次发现不完整。
///
/// 权限拒绝、I/O 错误、注册表损坏等才是真实失败，必须计入诊断：
/// 把「读不到」伪装成「没有应用」会让用户以为本机确实没装。
#[cfg(windows)]
pub fn is_optional_source_missing(err: &std::io::Error) -> bool {
    err.kind() == std::io::ErrorKind::NotFound
}

/// 记录一次来源读取失败：正常缺失返回 `false` 且不写诊断；
/// 真实失败按 `diag_key` 计数并返回 `true`。枚举迭代中途的错误同样走这里。
#[cfg(windows)]
pub fn note_source_read_error(
    diags: &mut HashMap<String, u32>,
    diag_key: &str,
    err: &std::io::Error,
) -> bool {
    if is_optional_source_missing(err) {
        return false;
    }
    *diags.entry(diag_key.to_string()).or_insert(0) += 1;
    true
}

/// 开始菜单快捷方式（用户 + 所有用户）。
/// 目录不可读、快捷方式无法解析都记入来源诊断，不静默当成「没有安装应用」；
/// 目录本身不存在属于正常缺失，不计入诊断。
#[cfg(windows)]
pub fn scan_start_menu<F>(c: &mut ScanCollector<'_, F>, diags: &mut HashMap<String, u32>)
where
    F: FnMut(&[DiscoveredApp], &str, usize, bool),
{
    let mut dirs = Vec::new();
    if let Ok(appdata) = std::env::var("APPDATA") {
        dirs.push(PathBuf::from(appdata).join("Microsoft\\Windows\\Start Menu\\Programs"));
    }
    if let Ok(pd) = std::env::var("ProgramData") {
        dirs.push(PathBuf::from(pd).join("Microsoft\\Windows\\Start Menu\\Programs"));
    }
    let mut budget = MAX_LNK_FILES;
    let mut truncated = false;
    for dir in dirs {
        if c.cancelled() {
            return;
        }
        if budget == 0 {
            // 还有未遍历的根目录：预算确实被耗尽，不能只看 budget==0 就报截断。
            truncated = true;
            break;
        }
        walk_lnk_dir(&dir, 0, &mut budget, c, &mut truncated, diags);
    }
    if truncated {
        diags.insert("startmenu_truncated".into(), 1);
    }
}

#[cfg(windows)]
pub fn walk_lnk_dir<F>(
    dir: &Path,
    depth: usize,
    budget: &mut usize,
    c: &mut ScanCollector<'_, F>,
    truncated: &mut bool,
    diags: &mut HashMap<String, u32>,
) where
    F: FnMut(&[DiscoveredApp], &str, usize, bool),
{
    if c.cancelled() {
        return;
    }
    if depth > MAX_LNK_DEPTH {
        // 深度上限：只有目录里确实还有内容时才标记「发现不完整」，空目录不算截断。
        // 读取失败（权限/I/O）不能当作空目录：真实错误计入诊断，正常缺失才是无内容。
        match std::fs::read_dir(dir) {
            Ok(mut it) => {
                if it.next().is_some() {
                    *truncated = true;
                }
            }
            Err(e) => {
                note_source_read_error(diags, "startmenu_dir_unreadable", &e);
            }
        }
        return;
    }
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) => {
            // 目录不存在 = 可选来源正常缺失（如精简系统没有公共开始菜单）；
            // 权限/I/O 错误 = 真实读取失败，如实计入诊断。
            note_source_read_error(diags, "startmenu_dir_unreadable", &e);
            return;
        }
    };
    for entry in entries {
        if c.cancelled() {
            return;
        }
        let entry = match entry {
            Ok(entry) => entry,
            Err(e) => {
                // 目录遍历中途失败的条目不能静默跳过，否则结果会无故变少。
                note_source_read_error(diags, "startmenu_dir_unreadable", &e);
                continue;
            }
        };
        if *budget == 0 {
            // 仍有未处理条目 → 预算截断；恰好处理完最后一条则不会走到这里。
            *truncated = true;
            return;
        }
        let path = entry.path();
        if path.is_dir() {
            walk_lnk_dir(&path, depth + 1, budget, c, truncated, diags);
        } else if path
            .extension()
            .map(|e| e.eq_ignore_ascii_case("lnk"))
            .unwrap_or(false)
        {
            *budget -= 1;
            match parse_lnk(&path) {
                Ok(Some(app)) => c.push(app),
                // 命中卸载/安装例程等过滤规则：正常忽略，不是错误。
                Ok(None) => {}
                // 快捷方式存在但无法解析/目标已失效：计入诊断，不当成扫描失败。
                Err(()) => {
                    *diags.entry("startmenu_lnk_unreadable".into()).or_insert(0) += 1;
                }
            }
        }
    }
}

/// 解析单个 .lnk：目标必须是通过安全校验的本地 exe。
/// 外部文件按不可信数据处理：解析库 panic（畸形 lnk）也被拦下，绝不让扫描崩掉。
///
/// 返回 `Err(())` 表示快捷方式本身无法解析或目标已失效（诊断用）；
/// `Ok(None)` 表示按候选规则主动过滤（卸载/安装例程），不是错误。
#[cfg(windows)]
pub fn parse_lnk(path: &Path) -> Result<Option<DiscoveredApp>, ()> {
    let display_name = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    // 优先走 Windows Shell（IShellLinkW）：快捷方式的 LinkInfo 可能是历史遗留路径，
    // 真实目标在 LinkTargetIDList 中（例：微信的 .lnk 里 LinkInfo 仍指向已删除的
    // D:\微信\WeChat\WeChat.exe，而实际安装位置是 D:\微信\Weixin\Weixin.exe）。
    let mut resolved = crate::navigation::app_icons::resolve_shortcut(&path.to_string_lossy());
    if !matches!(&resolved, Some((t, _, _)) if validate_exe_path(t).is_ok()) {
        // COM 不可用或目标失效时回退到纯 Rust 解析（不因单一来源失败丢掉全部快捷方式）
        resolved = std::panic::catch_unwind(|| lnk::ShellLink::open(path).ok())
            .ok()
            .flatten()
            .and_then(|sl| {
                let target = sl
                    .link_info()
                    .as_ref()
                    .and_then(|li| li.local_base_path().clone())
                    .unwrap_or_default();
                if target.is_empty() {
                    return None;
                }
                Some((
                    target,
                    sl.arguments().clone().unwrap_or_default(),
                    sl.working_dir().clone().unwrap_or_default(),
                ))
            });
    }
    let (target, launch_args, raw_wd) = resolved.ok_or(())?;
    // 目标校验：绝对路径 + .exe + 存在 + 非解释器（复用导航安全校验）
    if validate_exe_path(&target).is_err() {
        return Err(());
    }
    let lower = target.to_ascii_lowercase();
    let tier = candidate_tier(&display_name, &lower);
    if tier == CandidateTier::Invalid {
        // 卸载/安装例程不进入候选；高级项保留，由前端默认折叠、可展开。
        return Ok(None);
    }
    let working_dir = {
        let t = raw_wd.trim();
        if !t.is_empty() && Path::new(t).is_dir() {
            t.to_string()
        } else {
            String::new()
        }
    };
    Ok(Some(DiscoveredApp {
        app_key: lower.clone(),
        display_name: display_name.trim().to_string(),
        category: category_for_exe(&lower).to_string(),
        window_title_hint: title_hint_for_exe(&lower).to_string(),
        exe_path: target,
        launch_args: launch_args.trim().to_string(),
        working_dir,
        app_user_model_id: String::new(),
        source: "startmenu".into(),
        tier: tier.as_str().to_string(),
    }))
}

/// 常用软件路径补充探测。
#[cfg(windows)]
pub fn scan_known<F>(c: &mut ScanCollector<'_, F>)
where
    F: FnMut(&[DiscoveredApp], &str, usize, bool),
{
    for (exe, name) in known_app_candidates() {
        if c.cancelled() {
            return;
        }
        let lower = exe.to_ascii_lowercase();
        if validate_exe_path(&exe).is_err() {
            continue;
        }
        c.push(DiscoveredApp {
            app_key: lower.clone(),
            display_name: name,
            category: category_for_exe(&lower).to_string(),
            window_title_hint: title_hint_for_exe(&lower).to_string(),
            exe_path: exe,
            launch_args: String::new(),
            working_dir: String::new(),
            app_user_model_id: String::new(),
            source: "known".into(),
            tier: CandidateTier::Normal.as_str().to_string(),
        });
    }
}

/// 候选分层：普通 / 高级（默认折叠、可展开）/ 无效（不进扫描结果）。
/// 所有来源共用同一套判定，避免各扫描函数各自维护一份不一致的字符串黑名单。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CandidateTier {
    Normal,
    Advanced,
    Invalid,
}

impl CandidateTier {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            CandidateTier::Normal => "normal",
            CandidateTier::Advanced => "advanced",
            CandidateTier::Invalid => "invalid",
        }
    }
}

pub fn exe_stem(exe_lower: &str) -> String {
    Path::new(exe_lower)
        .file_stem()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default()
}

/// 卸载/安装例程：只有精确的文件名形态才判无效，避免把
/// `uninstall-tool.exe`（合法卸载管理器）或路径含 setup 的开发工具误杀。
pub fn is_uninstaller_stem(stem: &str) -> bool {
    if matches!(stem, "uninstall" | "uninstaller" | "uninst") {
        return true;
    }
    // unins000.exe / unins001.exe 等 Inno Setup 卸载器
    stem.strip_prefix("unins")
        .map(|rest| rest.is_empty() || rest.chars().all(|c| c.is_ascii_digit()))
        .unwrap_or(false)
}

pub fn is_installer_stem(stem: &str) -> bool {
    if matches!(
        stem,
        "setup"
            | "installer"
            | "install"
            | "installshield"
            | "dpinst"
            | "dpinst64"
            | "driverinstall"
    ) {
        return true;
    }
    // setup64.exe / setup_x64.exe 等安装包，不把 setup-tool 之类的合法工具算进来
    stem.strip_prefix("setup")
        .map(|rest| {
            !rest.is_empty()
                && rest
                    .chars()
                    .all(|c| c.is_ascii_digit() || c == '_' || c == '-' || c == 'x')
        })
        .unwrap_or(false)
}
