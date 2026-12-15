//! 仅持有本机编辑器身份。窗口身份由 Tauri 注入，不接受前端 windowLabel。
use crate::error::{AppError, AppResult};
use std::collections::{HashMap, HashSet};

#[derive(Default)]
pub(super) struct Sessions {
    windows: HashMap<String, WindowSessions>,
    reclaimable: HashSet<String>,
}

#[derive(Default)]
struct WindowSessions {
    view: String,
    retired_views: HashSet<String>,
    editors: HashMap<String, Editor>,
}

struct Editor {
    project: String,
    chapter: String,
    active: bool,
}

impl Sessions {
    pub fn prune_windows(&mut self, alive: impl Fn(&str) -> bool) {
        let reclaimable = &mut self.reclaimable;
        self.windows.retain(|label, owner| {
            if alive(label) {
                return true;
            }
            reclaimable.extend(owner.editors.keys().cloned());
            false
        });
    }

    pub fn reclaimable_ids(&self) -> Vec<String> {
        self.reclaimable.iter().cloned().collect()
    }

    pub fn reclaimed(&mut self, ids: &[String]) {
        for id in ids {
            self.reclaimable.remove(id);
        }
        for owner in self.windows.values_mut() {
            owner
                .editors
                .retain(|id, editor| editor.active || !ids.contains(id));
        }
    }

    pub fn note_inactive_clear(&mut self, id: &str) {
        if !self.active(id) {
            self.reclaimable.insert(id.into());
        }
    }

    pub fn owns(&self, window: &str, project: &str, chapter: &str, id: &str) -> bool {
        self.windows
            .get(window)
            .and_then(|window| window.editors.get(id))
            .is_some_and(|editor| {
                editor.active && editor.project == project && editor.chapter == chapter
            })
    }

    pub fn active(&self, id: &str) -> bool {
        self.windows
            .values()
            .any(|window| window.editors.get(id).is_some_and(|editor| editor.active))
    }

    #[cfg(test)]
    pub fn active_ids(&self) -> Vec<String> {
        self.windows
            .values()
            .flat_map(|window| window.editors.iter())
            .filter(|(_, editor)| editor.active)
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// 相同 realm 的多个 mount 可并存；旧 realm 迟到的登记不能重新夺回窗口。
    pub fn register(
        &mut self,
        window: &str,
        view: &str,
        project: &str,
        chapter: &str,
        id: &str,
    ) -> AppResult<()> {
        if self
            .windows
            .iter()
            .any(|(label, value)| label != window && value.editors.contains_key(id))
        {
            return Err(AppError::Conflict(
                "恢复草稿属于其他编辑器，请重新打开章节".into(),
            ));
        }
        let owner = self.windows.entry(window.into()).or_default();
        if owner.retired_views.contains(view) {
            return Err(AppError::Conflict(
                "正文编辑器会话已失效，请重新打开章节".into(),
            ));
        }
        if !owner.view.is_empty() && owner.view != view {
            owner.retired_views.insert(owner.view.clone());
            self.reclaimable.extend(owner.editors.keys().cloned());
            owner.editors.clear();
        }
        owner.view = view.into();
        if owner
            .editors
            .get(id)
            .is_some_and(|editor| editor.project != project || editor.chapter != chapter)
        {
            return Err(AppError::Conflict("恢复草稿的编辑器作用域不符".into()));
        }
        owner.editors.insert(
            id.into(),
            Editor {
                project: project.into(),
                chapter: chapter.into(),
                active: true,
            },
        );
        self.reclaimable.remove(id);
        Ok(())
    }

    pub fn same_editor(
        &self,
        window: &str,
        view: &str,
        project: &str,
        chapter: &str,
        id: &str,
    ) -> bool {
        self.windows
            .get(window)
            .filter(|owner| owner.view == view)
            .and_then(|owner| owner.editors.get(id))
            .is_some_and(|editor| editor.project == project && editor.chapter == chapter)
    }

    /// 只释放完全匹配的会话，旧页面的异步 cleanup 不影响新 realm 或其他 mount。
    pub fn release(&mut self, window: &str, view: &str, project: &str, chapter: &str, id: &str) {
        if let Some(owner) = self
            .windows
            .get_mut(window)
            .filter(|owner| owner.view == view)
        {
            if let Some(editor) = owner
                .editors
                .get_mut(id)
                .filter(|editor| editor.project == project && editor.chapter == chapter)
            {
                editor.active = false;
                self.reclaimable.insert(id.into());
            }
        }
    }
}
