use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use super::*;
use crate::hotkeys::registry::RegisterError;

#[derive(Default)]
struct FakeRegistrar {
    registered: Mutex<Vec<String>>,
    fail_register: AtomicBool,
    /// 仅针对这个组合失败；None 表示所有注册都失败。
    fail_accelerator: Mutex<Option<String>>,
    fail_unregister: AtomicBool,
    /// 仅针对这个组合注销失败；None 表示不启用定向失败。
    fail_unregister_for: Mutex<Option<String>>,
}

impl FakeRegistrar {
    fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// 所有系统级注册都返回“被占用”（用于验证启动状态展示）。
    fn occupied(_message: &str) -> Arc<Self> {
        let fake = Arc::new(Self::default());
        fake.fail_register.store(true, Ordering::SeqCst);
        *fake.fail_accelerator.lock().unwrap() = None;
        fake
    }

    /// 只让指定组合注册失败，其余正常（用于验证修改时保留旧绑定）。
    fn occupied_for(accelerator: &str) -> Arc<Self> {
        let fake = Arc::new(Self::default());
        fake.fail_register.store(true, Ordering::SeqCst);
        *fake.fail_accelerator.lock().unwrap() = Some(accelerator.to_string());
        fake
    }

    fn unregister_failure_for(accelerator: &str) -> Arc<Self> {
        let fake = Arc::new(Self::default());
        *fake.fail_unregister_for.lock().unwrap() = Some(accelerator.to_string());
        fake
    }
}

impl ShortcutRegistrar for FakeRegistrar {
    fn register(&self, accelerator: &str) -> Result<(), RegisterError> {
        if self.fail_register.load(Ordering::SeqCst) {
            let target = self.fail_accelerator.lock().unwrap().clone();
            let matches = target.as_deref().map(|t| t == accelerator).unwrap_or(true);
            if matches {
                return Err(RegisterError::Occupied(
                    "该组合已被其他程序占用".to_string(),
                ));
            }
        }
        let mut registered = self.registered.lock().unwrap();
        if registered.iter().any(|a| a == accelerator) {
            return Err(RegisterError::Occupied("already registered".to_string()));
        }
        registered.push(accelerator.to_string());
        Ok(())
    }

    fn unregister(&self, accelerator: &str) -> Result<(), String> {
        let targeted = self.fail_unregister_for.lock().unwrap().clone();
        if self.fail_unregister.load(Ordering::SeqCst) || targeted.as_deref() == Some(accelerator) {
            return Err("模拟注销失败".to_string());
        }
        let mut registered = self.registered.lock().unwrap();
        registered.retain(|a| a != accelerator);
        Ok(())
    }

    fn is_registered(&self, accelerator: &str) -> bool {
        self.registered
            .lock()
            .unwrap()
            .iter()
            .any(|a| a == accelerator)
    }
}

struct MemStore {
    saved: Mutex<Option<HotkeyConfigFile>>,
    fail_save: AtomicBool,
    fail_save_times: Mutex<usize>,
}

impl MemStore {
    fn new(fail_save_times: usize) -> Arc<Self> {
        Arc::new(Self {
            saved: Mutex::new(None),
            fail_save: AtomicBool::new(fail_save_times > 0),
            fail_save_times: Mutex::new(fail_save_times),
        })
    }
}

impl store::HotkeyStore for MemStore {
    fn load(&self) -> Result<Option<HotkeyConfigFile>, String> {
        Ok(self.saved.lock().unwrap().clone())
    }

    fn save(&self, config: &HotkeyConfigFile) -> Result<(), String> {
        let mut times = self.fail_save_times.lock().unwrap();
        if *times > 0 {
            *times -= 1;
            self.fail_save.store(*times > 0, Ordering::SeqCst);
            return Err("模拟写入失败".to_string());
        }
        *self.saved.lock().unwrap() = Some(config.clone());
        Ok(())
    }
}

fn manager(store: Arc<MemStore>, registrar: Arc<FakeRegistrar>) -> HotkeysManager {
    let manager = HotkeysManager::new(store, registrar);
    manager.bootstrap(true);
    manager
}

fn system_action(manager: &HotkeysManager, action: &str) -> HotkeyBindingView {
    manager
        .snapshot()
        .bindings
        .into_iter()
        .find(|b| b.action == action)
        .unwrap()
}

