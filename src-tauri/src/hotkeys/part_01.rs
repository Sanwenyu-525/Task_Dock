use super::*;

/// 单条快捷键的前端视图：包含注册状态与可展示的失败原因。
#[derive(Clone, Debug, Serialize)]
pub struct HotkeyBindingView {
    pub action: String,
    pub label: String,
    pub description: String,
    pub scope: HotkeyScope,
    pub accelerator: String,
    pub default_accelerator: String,
    pub enabled: bool,
    pub is_default: bool,
    /// active / disabled / conflict / invalid / unavailable
    pub state: String,
    pub message: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct HotkeySnapshot {
    pub bindings: Vec<HotkeyBindingView>,
    /// 配置损坏 / 旧动作被忽略等加载期提示；正常时为 None。
    pub load_error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct HotkeyChangeOutcome {
    pub ok: bool,
    pub action: String,
    /// 尝试后的实际绑定（失败时为原绑定，便于 UI 立即还原）。
    pub binding: HotkeyBindingView,
    pub previous_accelerator: String,
    /// 是否真的写入配置文件。
    pub persisted: bool,
    /// 是否执行了回滚（注册失败保持原样时为 false）。
    pub rolled_back: bool,
    /// 回滚是否完整成功（无回滚时为 None）。
    pub rollback_ok: Option<bool>,
    pub error: Option<String>,
    /// invalid / conflict / occupied / register_failed / persist_failed / unregister_failed
    pub error_kind: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct HotkeyResetOutcome {
    pub ok: bool,
    pub results: Vec<HotkeyChangeOutcome>,
    pub error: Option<String>,
}

/// 从备份恢复快捷键后的真实结果。
///
/// 不伪装成功：无法注册的组合会降级默认或禁用，并写入 `warnings`；
/// 未能完全按备份应用的原始配置另存为 `hotkeys.restore-pending.json`。
#[derive(Clone, Debug, Serialize)]
pub struct HotkeyRestoreReport {
    /// 实际注册成功的系统级组合数。
    pub applied: usize,
    /// 因冲突/无效而禁用（或降级后仍不可用）的条数。
    pub disabled: usize,
    pub warnings: Vec<String>,
    /// 是否写出待解决原始配置（`hotkeys.restore-pending.json`）。
    pub pending_saved: bool,
    /// 是否成功持久化最终生效配置。
    pub persisted: bool,
}

pub struct HotkeysManager {
    pub(crate) store: Arc<dyn store::HotkeyStore>,
    pub(crate) registrar: Arc<dyn ShortcutRegistrar>,
    pub(crate) inner: Mutex<Inner>,
    /// 串行化变更事务；不占用 `inner` 锁，避免注册（需主线程往返）期间
    /// 与主线程上的快捷键事件互相等待。
    pub(crate) change_lock: Mutex<()>,
}

#[derive(Clone, Default)]
pub(crate) struct BindingStatus {
    pub(crate) registered: bool,
    pub(crate) error: Option<String>,
    pub(crate) error_kind: Option<String>,
}

#[derive(Clone)]
pub(crate) struct Inner {
    pub(crate) bindings: Vec<HotkeyBinding>,
    pub(crate) statuses: HashMap<String, BindingStatus>,
    pub(crate) load_error: Option<String>,
    /// 实际注册成功的系统级组合，用于快速判定全局按键属于哪个动作。
    pub(crate) specs: Vec<(tauri_plugin_global_shortcut::Shortcut, String)>,
}
