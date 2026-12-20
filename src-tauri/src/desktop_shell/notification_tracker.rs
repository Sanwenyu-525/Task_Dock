//! 通知横幅增量跟踪（纯逻辑，无 Windows / Tauri 依赖）。
//!
//! 规则：首次观察每个来源时只建立基线，不把历史通知补弹成横幅；之后只弹新增 key。
//! 原生任务栏临时预览期间调用 `ignore_*` 把当前通知记为已见并清空队列，退出预览后不补弹。

use std::collections::HashSet;

use serde::Serialize;

use super::agenda::ShellNotificationItem;
use super::notifications::SystemNotification;

/// 待展示队列上限：通知风暴时只保留最新几条。
pub const MAX_PENDING_BANNERS: usize = 6;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NotificationBannerItem {
    /// 与通知中心条目一致的定位 key：`sys-<id>` / `td-<id>`。
    pub key: String,
    /// `system` 或 `taskdock`。
    pub source: String,
    pub app_name: String,
    pub title: String,
    pub body: String,
    pub created_at: String,
}

impl NotificationBannerItem {
    fn from_system(item: &SystemNotification) -> Self {
        let app_name = item.app_name.trim();
        Self {
            key: system_key(item.id),
            source: "system".into(),
            app_name: if app_name.is_empty() {
                "系统通知".into()
            } else {
                app_name.to_string()
            },
            title: item.title.clone(),
            body: item.body.clone(),
            created_at: item.created_at.clone(),
        }
    }

    fn from_taskdock(item: &ShellNotificationItem) -> Self {
        let app_name = match item.kind.as_str() {
            "focus" => "专注",
            _ => "Task Dock",
        };
        Self {
            key: taskdock_key(&item.id),
            source: "taskdock".into(),
            app_name: app_name.into(),
            title: item.title.clone(),
            body: item.body.clone(),
            created_at: item.created_at.clone(),
        }
    }
}

pub fn system_key(id: u32) -> String {
    format!("sys-{id}")
}

pub fn taskdock_key(id: &str) -> String {
    format!("td-{id}")
}

#[derive(Debug, Default)]
pub struct NotificationTracker {
    seen_system: HashSet<String>,
    seen_taskdock: HashSet<String>,
    system_baseline_ready: bool,
    taskdock_baseline_ready: bool,
    pending: Vec<NotificationBannerItem>,
}