#[test]
fn bootstrap_registers_enabled_system_scopes_only() {
    let registrar = FakeRegistrar::new();
    let store = MemStore::new(0);
    let manager = manager(store, registrar.clone());
    let snapshot = manager.snapshot();
    assert_eq!(snapshot.bindings.len(), ACTIONS.len());
    assert!(snapshot.load_error.is_none());
    let toggle = system_action(&manager, "toggle_main_window");
    assert_eq!(toggle.state, "active");
    assert!(registrar.is_registered("Ctrl+Alt+T"));
    assert!(registrar.is_registered("Ctrl+Shift+Space"));
    // 应用内动作不会走 OS 注册器。
    assert!(!registrar.is_registered("Ctrl+K"));
    let quick = system_action(&manager, "quick_add_task");
    assert_eq!(quick.state, "active");
    assert_eq!(quick.scope, HotkeyScope::AppLocal);
}

#[test]
fn bootstrap_marks_occupied_shortcut_as_conflict() {
    let registrar = FakeRegistrar::occupied("模拟被占用");
    let manager = manager(MemStore::new(0), registrar);
    let toggle = system_action(&manager, "toggle_main_window");
    assert_eq!(toggle.state, "conflict");
    assert!(toggle.message.unwrap().contains("占用"));
}

#[test]
fn app_local_change_persists_and_updates_binding() {
    let store = MemStore::new(0);
    let manager = manager(store.clone(), FakeRegistrar::new());
    let outcome = manager
        .change("quick_add_task", Some("Ctrl+Shift+K"), None)
        .unwrap();
    assert!(outcome.ok);
    assert!(outcome.persisted);
    assert_eq!(outcome.binding.accelerator, "Ctrl+Shift+K");
    assert_eq!(outcome.previous_accelerator, "Ctrl+K");
    let saved = store.saved.lock().unwrap().clone().unwrap();
    assert!(saved
        .bindings
        .iter()
        .any(|b| b.action == "quick_add_task" && b.accelerator == "Ctrl+Shift+K"));
}

#[test]
fn app_local_conflict_is_rejected_without_saving() {
    let store = MemStore::new(0);
    let manager = manager(store.clone(), FakeRegistrar::new());
    let outcome = manager
        .change("quick_add_task", Some("Ctrl+1"), None)
        .unwrap();
    assert!(!outcome.ok);
    assert_eq!(outcome.error_kind.as_deref(), Some("conflict"));
    assert_eq!(outcome.binding.accelerator, "Ctrl+K");
    assert!(outcome.error.unwrap().contains("切换到任务"));
    assert!(store.saved.lock().unwrap().is_none());
}

#[test]
fn cross_scope_conflict_is_rejected() {
    let manager = manager(MemStore::new(0), FakeRegistrar::new());
    let outcome = manager
        .change("quick_add_task", Some("Ctrl+Alt+T"), None)
        .unwrap();
    assert!(!outcome.ok);
    assert_eq!(outcome.error_kind.as_deref(), Some("conflict"));
}

#[test]
fn invalid_and_reserved_combinations_are_rejected() {
    let manager = manager(MemStore::new(0), FakeRegistrar::new());
    let outcome = manager
        .change("quick_add_task", Some("Ctrl"), None)
        .unwrap();
    assert_eq!(outcome.error_kind.as_deref(), Some("invalid"));
    let outcome = manager
        .change("quick_add_task", Some("Alt+F4"), None)
        .unwrap();
    assert_eq!(outcome.error_kind.as_deref(), Some("invalid"));
    assert!(outcome.error.unwrap().contains("系统保留"));
}

#[test]
fn editing_chord_change_is_rejected_with_readable_error() {
    // 新改动绑定 Ctrl+C 必须被拒绝，且给出可读原因、保留原绑定、不落盘。
    let store = MemStore::new(0);
    let manager = manager(store.clone(), FakeRegistrar::new());
    let outcome = manager
        .change("quick_add_task", Some("Ctrl+C"), None)
        .unwrap();
    assert!(!outcome.ok);
    assert_eq!(outcome.error_kind.as_deref(), Some("invalid"));
    assert_eq!(outcome.binding.accelerator, "Ctrl+K");
    assert!(outcome.error.unwrap().contains("常用编辑组合"));
    assert!(store.saved.lock().unwrap().is_none());
}

