use super::*;

impl HotkeysManager {
    pub fn new(store: Arc<dyn store::HotkeyStore>, registrar: Arc<dyn ShortcutRegistrar>) -> Self {
        Self {
            store,
            registrar,
            inner: Mutex::new(Inner {
                bindings: Vec::new(),
                statuses: HashMap::new(),
                load_error: None,
                specs: Vec::new(),
            }),
            change_lock: Mutex::new(()),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 启动引导：加载配置 → 补全默认动作 → 注册启用的系统级组合 → 记录真实状态。
    pub fn bootstrap(&self, legacy_system_enabled: bool) {
        let (saved, mut load_error) = match self.store.load() {
            Ok(saved) => (saved, None),
            Err(message) => (None, Some(message)),
        };
        let (bindings, issues) = model::build_bindings(saved.as_ref(), Some(legacy_system_enabled));
        if !issues.is_empty() {
            let joined = issues.join("；");
            load_error = Some(match load_error {
                Some(existing) => format!("{existing}；{joined}"),
                None => joined,
            });
        }

        let mut statuses = HashMap::new();
        for binding in &bindings {
            let mut status = BindingStatus::default();
            if binding.scope == HotkeyScope::AppLocal && binding.enabled {
                status.registered = true;
            }
            statuses.insert(binding.action.clone(), status);
        }

        for binding in &bindings {
            if binding.scope != HotkeyScope::SystemGlobal || !binding.enabled {
                continue;
            }
            match self.registrar.register(&binding.accelerator) {
                Ok(()) => {
                    if let Some(status) = statuses.get_mut(&binding.action) {
                        status.registered = true;
                        status.error = None;
                        status.error_kind = None;
                    }
                }
                Err(error) => {
                    tracing::warn!(
                        action = binding.action.as_str(),
                        accelerator = binding.accelerator.as_str(),
                        "快捷键启动注册失败: {}",
                        error.message()
                    );
                    if let Some(status) = statuses.get_mut(&binding.action) {
                        status.registered = false;
                        status.error = Some(error.message().to_string());
                        status.error_kind = Some(error.kind().to_string());
                    }
                }
            }
        }

        let mut inner = Inner {
            bindings,
            statuses,
            load_error,
            specs: Vec::new(),
        };
        rebuild_specs(&mut inner);
        *self.lock() = inner;
    }

    /// 拉取快照，并复核系统级组合是否真的仍注册在插件里。
    pub fn snapshot(&self) -> HotkeySnapshot {
        let checks: Vec<(String, String)> = {
            let inner = self.lock();
            inner
                .bindings
                .iter()
                .filter(|b| b.scope == HotkeyScope::SystemGlobal && b.enabled)
                .map(|b| (b.action.clone(), b.accelerator.clone()))
                .collect()
        };

        // 注册表查询需要主线程往返，期间不持有 `inner` 锁（避免与主线程上的
        // 快捷键事件互相等待）；结果提交前会核对绑定是否已被并发修改。
        let actual: Vec<(String, String, bool)> = checks
            .iter()
            .map(|(action, accelerator)| {
                (
                    action.clone(),
                    accelerator.clone(),
                    self.registrar.is_registered(accelerator),
                )
            })
            .collect();

        let mut inner = self.lock();
        for (action, accelerator, registered) in actual {
            let current = inner
                .bindings
                .iter()
                .find(|b| b.action == action)
                .map(|b| b.accelerator.clone());
            if current.as_deref() != Some(accelerator.as_str()) {
                // 快照期间该动作已被修改：丢弃过期结果，不覆盖新的注册状态。
                continue;
            }
            let Some(status) = inner.statuses.get_mut(&action) else {
                continue;
            };
            if registered {
                status.registered = true;
                if status.error_kind.as_deref() == Some("verification") {
                    status.error = None;
                    status.error_kind = None;
                }
            } else if status.registered {
                status.registered = false;
                status.error = Some(
                    "系统级注册已失效（可能被其他程序抢占或注册被系统撤销），请重新应用或重启应用"
                        .to_string(),
                );
                status.error_kind = Some("verification".to_string());
            }
        }
        rebuild_specs(&mut inner);
        HotkeySnapshot {
            bindings: build_views(&inner),
            load_error: inner.load_error.clone(),
        }
    }

    /// 修改/禁用单条快捷键（安全替换 + 回滚）。
    ///
    /// 变更在本地副本上完成，注册/持久化期间不持有 `inner` 锁；
    /// 结束后一次性提交状态，避免主线程快捷键事件被长事务阻塞。
    pub fn change(
        &self,
        action: &str,
        accelerator: Option<&str>,
        enabled: Option<bool>,
    ) -> AppResult<HotkeyChangeOutcome> {
        let _transaction = self
            .change_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut working = {
            let inner = self.lock();
            Inner {
                bindings: inner.bindings.clone(),
                statuses: inner.statuses.clone(),
                load_error: inner.load_error.clone(),
                specs: Vec::new(),
            }
        };
        let result = self.change_work(&mut working, action, accelerator, enabled);
        {
            let mut inner = self.lock();
            inner.bindings = working.bindings;
            inner.statuses = working.statuses;
            rebuild_specs(&mut inner);
        }
        result
    }

    fn change_work(
        &self,
        inner: &mut Inner,
        action: &str,
        accelerator: Option<&str>,
        enabled: Option<bool>,
    ) -> AppResult<HotkeyChangeOutcome> {
        let def = find_def(action)
            .ok_or_else(|| AppError::NotFound(format!("未知快捷键动作：{action}")))?;
        let idx = inner
            .bindings
            .iter()
            .position(|b| b.action == action)
            .ok_or_else(|| AppError::NotFound(format!("快捷键动作未加载：{action}")))?;
        let current = inner.bindings[idx].clone();
        let previous_accelerator = current.accelerator.clone();

        let new_accelerator = match accelerator {
            Some(raw) => match model::validate_accelerator(raw) {
                Ok(accelerator) => accelerator,
                Err(message) => {
                    return Ok(make_outcome(
                        &*inner,
                        def,
                        &current,
                        &previous_accelerator,
                        false,
                        false,
                        false,
                        None,
                        Some(message),
                        Some("invalid"),
                    ));
                }
            },
            None => current.accelerator.clone(),
        };
        let new_enabled = enabled.unwrap_or(current.enabled);
        let current_status = inner.statuses.get(action).cloned().unwrap_or_default();
        // 系统级「已启用但注册已失效」的条目允许用相同组合重新应用：
        // 否则快照提示的「请重新应用」会变成空操作，用户只能重启应用。
        let needs_retry = def.scope == HotkeyScope::SystemGlobal
            && current.enabled
            && new_enabled
            && !current_status.registered;

        if new_accelerator == current.accelerator && new_enabled == current.enabled && !needs_retry
        {
            return Ok(make_outcome(
                &*inner,
                def,
                &current,
                &previous_accelerator,
                true,
                false,
                false,
                None,
                None,
                None,
            ));
        }

        if new_enabled {
            // 编辑组合治理（2026-11-29）：Ctrl+C/V/X/Z/A 等属于用户输入语义，
            // 只拦「本次改动」；已保存配置在加载路径原样保留（不回滚、不提示）。
            if let Some(reason) = model::editing_chord_reason(&new_accelerator) {
                return Ok(make_outcome(
                    &*inner,
                    def,
                    &current,
                    &previous_accelerator,
                    false,
                    false,
                    false,
                    None,
                    Some(format!(
                        "组合 {new_accelerator} 是{reason}，会破坏其他程序的复制/粘贴/撤销等操作，不能注册"
                    )),
                    Some("invalid"),
                ));
            }
            if let Some(other) = model::conflict_with(&inner.bindings, action, &new_accelerator) {
                let other_label = find_def(&other.action)
                    .map(|d| d.label)
                    .unwrap_or(other.action.as_str());
                return Ok(make_outcome(
                    &*inner,
                    def,
                    &current,
                    &previous_accelerator,
                    false,
                    false,
                    false,
                    None,
                    Some(format!(
                        "组合 {new_accelerator} 已分配给「{other_label}」，请先修改或禁用那一条"
                    )),
                    Some("conflict"),
                ));
            }
        }

        let candidate = HotkeyBinding {
            action: action.to_string(),
            scope: def.scope,
            accelerator: new_accelerator.clone(),
            enabled: new_enabled,
        };
        let mut next = inner.bindings.clone();
        next[idx] = candidate.clone();

        if def.scope == HotkeyScope::AppLocal {
            if let Err(message) = self.persist(&next) {
                return Ok(make_outcome(
                    &*inner,
                    def,
                    &current,
                    &previous_accelerator,
                    false,
                    false,
                    false,
                    None,
                    Some(format!("保存失败，快捷键未修改：{message}")),
                    Some("persist_failed"),
                ));
            }
            inner.bindings = next;
            inner.statuses.insert(
                action.to_string(),
                BindingStatus {
                    registered: new_enabled,
                    error: None,
                    error_kind: None,
                },
            );
            rebuild_specs(inner);
            return Ok(make_outcome(
                &*inner,
                def,
                &candidate,
                &previous_accelerator,
                true,
                true,
                false,
                None,
                None,
                None,
            ));
        }

        // 以下为系统级：每一步失败都保留原绑定。
        let status = inner.statuses.get(action).cloned().unwrap_or_default();
        let was_registered = status.registered;
        let old_accelerator = current.accelerator.clone();

        if !new_enabled {
            if was_registered {
                if let Err(message) = self.registrar.unregister(&old_accelerator) {
                    inner.statuses.insert(
                        action.to_string(),
                        BindingStatus {
                            registered: true,
                            error: Some(format!("注销失败，仍保持原快捷键：{message}")),
                            error_kind: Some("unregister_failed".to_string()),
                        },
                    );
                    return Ok(make_outcome(
                        &*inner,
                        def,
                        &current,
                        &previous_accelerator,
                        false,
                        false,
                        false,
                        None,
                        Some(format!("注销失败，仍保持原快捷键：{message}")),
                        Some("unregister_failed"),
                    ));
                }
            }
            if let Err(message) = self.persist(&next) {
                let rollback = if was_registered {
                    self.registrar.register(&old_accelerator)
                } else {
                    Ok(())
                };
                let rollback_ok = rollback.is_ok();
                let rollback_note = match rollback {
                    Ok(()) => "已重新注册原快捷键".to_string(),
                    Err(error) => {
                        format!("原快捷键重新注册失败：{}", error.message())
                    }
                };
                inner.statuses.insert(
                    action.to_string(),
                    BindingStatus {
                        registered: was_registered && rollback_ok,
                        error: Some(format!("保存禁用状态失败（{message}），{rollback_note}")),
                        error_kind: Some("persist_failed".to_string()),
                    },
                );
                return Ok(make_outcome(
                    &*inner,
                    def,
                    &current,
                    &previous_accelerator,
                    false,
                    false,
                    true,
                    Some(rollback_ok),
                    Some(format!("保存禁用状态失败（{message}），{rollback_note}")),
                    Some("persist_failed"),
                ));
            }
            inner.bindings = next;
            inner.statuses.insert(
                action.to_string(),
                BindingStatus {
                    registered: false,
                    error: None,
                    error_kind: None,
                },
            );
            rebuild_specs(inner);
            return Ok(make_outcome(
                &*inner,
                def,
                &candidate,
                &previous_accelerator,
                true,
                true,
                false,
                None,
                None,
                None,
            ));
        }

        let need_register = !(was_registered && old_accelerator == new_accelerator);
        if need_register {
            if let Err(error) = self.registrar.register(&new_accelerator) {
                let message = format!("注册失败，已保留原快捷键：{}", error.message());
                inner.statuses.insert(
                    action.to_string(),
                    BindingStatus {
                        registered: was_registered,
                        error: Some(message.clone()),
                        error_kind: Some(error.kind().to_string()),
                    },
                );
                return Ok(make_outcome(
                    &*inner,
                    def,
                    &current,
                    &previous_accelerator,
                    false,
                    false,
                    false,
                    None,
                    Some(message),
                    Some(error.kind()),
                ));
            }
        }

        if let Err(message) = self.persist(&next) {
            let mut rollback_ok = true;
            if need_register {
                if let Err(error) = self.registrar.unregister(&new_accelerator) {
                    rollback_ok = false;
                    tracing::warn!("新组合回滚注销失败: {error}");
                }
            }
            let message = if rollback_ok {
                format!("保存配置失败（{message}），已回滚到原快捷键")
            } else {
                format!("保存配置失败（{message}），且新组合注销失败，可能与原快捷键同时生效")
            };
            inner.statuses.insert(
                action.to_string(),
                BindingStatus {
                    registered: was_registered,
                    error: Some(message.clone()),
                    error_kind: Some("persist_failed".to_string()),
                },
            );
            return Ok(make_outcome(
                &*inner,
                def,
                &current,
                &previous_accelerator,
                false,
                false,
                true,
                Some(rollback_ok),
                Some(message),
                Some("persist_failed"),
            ));
        }

        if need_register && was_registered && old_accelerator != new_accelerator {
            if let Err(message) = self.registrar.unregister(&old_accelerator) {
                // 旧组合未注销成功：撤销新组合并回写旧配置，确保不会同时生效。
                let unregister_new = self.registrar.unregister(&new_accelerator);
                let restore = self.persist(&inner.bindings);
                let rollback_ok = unregister_new.is_ok() && restore.is_ok();
                let note = if rollback_ok {
                    format!("旧组合注销失败（{message}），已回滚到原快捷键")
                } else {
                    format!(
                        "旧组合注销失败（{message}），且回滚未完成：新旧组合可能同时生效，请重启应用"
                    )
                };
                inner.statuses.insert(
                    action.to_string(),
                    BindingStatus {
                        registered: was_registered,
                        error: Some(note.clone()),
                        error_kind: Some("unregister_failed".to_string()),
                    },
                );
                return Ok(make_outcome(
                    &*inner,
                    def,
                    &current,
                    &previous_accelerator,
                    false,
                    false,
                    true,
                    Some(rollback_ok),
                    Some(note),
                    Some("unregister_failed"),
                ));
            }
        }

        inner.bindings = next;
        inner.statuses.insert(
            action.to_string(),
            BindingStatus {
                registered: true,
                error: None,
                error_kind: None,
            },
        );
        rebuild_specs(inner);
        Ok(make_outcome(
            &*inner,
            def,
            &candidate,
            &previous_accelerator,
            true,
            true,
            false,
            None,
            None,
            None,
        ))
    }

    /// 从备份应用快捷键配置。
    ///
    /// 顺序：校验/合并 → 注销当前系统级组合 → 逐条注册 → 失败降级默认或禁用 →
    /// 持久化最终生效配置。任一步失败都如实返回；注册失败绝不被包装成成功。
    /// 未能完全按备份应用时，把原始配置另存为 `hotkeys.restore-pending.json`。
    pub fn apply_restored_config(
        &self,
        data_dir: &Path,
        config: &HotkeyConfigFile,
    ) -> HotkeyRestoreReport {
        let _transaction = self
            .change_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let working = {
            let inner = self.lock();
            Inner {
                bindings: inner.bindings.clone(),
                statuses: inner.statuses.clone(),
                load_error: inner.load_error.clone(),
                specs: Vec::new(),
            }
        };
        // build_bindings 负责：非法组合回退默认、重复组合自动禁用后一条、
        // 未知动作忽略，并把 issues 作为可展示警告返回。
        let (mut bindings, issues) = model::build_bindings(Some(config), None);
        let mut warnings = issues;

        // 当前真正注册在系统上的组合：只注销这些，避免误伤未注册配置。
        let mut old_system: Vec<String> = working
            .bindings
            .iter()
            .filter(|b| b.scope == HotkeyScope::SystemGlobal && b.enabled)
            .filter(|b| {
                working
                    .statuses
                    .get(&b.action)
                    .map(|s| s.registered)
                    .unwrap_or(false)
            })
            .map(|b| b.accelerator.clone())
            .collect();
        old_system.sort();
        old_system.dedup();

        let mut unregistered: Vec<String> = Vec::new();
        for accelerator in &old_system {
            if let Err(message) = self.registrar.unregister(accelerator) {
                // 尽量回到进入本函数前的注册状态，再如实报告失败。
                for done in &unregistered {
                    if let Err(error) = self.registrar.register(done) {
                        warnings.push(format!("回滚注册原快捷键 {done} 失败：{}", error.message()));
                    }
                }
                warnings.push(format!(
                    "无法注销当前快捷键 {accelerator}（{message}），本次保留原快捷键配置"
                ));
                return HotkeyRestoreReport {
                    applied: 0,
                    disabled: 0,
                    warnings,
                    pending_saved: false,
                    persisted: false,
                };
            }
            unregistered.push(accelerator.clone());
        }

        let mut statuses: HashMap<String, BindingStatus> = HashMap::new();
        for binding in &bindings {
            statuses.insert(
                binding.action.clone(),
                BindingStatus {
                    // 应用内组合不需要 OS 注册；启用即视为生效。
                    registered: binding.scope == HotkeyScope::AppLocal && binding.enabled,
                    error: None,
                    error_kind: None,
                },
            );
        }

        let mut applied = 0usize;
        let mut disabled = 0usize;
        for index in 0..bindings.len() {
            if bindings[index].scope != HotkeyScope::SystemGlobal || !bindings[index].enabled {
                continue;
            }
            let original = bindings[index].accelerator.clone();
            match self.registrar.register(&original) {
                Ok(()) => {
                    applied += 1;
                    if let Some(status) = statuses.get_mut(&bindings[index].action) {
                        status.registered = true;
                    }
                }
                Err(error) => {
                    let Some(def) = find_def(&bindings[index].action) else {
                        continue;
                    };
                    let fallback = def.default_accelerator.to_string();
                    let fallback_taken = bindings.iter().enumerate().any(|(other, binding)| {
                        other != index && binding.enabled && binding.accelerator == fallback
                    });
                    let fallback_ok = fallback != original
                        && !fallback_taken
                        && self.registrar.register(&fallback).is_ok();
                    if fallback_ok {
                        warnings.push(format!(
                            "「{}」的组合 {} 无法注册（{}），已降级为默认 {}",
                            def.label,
                            original,
                            error.message(),
                            fallback
                        ));
                        bindings[index].accelerator = fallback;
                        applied += 1;
                        if let Some(status) = statuses.get_mut(&bindings[index].action) {
                            status.registered = true;
                            status.error = None;
                            status.error_kind = None;
                        }
                    } else {
                        let note = format!(
                            "「{}」的组合 {} 无法注册（{}），本次已禁用该快捷键；原配置已保留在 {}",
                            def.label,
                            original,
                            error.message(),
                            store::PENDING_RESTORE_FILE
                        );
                        warnings.push(note.clone());
                        bindings[index].enabled = false;
                        disabled += 1;
                        if let Some(status) = statuses.get_mut(&bindings[index].action) {
                            status.registered = false;
                            status.error = Some(note);
                            status.error_kind = Some(error.kind().to_string());
                        }
                    }
                }
            }
        }

        if let Err(error) = self.persist(&bindings) {
            // 配置文件未变：把系统级注册回滚到进入本函数前的状态。
            for binding in bindings
                .iter()
                .filter(|b| b.scope == HotkeyScope::SystemGlobal && b.enabled)
            {
                if !old_system.contains(&binding.accelerator) {
                    let _ = self.registrar.unregister(&binding.accelerator);
                }
            }
            let mut restore_failed = Vec::new();
            for accelerator in &old_system {
                if let Err(message) = self.registrar.register(accelerator) {
                    restore_failed.push(message.message().to_string());
                }
            }
            warnings.push(format!(
                "保存恢复后的快捷键失败（{error}），已尝试恢复原快捷键配置"
            ));
            if !restore_failed.is_empty() {
                warnings.push(format!(
                    "原快捷键重新注册失败：{}",
                    restore_failed.join("；")
                ));
            }
            return HotkeyRestoreReport {
                applied: 0,
                disabled: 0,
                warnings,
                pending_saved: false,
                persisted: false,
            };
        }

        {
            let mut inner = self.lock();
            inner.bindings = bindings;
            inner.statuses = statuses;
            rebuild_specs(&mut inner);
        }

        let pending_saved = if warnings.is_empty() {
            store::clear_pending_config(data_dir);
            false
        } else {
            match store::save_pending_config(data_dir, config) {
                Ok(()) => true,
                Err(error) => {
                    warnings.push(format!("保存待解决快捷键原配置失败：{error}"));
                    false
                }
            }
        };
        HotkeyRestoreReport {
            applied,
            disabled,
            warnings,
            pending_saved,
            persisted: true,
        }
    }

    /// 恢复默认：传 `action` 时只恢复一项，否则恢复全部（逐项安全应用）。
    pub fn reset(&self, action: Option<&str>) -> AppResult<HotkeyResetOutcome> {
        let targets: Vec<&'static ActionDef> = match action {
            Some(action) => vec![find_def(action)
                .ok_or_else(|| AppError::NotFound(format!("未知快捷键动作：{action}")))?],
            None => ACTIONS.iter().collect(),
        };
        let mut results = Vec::with_capacity(targets.len());
        for def in &targets {
            let result = self.change(def.id, Some(def.default_accelerator), Some(true))?;
            results.push(result);
        }
        // 第二遍：首遍可能只是默认组合仍被另一条「同样等待恢复默认」的快捷键占用
        // （例如两条组合互换）。其余动作已恢复默认后腾出了组合，这里只重试内部冲突。
        if action.is_none() {
            for (index, def) in targets.iter().enumerate() {
                let retry =
                    !results[index].ok && results[index].error_kind.as_deref() == Some("conflict");
                if !retry {
                    continue;
                }
                let result = self.change(def.id, Some(def.default_accelerator), Some(true))?;
                if result.ok {
                    results[index] = result;
                }
            }
        }
        let ok = results.iter().all(|r| r.ok);
        Ok(HotkeyResetOutcome {
            ok,
            results,
            error: if ok {
                None
            } else {
                Some("部分快捷键未能恢复默认，详见逐项结果".to_string())
            },
        })
    }

    /// 旧版「全局快捷键」总开关：统一启停所有系统级动作。
    pub fn set_all_system_enabled(&self, enabled: bool) -> AppResult<HotkeyResetOutcome> {
        let mut results = Vec::new();
        for def in ACTIONS
            .iter()
            .filter(|d| d.scope == HotkeyScope::SystemGlobal)
        {
            let result = self.change(def.id, None, Some(enabled))?;
            results.push(result);
        }
        let ok = results.iter().all(|r| r.ok);
        Ok(HotkeyResetOutcome {
            ok,
            results,
            error: if ok {
                None
            } else {
                Some("部分系统级快捷键未能应用，详见逐项结果".to_string())
            },
        })
    }

    /// 全局按键 → 动作 ID；未注册/未启用时返回 None（不吞按键）。
    pub fn match_system_shortcut(
        &self,
        shortcut: &tauri_plugin_global_shortcut::Shortcut,
    ) -> Option<String> {
        let inner = self.lock();
        inner
            .specs
            .iter()
            .find(|(spec, _)| spec.mods == shortcut.mods && spec.key == shortcut.key)
            .map(|(_, action)| action.clone())
    }

    fn persist(&self, bindings: &[HotkeyBinding]) -> Result<(), String> {
        self.store.save(&HotkeyConfigFile::from_bindings(bindings))
    }
}

pub(crate) fn rebuild_specs(inner: &mut Inner) {
    inner.specs.clear();
    for binding in &inner.bindings {
        if binding.scope != HotkeyScope::SystemGlobal || !binding.enabled {
            continue;
        }
        let registered = inner
            .statuses
            .get(&binding.action)
            .map(|s| s.registered)
            .unwrap_or(false);
        if !registered {
            continue;
        }
        match model::to_plugin_accelerator(&binding.accelerator)
            .parse::<tauri_plugin_global_shortcut::Shortcut>()
        {
            Ok(shortcut) => inner.specs.push((shortcut, binding.action.clone())),
            Err(error) => {
                tracing::warn!(
                    accelerator = binding.accelerator.as_str(),
                    "已注册快捷键无法解析，跳过分发: {error}"
                );
            }
        }
    }
}