impl NotificationTracker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn pending(&self) -> &[NotificationBannerItem] {
        &self.pending
    }

    pub fn has_pending(&self, key: &str) -> bool {
        self.pending.iter().any(|item| item.key == key)
    }

    /// 观察系统通知列表。首次观察只建立基线；返回待展示队列是否变化。
    pub fn observe_system(&mut self, items: &[SystemNotification]) -> bool {
        let mut added = false;
        if !self.system_baseline_ready {
            self.seen_system
                .extend(items.iter().map(|item| system_key(item.id)));
            self.system_baseline_ready = true;
        } else {
            let mut fresh: Vec<&SystemNotification> = items
                .iter()
                .filter(|item| !self.seen_system.contains(&system_key(item.id)))
                .collect();
            fresh.sort_by(|a, b| {
                a.created_at
                    .cmp(&b.created_at)
                    .then_with(|| a.id.cmp(&b.id))
            });
            for item in fresh {
                if !self.seen_system.insert(system_key(item.id)) {
                    continue;
                }
                self.pending.push(NotificationBannerItem::from_system(item));
                added = true;
            }
        }
        let current: HashSet<String> = items.iter().map(|item| system_key(item.id)).collect();
        let removed = self.retain_source("system", &current);
        self.normalize(added || removed)
    }

    /// 预览期间：把当前系统通知全部记为已见，不展示、退出后不补弹。
    pub fn ignore_system(&mut self, items: &[SystemNotification]) -> bool {
        self.seen_system
            .extend(items.iter().map(|item| system_key(item.id)));
        self.system_baseline_ready = true;
        let removed = self.remove_source("system");
        self.normalize(removed)
    }

    /// 系统通知权限不可用：移除系统来源的待展示项；下次可用时重新建立基线。
    pub fn mark_system_unavailable(&mut self) -> bool {
        self.system_baseline_ready = false;
        let removed = self.remove_source("system");
        self.normalize(removed)
    }

    /// 观察 Task Dock 未读通知列表。首次观察只建立基线；返回队列是否变化。
    pub fn observe_taskdock(&mut self, items: &[ShellNotificationItem]) -> bool {
        let mut added = false;
        if !self.taskdock_baseline_ready {
            self.seen_taskdock
                .extend(items.iter().map(|item| taskdock_key(&item.id)));
            self.taskdock_baseline_ready = true;
        } else {
            let mut fresh: Vec<&ShellNotificationItem> = items
                .iter()
                .filter(|item| !self.seen_taskdock.contains(&taskdock_key(&item.id)))
                .collect();
            fresh.sort_by(|a, b| {
                a.created_at
                    .cmp(&b.created_at)
                    .then_with(|| a.id.cmp(&b.id))
            });
            for item in fresh {
                if !self.seen_taskdock.insert(taskdock_key(&item.id)) {
                    continue;
                }
                self.pending
                    .push(NotificationBannerItem::from_taskdock(item));
                added = true;
            }
        }
        let current: HashSet<String> = items.iter().map(|item| taskdock_key(&item.id)).collect();
        let removed = self.retain_source("taskdock", &current);
        self.normalize(added || removed)
    }

    /// 原生预览期间：把当前 Task Dock 未读记为已见并清空队列中的 Task Dock 项。
    pub fn ignore_taskdock(&mut self, items: &[ShellNotificationItem]) -> bool {
        self.seen_taskdock
            .extend(items.iter().map(|item| taskdock_key(&item.id)));
        self.taskdock_baseline_ready = true;
        let removed = self.remove_source("taskdock");
        self.normalize(removed)
    }

    /// 移除单条待展示横幅（忽略 / 关闭 / 已打开），不影响 seen 记录。
    pub fn remove(&mut self, key: &str) -> bool {
        let before = self.pending.len();
        self.pending.retain(|item| item.key != key);
        self.pending.len() != before
    }

    /// 清空全部待展示横幅（全部清除通知时调用），保留 seen。
    pub fn clear(&mut self) -> bool {
        let had = !self.pending.is_empty();
        self.pending.clear();
        had
    }

    /// 清除指定来源（`system` / `taskdock`）的待展示横幅，保留另一来源。
    pub fn remove_source_pending(&mut self, source: &str) -> bool {
        let removed = self.remove_source(source);
        self.normalize(removed)
    }

    fn retain_source(&mut self, source: &str, current: &HashSet<String>) -> bool {
        let before = self.pending.len();
        self.pending
            .retain(|item| item.source != source || current.contains(&item.key));
        self.pending.len() != before
    }

    fn remove_source(&mut self, source: &str) -> bool {
        let before = self.pending.len();
        self.pending.retain(|item| item.source != source);
        self.pending.len() != before
    }

    fn normalize(&mut self, changed: bool) -> bool {
        let before = if changed {
            None
        } else {
            Some(self.pending.clone())
        };
        self.pending.sort_by(|a, b| {
            a.created_at
                .cmp(&b.created_at)
                .then_with(|| a.key.cmp(&b.key))
        });
        if self.pending.len() > MAX_PENDING_BANNERS {
            let excess = self.pending.len() - MAX_PENDING_BANNERS;
            self.pending.drain(0..excess);
        }
        match before {
            Some(previous) => previous != self.pending,
            None => true,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sys(id: u32, created_at: &str) -> SystemNotification {
        SystemNotification {
            id,
            app_name: "微信".into(),
            title: format!("消息 {id}"),
            body: "正文".into(),
            created_at: created_at.into(),
        }
    }

    fn td(id: &str, kind: &str, created_at: &str) -> ShellNotificationItem {
        ShellNotificationItem {
            id: id.into(),
            kind: kind.into(),
            title: "专注完成".into(),
            body: "本轮 25 分钟".into(),
            created_at: created_at.into(),
        }
    }

    #[test]
    fn baseline_does_not_banner_and_only_new_items_appear() {
        let mut tracker = NotificationTracker::new();
        assert!(!tracker.observe_system(&[sys(1, "2026-12-20T08:00:00Z")]));
        assert!(tracker.pending().is_empty());

        assert!(tracker.observe_system(&[
            sys(1, "2026-12-20T08:00:00Z"),
            sys(2, "2026-12-20T08:01:00Z"),
        ]));
        let pending = tracker.pending();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].key, "sys-2");
        assert_eq!(pending[0].source, "system");
        assert_eq!(pending[0].app_name, "微信");
        assert_eq!(pending[0].title, "消息 2");

        // 重复观察同一列表不重复入队。
        assert!(!tracker.observe_system(&[
            sys(1, "2026-12-20T08:00:00Z"),
            sys(2, "2026-12-20T08:01:00Z"),
        ]));
        assert_eq!(tracker.pending().len(), 1);
    }

    #[test]
    fn taskdock_focus_uses_focus_label_and_td_key() {
        let mut tracker = NotificationTracker::new();
        assert!(!tracker.observe_taskdock(&[]));
        assert!(tracker.observe_taskdock(&[td("focus-1", "focus", "2026-12-20T09:00:00Z")]));
        let item = &tracker.pending()[0];
        assert_eq!(item.key, "td-focus-1");
        assert_eq!(item.source, "taskdock");
        assert_eq!(item.app_name, "专注");
        assert_eq!(item.body, "本轮 25 分钟");

        assert!(tracker.observe_taskdock(&[
            td("focus-1", "focus", "2026-12-20T09:00:00Z"),
            td("reminder-1", "reminder", "2026-12-20T09:01:00Z"),
        ]));
        assert_eq!(tracker.pending()[1].app_name, "Task Dock");
    }

    #[test]
    fn system_permission_later_available_baselines_existing_items() {
        let mut tracker = NotificationTracker::new();
        assert!(!tracker.observe_taskdock(&[]));
        assert!(tracker.observe_taskdock(&[td("a", "focus", "2026-12-20T09:00:00Z")]));
        assert!(!tracker.mark_system_unavailable());
        // 模拟权限一开始不可用，没有系统基线；首次能读时已有 2 条历史通知，不应补弹。
        assert!(!tracker.observe_system(&[
            sys(10, "2026-12-20T08:00:00Z"),
            sys(11, "2026-12-20T08:01:00Z"),
        ]));
        assert_eq!(tracker.pending().len(), 1);
        assert_eq!(tracker.pending()[0].key, "td-a");

        assert!(tracker.observe_system(&[
            sys(10, "2026-12-20T08:00:00Z"),
            sys(11, "2026-12-20T08:01:00Z"),
            sys(12, "2026-12-20T08:02:00Z"),
        ]));
        assert_eq!(tracker.pending().len(), 2);
        assert!(tracker.pending().iter().any(|item| item.key == "sys-12"));
    }

    #[test]
    fn new_items_are_sorted_by_created_at_and_deduplicated() {
        let mut tracker = NotificationTracker::new();
        tracker.observe_system(&[]);
        tracker.observe_system(&[
            sys(3, "2026-12-20T08:03:00Z"),
            sys(2, "2026-12-20T08:01:00Z"),
            sys(3, "2026-12-20T08:03:00Z"),
        ]);
        let keys: Vec<&str> = tracker
            .pending()
            .iter()
            .map(|item| item.key.as_str())
            .collect();
        assert_eq!(keys, vec!["sys-2", "sys-3"]);
    }

    #[test]
    fn reconcile_removes_cleared_items_without_readding_seen() {
        let mut tracker = NotificationTracker::new();
        tracker.observe_system(&[sys(1, "2026-12-20T08:00:00Z")]);
        tracker.observe_system(&[
            sys(1, "2026-12-20T08:00:00Z"),
            sys(2, "2026-12-20T08:01:00Z"),
            sys(3, "2026-12-20T08:02:00Z"),
        ]);
        // 用户清除了 2，队列中移除 2；之后即使 2 再被读到也不重弹（已见）。
        assert!(tracker.observe_system(&[
            sys(1, "2026-12-20T08:00:00Z"),
            sys(3, "2026-12-20T08:02:00Z"),
        ]));
        let keys: Vec<&str> = tracker
            .pending()
            .iter()
            .map(|item| item.key.as_str())
            .collect();
        assert_eq!(keys, vec!["sys-3"]);
    }

    #[test]
    fn queue_cap_keeps_newest_six() {
        let mut tracker = NotificationTracker::new();
        tracker.observe_taskdock(&[]);
        let mut items = Vec::new();
        for index in 0..8 {
            items.push(td(
                &format!("n{index}"),
                "reminder",
                &format!("2026-12-20T09:0{index}:00Z"),
            ));
        }
        assert!(tracker.observe_taskdock(&items));
        let keys: Vec<&str> = tracker
            .pending()
            .iter()
            .map(|item| item.key.as_str())
            .collect();
        assert_eq!(
            keys,
            vec!["td-n2", "td-n3", "td-n4", "td-n5", "td-n6", "td-n7"]
        );
    }

    #[test]
    fn native_preview_ignores_current_and_does_not_replay_after_exit() {
        let mut tracker = NotificationTracker::new();
        tracker.observe_system(&[]);
        tracker.observe_taskdock(&[]);
        assert!(tracker.observe_system(&[sys(1, "2026-12-20T08:01:00Z")]));
        assert!(tracker.observe_taskdock(&[td("a", "focus", "2026-12-20T08:02:00Z")]));
        assert_eq!(tracker.pending().len(), 2);

        // 预览期间出现新通知：只记已见并清队列。
        assert!(tracker.ignore_system(&[
            sys(1, "2026-12-20T08:01:00Z"),
            sys(2, "2026-12-20T08:03:00Z"),
        ]));
        assert!(tracker.ignore_taskdock(&[
            td("a", "focus", "2026-12-20T08:02:00Z"),
            td("b", "focus", "2026-12-20T08:04:00Z"),
        ]));
        assert!(tracker.pending().is_empty());

        // 退出预览后同样的列表不补弹；预览之后真正新增的才弹。
        assert!(!tracker.observe_system(&[
            sys(1, "2026-12-20T08:01:00Z"),
            sys(2, "2026-12-20T08:03:00Z"),
        ]));
        assert!(!tracker.observe_taskdock(&[
            td("a", "focus", "2026-12-20T08:02:00Z"),
            td("b", "focus", "2026-12-20T08:04:00Z"),
        ]));
        assert!(tracker.observe_system(&[
            sys(1, "2026-12-20T08:01:00Z"),
            sys(2, "2026-12-20T08:03:00Z"),
            sys(3, "2026-12-20T08:05:00Z"),
        ]));
        assert_eq!(tracker.pending()[0].key, "sys-3");
    }

    #[test]
    fn remove_and_clear_only_touch_pending_queue() {
        let mut tracker = NotificationTracker::new();
        tracker.observe_system(&[]);
        tracker.observe_system(&[
            sys(1, "2026-12-20T08:01:00Z"),
            sys(2, "2026-12-20T08:02:00Z"),
        ]);
        assert!(tracker.has_pending("sys-1"));
        assert!(tracker.remove("sys-1"));
        assert!(!tracker.has_pending("sys-1"));
        assert!(!tracker.remove("sys-1"));
        assert!(tracker.clear());
        assert!(tracker.pending().is_empty());
        assert!(!tracker.clear());
    }
}