#[test]
fn system_change_registers_new_before_unregistering_old() {
    let registrar = FakeRegistrar::new();
    let manager = manager(MemStore::new(0), registrar.clone());
    let outcome = manager
        .change("toggle_main_window", Some("Ctrl+Alt+Y"), None)
        .unwrap();
    assert!(outcome.ok);
    assert_eq!(outcome.binding.accelerator, "Ctrl+Alt+Y");
    assert!(registrar.is_registered("Ctrl+Alt+Y"));
    assert!(!registrar.is_registered("Ctrl+Alt+T"));
    let matched = manager
        .match_system_shortcut(&"Ctrl+Alt+Y".parse().unwrap())
        .unwrap();
    assert_eq!(matched, "toggle_main_window");
}

#[test]
fn system_registration_conflict_keeps_old_binding() {
    let registrar = FakeRegistrar::occupied_for("Ctrl+Alt+Y");
    let store = MemStore::new(0);
    let manager = manager(store.clone(), registrar.clone());
    let outcome = manager
        .change("toggle_main_window", Some("Ctrl+Alt+Y"), None)
        .unwrap();
    assert!(!outcome.ok);
    assert_eq!(outcome.binding.accelerator, "Ctrl+Alt+T");
    assert_eq!(outcome.error_kind.as_deref(), Some("occupied"));
    assert!(outcome.error.unwrap().contains("保留原快捷键"));
    assert!(outcome.rolled_back == false);
    // 旧绑定未被改动，且仍然注册着。
    assert!(!registrar.is_registered("Ctrl+Alt+Y"));
    assert_eq!(
        manager
            .match_system_shortcut(&"Ctrl+Alt+T".parse().unwrap())
            .unwrap(),
        "toggle_main_window"
    );
    assert!(store.saved.lock().unwrap().is_none());
}

#[test]
fn persist_failure_rolls_back_new_registration() {
    let store = MemStore::new(1);
    let registrar = FakeRegistrar::new();
    let manager = manager(store.clone(), registrar.clone());
    let outcome = manager
        .change("toggle_main_window", Some("Ctrl+Alt+Y"), None)
        .unwrap();
    assert!(!outcome.ok);
    assert_eq!(outcome.error_kind.as_deref(), Some("persist_failed"));
    assert!(outcome.rolled_back);
    assert_eq!(outcome.rollback_ok, Some(true));
    assert!(!registrar.is_registered("Ctrl+Alt+Y"));
    assert!(registrar.is_registered("Ctrl+Alt+T"));
    assert!(store.saved.lock().unwrap().is_none());
    // 状态回到旧组合且仍可用。
    let binding = system_action(&manager, "toggle_main_window");
    assert_eq!(binding.accelerator, "Ctrl+Alt+T");
    assert_eq!(binding.state, "active");
}

#[test]
fn old_unregister_failure_rolls_back_new_registration() {
    // 只让旧组合注销失败：新组合应被成功撤销，并回写旧配置。
    let registrar = FakeRegistrar::unregister_failure_for("Ctrl+Alt+T");
    let manager = manager(MemStore::new(0), registrar.clone());
    let outcome = manager
        .change("toggle_main_window", Some("Ctrl+Alt+Y"), None)
        .unwrap();
    assert!(!outcome.ok);
    assert_eq!(outcome.error_kind.as_deref(), Some("unregister_failed"));
    assert!(outcome.rolled_back);
    assert_eq!(outcome.rollback_ok, Some(true));
    assert!(!registrar.is_registered("Ctrl+Alt+Y"));
    assert!(registrar.is_registered("Ctrl+Alt+T"));
    let binding = system_action(&manager, "toggle_main_window");
    assert_eq!(binding.accelerator, "Ctrl+Alt+T");
    // 回滚写入了旧配置，避免重启后读到新组合。
    assert!(outcome.error.unwrap().contains("已回滚"));
}

#[test]
fn disabling_system_shortcut_unregisters_and_persists() {
    let registrar = FakeRegistrar::new();
    let store = MemStore::new(0);
    let manager = manager(store.clone(), registrar.clone());
    let outcome = manager
        .change("toggle_main_window", None, Some(false))
        .unwrap();
    assert!(outcome.ok);
    assert!(!registrar.is_registered("Ctrl+Alt+T"));
    let binding = system_action(&manager, "toggle_main_window");
    assert_eq!(binding.state, "disabled");
    let saved = store.saved.lock().unwrap().clone().unwrap();
    assert!(saved
        .bindings
        .iter()
        .any(|b| b.action == "toggle_main_window" && !b.enabled));
    // 重新启用会重新注册。
    let outcome = manager
        .change("toggle_main_window", None, Some(true))
        .unwrap();
    assert!(outcome.ok);
    assert!(registrar.is_registered("Ctrl+Alt+T"));
}

#[test]
fn disable_unregister_failure_keeps_binding_enabled() {
    let registrar = FakeRegistrar::new();
    let manager = manager(MemStore::new(0), registrar.clone());
    registrar.fail_unregister.store(true, Ordering::SeqCst);
    let outcome = manager
        .change("toggle_main_window", None, Some(false))
        .unwrap();
    assert!(!outcome.ok);
    assert_eq!(outcome.error_kind.as_deref(), Some("unregister_failed"));
    assert!(outcome.binding.enabled);
    assert!(registrar.is_registered("Ctrl+Alt+T"));
}

#[test]
fn reset_restores_default_accelerator() {
    let manager = manager(MemStore::new(0), FakeRegistrar::new());
    let outcome = manager
        .change("quick_add_task", Some("Ctrl+Shift+K"), None)
        .unwrap();
    assert!(outcome.ok);
    let reset = manager.reset(Some("quick_add_task")).unwrap();
    assert!(reset.ok);
    assert_eq!(reset.results.len(), 1);
    assert_eq!(reset.results[0].binding.accelerator, "Ctrl+K");
    assert!(reset.results[0].binding.is_default);
}

#[test]
fn set_all_system_enabled_toggles_both_system_actions() {
    let registrar = FakeRegistrar::new();
    let manager = manager(MemStore::new(0), registrar.clone());
    let system_count = ACTIONS
        .iter()
        .filter(|a| a.scope == HotkeyScope::SystemGlobal)
        .count();
    let outcome = manager.set_all_system_enabled(false).unwrap();
    assert!(outcome.ok);
    assert_eq!(outcome.results.len(), system_count);
    assert!(!registrar.is_registered("Ctrl+Alt+T"));
    assert!(!registrar.is_registered("Ctrl+Shift+Space"));
    assert!(!registrar.is_registered("Ctrl+Alt+G"));
    let outcome = manager.set_all_system_enabled(true).unwrap();
    assert!(outcome.ok);
    assert!(registrar.is_registered("Ctrl+Alt+T"));
    assert!(registrar.is_registered("Ctrl+Alt+G"));
}

#[test]
fn same_accelerator_no_duplicate_registration() {
    let registrar = FakeRegistrar::new();
    let manager = manager(MemStore::new(0), registrar.clone());
    let outcome = manager
        .change("toggle_main_window", Some("Ctrl+Alt+T"), None)
        .unwrap();
    assert!(outcome.ok);
    assert!(!outcome.persisted);
    assert_eq!(outcome.binding.accelerator, "Ctrl+Alt+T");
    let count = registrar
        .registered
        .lock()
        .unwrap()
        .iter()
        .filter(|a| a.as_str() == "Ctrl+Alt+T")
        .count();
    assert_eq!(count, 1);
}

#[test]
fn snapshot_detects_lost_registration() {
    let registrar = FakeRegistrar::new();
    let manager = manager(MemStore::new(0), registrar.clone());
    registrar.unregister("Ctrl+Alt+T").unwrap();
    let binding = system_action(&manager, "toggle_main_window");
    assert_eq!(binding.state, "conflict");
    assert!(binding.message.unwrap().contains("已失效"));
    // 失效后不再参与全局分发，避免 UI 正常但实际无响应。
    assert!(manager
        .match_system_shortcut(&"Ctrl+Alt+T".parse().unwrap())
        .is_none());
}

#[test]
fn bootstrap_with_legacy_switch_off_skips_registration() {
    let registrar = FakeRegistrar::new();
    let manager = HotkeysManager::new(MemStore::new(0), registrar.clone());
    manager.bootstrap(false);
    assert!(!registrar.is_registered("Ctrl+Alt+T"));
    let binding = system_action(&manager, "toggle_main_window");
    assert_eq!(binding.state, "disabled");
    let binding = system_action(&manager, "quick_add_task");
    assert_eq!(binding.state, "active");
}

#[test]
fn reapplying_same_accelerator_retries_failed_system_registration() {
    let registrar = FakeRegistrar::occupied_for("Ctrl+Alt+T");
    let store = MemStore::new(0);
    let manager = manager(store.clone(), registrar.clone());
    // 启动注册失败：已启用但未注册，UI 会提示「重新应用或重启」。
    assert_eq!(
        system_action(&manager, "toggle_main_window").state,
        "conflict"
    );
    assert!(!registrar.is_registered("Ctrl+Alt+T"));

    // 占用解除后，用相同组合重新应用必须真的重试，而不是被当成无变化空操作。
    registrar.fail_register.store(false, Ordering::SeqCst);
    let outcome = manager
        .change("toggle_main_window", Some("Ctrl+Alt+T"), None)
        .unwrap();
    assert!(outcome.ok);
    assert!(outcome.persisted);
    assert_eq!(outcome.binding.state, "active");
    assert!(registrar.is_registered("Ctrl+Alt+T"));
    assert_eq!(
        manager
            .match_system_shortcut(&"Ctrl+Alt+T".parse().unwrap())
            .unwrap(),
        "toggle_main_window"
    );
    assert!(store.saved.lock().unwrap().is_some());
}

#[test]
fn reset_all_retries_after_conflicts_are_freed() {
    let manager = manager(MemStore::new(0), FakeRegistrar::new());
    // 制造组合互换：剪贴板占用「快速添加任务」的默认 Ctrl+K。
    assert!(
        manager
            .change("quick_add_task", Some("Ctrl+Alt+K"), None)
            .unwrap()
            .ok
    );
    assert!(
        manager
            .change("open_clipboard", Some("Ctrl+K"), None)
            .unwrap()
            .ok
    );

    let reset = manager.reset(None).unwrap();
    assert!(
        reset.ok,
        "全部恢复默认应在腾出组合后重试成功: {:?}",
        reset.error
    );
    let bindings = manager.snapshot().bindings;
    let quick = bindings
        .iter()
        .find(|b| b.action == "quick_add_task")
        .unwrap();
    let clipboard = bindings
        .iter()
        .find(|b| b.action == "open_clipboard")
        .unwrap();
    assert_eq!(quick.accelerator, "Ctrl+K");
    assert_eq!(clipboard.accelerator, "Ctrl+Shift+C");
}

#[test]
fn meta_system_binding_matches_plugin_super_shortcut() {
    let registrar = FakeRegistrar::new();
    let manager = manager(MemStore::new(0), registrar.clone());
    let outcome = manager
        .change("toggle_main_window", Some("Meta+F9"), None)
        .unwrap();
    assert!(outcome.ok);
    assert_eq!(outcome.binding.accelerator, "Meta+F9");
    // 插件用 SUPER 表示 Windows 键；分发匹配必须走同一转换。
    assert_eq!(
        manager
            .match_system_shortcut(&"Super+F9".parse().unwrap())
            .unwrap(),
        "toggle_main_window"
    );
}

fn restore_temp_dir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "td-hotkey-restore-{}-{}",
        tag,
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn restore_config(bindings: Vec<HotkeyBinding>) -> HotkeyConfigFile {
    HotkeyConfigFile {
        version: CONFIG_VERSION,
        bindings,
    }
}

fn custom(action: &str, accelerator: &str, enabled: bool) -> HotkeyBinding {
    HotkeyBinding {
        action: action.to_string(),
        scope: find_def(action).unwrap().scope,
        accelerator: accelerator.to_string(),
        enabled,
    }
}

#[test]
fn restore_applies_valid_config_and_persists() {
    let dir = restore_temp_dir("ok");
    let store = MemStore::new(0);
    let registrar = FakeRegistrar::new();
    let manager = manager(store.clone(), registrar.clone());
    let config = restore_config(vec![custom("quick_add_task", "Ctrl+Shift+K", true)]);
    let report = manager.apply_restored_config(&dir, &config);
    assert!(report.persisted);
    assert!(report.warnings.is_empty(), "{:?}", report.warnings);
    assert!(!report.pending_saved);
    assert_eq!(report.disabled, 0);
    // 所有系统级默认动作注册成功（数量随动作清单增长，不硬编码）。
    assert_eq!(
        report.applied,
        ACTIONS
            .iter()
            .filter(|a| a.scope == HotkeyScope::SystemGlobal)
            .count()
    );
    assert!(registrar.is_registered("Ctrl+Alt+T"));
    assert!(registrar.is_registered("Ctrl+Shift+Space"));
    assert!(registrar.is_registered("Ctrl+Alt+G"));
    let saved = store.saved.lock().unwrap().clone().unwrap();
    assert!(saved
        .bindings
        .iter()
        .any(|b| b.action == "quick_add_task" && b.accelerator == "Ctrl+Shift+K"));
    assert!(!dir.join(store::PENDING_RESTORE_FILE).exists());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn restore_occupied_custom_shortcut_falls_back_to_default() {
    let dir = restore_temp_dir("occupied");
    let store = MemStore::new(0);
    let registrar = FakeRegistrar::occupied_for("Ctrl+Alt+Y");
    let manager = manager(store.clone(), registrar.clone());
    let config = restore_config(vec![custom("toggle_main_window", "Ctrl+Alt+Y", true)]);
    let report = manager.apply_restored_config(&dir, &config);
    assert!(report.persisted);
    assert!(report.pending_saved, "未完全应用时必须保留原始配置");
    assert!(report.warnings.iter().any(|w| w.contains("已降级为默认")));
    assert!(registrar.is_registered("Ctrl+Alt+T"));
    assert!(!registrar.is_registered("Ctrl+Alt+Y"));
    let saved = store.saved.lock().unwrap().clone().unwrap();
    let toggle = saved
        .bindings
        .iter()
        .find(|b| b.action == "toggle_main_window")
        .unwrap();
    assert_eq!(toggle.accelerator, "Ctrl+Alt+T");
    let pending =
        crate::hotkeys::store::FileHotkeyStore::new(dir.join(store::PENDING_RESTORE_FILE));
    assert!(pending.path().exists());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn restore_invalid_or_duplicate_config_is_sanitized_with_warnings() {
    let dir = restore_temp_dir("invalid");
    let store = MemStore::new(0);
    let manager = manager(store.clone(), FakeRegistrar::new());
    let config = restore_config(vec![
        // 系统保留组合：回退默认并警告。
        custom("quick_add_task", "Alt+F4", true),
        // 与上一条默认 Ctrl+K 不同，但两条都用同一组合 → 后者被禁用。
        custom("toggle_main_window", "Ctrl+Alt+T", true),
        custom("open_clipboard", "Ctrl+Alt+T", true),
    ]);
    let report = manager.apply_restored_config(&dir, &config);
    assert!(report.persisted);
    assert!(report.pending_saved);
    assert!(report.warnings.iter().any(|w| w.contains("系统保留")));
    assert!(report.warnings.iter().any(|w| w.contains("相同组合")));
    let saved = store.saved.lock().unwrap().clone().unwrap();
    let quick = saved
        .bindings
        .iter()
        .find(|b| b.action == "quick_add_task")
        .unwrap();
    assert_eq!(quick.accelerator, "Ctrl+K");
    let clipboard = saved
        .bindings
        .iter()
        .find(|b| b.action == "open_clipboard")
        .unwrap();
    assert!(!clipboard.enabled);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn restore_file_only_normalizes_and_reports_deferred_registration() {
    let dir = restore_temp_dir("file-only");
    let config = restore_config(vec![custom("quick_add_task", "Ctrl", true)]);
    let report = restore_config_file_only(&dir, &config);
    assert!(report.persisted);
    assert!(report.pending_saved);
    assert!(report
        .warnings
        .iter()
        .any(|w| w.contains("将在下次启动时注册")));
    let raw = std::fs::read_to_string(dir.join("hotkeys.json")).unwrap();
    let saved: HotkeyConfigFile = serde_json::from_str(&raw).unwrap();
    let quick = saved
        .bindings
        .iter()
        .find(|b| b.action == "quick_add_task")
        .unwrap();
    assert_eq!(quick.accelerator, "Ctrl+K");
    assert!(dir.join(store::PENDING_RESTORE_FILE).exists());
    let _ = std::fs::remove_dir_all(&dir);
}
