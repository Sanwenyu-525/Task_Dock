//! SQLite 连接管理、迁移与设置存储。
pub mod models;
pub use models::*;

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;

use rusqlite::{Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// 读连接池大小：WAL 下多个只读连接可与单写连接并行，降低快照/历史查询的互斥等待。
const READ_POOL_SIZE: usize = 3;

/// 迁移列表：按顺序应用，版本号 = PRAGMA user_version。
pub(crate) const MIGRATIONS: &[(i64, &str)] = &[
    (
        1,
        r#"
CREATE TABLE tasks (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 0 AND 3),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed')),
  category TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  due_at TEXT,
  remind_at TEXT,
  advance_minutes INTEGER NOT NULL DEFAULT 0,
  recurrence_rule_id TEXT REFERENCES recurrence_rules(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX idx_tasks_status_due ON tasks(status, due_at);

CREATE TABLE recurrence_rules (
  id TEXT PRIMARY KEY NOT NULL,
  freq TEXT NOT NULL CHECK (freq IN ('daily','weekly','monthly')),
  interval INTEGER NOT NULL DEFAULT 1 CHECK (interval >= 1),
  by_weekday TEXT NOT NULL DEFAULT '[]',
  by_monthday INTEGER,
  until TEXT,
  anchor TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE task_reminders (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  remind_at TEXT NOT NULL,
  occurrence TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'due' CHECK (kind IN ('due','advance','custom')),
  fired INTEGER NOT NULL DEFAULT 0,
  fired_at TEXT,
  UNIQUE (task_id, occurrence)
);
CREATE INDEX idx_reminders_pending ON task_reminders(fired, remind_at);

CREATE TABLE task_categories (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL DEFAULT '#6366f1',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE agent_sources (
  id TEXT PRIMARY KEY NOT NULL,
  display_name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'manual',
  enabled INTEGER NOT NULL DEFAULT 1,
  verified INTEGER NOT NULL DEFAULT 0,
  homepage TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  config TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE agent_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES agent_sources(id),
  external_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'idle',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_run_id TEXT,
  UNIQUE (source_id, external_id)
);
CREATE INDEX idx_sessions_status ON agent_sessions(status, last_seen_at);

CREATE TABLE agent_runs (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  external_run_id TEXT,
  task_title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'running',
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ended_at TEXT,
  pending_items TEXT NOT NULL DEFAULT '[]',
  meta TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_runs_status ON agent_runs(status, updated_at);
CREATE UNIQUE INDEX idx_runs_external ON agent_runs(source_id, external_run_id) WHERE external_run_id IS NOT NULL;

CREATE TABLE agent_events (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL,
  session_external_id TEXT NOT NULL,
  run_external_id TEXT,
  event_type TEXT NOT NULL DEFAULT 'status',
  state TEXT NOT NULL,
  message TEXT,
  received_at TEXT NOT NULL
);
CREATE INDEX idx_events_received ON agent_events(received_at);

CREATE TABLE task_agent_links (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  session_external_id TEXT NOT NULL,
  run_external_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_links_task ON task_agent_links(task_id);

CREATE TABLE notification_history (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  ref_type TEXT,
  ref_id TEXT,
  occurrence TEXT,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (kind, ref_id, occurrence)
);
CREATE INDEX idx_notifications_created ON notification_history(created_at);

CREATE TABLE application_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
"#,
    ),
    (
        2,
        r#"
-- v2（Task Dock 0.2）：Agent 分层模型 + 事件扩展 + 动态来源。

-- 实例层：同一 Agent 的多个安装/进程实例分开记录。
CREATE TABLE agent_instances (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES agent_sources(id) ON DELETE CASCADE,
  instance_key TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  exe_path TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}',
  UNIQUE (source_id, instance_key)
);

-- P0 修复：缺失的 run_id 曾被写成空字符串，与部分唯一索引
-- idx_runs_external(source_id, external_run_id) 冲突（两个无 run_id 的会话必然撞索引）。
-- 统一修复为 NULL（NULL 不参与部分唯一索引）。
UPDATE agent_runs SET external_run_id = NULL WHERE external_run_id = '';

ALTER TABLE agent_runs ADD COLUMN instance_id TEXT;
ALTER TABLE agent_runs ADD COLUMN parent_run_id TEXT;
CREATE INDEX idx_runs_session ON agent_runs(session_id, updated_at);

ALTER TABLE agent_sessions ADD COLUMN instance_id TEXT;

-- 事件模型扩展（对应 Agent→Instance→Session→Run→Event 分层）。
ALTER TABLE agent_events ADD COLUMN schema_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE agent_events ADD COLUMN event_id TEXT;
ALTER TABLE agent_events ADD COLUMN instance_id TEXT;
ALTER TABLE agent_events ADD COLUMN parent_run_id TEXT;
ALTER TABLE agent_events ADD COLUMN occurred_at TEXT;
ALTER TABLE agent_events ADD COLUMN transport TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE agent_events ADD COLUMN evidence_type TEXT NOT NULL DEFAULT 'observed';
ALTER TABLE agent_events ADD COLUMN confidence REAL NOT NULL DEFAULT 1.0;
ALTER TABLE agent_events ADD COLUMN dedupe_key TEXT;
-- 普通 UNIQUE 索引（SQLite 中多个 NULL 互不冲突，且 ON CONFLICT(dedupe_key) 可直接匹配）
CREATE UNIQUE INDEX idx_events_dedupe ON agent_events(dedupe_key);

-- 动态来源注册。
ALTER TABLE agent_sources ADD COLUMN adapter TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_sources ADD COLUMN icon TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_sources ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_sources ADD COLUMN last_event_at TEXT;

-- P1-5 修复：v0.1 把 codex 预置为 verified=1 但从未真实联调。
-- verified 从此只代表「已收到该来源的真实事件」，一律重置，由真实事件到达时再置位。
UPDATE agent_sources SET verified = 0;

INSERT OR IGNORE INTO agent_sources
  (id, display_name, kind, enabled, verified, homepage, note, config, adapter, created_at, updated_at)
VALUES
  ('mock', 'Mock 模拟器', 'mock', 1, 0, '', '内置模拟适配器：仅手动触发（UI 明确标注「模拟」，不作为真实接入证据）', '{}', 'mock', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('codex', 'Codex', 'transport', 1, 0, 'https://github.com/openai/codex', 'OpenAI Codex CLI/App：通过 ~/.codex/hooks.json 生命周期钩子上报', '{}', 'codex', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('trae', 'Trae', 'transport', 1, 0, 'https://docs.trae.ai/ide/hook-configuration-reference', 'Trae IDE：通过 ~/.trae/hooks.json（国际版）与 ~/.trae-cn/hooks.json（CN 版）上报', '{}', 'trae', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('workbuddy', 'WorkBuddy', 'transport', 1, 0, 'https://www.workbuddy.ai/docs/zh/cli/hooks', 'WorkBuddy / CodeBuddy：settings.json hooks（安装后需在 CLI /hooks 面板确认生效）', '{}', 'workbuddy', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('qoder', 'Qoder', 'transport', 1, 0, 'https://docs.qoder.cn/qoder/hooks', 'Qoder：~/.qoder/settings.json hooks（与 CLI 兼容，支持 PermissionRequest）', '{}', 'qoder', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('deepseek-harness', 'DeepSeek Harness', 'plugin', 1, 0, 'https://github.com/libukai/awesome-deepseek-harness', 'DSH：~/.dsh/plugins/ 宿主插件桥接（agent/status 等事件）', '{}', 'dsh', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('opencode', 'OpenCode', 'plugin', 1, 0, 'https://opencode.ai/docs/plugins', 'OpenCode：~/.config/opencode/plugins/ TS 插件桥接（session.idle 等事件）', '{}', 'opencode', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('zcode', 'ZCode', 'discovery', 1, 0, '', 'ZCode：插件市场机制提供 hooks；当前支持安装发现与进程识别，事件桥接待验证', '{}', 'zcode', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('bridge', '通用桥接', 'manual', 1, 0, '', '任意 Agent 通用接入：HTTP /api/v1/events 或文件投递，source_id=bridge', '{}', 'bridge', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- 既有 v0.1 来源补 adapter 标注（qoder/workbuddy 在 v0.1 为 stub，现已有官方接入方式）。
UPDATE agent_sources SET adapter = 'codex', kind = 'transport' WHERE id = 'codex';
UPDATE agent_sources SET adapter = 'qoder', kind = 'transport',
  homepage = 'https://docs.qoder.cn/qoder/hooks',
  note = 'Qoder：~/.qoder/settings.json hooks（与 CLI 兼容，支持 PermissionRequest）' WHERE id = 'qoder';
UPDATE agent_sources SET adapter = 'workbuddy', kind = 'transport',
  homepage = 'https://www.workbuddy.ai/docs/zh/cli/hooks',
  note = 'WorkBuddy / CodeBuddy：settings.json hooks（安装后需在 CLI /hooks 面板确认生效）' WHERE id = 'workbuddy';
UPDATE agent_sources SET adapter = 'mock', kind = 'mock' WHERE id = 'mock';
"#,
    ),
    (
        3,
        r#"
-- v3（Task Dock 0.3 修复版）：接入验证分层。
-- verified 收敛语义为 natural_session_verified：只有「真实通道 + 非自测会话」的事件才置位；
-- 新增 transport_verified：传输通道自身打通（Hook 自测事件即可证明通道可用，但不代表真实会话）。
ALTER TABLE agent_sources ADD COLUMN transport_verified INTEGER NOT NULL DEFAULT 0;
"#,
    ),
    (
        4,
        r#"
-- v4（Task Dock 0.4）：统一导航系统。
-- navigation_targets 是用户确认过的可信启动配置（跳转一律读库重校验，不信任前端透传路径）；
-- task_navigation_targets 让普通任务可关联任意导航目标（应用/网址/文件/目录/Agent 会话），
-- 与既有 task_agent_links 并存互补，旧表与历史数据不动。

CREATE TABLE navigation_targets (
  id TEXT PRIMARY KEY NOT NULL,
  display_name TEXT NOT NULL,
  -- application | url | file | directory | agent_session
  target_type TEXT NOT NULL CHECK (target_type IN ('application','url','file','directory','agent_session')),
  -- 稳定应用身份：exe 绝对路径（小写）/ UWP AUMID / url 本身 / 路径本身，用于去重与重解析
  app_key TEXT NOT NULL DEFAULT '',
  exe_path TEXT NOT NULL DEFAULT '',
  launch_args TEXT NOT NULL DEFAULT '',
  working_dir TEXT NOT NULL DEFAULT '',
  -- UWP / MSIX 启动身份（shell:AppsFolder\<AUMID>）
  app_user_model_id TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL DEFAULT '',
  agent_source_id TEXT NOT NULL DEFAULT '',
  agent_session_id TEXT NOT NULL DEFAULT '',
  -- 窗口匹配提示（标题子串，如「微信」；用于 exe 不可判定时的窗口定位）
  window_title_hint TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  favorite INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  use_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_nav_targets_app ON navigation_targets(app_key);
CREATE INDEX idx_nav_targets_type ON navigation_targets(target_type);

CREATE TABLE task_navigation_targets (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  target_id TEXT NOT NULL REFERENCES navigation_targets(id) ON DELETE CASCADE,
  display_order INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0,
  -- default（按全局偏好）| focus_or_launch | launch | resume_session | open
  launch_behavior TEXT NOT NULL DEFAULT 'default' CHECK (launch_behavior IN ('default','focus_or_launch','launch','resume_session','open')),
  created_at TEXT NOT NULL,
  UNIQUE (task_id, target_id)
);
CREATE INDEX idx_task_nav_targets ON task_navigation_targets(task_id);

-- 导航执行流水（失败记录供「应用管理」回看）
CREATE TABLE navigation_log (
  id TEXT PRIMARY KEY NOT NULL,
  target_id TEXT NOT NULL DEFAULT '',
  target_name TEXT NOT NULL DEFAULT '',
  requested_action TEXT NOT NULL,
  actual_action TEXT,
  success INTEGER NOT NULL,
  fallback_used INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  verification_level TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_nav_log_created ON navigation_log(created_at);
"#,
    ),
    (
        5,
        r#"
-- v5（Task Dock 0.4 收尾）：task_agent_links 关联所有权语义。
-- origin 区分两类关联，修复「解除导航关联误删用户手工关联」的所有权冲突：
--   user = 用户手工创建（旧版 UI / link_task_agent 命令），任何自动逻辑不得删除；
--   auto = nav link_task 为旧表兼容自动补写的影子记录，随其导航关联一同解除。
-- 旧数据（v0.3 及更早）全部是手工关联，DEFAULT 'user' 保守兼容，绝不误标。
ALTER TABLE task_agent_links ADD COLUMN origin TEXT NOT NULL DEFAULT 'user';

-- 回填：v0.4 开发版 link_task 自动补写的影子记录与导航关联在同一事务写入，
-- created_at 严格相等（同一 now_iso()），且存在同身份的 agent_session 导航目标。
-- 两个条件同时满足才标 auto；用户手工关联不会同时命中（时间戳精度为纳秒级）。
UPDATE task_agent_links SET origin = 'auto'
WHERE origin = 'user'
  AND EXISTS (
    SELECT 1 FROM task_navigation_targets nl
    JOIN navigation_targets t ON t.id = nl.target_id
    WHERE nl.task_id = task_agent_links.task_id
      AND t.target_type = 'agent_session'
      AND t.agent_source_id = task_agent_links.source_id
      AND t.agent_session_id = task_agent_links.session_external_id
      AND nl.created_at = task_agent_links.created_at
  );
"#,
    ),
    (
        6,
        r#"
-- 显式窗口身份属于任务关联，应用目标仍可复用。HWND 不持久化。
ALTER TABLE task_navigation_targets ADD COLUMN window_identity TEXT;
ALTER TABLE task_navigation_targets ADD COLUMN window_fallback TEXT NOT NULL DEFAULT 'reselect'
  CHECK (window_fallback IN ('reselect', 'focus_app', 'launch'));
"#,
    ),
    (
        7,
        r#"
-- v7（Task Dock 0.5）：智能剪贴板。
-- 图片/缩略图落文件（clipboard_assets 记录引用），文字与元数据入库；
-- 分组、组内排序、任务关联、逐项粘贴审计各有独立表。

CREATE TABLE clipboard_items (
  id TEXT PRIMARY KEY NOT NULL,
  -- text | url | html | image | files
  kind TEXT NOT NULL CHECK (kind IN ('text','url','html','image','files')),
  text TEXT NOT NULL DEFAULT '',
  html TEXT NOT NULL DEFAULT '',
  preview TEXT NOT NULL DEFAULT '',
  content_hash TEXT NOT NULL,
  byte_size INTEGER NOT NULL DEFAULT 0,
  source_app TEXT NOT NULL DEFAULT '',
  source_title TEXT NOT NULL DEFAULT '',
  image_width INTEGER,
  image_height INTEGER,
  file_paths TEXT NOT NULL DEFAULT '[]',
  favorite INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  copy_count INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
-- 同一内容只保留一条；再次复制只更新时间与次数（去重策略的持久化约束）
CREATE UNIQUE INDEX idx_clip_items_hash ON clipboard_items(content_hash);
CREATE INDEX idx_clip_items_seen ON clipboard_items(last_seen_at DESC);
CREATE INDEX idx_clip_items_kind ON clipboard_items(kind, last_seen_at DESC);
CREATE INDEX idx_clip_items_fav ON clipboard_items(favorite, last_seen_at DESC);

-- 剪贴板资产：图片原始文件与缩略图（磁盘文件，不入库二进制）
CREATE TABLE clipboard_assets (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL REFERENCES clipboard_items(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('image','thumb')),
  -- 相对剪贴板根目录的路径（根目录随应用数据目录迁移，绝对路径不落库）
  path TEXT NOT NULL,
  byte_size INTEGER NOT NULL DEFAULT 0,
  width INTEGER,
  height INTEGER,
  created_at TEXT NOT NULL,
  UNIQUE (item_id, role)
);
CREATE INDEX idx_clip_assets_item ON clipboard_assets(item_id);

CREATE TABLE clipboard_groups (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  -- auto=连续截图自动收集；manual=用户新建
  mode TEXT NOT NULL DEFAULT 'auto' CHECK (mode IN ('auto','manual')),
  -- collecting=收集会话未结束；closed=已结束
  status TEXT NOT NULL DEFAULT 'collecting' CHECK (status IN ('collecting','closed')),
  favorite INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE INDEX idx_clip_groups_status ON clipboard_groups(status, updated_at DESC);

CREATE TABLE clipboard_group_items (
  group_id TEXT NOT NULL REFERENCES clipboard_groups(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES clipboard_items(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  -- auto=分组引擎追加；manual=用户手动加入/拆分/合并
  origin TEXT NOT NULL DEFAULT 'auto' CHECK (origin IN ('auto','manual')),
  added_at TEXT NOT NULL,
  PRIMARY KEY (group_id, item_id)
);
-- 不做 UNIQUE(group_id, position)：重排时中间态必然冲突，排序由事务内重写保证
CREATE INDEX idx_clip_group_pos ON clipboard_group_items(group_id, position);
CREATE INDEX idx_clip_group_item ON clipboard_group_items(item_id);

-- 任务资料关联：任务删除只级联删除关联行，剪贴板内容保留
CREATE TABLE clipboard_task_links (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('item','group')),
  target_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (task_id, target_type, target_id)
);
CREATE INDEX idx_clip_task_links ON clipboard_task_links(task_id);
CREATE INDEX idx_clip_task_target ON clipboard_task_links(target_type, target_id);

-- 逐项粘贴审计：未完成项、目标窗口、验证级别（不做"粘贴成功"的虚假断言）
CREATE TABLE clipboard_paste_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  group_id TEXT NOT NULL DEFAULT '',
  target_title TEXT NOT NULL DEFAULT '',
  target_exe TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  sent INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  message TEXT NOT NULL DEFAULT '',
  remaining_items TEXT NOT NULL DEFAULT '[]',
  restored INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_clip_paste_started ON clipboard_paste_jobs(started_at DESC);
"#,
    ),
    (
        8,
        r#"
-- v8（Task Dock 0.5 性能专项）：事件保留/分页与常用查询索引。
-- 只加索引，不改既有列与数据；可在旧库上重复执行（IF NOT EXISTS）。
CREATE INDEX IF NOT EXISTS idx_events_source_received ON agent_events(source_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_session_received ON agent_events(session_external_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_run ON agent_events(run_external_id);
CREATE INDEX IF NOT EXISTS idx_events_state_received ON agent_events(state, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notification_history(is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_updated ON agent_runs(updated_at);
CREATE INDEX IF NOT EXISTS idx_sessions_last_seen ON agent_sessions(last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_reminders_task ON task_reminders(task_id, fired);
CREATE INDEX IF NOT EXISTS idx_sources_visible ON agent_sources(hidden, enabled);
CREATE INDEX IF NOT EXISTS idx_links_session ON task_agent_links(source_id, session_external_id);
"#,
    ),
    (
        9,
        r#"
-- v9（Task Dock 0.5）：统一任务上下文三张窄表。
-- 工作现场只存元数据（窗口类名/标题/exe、文件路径、网址），不存窗口内容、不截图；
-- 删除任务不销毁现场（降级为手动快照），删除现场级联删除条目与素材关联。

CREATE TABLE workspace_snapshots (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','task')),
  item_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_restored_at TEXT,
  restore_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_ws_snapshots_task ON workspace_snapshots(task_id, updated_at DESC);
CREATE INDEX idx_ws_snapshots_updated ON workspace_snapshots(updated_at DESC);

CREATE TABLE workspace_snapshot_items (
  id TEXT PRIMARY KEY NOT NULL,
  snapshot_id TEXT NOT NULL REFERENCES workspace_snapshots(id) ON DELETE CASCADE,
  display_order INTEGER NOT NULL DEFAULT 0,
  item_kind TEXT NOT NULL CHECK (item_kind IN ('application','url','file','directory','agent_session')),
  display_name TEXT NOT NULL,
  target_id TEXT,
  app_key TEXT NOT NULL DEFAULT '',
  exe_path TEXT NOT NULL DEFAULT '',
  launch_args TEXT NOT NULL DEFAULT '',
  working_dir TEXT NOT NULL DEFAULT '',
  app_user_model_id TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL DEFAULT '',
  agent_source_id TEXT NOT NULL DEFAULT '',
  agent_session_id TEXT NOT NULL DEFAULT '',
  window_title_hint TEXT NOT NULL DEFAULT '',
  window_class TEXT NOT NULL DEFAULT '',
  window_title TEXT NOT NULL DEFAULT '',
  restore_note TEXT NOT NULL DEFAULT '',
  last_result TEXT NOT NULL DEFAULT '',
  last_verification TEXT NOT NULL DEFAULT '',
  last_restored_at TEXT
);
CREATE INDEX idx_ws_items_snapshot ON workspace_snapshot_items(snapshot_id, display_order);

-- 行动中心「已处理」：按事件 id 去重持久化，幂等写入
CREATE TABLE action_acks (
  event_id TEXT PRIMARY KEY NOT NULL,
  acked_at TEXT NOT NULL
);

-- 现场 ↔ 剪贴板素材：只写关联，不复制内容；素材删除即级联删除关联
CREATE TABLE clipboard_snapshot_links (
  id TEXT PRIMARY KEY NOT NULL,
  snapshot_id TEXT NOT NULL REFERENCES workspace_snapshots(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('item','group')),
  target_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (snapshot_id, target_type, target_id)
);
CREATE INDEX idx_clip_snapshot_links ON clipboard_snapshot_links(snapshot_id);
"#,
    ),
    (
        10,
        r#"
-- v10（Task Dock 0.5.1）：事件因果顺序水位。
-- ingest_seq 由服务端受理时分配（客户端不可设置）；agent_runs.last_ingest_seq
-- 记录该轮次已应用的最大序号，旧序号事件只入流水、不覆盖新状态。
-- 默认 0 表示旧数据/旧备份，不参与顺序屏障（保持既有行为）。
ALTER TABLE agent_runs ADD COLUMN last_ingest_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_events ADD COLUMN ingest_seq INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_events_ingest_seq ON agent_events(ingest_seq);
"#,
    ),
    (
        11,
        r#"
-- v11（Task Dock 0.5.1）：轮次已应用事件时间水位。
-- 文件积压、离线 Hook、跨通道延迟会把旧事件排到新事件之后受理；
-- 除受理序号外再用事件时间兜底：比水位更旧的事件只入流水，不回退状态。
-- 空字符串表示旧数据，未建立水位（保持既有行为）。
ALTER TABLE agent_runs ADD COLUMN last_event_at TEXT NOT NULL DEFAULT '';
"#,
    ),
    (
        12,
        r#"
-- v12（Task Dock 0.5.2）：事件来源可信分类与测试数据隔离。
-- category 由服务端来源注册表维护；origin 由摄取入口按「来源类别 + 服务端判定的
-- 传输通道 + 自测会话前缀」确定，客户端载荷无法把测试/压测事件标成真实事件。
-- 默认 'real' 只用于旧数据，随后由 backfill_origin_labels() 修正可证明的测试数据。
ALTER TABLE agent_sources ADD COLUMN category TEXT NOT NULL DEFAULT 'real';
ALTER TABLE agent_events ADD COLUMN origin TEXT NOT NULL DEFAULT 'real';
ALTER TABLE agent_sessions ADD COLUMN origin TEXT NOT NULL DEFAULT 'real';
ALTER TABLE agent_runs ADD COLUMN origin TEXT NOT NULL DEFAULT 'real';
ALTER TABLE agent_instances ADD COLUMN origin TEXT NOT NULL DEFAULT 'real';
ALTER TABLE notification_history ADD COLUMN agent_origin TEXT NOT NULL DEFAULT 'real';

-- 内部压测来源：隐藏、不可在来源列表中选择，事件与真实状态/行动中心/系统通知隔离。
INSERT OR IGNORE INTO agent_sources
  (id, display_name, kind, enabled, verified, homepage, note, config, adapter, icon, hidden, category, created_at, updated_at)
VALUES
  ('bench', '性能基准（内部）', 'benchmark', 1, 0, '',
   '仅用于性能/压力测试：事件与真实 Agent 状态、行动中心、系统通知隔离，可在数据审计中单独清理',
   '{}', 'benchmark', '', 1, 'benchmark',
   strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'));
UPDATE agent_sources SET category = 'mock' WHERE kind = 'mock' OR id = 'mock';

CREATE INDEX IF NOT EXISTS idx_sources_category ON agent_sources(category);
CREATE INDEX IF NOT EXISTS idx_events_origin_received ON agent_events(origin, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_run_latest ON agent_events(source_id, run_external_id, ingest_seq DESC);
CREATE INDEX IF NOT EXISTS idx_runs_origin_status ON agent_runs(origin, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_origin_updated ON agent_runs(origin, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_origin_last ON agent_sessions(origin, last_seen_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_instances_origin_last ON agent_instances(origin, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_origin_created ON notification_history(agent_origin, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_unread_origin ON notification_history(is_read, agent_origin, created_at DESC);
"#,
    ),
    (
        13,
        r#"
-- v13（Task Dock 0.5.2）：历史 keyset 分页索引。
-- 历史时间轴按 (received_at/created_at DESC, id DESC) 翻页，并要求来源/时间筛选
-- 与游标使用同一口径；复合索引避免深页排序、以及"筛选后翻页"退化为全表扫描。
CREATE INDEX IF NOT EXISTS idx_events_origin_received_id
  ON agent_events(origin, received_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_events_origin_source_received_id
  ON agent_events(origin, source_id, received_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_origin_created_id
  ON notification_history(agent_origin, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_origin_kind_created_id
  ON notification_history(agent_origin, kind, created_at DESC, id DESC);
"#,
    ),
    (
        14,
        r#"
-- v14（Task Dock 0.5.3）：DSH 宿主插件机制修正。
-- ~/.dsh/plugins/ 只是客户端插件位；宿主插件必须以 profile bundle 形式安装
-- （package.json 声明 dsh.bundle.patch + 登记进 profile 的 dsh.profile.bundles）。
-- 来源说明同步为真实机制，避免用户误以为「放进 plugins 目录即生效」。
UPDATE agent_sources
SET note = 'DSH：宿主插件须以 profile bundle 安装（~/.dsh/profiles/<profile>/node_modules + dsh.profile.bundles），桥接 agent/status 等事件',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE id = 'deepseek-harness';
"#,
    ),
    (
        15,
        r#"
-- v15（Task Dock 0.7）：剪贴板条目标题（自动生成 + 手动覆盖）。
-- title：自动标题 ≤30 字符（engine::make_title 本地规则）；手动标题 ≤80 字符。
-- title_source：none（旧记录，未生成）/ auto（采集时生成）/ manual（用户编辑）。
-- 标题不参与去重哈希（content_hash 不变）；旧记录 title='' 由前端回退到 preview 展示。
ALTER TABLE clipboard_items ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE clipboard_items ADD COLUMN title_source TEXT NOT NULL DEFAULT 'none';
"#,
    ),
    (
        16,
        r#"
-- v16（Task Dock 0.7）：剪贴板来源识别方式。
-- owner：GetClipboardOwner() 记录的系统所有者窗口（不保证是实际复制者）；
-- foreground：只能拿前台窗口，属于推断；unknown：连进程都认不出。
-- 旧记录保持 ''（未记录），界面不得声称任何一方的准确性。
ALTER TABLE clipboard_items ADD COLUMN source_kind TEXT NOT NULL DEFAULT ''
  CHECK (source_kind IN ('', 'owner', 'foreground', 'unknown'));
"#,
    ),
    (
        17,
        r#"
-- v17（Task Dock 0.7）：全局快速捕获（收集箱 + 草稿）。
-- client_id 由前端生成并加唯一索引，配合单事务实现幂等提交：
-- 同一 client_id 重复提交只返回已有记录，不重复建任务。
-- kind：task（建任务，解析时间）/ todo（建任务，仅标题）/ idea / text / link（只进收集箱）。
-- status：inbox 待处理 / handled 已处理 / converted 已转任务（task_id 指向 tasks.id）。
-- 正文只存库，不写日志；错误信息也不回显正文。
CREATE TABLE quick_capture_items (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('task', 'idea', 'text', 'todo', 'link')),
  content TEXT NOT NULL,
  url TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'inbox' CHECK (status IN ('inbox', 'handled', 'converted')),
  task_id TEXT,
  source TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_quick_capture_client ON quick_capture_items(client_id);
CREATE INDEX idx_quick_capture_status_created ON quick_capture_items(status, created_at);
CREATE INDEX idx_quick_capture_task ON quick_capture_items(task_id);
-- 单行草稿（id 恒为 'active'）：前端防抖写入、重启恢复；提交成功在事务内清空。
CREATE TABLE quick_capture_draft (
  id TEXT PRIMARY KEY NOT NULL CHECK (id = 'active'),
  kind TEXT NOT NULL CHECK (kind IN ('task', 'idea', 'text', 'todo', 'link')),
  content TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
"#,
    ),
    (
        18,
        r#"
-- v18（Task Dock 0.7）：规划中心 —— 用户自建的多项目功能规划与进度记录。
-- 与内置 Task Dock 路线图（featureCatalog.ts 静态目录）严格分离：
-- 内置目录不迁移、不可被用户编辑覆盖；本组表只存「我的项目」。
-- 所有主键为应用生成的 UUID；更新时间由命令层维护；
-- 删除行为：项目级联删除里程碑/功能/步骤/历史，里程碑删除把功能关联置空，
-- 功能删除级联其步骤与历史（不留悬挂引用）。
CREATE TABLE planning_projects (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  -- 项目状态（与归档相互独立）：planning 规划中 / in_progress 进行中 /
  -- paused 已暂停 / completed 已完成
  status TEXT NOT NULL DEFAULT 'planning' CHECK (status IN ('planning','in_progress','paused','completed')),
  archived INTEGER NOT NULL DEFAULT 0,
  target_date TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_planning_projects_sort ON planning_projects(archived, sort_order, created_at);

CREATE TABLE planning_milestones (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES planning_projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  target_date TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_planning_milestones_project ON planning_milestones(project_id, sort_order);

CREATE TABLE planning_features (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES planning_projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  -- 状态与进度相互独立：不由步骤完成率推断（5/5 但仍处于 review 是合法状态）
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','in_progress','review','completed','blocked','paused')),
  priority TEXT NOT NULL DEFAULT 'P1' CHECK (priority IN ('P0','P1','P2')),
  milestone_id TEXT REFERENCES planning_milestones(id) ON DELETE SET NULL,
  target_date TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX idx_planning_features_project ON planning_features(project_id, sort_order);
CREATE INDEX idx_planning_features_status ON planning_features(project_id, status);
CREATE INDEX idx_planning_features_milestone ON planning_features(milestone_id);

CREATE TABLE planning_feature_steps (
  id TEXT PRIMARY KEY NOT NULL,
  feature_id TEXT NOT NULL REFERENCES planning_features(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX idx_planning_steps_feature ON planning_feature_steps(feature_id, sort_order);

-- 开发进度历史，三类记录显式区分：
-- note：用户主动提交的开发日志；status_change：功能状态变化（同一事务写入）；
-- step_done：开发步骤勾选/重开事件。
-- 不自动根据 Agent 状态写入，不凭日志内容推断进度。
CREATE TABLE planning_activity (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES planning_projects(id) ON DELETE CASCADE,
  feature_id TEXT REFERENCES planning_features(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('note','status_change','step_done')),
  old_status TEXT,
  new_status TEXT,
  message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_planning_activity_project ON planning_activity(project_id, created_at);
CREATE INDEX idx_planning_activity_feature ON planning_activity(feature_id, created_at);
"#,
    ),
    (
        19,
        r#"
-- v19（Task Dock 0.7）：规划功能增加可选的验收标准文本。
-- 与开发步骤严格分离：steps 是可勾选的开发拆解，验收标准是交付判据；
-- 空串表示尚未填写（UI 不得用步骤冒充验收标准或生成占位条目）。
ALTER TABLE planning_features ADD COLUMN acceptance_criteria TEXT NOT NULL DEFAULT '';
"#,
    ),
    (
        20,
        r#"
-- v20（Task Dock 0.7）：智能日程提醒 2.0 —— 重复规则扩展。
-- 每月第 N 个星期X（1..=5）/ 每月最后一个星期X / 每月最后一个工作日：
-- by_setpos 与既有 by_weekday 组合表达；「最后一个工作日」= by_weekday=[1..5] + by_setpos=-1
-- （自然周工作日语义，不接节假日 API）。旧数据该列为 NULL → 旧行为完全不变；
-- 备份/恢复按行原样搬运，旧程序读到非 NULL 值会忽略该列（SELECT 未引用）不受影响。
ALTER TABLE recurrence_rules ADD COLUMN by_setpos INTEGER;
"#,
    ),
    (
        21,
        r#"
-- v21：通用 Agent 覆盖扩展。
-- 新增来源只登记「已核实形态」：Claude Code / Cursor / Gemini CLI 使用官方 Hooks；
-- 其余产品当前只有安装/运行发现，kind='discovery'，不写配置、不共用其他产品事件表。
-- 使用 INSERT OR IGNORE：不覆盖用户已启用/已验证/已配置的来源状态。
INSERT OR IGNORE INTO agent_sources
  (id, display_name, kind, enabled, verified, homepage, note, config, adapter, created_at, updated_at)
VALUES
  ('claude-code', 'Claude Code', 'transport', 1, 0, 'https://code.claude.com/docs/en/hooks', 'Claude Code CLI：~/.claude/settings.json 官方 Hooks', '{}', 'claude-code', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('cursor', 'Cursor', 'transport', 1, 0, 'https://cursor.com/docs/hooks', 'Cursor：用户级 ~/.cursor/hooks.json 官方 Hooks', '{}', 'cursor', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('gemini-cli', 'Gemini CLI', 'transport', 1, 0, 'https://geminicli.com/docs/hooks', 'Gemini CLI：~/.gemini/settings.json 官方 Hooks', '{}', 'gemini-cli', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('windsurf', 'Windsurf / Cascade', 'discovery', 1, 0, 'https://docs.windsurf.com/windsurf/cascade/cascade', '仅安装/运行发现；官方事件接口未核实', '{}', 'windsurf', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('cline', 'Cline', 'discovery', 1, 0, 'https://cline.bot', 'VS Code 扩展安装发现；事件走 bridge 通用通道', '{}', 'cline', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('roo-code', 'Roo Code', 'discovery', 1, 0, 'https://roocode.com', 'VS Code 扩展安装发现；事件走 bridge 通用通道', '{}', 'roo-code', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('copilot', 'GitHub Copilot', 'discovery', 1, 0, 'https://github.com/github/copilot-cli', 'Copilot CLI / IDE 安装与运行发现；事件走 bridge 通用通道', '{}', 'copilot', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('antigravity', 'Google Antigravity', 'discovery', 1, 0, 'https://antigravity.google', '安装/运行发现；官方事件接口未核实', '{}', 'antigravity', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('kiro', 'Kiro', 'discovery', 1, 0, 'https://kiro.dev', '安装/运行发现；事件走 bridge 通用通道', '{}', 'kiro', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('continue', 'Continue', 'discovery', 1, 0, 'https://docs.continue.dev', 'VS Code 扩展安装发现；事件走 bridge 通用通道', '{}', 'continue', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('aider', 'Aider', 'discovery', 1, 0, 'https://aider.chat/docs/', 'CLI 安装/运行发现；事件走 bridge 通用通道', '{}', 'aider', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('augment', 'Augment', 'discovery', 1, 0, 'https://www.augmentcode.com', '扩展/CLI 安装发现；事件走 bridge 通用通道', '{}', 'augment', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('openhands', 'OpenHands', 'discovery', 1, 0, 'https://docs.all-hands.dev', '安装/运行发现；事件走 bridge 通用通道', '{}', 'openhands', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('openclaw', 'OpenClaw', 'discovery', 1, 0, '', '安装/运行发现；官方事件接口未核实', '{}', 'openclaw', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'));
"#,
    ),
    (
        22,
        r#"
-- v22（Task Dock 0.8）：文件暂存架 —— 用户主动收纳的临时资料区。
-- 与剪贴板的边界：剪贴板被动记录复制历史；暂存架由用户主动添加/整理/清理。
-- 资产策略：不共享 clipboard_assets（其删除按路径反查、无跨模块引用计数，
-- 直接共享必须改动剪贴板清理策略，风险不可接受）。暂存架托管副本写入
-- 独立目录 data_dir/shelf/（files|images|thumbs），两边删除与备份互不影响；
-- 「从剪贴板添加」复制字节生成独立副本，剪贴板历史清空不影响暂存架。

-- 分组：三个内置分组随迁移种子化；用户自定义分组运行时创建。
-- 删除分组不删条目（外键 SET NULL 后由命令层归位到默认分组）。
CREATE TABLE shelf_groups (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  builtin INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
INSERT INTO shelf_groups (id, name, builtin, sort_order, created_at) VALUES
  ('shelf-default', '默认暂存', 1, 0, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('shelf-work', '工作资料', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('shelf-images', '图片截图', 1, 2, strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- 条目主表。
-- kind：内容类型（image 一定可出缩略图；folder 只支持引用模式；link/text 无文件）。
-- storage_mode：reference=只存原始路径引用（不复制、删除记录不删原文件）；
--               managed=托管副本（Task Dock 拥有，位于 shelf 目录内）；
--               link=网页链接（无文件语义）。
-- original_path：引用模式的原文件路径（已规范化）；托管模式记录来源路径（可空）。
-- managed_path：托管文件相对 shelf 根目录的路径（仅 files|images|thumbs 前缀，
--               文件名由后端生成 uuid，绝不接受前端传入的路径成分）。
-- content：link=URL（≤2048）；text=正文片段（≤512KB）；其余 NULL。
-- exists_state：最近一次存在性检查结果（ok/missing/unknown），列表不实时探测。
-- scene_id：为场景工作区预留的软关联（无外键），接口稳定前恒为 NULL。
CREATE TABLE shelf_items (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('file','folder','image','link','text')),
  display_name TEXT NOT NULL,
  source_kind TEXT NOT NULL DEFAULT 'manual' CHECK (source_kind IN ('manual','picker','drag','clipboard','url')),
  storage_mode TEXT NOT NULL CHECK (storage_mode IN ('reference','managed','link')),
  original_path TEXT,
  managed_path TEXT,
  content TEXT,
  byte_size INTEGER NOT NULL DEFAULT 0,
  file_ext TEXT,
  favorite INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  exists_state TEXT NOT NULL DEFAULT 'ok' CHECK (exists_state IN ('ok','missing','unknown')),
  group_id TEXT REFERENCES shelf_groups(id) ON DELETE SET NULL,
  scene_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  expire_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_shelf_items_created ON shelf_items(created_at DESC);
CREATE INDEX idx_shelf_items_group ON shelf_items(group_id);
CREATE INDEX idx_shelf_items_kind ON shelf_items(kind);
CREATE INDEX idx_shelf_items_expire ON shelf_items(expire_at) WHERE expire_at IS NOT NULL;

-- 任务关联：复用 tasks 主键；任务删除只级联删关联行，暂存条目保留。
-- 主键 (task_id, item_id) 天然防重复关联。
CREATE TABLE shelf_task_links (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES shelf_items(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (task_id, item_id)
);
CREATE INDEX idx_shelf_task_links_item ON shelf_task_links(item_id);
"#,
    ),
    (
        23,
        r#"
-- v23（Task Dock 0.9）：一键工作流 —— 用户编排的白名单动作序列（v1）。
-- 步骤类型白名单（workflow_steps.step_type CHECK 强约束）：
--   open_app / open_url / open_path = 复用统一导航 nav_navigate（目标引用
--     navigation_targets.id，执行时后端重新校验，前端不能透传路径）；
--   create_task = 复用任务创建 API（title/description/priority/提醒）；
--   enter_scene = 场景工作区步骤（模块尚未集成，校验层拒绝执行，仅保留类型）；
--   restore_workspace = 显式选择已有快照，走工作现场恢复门禁。
-- 不支持任意 Shell / PowerShell / 脚本下载执行（安全红线）。

-- 工作流定义。enabled=false 时不可运行；sort_order 控制卡片顺序；
-- last_run_at 仅作展示冗余，权威数据在 workflow_runs。
CREATE TABLE workflows (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_run_at TEXT
);

-- 步骤编排。params 为 JSON，按 step_type 结构化校验（保存与执行双重校验）；
-- enabled=false 的步骤运行时记为 skipped；on_error 控制失败后停止或继续。
CREATE TABLE workflow_steps (
  id TEXT PRIMARY KEY NOT NULL,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  step_type TEXT NOT NULL CHECK (step_type IN
    ('open_app','open_url','open_path','create_task','enter_scene','restore_workspace')),
  params TEXT NOT NULL DEFAULT '{}',
  display_order INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  on_error TEXT NOT NULL DEFAULT 'stop' CHECK (on_error IN ('stop','continue')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_workflow_steps_wf ON workflow_steps(workflow_id, display_order);

-- 运行记录。status 只存稳定态（running/paused/completed/failed/cancelled/interrupted）；
-- pausing/cancelling 过渡态仅存在于内存与事件流，崩溃后恢复不会误标。
-- interrupted = 应用异常退出时未结束的运行，恢复后绝不自动重放副作用步骤。
CREATE TABLE workflow_runs (
  id TEXT PRIMARY KEY NOT NULL,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  workflow_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN
    ('running','paused','completed','failed','cancelled','interrupted')),
  current_step_index INTEGER NOT NULL DEFAULT 0,
  total_steps INTEGER NOT NULL DEFAULT 0,
  completed_steps INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  error TEXT
);
CREATE INDEX idx_workflow_runs_wf ON workflow_runs(workflow_id, started_at DESC);

-- 逐步骤执行回执。operation_id 在执行副作用前持久化（幂等审计依据）；
-- result 为 JSON 摘要（如 create_task 的 task_id、导航的 verification_level），
-- 不含文件路径正文等隐私内容。
CREATE TABLE workflow_run_steps (
  id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  step_id TEXT NOT NULL,
  step_type TEXT NOT NULL,
  display_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
    ('pending','running','succeeded','skipped','failed','cancelled')),
  detail TEXT NOT NULL DEFAULT '',
  result TEXT,
  started_at TEXT,
  finished_at TEXT,
  operation_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_workflow_run_steps_run ON workflow_run_steps(run_id, display_order);
"#,
    ),
    (
        24,
        r#"
-- v24（Task Dock 0.9）：任务统计（tasks.stats-trends）完成事件表。
-- 只新增表与索引，不改既有表结构；旧数据库升级后表为空，由下方回填补齐可还原的事实。
-- 回填边界：只回填 tasks 中仍然存在的真实 completed_at（普通任务）；重复任务的历史完成期次
--           在升级前没有持久化，无法还原，禁止伪造。

CREATE TABLE task_completion_events (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  -- 真实完成时间（UTC ISO8601），与 tasks.completed_at 同源
  completed_at TEXT NOT NULL,
  -- 完成时该期任务的截止时间快照（可为空：无截止任务）
  due_at TEXT,
  -- 完成时的分类 / 优先级快照，避免任务后续改名导致历史分布漂移
  category TEXT NOT NULL DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 2,
  -- user = 用户实际勾选完成（含重复任务每一期）；backfill = 升级时按既有 completed_at 回填
  origin TEXT NOT NULL DEFAULT 'user' CHECK (origin IN ('user','backfill')),
  -- once = 普通任务；recurring = 重复任务的某一期
  kind TEXT NOT NULL DEFAULT 'once' CHECK (kind IN ('once','recurring')),
  created_at TEXT NOT NULL
);

-- 统计按完成时间范围查询；按到期时间反查历史期次；按任务反查用于撤销完成
CREATE INDEX idx_task_completion_at ON task_completion_events(completed_at);
CREATE INDEX idx_task_completion_due ON task_completion_events(due_at);
CREATE INDEX idx_task_completion_task ON task_completion_events(task_id, completed_at);

-- 为「本期到期任务」查询补充 due_at 索引（既有 idx_tasks_status_due 以 status 开头，
-- 单独按 due_at 范围过滤无法高效利用；只新增索引，不改表）。
CREATE INDEX idx_tasks_due_at ON tasks(due_at);

-- 回填：仅使用真实存在的 completed_at，不推断历史。
INSERT INTO task_completion_events
  (id, task_id, completed_at, due_at, category, priority, origin, kind, created_at)
SELECT
  lower(hex(randomblob(16))),
  id,
  completed_at,
  due_at,
  category,
  priority,
  'backfill',
  'once',
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM tasks
WHERE status = 'completed' AND completed_at IS NOT NULL;
"#,
    ),
    (
        25,
        // 快速笔记（core.quick-notes）：纯新增表与索引，无列变更。
        // 旧数据库升级即建表；旧备份无 notes 段时恢复后为空表。
        crate::notes::schema::NOTES_SCHEMA,
    ),
    (
        26,
        r#"
-- v26：Agent 工作时间统计（只读聚合）所需索引；不新增表、不写回运行状态。
-- 轮次范围查询：origin + started_at 范围（与既有 idx_runs_origin_updated 互补）
CREATE INDEX IF NOT EXISTS idx_runs_origin_started
  ON agent_runs(origin, started_at DESC);

-- 无 run_id 轮次的事件按会话回放：source + session + 受理序号
CREATE INDEX IF NOT EXISTS idx_events_source_session_seq
  ON agent_events(source_id, session_external_id, ingest_seq DESC);
"#,
    ),
    (
        27,
        // 专注与休息（core.focus-timer）：会话历史 + 按本地日期聚合。
        // 无外键：任务被硬删除后仍保留 task_id 与 task_title 快照用于历史展示。
        // 与 `focus::store::FOCUS_SCHEMA_SQL` 等价（该常量同时用于测试初始化）。
        crate::focus::store::FOCUS_SCHEMA_SQL,
    ),
    (
        28,
        r#"
-- v28（七项功能统一集成）：任务完成事件的期次幂等约束。
-- 背景：重复任务的完成是「推进期次 + 写本期事件」两步，v24 只有表没有唯一约束，
-- 并发或异常重试可能产生同一 (task_id, kind, due_at) 的多条事件，导致完成数虚高。
-- 应用层已有 NOT EXISTS 守卫；此处补齐数据库级等价约束（防御迁移回填/备份恢复/
-- 未来写入路径）。due_at 为 NULL 的任务不参与（SQLite 唯一索引不约束 NULL）。

-- 先清理历史重复：同一任务同一期次只保留最早完成时间的一条（幂等、可重复执行）。
DELETE FROM task_completion_events
WHERE due_at IS NOT NULL AND id NOT IN (
  SELECT id FROM (
    SELECT id, ROW_NUMBER() OVER (
      PARTITION BY task_id, kind, due_at
      ORDER BY completed_at ASC, rowid ASC
    ) AS rn
    FROM task_completion_events
    WHERE due_at IS NOT NULL
  ) WHERE rn = 1
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_task_completion_occurrence
  ON task_completion_events(task_id, kind, due_at)
  WHERE due_at IS NOT NULL;
"#,
    ),
    (
        29,
        r#"
-- v29：视觉预设收口（2026-11）。preset 只保留 frosted（默认）| dream-gradient，
-- 历史值 liquid-glass / clear 统一迁移到 frosted。
-- 幂等：仅命中这两个旧值，重复执行不再产生写入；只改 visual_preset 的 value，
-- 不重置 theme / material 等其他设置，不触碰任务 / Agent / 剪贴板数据。
UPDATE application_settings
SET value = '"frosted"'
WHERE key = 'visual_preset'
  AND value IN ('"liquid-glass"', '"clear"');
"#,
    ),
    (
        30,
        r#"
-- v30（剪贴板截图组命名）：记录组名来源，区分自动命名与用户手动命名。
-- auto_source = 由可靠来源标题/关联文本主题生成；auto_time = 时间兜底；
-- manual = 用户手动命名（含全部历史分组，默认值，绝不自动覆盖）。
ALTER TABLE clipboard_groups ADD COLUMN name_source TEXT NOT NULL DEFAULT 'manual'
  CHECK (name_source IN ('manual', 'auto_source', 'auto_time'));
"#,
    ),
    (
        31,
        r#"
-- v31（ZCode 接入）：ZCode 提供用户级配置式 hooks（~/.zcode/cli/config.json 的
-- hooks.events，需 hooks.enabled=true），任务坞改为官方 Hooks 适配器。
-- 仅更新来源元数据；不写入任何 ZCode 配置（安装仍由用户在 Agent 页显式触发）。
UPDATE agent_sources
SET kind = 'transport',
    adapter = 'zcode',
    note = 'ZCode：通过 ~/.zcode/cli/config.json 的 hooks.events 生命周期钩子上报（安装时自动启用 hooks.enabled）',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE id = 'zcode';
"#,
    ),
    (
        32,
        r#"
-- v32（剪贴板 OCR）：新增「自动识别图片文字」设置键，默认关闭。
-- 条件插入：仅当已有剪贴板配置（origin 标记存在）时补键，避免旧库因缺键
-- 触发 fail-closed；全新库仍由首次初始化（seed）统一写入，不会出现「已初始化」
-- 却没有 origin 标记的半套配置。幂等：键已存在时不再写入。
INSERT INTO application_settings (key, value, updated_at)
SELECT 'clipboard_ocr_auto', 'false', strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE EXISTS (SELECT 1 FROM application_settings WHERE key = 'clipboard_config_origin')
  AND NOT EXISTS (SELECT 1 FROM application_settings WHERE key = 'clipboard_ocr_auto');
"#,
    ),
    (
        33,
        r#"
-- v33（应用快捷方式）：区分「普通应用快捷方式」与「指定窗口快捷方式」。
-- 同一程序可以有多个指定窗口快捷方式，因此去重规则从 app_key 收窄为
-- (app_key, shortcut_kind, 稳定窗口身份)；普通应用仍只保留一行。
-- bound_window_identity 存稳定身份（窗口类名+标题+exe，绝不保存 HWND），
-- 旧目标默认 'app' + 空绑定，行为与升级前一致。
ALTER TABLE navigation_targets
  ADD COLUMN shortcut_kind TEXT NOT NULL DEFAULT 'app'
  CHECK (shortcut_kind IN ('app', 'window'));
ALTER TABLE navigation_targets
  ADD COLUMN bound_window_identity TEXT NOT NULL DEFAULT '';
"#,
    ),
    (
        34,
        r#"
-- v34（文件暂存架增强）：最近目标目录 + 移动操作日志（最小恢复依据）。
-- 最近目录：去重按规范化绝对路径，pinned 可固定在「最近目录」区域；
-- 数量上限 8 由应用层维护，列表仅在打开面板时读取，不在启动时扫描目录。
CREATE TABLE shelf_recent_dirs (
  path TEXT PRIMARY KEY NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_shelf_recent_dirs_used
  ON shelf_recent_dirs(pinned DESC, last_used_at DESC);

-- 文件操作日志：磁盘移动与 SQLite 引用更新不是原子操作，记录阶段以便
-- 启动时恢复不一致（intent=准备中，copied=已复制并校验但源未清理，
-- moved=磁盘已移动但数据库尚未完成更新）。正常完成后立即删除对应行，
-- 该表只保留未完成/中断的操作，不属于用户业务数据。
CREATE TABLE shelf_file_ops (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('move','copy')),
  phase TEXT NOT NULL CHECK (phase IN ('intent','copied','moved')),
  source TEXT NOT NULL,
  target TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_shelf_file_ops_created ON shelf_file_ops(created_at);
"#,
    ),
    (
        35,
        r#"
-- v35（收集箱文件投递）：用户显式配置的「快捷投递目标」。
-- 与 shelf_recent_dirs 职责不同：recent_dirs 是文件操作面板的自动最近记录
-- （路径主键、无别名、最多 8 条）；本表是用户命名的固定入口，带别名、排序、
-- 工具面板显示开关与默认操作模式。两者互不覆盖，也不与 shelf_groups（暂存分组）混用。
-- path 忽略大小写唯一（Windows 路径语义），重复目录在应用层直接拒绝。
-- 只保存配置：删除一行绝不触碰真实目录或其中的文件。
CREATE TABLE shelf_drop_targets (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  path TEXT NOT NULL COLLATE NOCASE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  show_in_capsule INTEGER NOT NULL DEFAULT 1,
  op_mode TEXT NOT NULL DEFAULT 'copy' CHECK (op_mode IN ('copy','move')),
  conflict TEXT NOT NULL DEFAULT 'rename' CHECK (conflict IN ('skip','rename')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_shelf_drop_targets_path ON shelf_drop_targets(path);
CREATE INDEX idx_shelf_drop_targets_order ON shelf_drop_targets(sort_order, created_at);
"#,
    ),
    (
        36,
        r#"
-- v36（P1-02 Agent 历史分页）：只为 keyset 分页补复合索引，不改表、不改数据。
-- 会话按 (last_seen_at DESC, id DESC) 翻页；v12 已有 (origin, last_seen_at DESC, id DESC)，
-- 这里补按来源/实例/状态筛选时仍能走索引的变体，避免深页排序退化为全表扫描。
-- 轮次按 (updated_at DESC, id DESC) 在会话内翻页；既有 idx_runs_session 不含 id 列。
-- 全部 IF NOT EXISTS：旧库可重复执行，不触碰既有数据。
CREATE INDEX IF NOT EXISTS idx_sessions_origin_source_last_id
  ON agent_sessions(origin, source_id, last_seen_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_origin_instance_last_id
  ON agent_sessions(origin, instance_id, last_seen_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_origin_status_last_id
  ON agent_sessions(origin, status, last_seen_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_runs_session_updated_id
  ON agent_runs(session_id, updated_at DESC, id DESC);
"#,
    ),
    (
        37,
        r#"
-- v37（Agent MCP Server）：外部 MCP 客户端经 stdio → loopback bridge 安全读写规划中心。
-- 1) 乐观并发控制：planning_projects / planning_features 增加 revision（每次内容写 +1），
--    更新路径可传 expected_revision，不匹配返回明确冲突（MCP 工具层强制要求）。
--    DEFAULT 1：既有行从 revision=1 起步，旧行为（不传 expected_revision）完全不变。
ALTER TABLE planning_projects ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE planning_features ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;

-- 2) Agent 身份与授权。token 只存 SHA-256（hex），明文仅在创建命令返回值出现一次；
--    scope: disabled（拒绝一切）/ readonly（只读工具）/ project_rw（读 + 已授权项目写）。
CREATE TABLE mcp_agents (
  id TEXT PRIMARY KEY NOT NULL,
  agent_id TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'disabled' CHECK (scope IN ('disabled','readonly','project_rw')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revoked_at TEXT,
  last_seen_at TEXT
);
CREATE INDEX idx_mcp_agents_scope ON mcp_agents(scope);

-- 3) 项目级写授权（scope=project_rw 时生效）。删除项目/Agent 双向级联，不留悬挂授权。
CREATE TABLE mcp_agent_grants (
  id TEXT PRIMARY KEY NOT NULL,
  agent_row_id TEXT NOT NULL REFERENCES mcp_agents(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES planning_projects(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  UNIQUE (agent_row_id, project_id)
);
CREATE INDEX idx_mcp_agent_grants_project ON mcp_agent_grants(project_id);

-- 4) 功能 ↔ Agent 会话关联（来源 + 会话维度）。UNIQUE 键 upsert 语义：
--    重复 link 更新 status/last_event_at，不产生重复行。
CREATE TABLE feature_agent_links (
  id TEXT PRIMARY KEY NOT NULL,
  feature_id TEXT NOT NULL REFERENCES planning_features(id) ON DELETE CASCADE,
  agent_source TEXT NOT NULL,
  session_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'linked' CHECK (status IN ('linked','unlinked')),
  last_event_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (feature_id, agent_source, session_id)
);
CREATE INDEX idx_feature_agent_links_session ON feature_agent_links(agent_source, session_id);

-- 5) 审计：每次工具调用一条。agent_row_id 可空（未知身份的失败尝试也要留痕）。
--    detail 只放脱敏摘要（动作结果、revision 等），绝不含凭据/正文/完整路径；
--    result_json 保存写工具的成功结果（规划实体本身，与 planning 表同源），
--    供相同 (agent, action, request_id) 幂等重放返回原结果，不重复执行。
--    幂等键：部分唯一索引只约束成功且带 request_id 的行；读工具 request_id 恒存 ''，
--    不受索引约束，可任意重复审计。
CREATE TABLE mcp_audit_log (
  id TEXT PRIMARY KEY NOT NULL,
  agent_row_id TEXT,
  agent_id TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  request_id TEXT NOT NULL DEFAULT '',
  success INTEGER NOT NULL,
  authz INTEGER NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  result_json TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_mcp_audit_agent ON mcp_audit_log(agent_row_id, created_at);
CREATE INDEX idx_mcp_audit_time ON mcp_audit_log(created_at);
CREATE UNIQUE INDEX idx_mcp_audit_idempotent
  ON mcp_audit_log(agent_row_id, action, request_id)
  WHERE request_id <> '' AND success = 1;
"#,
    ),
    (
        38,
        r#"
-- v38（场景工作区）：用户命名的「一键进入」预设工作环境。
-- 与相邻概念的边界（不要合并成一套）：
-- - workspace_snapshots：某一次真实现场的**捕获**（窗口/进程快照，恢复即重放当时状态）；
-- - workflows：**有序步骤**的执行序列，有运行态（pause/resume/cancel）；
-- - 本表：可长期重复进入的**静态清单**（应用 / 网址 / 目录），最多软引用一个现场和一个
--   工作流，两个外键都是 ON DELETE SET NULL——删除现场或工作流绝不级联删场景。
-- apps/urls/folders 以 JSON 数组保存：条目只是配置文本，不含文件正文，
-- 应用层按 targetId 优先、exePath 兜底解析，不在此表复制导航目标明细。
-- name 不做唯一约束（同名场景是合法用法），长度与条数上限在应用层校验。
CREATE TABLE scenarios (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  icon TEXT,
  apps_json TEXT NOT NULL DEFAULT '[]',
  urls_json TEXT NOT NULL DEFAULT '[]',
  folders_json TEXT NOT NULL DEFAULT '[]',
  linked_workflow_id TEXT REFERENCES workflows(id) ON DELETE SET NULL,
  snapshot_id TEXT REFERENCES workspace_snapshots(id) ON DELETE SET NULL,
  last_entered_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_scenarios_updated ON scenarios(updated_at DESC, id DESC);
"#,
    ),
    (
        39,
        r#"
-- v39（自定义语音包）：用户托管音频与通知事件绑定。
-- 音频内容按 SHA-256 去重；资源文件只存于 app_data_dir/audio/voice-packs。
CREATE TABLE voice_packs (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(trim(name)) BETWEEN 1 AND 80),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE voice_assets (
  id TEXT PRIMARY KEY NOT NULL,
  sha256 TEXT NOT NULL UNIQUE,
  media_type TEXT NOT NULL CHECK(media_type IN ('audio/mpeg','audio/wav')),
  duration_ms INTEGER NOT NULL CHECK(duration_ms BETWEEN 1 AND 60000),
  size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 15728640),
  created_at TEXT NOT NULL
);

CREATE TABLE voice_pack_assets (
  pack_id TEXT NOT NULL REFERENCES voice_packs(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES voice_assets(id) ON DELETE RESTRICT,
  display_name TEXT NOT NULL,
  source_label TEXT,
  license_note TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY(pack_id, asset_id)
);
CREATE INDEX idx_voice_pack_assets_asset ON voice_pack_assets(asset_id);

CREATE TABLE voice_bindings (
  pack_id TEXT NOT NULL,
  event_kind TEXT NOT NULL CHECK(event_kind IN (
    'agent_started','agent_done','agent_done_multiple','agent_waiting',
    'agent_failed','agent_disconnected','task_due','reminder'
  )),
  asset_id TEXT NOT NULL,
  PRIMARY KEY(pack_id, event_kind),
  FOREIGN KEY(pack_id, asset_id)
    REFERENCES voice_pack_assets(pack_id, asset_id) ON DELETE CASCADE
);
"#,
    ),
    (
        40,
        r#"
-- v40（工作现场窗口几何）：快照条目补齐窗口矩形/显示器/DPI，恢复时可还原几何。
-- 红线（AGENTS.md §4.6）：HWND/PID 是运行时身份，绝不落库；本列只存屏幕矩形
-- （物理像素）、显示器设备名与 DPI 缩放的 JSON，窗口身份仍由 exe/类名/标题
-- 身份链承担。历史条目默认空串 = 无几何数据，恢复行为与升级前一致（只唤醒
-- 不摆位）；损坏载荷按无几何处理，不影响恢复。
ALTER TABLE workspace_snapshot_items
  ADD COLUMN window_geometry_json TEXT NOT NULL DEFAULT '';
"#,
    ),
    (
        41,
        r#"
-- v41（智能日程提醒联动）：任务与「场景 / 工作现场」的一对一关联。
-- 提醒触发时通知卡据此提供「进入场景 / 恢复现场」动作——只在用户显式点击时执行，
-- 绝不自动启动。数据边界：只存任务 id、目标类型与目标 UUID，不落窗口标题、路径、
-- HWND/PID；目标存在性在读取时校验（双保险），删除任务经外键级联清理。
CREATE TABLE task_reminder_links (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('workspace','scene')),
  target_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
"#,
    ),
    (
        42,
        r#"
-- v42（手机配对与局域网连接）：桌面端是配对授权中心，保存已授权设备。
-- 安全边界：只存配对令牌的 SHA-256 哈希，明文令牌只在配对成功响应里返回一次；
-- 设备名/平台/最近 IP 仅用于展示与诊断，不参与鉴权；撤销写 revoked_at 软删除，
-- 保留记录便于审计，且同一记录不会被复活。不保存手机端任何业务数据。
CREATE TABLE mobile_devices (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  platform TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  last_ip TEXT,
  revoked_at TEXT
);
CREATE INDEX idx_mobile_devices_revoked ON mobile_devices(revoked_at);
"#,
    ),
    (
        43,
        r#"
-- v43（手机同步 v1）：桌面端变更日志与 push 幂等表。
-- 同步协议见 docs/MOBILE_STACK.md §3；移动端只拉取任务（notes/captures 后续追加）。
-- 用触发器覆盖所有写路径（命令层、工作流、内部维护 SQL），避免逐条改业务命令：
-- - INSERT/UPDATE：记录当前 updated_at，seq 即该记录的同步版本号；
-- - DELETE：写墓碑（tasks 没有软删除列），手机端据此删本地副本。
-- 表属于本机同步状态，不进备份（见 backup::is_local_transient_table）。
CREATE TABLE sync_changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity TEXT NOT NULL,
  id TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
  changed_at TEXT NOT NULL
);
CREATE INDEX idx_sync_changes_entity_id ON sync_changes(entity, id, seq);

-- push 幂等：同一 op_id 重复提交只 ack，不重复落库（协议 §3.3）。
CREATE TABLE sync_ops (
  op_id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
CREATE INDEX idx_sync_ops_device ON sync_ops(device_id, applied_at);

-- 基线：升级后手机首次拉取即可看到当前全部任务；seq 从 1 开始即初始版本号。
INSERT INTO sync_changes (entity, id, deleted, changed_at)
  SELECT 'task', id, 0, updated_at FROM tasks ORDER BY updated_at ASC;

CREATE TRIGGER trg_sync_tasks_insert AFTER INSERT ON tasks BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('task', NEW.id, 0, NEW.updated_at);
END;
CREATE TRIGGER trg_sync_tasks_update AFTER UPDATE ON tasks BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('task', NEW.id, 0, NEW.updated_at);
END;
CREATE TRIGGER trg_sync_tasks_delete AFTER DELETE ON tasks BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('task', OLD.id, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;
"#,
    ),
    (
        44,
        r#"
-- v44（手机同步 v1.1）：收集箱与笔记接入同一份变更日志。
-- 实体名与手机端协议一致：notes → note，quick_capture_items → capture。
-- 收集箱的 handled/converted 在 pull 时映射为墓碑（手机端只保留 inbox），
-- 因此这里仍记录所有状态更新，由读取端决定是否下发。
CREATE TRIGGER trg_sync_notes_insert AFTER INSERT ON notes BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('note', NEW.id, 0, NEW.updated_at);
END;
CREATE TRIGGER trg_sync_notes_update AFTER UPDATE ON notes BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('note', NEW.id, 0, NEW.updated_at);
END;
CREATE TRIGGER trg_sync_notes_delete AFTER DELETE ON notes BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('note', OLD.id, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

CREATE TRIGGER trg_sync_captures_insert AFTER INSERT ON quick_capture_items BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('capture', NEW.id, 0, NEW.updated_at);
END;
CREATE TRIGGER trg_sync_captures_update AFTER UPDATE ON quick_capture_items BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('capture', NEW.id, 0, NEW.updated_at);
END;
CREATE TRIGGER trg_sync_captures_delete AFTER DELETE ON quick_capture_items BEGIN
  INSERT INTO sync_changes (entity, id, deleted, changed_at)
  VALUES ('capture', OLD.id, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
END;

-- 基线：只回填仍在收集箱（inbox）的条目；已处理/已转任务的条目手机端无需知道。
INSERT INTO sync_changes (entity, id, deleted, changed_at)
  SELECT 'note', id, 0, updated_at FROM notes ORDER BY updated_at ASC;
INSERT INTO sync_changes (entity, id, deleted, changed_at)
  SELECT 'capture', id, 0, updated_at FROM quick_capture_items
  WHERE status = 'inbox' ORDER BY created_at ASC;
"#,
    ),
    (
        45,
        r#"
-- v45（手机文件互传 v1）：传输记录。文件本体在 data_dir/mobile_files 下，
-- 本表只保存元数据与进度；属于本机瞬时状态，不进备份（见 backup::is_local_transient_table）。
-- - direction: to_phone（桌面提供下载）/ to_desktop（手机上传到桌面）
-- - status: pending（分块接收中）/ ready（可下载或已接收）/ failed
-- - stored_path 只在桌面进程内使用，绝不下发给手机。
CREATE TABLE mobile_files (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL DEFAULT '',
  direction TEXT NOT NULL CHECK (direction IN ('to_phone', 'to_desktop')),
  name TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size > 0),
  sha256 TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'failed')),
  stored_path TEXT NOT NULL DEFAULT '',
  chunk_size INTEGER NOT NULL,
  chunks INTEGER NOT NULL,
  received_chunks INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX idx_mobile_files_created ON mobile_files(created_at DESC);
CREATE INDEX idx_mobile_files_device ON mobile_files(device_id, direction, status);
"#,
    ),
    (
        46,
        r#"
-- v46（手机配对去重）：手机端持久化的安装级标识。
-- - 旧客户端/旧记录为 NULL：保持原有「每次配对新增一条」的兼容行为；
-- - 同一 uid 重新配对时，新授权写入后撤销该 uid 此前的有效记录，列表中只留最新一条；
-- - 不加唯一约束：撤销记录保留审计历史，且「先落库、会话确认后再撤销旧行」的
--   补偿流程要求同一 uid 允许多行短暂共存。
ALTER TABLE mobile_devices ADD COLUMN device_uid TEXT;
CREATE INDEX idx_mobile_devices_uid ON mobile_devices(device_uid);
"#,
    ),
    (
        47,
        r#"
-- v47（兼容修正）：早期构建把 shelf_file_ops.op 的约束写成了单值
-- `CHECK (op IN ('move'))`，而 v34 之后的源码已改为允许 move/copy。
-- 这类库的 PRAGMA user_version 已是 46，历史迁移不会重放，复制投递写日志
-- 必然触发 CHECK 失败（UI 报「写入复制日志失败，未执行复制」）。
-- 这里重建表把约束修正为双值，并原样保留全部未完成操作日志与索引；
-- 正常完成的日志本就会删除，该表只承载启动恢复依据，不是用户业务数据。
-- 迁移在 apply_migrations 的单事务内执行：任何一步失败都整体回滚，schema 与
-- user_version 保持迁移前状态；重建后再次启动不会再改写数据。
DROP TABLE IF EXISTS shelf_file_ops_v47_rebuild;
CREATE TABLE shelf_file_ops_v47_rebuild (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('move','copy')),
  phase TEXT NOT NULL CHECK (phase IN ('intent','copied','moved')),
  source TEXT NOT NULL,
  target TEXT NOT NULL,
  created_at TEXT NOT NULL
);
-- 整表复制：旧约束只可能写入 move；若存在无法解释的 op/phase（外部改库等
-- 异常现场），INSERT 会失败并触发整条迁移回滚，绝不静默丢行。
INSERT INTO shelf_file_ops_v47_rebuild (id, item_id, op, phase, source, target, created_at)
  SELECT id, item_id, op, phase, source, target, created_at FROM shelf_file_ops;
DROP TABLE shelf_file_ops;
ALTER TABLE shelf_file_ops_v47_rebuild RENAME TO shelf_file_ops;
CREATE INDEX idx_shelf_file_ops_created ON shelf_file_ops(created_at);
"#,
    ),
    (
        48,
        r#"
-- v48（开发工作台）：开发项目登记、交接文档版本、验收记录三张表。
-- - dev_projects：用户显式登记的项目根目录；root_path 唯一（同一目录不重复登记），
--   不与 tasks/planning 关联（弱引用，由前端负责失效展示）；
-- - dev_handoff_packs：交接文档按版本追加（task_id 为空时以 title 为版本键），
--   旧版本保留作历史，不覆盖；
-- - dev_acceptance_records：验收结论只追加不修改；subject_kind/verdict 由 CHECK
--   拦截非法值，subject_id 为弱引用（任务/规划删除后记录保留，前端如实展示失效）。
CREATE TABLE dev_projects (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_dev_projects_root_path ON dev_projects(root_path);

CREATE TABLE dev_handoff_packs (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT,
  title TEXT NOT NULL,
  version INTEGER NOT NULL,
  content_md TEXT NOT NULL,
  source_summary TEXT NOT NULL DEFAULT '{}',
  secret_scan TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_dev_handoff_packs_task ON dev_handoff_packs(task_id, version);
CREATE INDEX idx_dev_handoff_packs_recent ON dev_handoff_packs(created_at);

CREATE TABLE dev_acceptance_records (
  id TEXT PRIMARY KEY NOT NULL,
  subject_kind TEXT NOT NULL CHECK (subject_kind IN ('task','planning_feature')),
  subject_id TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('pass','fail','blocked','not_verified')),
  summary TEXT NOT NULL DEFAULT '',
  evidence TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_dev_acceptance_records_subject
  ON dev_acceptance_records(subject_kind, subject_id, created_at);
"#,
    ),
    (
        49,
        r#"
-- v49（项目工作空间 P0）：跨工具的长期工作容器，与 dev_projects（单仓库登记）、
-- scenarios（启动清单）、workspace_snapshots（现场快照）不是同一概念。
-- - workspace_projects：kind 限定四类专业方向；status 只允许 active/archived；
--   root_path 可空，只登记路径，绝不移动/覆盖/删除外部文件；dev_project_id 是
--   dev_projects.id 的弱引用（无外键），任一方向删除都不级联删除另一方；
-- - workspace_instances：每个项目一份窗口状态，项目删除时级联清理；
-- - workspace_items：通用事项/阶段节点（集数、镜头、角色、构建、测试…），
--   parent_id 自引用级联；status 与 metadata_json 在命令层再校验；
-- - workspace_task_links：项目 ↔ 现有任务的多对多关联，任务删除时级联清理，
--   不复制任务内容。
CREATE TABLE workspace_projects (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('development','game','ai_comic','general')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  root_path TEXT NOT NULL DEFAULT '',
  dev_project_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_workspace_projects_status
  ON workspace_projects(status, updated_at DESC);
CREATE INDEX idx_workspace_projects_dev
  ON workspace_projects(dev_project_id);

CREATE TABLE workspace_instances (
  project_id TEXT PRIMARY KEY NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  active_module TEXT NOT NULL DEFAULT 'overview',
  layout_json TEXT NOT NULL DEFAULT '{}',
  last_opened_at TEXT
);

CREATE TABLE workspace_items (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES workspace_items(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo'
    CHECK (status IN ('todo','doing','blocked','done','archived')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_workspace_items_project
  ON workspace_items(project_id, status, sort_order);
CREATE INDEX idx_workspace_items_parent
  ON workspace_items(parent_id);

CREATE TABLE workspace_task_links (
  project_id TEXT NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, task_id)
);
CREATE INDEX idx_workspace_task_links_task
  ON workspace_task_links(task_id);
"#,
    ),
    (
        50,
        r#"
-- v50（效率中枢 U2）：把「开发工作台」与既有 Agent 会话/轮次打通，不新建会话或
-- 任务系统，只加弱引用列（无外键）：
-- - dev_handoff_packs.agent_source_id / agent_session_external_id：该交接包要交给
--   哪个 Agent 会话执行；与 task_agent_links 使用同一身份口径 (source_id,
--   session_external_id)，会话/来源删除后历史版本保留，读侧派生 available；
-- - dev_acceptance_records.agent_*：人工验收记录可标注「针对哪个 Agent 轮次」，
--   用于「Agent 已完成轮次」列表去重；记录仍只追加，结论仍必须人工选择。
ALTER TABLE dev_handoff_packs ADD COLUMN agent_source_id TEXT;
ALTER TABLE dev_handoff_packs ADD COLUMN agent_session_external_id TEXT;
ALTER TABLE dev_acceptance_records ADD COLUMN agent_source_id TEXT;
ALTER TABLE dev_acceptance_records ADD COLUMN agent_session_external_id TEXT;
ALTER TABLE dev_acceptance_records ADD COLUMN agent_run_external_id TEXT;
-- 反向查询（某会话的交接包 / 某轮次的验收记录）走这两个索引；
-- 正常读取仍以主键或 subject 索引为主。
CREATE INDEX idx_dev_handoff_packs_agent
  ON dev_handoff_packs(agent_source_id, agent_session_external_id);
CREATE INDEX idx_dev_acceptance_records_agent
  ON dev_acceptance_records(agent_source_id, agent_session_external_id, agent_run_external_id);
"#,
    ),
    (
        51,
        r#"
-- v51（统一内容收集）：暂存条目的项目关联与投递目标最近使用时间。
-- - shelf_project_links：直接关联既有 workspace_projects，不复制项目/任务，
--   项目或条目删除时级联清理；与 shelf_task_links 正交（可只关联项目或只关联任务）。
-- - shelf_drop_targets.last_used_at：成功投递后更新，用于展示「最近使用」；
--   不改变用户手动排序（sort_order 仍是胶囊展示顺序）。
CREATE TABLE shelf_project_links (
  project_id TEXT NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL
    REFERENCES shelf_items(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, item_id)
);
CREATE INDEX idx_shelf_project_links_item
  ON shelf_project_links(item_id);
ALTER TABLE shelf_drop_targets ADD COLUMN last_used_at TEXT NOT NULL DEFAULT '';
"#,
    ),
    (
        52,
        r#"
-- v52（智能整理）：暂存条目标签 + 内容哈希/相似图指纹。
-- - shelf_tags：多对多标签，条目删除级联清理；不复制内容，不做自动合并。
-- - content_hash：可复算的 SHA-256（文本正文/链接/文件字节），仅用于重复提示，
--   不自动删除或合并；image_hash：8×8 均值哈希，仅提示「相似图片」。
CREATE TABLE shelf_tags (
  item_id TEXT NOT NULL
    REFERENCES shelf_items(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (item_id, tag)
);
CREATE INDEX idx_shelf_tags_tag ON shelf_tags(tag, created_at DESC);
ALTER TABLE shelf_items ADD COLUMN content_hash TEXT;
ALTER TABLE shelf_items ADD COLUMN image_hash TEXT;
CREATE INDEX idx_shelf_items_content_hash
  ON shelf_items(content_hash) WHERE content_hash IS NOT NULL;
"#,
    ),
    (
        53,
        r#"
-- v53（删除撤销）：暂存条目回收站。
-- - 删除时把整行与标签/关联的 JSON 快照写入 shelf_trash，再从 shelf_items 删行；
--   列表/统计/搜索等既有查询无需改动（行已不在原表）。
-- - 托管副本在回收站保留期内不删除，撤销可完整恢复；过期清理时才删除文件。
-- - batch_id 让一次删除的多个条目共享同一条撤销记录。
CREATE TABLE shelf_trash (
  id TEXT PRIMARY KEY NOT NULL,
  batch_id TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX idx_shelf_trash_batch ON shelf_trash(batch_id);
CREATE INDEX idx_shelf_trash_deleted ON shelf_trash(deleted_at);
"#,
    ),
    (
        54,
        r#"
-- v54（手机采集 → 桌面暂存架桥接）：手机上传完成后，可由手机或桌面把这一个
-- 已完成的传输记录以「托管副本」导入暂存架。桥接只在既有 mobile_files 上加导入
-- 结果列，文件本体仍是收件箱里的传输副本 + shelf 下的托管副本，两者互相独立：
-- - shelf_item_id：成功导入后的 ShelfItem.id，重复导入据此幂等返回，不重复建条目；
-- - shelf_imported_at：导入成功时间（RFC3339）；
-- - shelf_group_id：实际落入的暂存分组（默认分组也记录，便于桌面回显）。
-- 删除传输记录不会删除 ShelfItem；删除 ShelfItem 也不删除传输副本。
ALTER TABLE mobile_files ADD COLUMN shelf_item_id TEXT;
ALTER TABLE mobile_files ADD COLUMN shelf_imported_at TEXT;
ALTER TABLE mobile_files ADD COLUMN shelf_group_id TEXT;
-- shelf_items.origin：细粒度来源标记（追加列，不改 source_kind 的 CHECK 枚举）。
-- mobile_capture = 手机采集经互传导入；NULL = 历史条目或其他来源，保持原语义。
ALTER TABLE shelf_items ADD COLUMN origin TEXT;
"#,
    ),
    (
        55,
        r#"
-- v55（逐项粘贴可靠性）：把「哪一项走到哪一步」变成可查询的持久事实，
-- 并单列「按键可能已发出、结果不可证明」的条目，避免恢复任务时自动重发造成重复粘贴。
-- - uncertain_items：JSON 数组；这些条目不会被 resume 自动重发，必须用户显式确认；
-- - clipboard_paste_items：每个条目的原始顺序、内容 ID、类型、状态、错误原因、
--   起止时间、是否发过按键、是否确认接收、是否可以安全重试。
ALTER TABLE clipboard_paste_jobs ADD COLUMN uncertain_items TEXT NOT NULL DEFAULT '[]';

CREATE TABLE clipboard_paste_items (
  job_id TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  item_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'pending',
  error_message TEXT NOT NULL DEFAULT '',
  started_at TEXT,
  finished_at TEXT,
  key_sent INTEGER NOT NULL DEFAULT 0,
  confirmed INTEGER NOT NULL DEFAULT 0,
  retry_safe INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (job_id, item_id)
);

CREATE INDEX idx_clip_paste_items_job ON clipboard_paste_items(job_id, position);
"#,
    ),
    (
        56,
        r#"
-- v56（逐项粘贴崩溃窗口）：SendInput 前后是唯一「已经产生外部副作用、却可能来不及落库」的窗口。
-- 在调用按键之前先把条目落成 dispatching，并记下投递时刻；进程若在这之后崩溃，
-- 启动/续跑时据此把该条目转成 uncertain（不自动重发），而不是当待处理项再来一遍。
ALTER TABLE clipboard_paste_items ADD COLUMN dispatch_started_at TEXT;

CREATE INDEX idx_clip_paste_items_state ON clipboard_paste_items(job_id, state);
"#,
    ),
    (
        57,
        r#"
-- v57（创作工作台 A 阶段：小说项目类型）：workspace_projects.kind 的 CHECK
-- 由四类扩为五类（development / game / ai_comic / general / novel）。
--
-- SQLite 不能原地修改 CHECK，必须重建表；而 workspace_projects 被四张表通过外键
-- 引用：workspace_instances / workspace_items / workspace_task_links /
-- shelf_project_links，且都是 ON DELETE CASCADE。迁移器在事务内执行，
-- PRAGMA foreign_keys 在连接上已开启、事务内也不能关闭；直接 DROP 父表会触发
-- 级联，把项目实例、事项、任务关联和暂存关联一起删掉。因此本迁移在**同一个事务**
-- 里按下列顺序完成，全程不关闭外键：
--   1. 五张表（父表 + 四张依赖表）整行暂存到 TEMP 表（同连接同事务，失败随事务回滚）；
--   2. 按依赖逆序 DROP 四张依赖表（先删引用方），父表此时已无任何外键引用；
--   3. 新建父表（kind CHECK 五值）并从暂存原样复制全部列，DROP 旧表后 RENAME 回原名；
--   4. 重建父表两个索引 + 四张依赖表（列/CHECK/外键/级联语义与 v49、v51 完全一致）
--      与其索引；
--   5. 回填全部行：项目/实例/任务关联/暂存关联直接复制；事项先以 parent_id=NULL
--      插入（避免任意行序下自引用外键瞬时违例），再一次性回填 parent_id ——
--      所有行都已存在，多级父子关系、sort_order、metadata_json 保持不变；
--   6. 迁移自检：scoped PRAGMA foreign_key_check 必须为 0 行，且五张表与暂存副本
--      逐行一致（EXCEPT 比对）；任一不满足都让 CHECK 约束报错，整个迁移回滚，
--      schema 与 user_version 保持在 v56，不会留下半套表或丢行。
-- 说明：ALTER TABLE RENAME 会同步改写其它对象的引用；此处依赖表已先行删除，
-- 重命名后重建的依赖表显式指向新的 workspace_projects，不存在悬空引用。

DROP TABLE IF EXISTS temp._v57_stage_workspace_projects;
DROP TABLE IF EXISTS temp._v57_stage_workspace_instances;
DROP TABLE IF EXISTS temp._v57_stage_workspace_items;
DROP TABLE IF EXISTS temp._v57_stage_workspace_task_links;
DROP TABLE IF EXISTS temp._v57_stage_shelf_project_links;
DROP TABLE IF EXISTS temp._v57_stage_guard;

CREATE TEMP TABLE _v57_stage_workspace_projects AS
  SELECT id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at
  FROM workspace_projects;
CREATE TEMP TABLE _v57_stage_workspace_instances AS
  SELECT project_id, active_module, layout_json, last_opened_at
  FROM workspace_instances;
CREATE TEMP TABLE _v57_stage_workspace_items AS
  SELECT id, project_id, parent_id, title, stage, status, sort_order, metadata_json,
         created_at, updated_at
  FROM workspace_items;
CREATE TEMP TABLE _v57_stage_workspace_task_links AS
  SELECT project_id, task_id, created_at
  FROM workspace_task_links;
CREATE TEMP TABLE _v57_stage_shelf_project_links AS
  SELECT project_id, item_id, created_at
  FROM shelf_project_links;

-- 先删引用方：父表随后被 DROP 时已没有任何外键指向它，不会触发级联删除。
DROP TABLE workspace_instances;
DROP TABLE workspace_items;
DROP TABLE workspace_task_links;
DROP TABLE shelf_project_links;

CREATE TABLE workspace_projects_v57 (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL
    CHECK (kind IN ('development','game','ai_comic','general','novel')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  root_path TEXT NOT NULL DEFAULT '',
  dev_project_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO workspace_projects_v57
  (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
SELECT id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at
FROM _v57_stage_workspace_projects;

DROP TABLE workspace_projects;
ALTER TABLE workspace_projects_v57 RENAME TO workspace_projects;

CREATE INDEX idx_workspace_projects_status
  ON workspace_projects(status, updated_at DESC);
CREATE INDEX idx_workspace_projects_dev
  ON workspace_projects(dev_project_id);

-- 依赖表按 v49 / v51 的定义原样重建（列、CHECK、外键、级联与索引不变）。
CREATE TABLE workspace_instances (
  project_id TEXT PRIMARY KEY NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  active_module TEXT NOT NULL DEFAULT 'overview',
  layout_json TEXT NOT NULL DEFAULT '{}',
  last_opened_at TEXT
);

INSERT INTO workspace_instances
  (project_id, active_module, layout_json, last_opened_at)
SELECT project_id, active_module, layout_json, last_opened_at
FROM _v57_stage_workspace_instances;

CREATE TABLE workspace_items (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES workspace_items(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo'
    CHECK (status IN ('todo','doing','blocked','done','archived')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 两段式回填：先只带 id/其余列插入，parent_id 统一置 NULL；再一次性回填父子关系。
-- 这样即便暂存行序是「子在前、父在后」也不会触发自引用外键的瞬时违例。
INSERT INTO workspace_items
  (id, project_id, parent_id, title, stage, status, sort_order, metadata_json,
   created_at, updated_at)
SELECT id, project_id, NULL, title, stage, status, sort_order, metadata_json,
       created_at, updated_at
FROM _v57_stage_workspace_items;

UPDATE workspace_items
SET parent_id = (
  SELECT s.parent_id FROM _v57_stage_workspace_items s
  WHERE s.id = workspace_items.id
)
WHERE id IN (SELECT id FROM _v57_stage_workspace_items WHERE parent_id IS NOT NULL);

CREATE INDEX idx_workspace_items_project
  ON workspace_items(project_id, status, sort_order);
CREATE INDEX idx_workspace_items_parent
  ON workspace_items(parent_id);

CREATE TABLE workspace_task_links (
  project_id TEXT NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, task_id)
);

INSERT INTO workspace_task_links (project_id, task_id, created_at)
SELECT project_id, task_id, created_at
FROM _v57_stage_workspace_task_links;

CREATE INDEX idx_workspace_task_links_task
  ON workspace_task_links(task_id);

CREATE TABLE shelf_project_links (
  project_id TEXT NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL
    REFERENCES shelf_items(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, item_id)
);

INSERT INTO shelf_project_links (project_id, item_id, created_at)
SELECT project_id, item_id, created_at
FROM _v57_stage_shelf_project_links;

CREATE INDEX idx_shelf_project_links_item
  ON shelf_project_links(item_id);

-- 迁移自检（任一不满足即 CHECK 报错并整体回滚，不会提交半套数据）：
-- - 四张依赖表的外键必须无违例；
-- - 五张表必须与暂存副本逐行一致（EXCEPT 双向比对覆盖漏行/改行）。
CREATE TEMP TABLE _v57_stage_guard (
  fk_violations INTEGER NOT NULL CHECK (fk_violations = 0),
  project_rows INTEGER NOT NULL CHECK (project_rows = 0),
  instance_rows INTEGER NOT NULL CHECK (instance_rows = 0),
  item_rows INTEGER NOT NULL CHECK (item_rows = 0),
  task_link_rows INTEGER NOT NULL CHECK (task_link_rows = 0),
  shelf_link_rows INTEGER NOT NULL CHECK (shelf_link_rows = 0)
);

INSERT INTO _v57_stage_guard
SELECT
  (SELECT COUNT(*) FROM pragma_foreign_key_check('workspace_instances'))
  + (SELECT COUNT(*) FROM pragma_foreign_key_check('workspace_items'))
  + (SELECT COUNT(*) FROM pragma_foreign_key_check('workspace_task_links'))
  + (SELECT COUNT(*) FROM pragma_foreign_key_check('shelf_project_links')),
  (SELECT COUNT(*) FROM (
    SELECT id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at
    FROM _v57_stage_workspace_projects
    EXCEPT
    SELECT id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at
    FROM workspace_projects))
  + (SELECT COUNT(*) FROM (
    SELECT id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at
    FROM workspace_projects
    EXCEPT
    SELECT id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at
    FROM _v57_stage_workspace_projects)),
  (SELECT COUNT(*) FROM (
    SELECT project_id, active_module, layout_json, last_opened_at
    FROM _v57_stage_workspace_instances
    EXCEPT
    SELECT project_id, active_module, layout_json, last_opened_at
    FROM workspace_instances))
  + (SELECT COUNT(*) FROM (
    SELECT project_id, active_module, layout_json, last_opened_at
    FROM workspace_instances
    EXCEPT
    SELECT project_id, active_module, layout_json, last_opened_at
    FROM _v57_stage_workspace_instances)),
  (SELECT COUNT(*) FROM (
    SELECT id, project_id, parent_id, title, stage, status, sort_order, metadata_json,
           created_at, updated_at
    FROM _v57_stage_workspace_items
    EXCEPT
    SELECT id, project_id, parent_id, title, stage, status, sort_order, metadata_json,
           created_at, updated_at
    FROM workspace_items))
  + (SELECT COUNT(*) FROM (
    SELECT id, project_id, parent_id, title, stage, status, sort_order, metadata_json,
           created_at, updated_at
    FROM workspace_items
    EXCEPT
    SELECT id, project_id, parent_id, title, stage, status, sort_order, metadata_json,
           created_at, updated_at
    FROM _v57_stage_workspace_items)),
  (SELECT COUNT(*) FROM (
    SELECT project_id, task_id, created_at FROM _v57_stage_workspace_task_links
    EXCEPT
    SELECT project_id, task_id, created_at FROM workspace_task_links))
  + (SELECT COUNT(*) FROM (
    SELECT project_id, task_id, created_at FROM workspace_task_links
    EXCEPT
    SELECT project_id, task_id, created_at FROM _v57_stage_workspace_task_links)),
  (SELECT COUNT(*) FROM (
    SELECT project_id, item_id, created_at FROM _v57_stage_shelf_project_links
    EXCEPT
    SELECT project_id, item_id, created_at FROM shelf_project_links))
  + (SELECT COUNT(*) FROM (
    SELECT project_id, item_id, created_at FROM shelf_project_links
    EXCEPT
    SELECT project_id, item_id, created_at FROM _v57_stage_shelf_project_links));

DROP TABLE temp._v57_stage_workspace_projects;
DROP TABLE temp._v57_stage_workspace_instances;
DROP TABLE temp._v57_stage_workspace_items;
DROP TABLE temp._v57_stage_workspace_task_links;
DROP TABLE temp._v57_stage_shelf_project_links;
DROP TABLE temp._v57_stage_guard;
"#,
    ),
    (
        58,
        r#"
-- 小说卷/章（v58）：卷 → 章两级，正文为纯文本；不引入第二套项目/任务系统。
-- 关系：workspace_projects 删除级联卷/章；删除卷级联其章节；章节允许 volume_id
-- 为 NULL（未分卷草稿）；卷与章的项目归属由命令层校验。
CREATE TABLE novel_volumes (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_novel_volumes_project
  ON novel_volumes(project_id, sort_order, created_at);

CREATE TABLE novel_chapters (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  volume_id TEXT REFERENCES novel_volumes(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  word_count INTEGER NOT NULL DEFAULT 0 CHECK (word_count >= 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_novel_chapters_project
  ON novel_chapters(project_id, volume_id, sort_order, created_at);
CREATE INDEX idx_novel_chapters_volume
  ON novel_chapters(volume_id);
"#,
    ),
    // ── 创作工作台五线（2026-11-16）：迁移号由集成负责人独占分配，一领域一号，
    // DDL 常量放在各领域自己的 `commands/*_workspace.rs` 里，避免五线并发改本文件。
    // 顺序即执行顺序：每条只依赖更小的号，互不引用。
    crate::commands::novel_workspace::MIGRATION_59,
    crate::commands::game_workspace::MIGRATION_60,
    crate::commands::comic_workspace::MIGRATION_61,
    crate::commands::general_workspace::MIGRATION_62,
    crate::commands::development_workspace::MIGRATION_63,
    // MCP 资源能力授权（任务 / 笔记 / 工作流 / 文件工作区）。DDL 在 mcp/schema.rs，
    // 本文件只登记迁移号，避免与其他领域并发修改同一段 SQL。
    crate::mcp::schema::MIGRATION_64,
    // 生活效率系统 v1（2026-11-16）：四张 life_* 表 + 同步触发器。
    crate::commands::life::MIGRATION_65,
    // 生活票据：补充桌面端实际收到原图的 remote_ref / remote_source。
    crate::commands::life::MIGRATION_66,
    // 生活金额：记录该行使用的货币小数位，历史行默认 2 位。
    crate::commands::life::MIGRATION_67,
    // 回收站持久化索引（统一文件操作服务）：只存元数据缓存，不触碰真实回收站。
    crate::recycle::index::MIGRATION_68,
    // 五类项目共用的笔记/Agent 会话/产物弱关联；目标内容仍由原模块持有。
    crate::commands::workspace_resources::MIGRATION_69,
    crate::recycle::index::MIGRATION_70,
    crate::recycle::index::MIGRATION_71,
    // 知识与 AI 能力中心（v72）：知识库/Skill/外部 MCP/上下文/配方。
    // DDL 在 capability/schema.rs，本文件只登记迁移号。
    crate::capability::schema::MIGRATION_72,
    // MCP 能力白名单扩展：knowledge.read（重建 mcp_agent_capabilities 的 CHECK）。
    crate::mcp::schema::MIGRATION_73,
    // 能力中心真实绑定（知识库 workspace、Skill workspace/agent）与 MCP 未知工具确认。
    crate::capability::schema::MIGRATION_74,
    // MCP 能力白名单扩展：skills.read（Agent 读取适用 Skill）。
    crate::mcp::schema::MIGRATION_75,
    // Agent 共享工作空间（v76）：身份元数据、能力白名单再扩展、11 张新表。
    // 不新建第二套 Task/Project/Knowledge/Plan；既有实体只读写，不复制。
    crate::agent_access::schema::MIGRATION_76,
    // 协作中心（v77）：需求/Bug/方案/证据/可视化/版本/AI 任务/审计 9 张表。
    // 纯新增，弱关联既有 planning_projects / tasks；不改既有迁移。
    (77, crate::collab::schema::MIGRATION_77),
    // 项目中枢（v78）：项目根收敛、目标/能力/交付物/版本/事件/任务关联。
    crate::project_hub::schema::MIGRATION_78,
    // 全局跨 Tab 联动（v79）：工作篮条目/正文/批次 + 通用实体关联，纯新增表。
    crate::transfer::schema::MIGRATION_79,
    // 快速捕获图片附件（v80）：草稿与收集箱条目共用的图片元数据。
    crate::quick_capture::attachments::MIGRATION_80,
    // 文件导入授权（v81）：目录策略 / 待审核请求 / 导入幂等声明。
    // 默认无策略 = 待审核，文件导入不再等价本机用户。
    crate::agent_access::schema::MIGRATION_81,
    // 安全审计日志（v82，2026-11-20）：配对/鉴权/撤销与 MCP 高风险事件的统一审计落点，
    // schema 与 docs/architecture/unified-observability-design.md §4.3.3 一致。
    // 纯新增表，只追加不更新（应用层不提供 UPDATE）；删除该表即可完整回退。
    // 现有 mcp_audit_log / vault.audit / ph_audit_log 三套审计保留原地，不做数据搬迁。
    (
        82,
        r#"
CREATE TABLE security_audit_log (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,      -- pairing | auth | mcp（后续可扩展 permission/remote/vault/agent）
  event_type TEXT NOT NULL,    -- PAIRING_SUCCEEDED 等稳定枚举
  subject TEXT,                -- 设备库内 UUID / 最小化 peer_ip（/24、/48）
  action TEXT NOT NULL,
  result TEXT NOT NULL,        -- ok | denied | failed
  reason_code TEXT,            -- 明细保留 30 天，到期由显式清理置空
  correlation_id TEXT,         -- request_id / trace_id
  created_at TEXT NOT NULL
);
CREATE INDEX idx_sec_audit_time ON security_audit_log(created_at);
CREATE INDEX idx_sec_audit_cat ON security_audit_log(category, created_at);
"#,
    ),
    // Agent 共享工作空间 v82（稳定性）：导入租约、REST 请求指纹、报告项目归属回填。
    // 只加列 + 一次空值回填，不重建 v81 表；迁移号 83 因 82 已被安全审计表占用。
    crate::agent_access::schema::MIGRATION_83,
    // v82 补齐（迁移 84）：REST 幂等的业务提交指针（operation_kind/operation_id）。
    // 业务事务与「已提交」标记原子写入，重试不会重复创建业务数据。纯新增列。
    crate::agent_access::schema::MIGRATION_84,
    // 协作中心创作工作台（v85）：可视化 authoring_mode + 图片资产表。
    // 纯新增列/新表，不改 v77 既有列语义。
    (85, crate::collab::schema::MIGRATION_85),
    // Agent 操作可视化（v86）：统一操作生命周期表（可变过程状态，非审计历史）。
    crate::agent_access::schema::MIGRATION_86,
    // 项目资源关联项目化（v89）：capability_resource_links 增加归属项目与显式共享作用域，
    // 修复「同一能力被多个项目引用时私有资源互相泄漏」的越权问题。
    // 编号必须大于已落库的最高版本（v88 已被操作状态版本占用），否则老库会跳过本迁移。
    // DDL 在 project_hub/schema.rs，本文件只登记迁移号。
    crate::project_hub::schema::MIGRATION_89,
    // v86.1 可靠性修复（v88）：操作状态版本（前端乱序判定）+ 租约扫描索引。
    // 纯新增列/索引，不改 v86 既有列语义。
    crate::agent_access::schema::MIGRATION_88,
    // 统一项目身份（v90）：能力白名单扩展 projects.create / projects.write。
    // 只重建 mcp_agent_capabilities 的 CHECK 并逐行复制旧授权，不新增默认授权。
    crate::agent_access::schema::MIGRATION_90,
    // 统一项目身份（v91）：授权表外键从计划改到项目根，历史计划先补根再映射。
    crate::agent_access::schema::MIGRATION_91,
    // 统一项目身份第二轮（v92）：幂等请求归属表 + project_kind 收敛为 'project'。
    crate::agent_access::schema::MIGRATION_92,
    // 统一项目身份第三轮（v93）：项目根乐观并发版本列（Project/Plan 双聚合 revision 分离）。
    crate::project_hub::schema::MIGRATION_93,
    crate::collab::schema::MIGRATION_94,
    // 小说章节资料（v95，2026-11-23）：novel_entity_refs 追加人物出现类型与章节内排序，
    // 历史人物引用回填 on_stage、世界观引用回填空串。纯追加列，不改 v59 已发布迁移。
    crate::commands::novel_workspace::MIGRATION_95,
    // 漫剧第三阶段（v96）：每集角色形象覆盖、提示词不可变版本、Skill 内容快照、
    // 外部生成追溯；并在迁移内回填「历史镜头角色 → 剧集出场名单」，避免新校验卡住旧数据。
    // 注意：v95 已被小说章节资料占用（并行任务），此处顺延，不能复用版本号。
    crate::commands::comic_workspace::MIGRATION_96,
    // 小说概览升级（v97，2026-11-23）：novel_project_settings 只存「全书目标字数」，
    // 概览的完成率读取它；空行即未设置，不显示虚假完成率。
    crate::commands::novel_workspace::MIGRATION_97,
    // 剪贴板项目关联（v98，2026-11-23）：条目/分组 ↔ 项目根的多对多关联表。
    // 只是引用关系，不复制正文；删除项目只级联删关联。v97 已被小说概览占用，顺延。
    crate::clipboard::MIGRATION_98,
    // 漫剧第三阶段返工（v99，2026-11-23）：Skill 快照身份改为完整指纹（声明版本/附属清单
    // 变化不再复用旧元数据），生成记录补「实际提示词 Hash + 上下文摘要」与提示词快照
    // 不可变触发器；重建快照表时按原 id 回填，历史生成记录外键不失效。v98 已占用，顺延。
    crate::commands::comic_workspace::MIGRATION_99,
    // 全局/项目数据作用域第二轮（v100，2026-11-26）：capability_contexts 追加
    // scope_kind / orphan_project_id + 项目删除前触发器，让项目 Profile 删除项目后
    // 保留「孤儿」身份，不被静默解释为全局上下文。v99 已占用，顺延。
    crate::capability::schema::MIGRATION_100,
    // 游戏内容对象（v101，2026-11-26）：注册表 + 语义关系 + system/mechanic/level 扩展表。
    // 纯新增表与索引，不改 v60 既有列；不回填 workspace_items（内容对象与事项是两类事实）。
    // v100 已被全局数据作用域占用，顺延。
    crate::commands::game_content::MIGRATION_101,
    // 小说 Phase 1（v102，2026-11-26）：故事企划 + 单树大纲 + 剧情线 + 节点关联。
    // 纯新增表；大纲节点不存正文，章节仅弱引用。v101 已被游戏内容对象占用，顺延。
    crate::commands::novel_story_planning::MIGRATION_102,
    // 小说时间线/场景（v103，2026-11-27）：由小说线并行占用，游戏 W1 顺延到 v104。
    crate::commands::novel_timeline_scene::MIGRATION_103,
    // 游戏内容对象 W1（v104，2026-11-27）：对象↔公共事项 / 对象↔已登记资源。
    // 纯新增两张类型化关联表 + 复合外键所需唯一索引；不做多态边表，不改 v101 表。
    crate::commands::game_content::MIGRATION_104,
    // 游戏内容对象 W2（v105，2026-11-27）：三态分离 + 机制结构化参数表。
    // 三态只加列不改 lifecycle；参数表只存设计值，旧参数文本保留。
    crate::commands::game_content::MIGRATION_105,
    // 小说 Phase 3（v106，2026-11-27）：人物弧光/关系阶段历史/Story Thread。
    // 纯新增六表与关系复合键索引；不自动回收伏笔、不复制人物档案。
    crate::commands::novel_arcs_threads::MIGRATION_106,
    // 小说 Phase 4（v107，2026-11-27）：正文版本快照 + 审校轮次/问题/状态历史。
    // 纯新增四表；快照只追加、UPDATE 触发器拒绝原地改写，不改章节正文表结构。
    crate::commands::novel_revisions::MIGRATION_107,
    // 游戏内容对象 W4a（v108，2026-11-27）：设计版本快照注册表。
    // 纯新增单表；快照内容只读，批准后不可原地改写。
    crate::commands::game_content::MIGRATION_108,
    // 游戏内容对象 W4b（v109，2026-11-27）：试玩会话 / 会话对象 / 观察记录。
    // 纯新增三表与复合外键索引；观察只追加，状态流转只改状态与说明。
    crate::commands::game_content::MIGRATION_109,
    // 文件工作区目录注册表（v111，2026-11-27）：用户级目录与项目级绑定**分表**。
    // - file_workspace_folders：跨项目存活，path 大小写不敏感唯一；
    // - project_folders：项目删除级联清理；folder_id 只做软引用，不建外键；
    // - 两表不共享行、不互相级联，只共享路径规范化。pinnedDirs/recentDirs 暂不迁移。
    (
        111,
        r#"
CREATE TABLE file_workspace_folders (
  id TEXT PRIMARY KEY NOT NULL,
  path TEXT NOT NULL COLLATE NOCASE UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'custom'
    CHECK (role IN ('source','assets','documents','build','export','reference','cache','custom')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_fw_folders_sort
  ON file_workspace_folders(sort_order, created_at);

CREATE TABLE project_folders (
  project_id TEXT NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  folder_id TEXT,
  path TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL DEFAULT 'custom'
    CHECK (role IN ('source','assets','documents','build','export','reference','cache','custom')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, path)
);
CREATE INDEX idx_project_folders_project
  ON project_folders(project_id, sort_order);
"#,
    ),
    // 小说 Phase 5（v112，2026-11-27）：连续性检查运行、Finding、证据与状态历史。
    // 为何在 v111 之后：文件工作区已占用 v111；若把小说迁移放在 111 之前，
    // 已升级到 v111 的库会跳过它。纯新增四表，规则只产生 Finding。
    crate::commands::novel_continuity::MIGRATION_112,
    // 游戏内容对象 W5a（v113，2026-11-27）：对象测试用例与只追加运行记录。
    // 纯新增两表；运行保存用例快照，构建/证据/事项为弱引用，不改既有 game_tests 台账。
    crate::commands::game_content::MIGRATION_113,
    // 游戏内容 W5b（v114，2026-11-28）：对象级验收决定、阻断、豁免与发布引用。
    // 纯新增四表；决定保存完整门禁快照，发布引用外键绑定已批准决定。
    crate::commands::game_content::MIGRATION_114,
    // 游戏内容 W6（v115，2026-11-28）：对象 Agent 交接、成果回执与独立核验。
    // 纯新增三表；交接固化对象 revision/设计版本/授权引用/上下文快照，回执与核验只追加。
    crate::commands::game_handoff::MIGRATION_115,
    // 章节正文哈希（v116，2026-11-29）：正文自动保存冲突检测。
    // 只追加可空列，旧行保持 NULL（SQLite 无 SHA-256，读侧惰性计算）；不改 v58 既有列。
    crate::commands::project_workspace::MIGRATION_116,
    // 组件库（v117，2026-11-29）：本地项目组件源、扫描索引、使用/依赖边与设计 Token。
    // 纯新增表；源码仍是唯一事实源，索引不保存源码正文，删除源只清索引。
    // 使用/依赖边先建表（P2/P4 才写入），避免后续迁移与并行会话抢版本号。
    (
        117,
        r#"
CREATE TABLE component_sources (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  source_kind TEXT NOT NULL
    CHECK (source_kind IN ('builtin','local_project','storybook')),
  scope TEXT NOT NULL CHECK (scope IN ('builtin','global','project')),
  project_id TEXT,
  root_path TEXT,
  framework TEXT NOT NULL DEFAULT 'unknown',
  scan_status TEXT NOT NULL DEFAULT 'idle'
    CHECK (scan_status IN ('idle','queued','scanning','succeeded','partial','failed','cancelled')),
  last_scan_id TEXT,
  last_scan_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (scope <> 'project' OR project_id IS NOT NULL),
  CHECK (source_kind <> 'builtin' OR root_path IS NULL)
);
CREATE UNIQUE INDEX idx_component_sources_root
  ON component_sources(root_path) WHERE root_path IS NOT NULL;

CREATE TABLE component_entries (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES component_sources(id) ON DELETE CASCADE,
  stable_key TEXT NOT NULL,
  name TEXT NOT NULL,
  export_name TEXT NOT NULL,
  export_kind TEXT NOT NULL DEFAULT 'unknown'
    CHECK (export_kind IN ('default','named','reexport','unknown')),
  relative_file_path TEXT NOT NULL,
  line_start INTEGER,
  line_end INTEGER,
  category TEXT NOT NULL DEFAULT 'unknown',
  category_origin TEXT NOT NULL DEFAULT 'detected'
    CHECK (category_origin IN ('detected','configured','user')),
  description TEXT NOT NULL DEFAULT '',
  props_type_name TEXT,
  props_json TEXT NOT NULL DEFAULT '[]',
  parse_status TEXT NOT NULL DEFAULT 'unsupported'
    CHECK (parse_status IN ('complete','partial','unsupported','failed')),
  preview_mode TEXT NOT NULL DEFAULT 'metadata_only'
    CHECK (preview_mode IN ('builtin','storybook','static','metadata_only')),
  content_hash TEXT NOT NULL DEFAULT '',
  missing INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE (source_id, stable_key)
);
CREATE INDEX idx_component_entries_source_name
  ON component_entries(source_id, name COLLATE NOCASE);
CREATE INDEX idx_component_entries_source_category
  ON component_entries(source_id, category);

CREATE TABLE component_usage_edges (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES component_sources(id) ON DELETE CASCADE,
  component_id TEXT NOT NULL REFERENCES component_entries(id) ON DELETE CASCADE,
  consumer_path TEXT NOT NULL,
  line INTEGER,
  import_source TEXT NOT NULL DEFAULT '',
  usage_kind TEXT NOT NULL DEFAULT 'unknown'
    CHECK (usage_kind IN ('jsx','createElement','unknown')),
  content_hash TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_component_usage_component
  ON component_usage_edges(component_id, consumer_path);

CREATE TABLE component_dependency_edges (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES component_sources(id) ON DELETE CASCADE,
  from_component_id TEXT NOT NULL REFERENCES component_entries(id) ON DELETE CASCADE,
  to_component_id TEXT,
  target_module TEXT NOT NULL,
  relation TEXT NOT NULL DEFAULT 'unknown'
    CHECK (relation IN ('imports','composes','unknown')),
  confidence TEXT NOT NULL DEFAULT 'low'
    CHECK (confidence IN ('high','medium','low'))
);
CREATE INDEX idx_component_dependency_from
  ON component_dependency_edges(from_component_id);

CREATE TABLE component_tokens (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES component_sources(id) ON DELETE CASCADE,
  token_name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other'
    CHECK (category IN ('color','typography','spacing','radius','shadow','motion','other')),
  raw_value TEXT NOT NULL DEFAULT '',
  theme_name TEXT,
  relative_file_path TEXT NOT NULL,
  line INTEGER,
  content_hash TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  UNIQUE (source_id, token_name, theme_name)
);
CREATE INDEX idx_component_tokens_source
  ON component_tokens(source_id, category);

CREATE TABLE component_scan_runs (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES component_sources(id) ON DELETE CASCADE,
  status TEXT NOT NULL
    CHECK (status IN ('queued','running','succeeded','partial','failed','cancelled')),
  started_at TEXT,
  finished_at TEXT,
  files_seen INTEGER NOT NULL DEFAULT 0,
  files_parsed INTEGER NOT NULL DEFAULT 0,
  components_found INTEGER NOT NULL DEFAULT 0,
  errors_text TEXT,
  scanner_version TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_component_scan_runs_source
  ON component_scan_runs(source_id, started_at DESC);
"#,
    ),
    // 能力中心（v118/v119，2026-11-30）：Skill 文件/来源/扫描域、MCP 确认、默认 Profile 与 Recipe 运行状态。
    crate::capability::schema::MIGRATION_118,
    crate::capability::schema::MIGRATION_119,
];

/// 历史测试数据的保守回填（幂等）。
///
/// 只标记「可证明」的测试数据：压测脚本固定使用 `http-perf-` 会话/轮次前缀且
/// 会话与轮次必须同时命中；自测会话使用保留前缀；mock 来源整体隔离。
/// 不满足组合条件的行保持 `real`，由数据审计报告列为「需人工确认」，绝不误删。
pub fn backfill_origin_labels(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        r#"
-- 来源类别
UPDATE agent_sources SET category = 'mock' WHERE (kind = 'mock' OR id = 'mock') AND category = 'real';
UPDATE agent_sources SET category = 'benchmark' WHERE id = 'bench' AND category = 'real';

-- 事件：先自测，再压测（要求 session/run 双前缀），最后 mock 来源覆盖
UPDATE agent_events SET origin = 'selftest'
WHERE origin = 'real' AND session_external_id LIKE 'taskdock-selftest-%';
UPDATE agent_events SET origin = 'benchmark'
WHERE origin = 'real' AND source_id <> 'mock'
  AND session_external_id LIKE 'http-perf-%' AND run_external_id LIKE 'http-perf-%';
UPDATE agent_events SET origin = 'mock' WHERE origin = 'real' AND source_id = 'mock';
UPDATE agent_events SET origin = 'benchmark' WHERE origin = 'real' AND source_id = 'bench';

-- 会话：压测会话必须存在同来源、同会话的 http-perf 轮次作为佐证
UPDATE agent_sessions SET origin = 'mock' WHERE origin = 'real' AND source_id = 'mock';
UPDATE agent_sessions SET origin = 'selftest'
WHERE origin = 'real' AND external_id LIKE 'taskdock-selftest-%';
UPDATE agent_sessions SET origin = 'benchmark'
WHERE origin = 'real' AND source_id <> 'mock' AND external_id LIKE 'http-perf-%'
  AND EXISTS (
    SELECT 1 FROM agent_runs r
    WHERE r.session_id = agent_sessions.id AND r.external_run_id LIKE 'http-perf-%'
  );
UPDATE agent_sessions SET origin = 'benchmark' WHERE origin = 'real' AND source_id = 'bench';

-- 轮次
UPDATE agent_runs SET origin = 'mock' WHERE origin = 'real' AND source_id = 'mock';
UPDATE agent_runs SET origin = 'selftest'
WHERE origin = 'real' AND EXISTS (
  SELECT 1 FROM agent_sessions s
  WHERE s.id = agent_runs.session_id AND s.external_id LIKE 'taskdock-selftest-%'
);
UPDATE agent_runs SET origin = 'benchmark'
WHERE origin = 'real' AND source_id <> 'mock' AND external_run_id LIKE 'http-perf-%'
  AND EXISTS (
    SELECT 1 FROM agent_sessions s
    WHERE s.id = agent_runs.session_id AND s.external_id LIKE 'http-perf-%'
  );
UPDATE agent_runs SET origin = 'benchmark' WHERE origin = 'real' AND source_id = 'bench';

-- 实例：来源可证明，或只被压测轮次引用且从未被真实轮次引用
UPDATE agent_instances SET origin = 'mock' WHERE origin = 'real' AND source_id = 'mock';
UPDATE agent_instances SET origin = 'benchmark' WHERE origin = 'real' AND source_id = 'bench';
UPDATE agent_instances SET origin = 'benchmark'
WHERE origin = 'real' AND source_id <> 'mock'
  AND EXISTS (SELECT 1 FROM agent_runs r WHERE r.instance_id = agent_instances.id AND r.origin = 'benchmark')
  AND NOT EXISTS (SELECT 1 FROM agent_runs r WHERE r.instance_id = agent_instances.id AND r.origin = 'real');

-- 通知：按所属轮次的 origin 归类；轮次已删除的通知无法证明，保持 real 待人工确认
UPDATE notification_history SET agent_origin = COALESCE(
  (SELECT r.origin FROM agent_runs r WHERE r.id = notification_history.ref_id), agent_origin
) WHERE ref_type = 'agent_run' AND agent_origin = 'real';

-- 旧版按事件 ID 的「已处理」映射到轮次级稳定 ID（保留审计记录，不删除旧行）
INSERT OR IGNORE INTO action_acks (event_id, acked_at)
SELECT 'run:' || r.id, a.acked_at
FROM action_acks a
JOIN agent_events e ON e.id = a.event_id
JOIN agent_runs r ON r.source_id = e.source_id AND r.external_run_id = e.run_external_id
WHERE e.run_external_id IS NOT NULL
  AND a.event_id NOT LIKE 'run:%'
  AND a.event_id NOT LIKE 'notification:%'
  AND r.origin = 'real';
"#,
    )?;
    Ok(())
}

pub struct Db {
    /// 唯一写连接：SQLite 单写者，写事务在它上面串行化。
    writer: Mutex<Connection>,
    /// 只读连接池（WAL 快照读）；内存库为空，回退写连接。
    readers: Vec<Mutex<Connection>>,
    /// 数据库文件路径（内存库为 None），用于诊断 WAL/主库文件大小。
    path: Option<std::path::PathBuf>,
    next_reader: AtomicUsize,
    /// 读查询延迟采样（轻量原子计数，供性能诊断；采样本身 < 1µs）。
    read_calls: AtomicU64,
    read_nanos: AtomicU64,
    read_slow: AtomicU64,
}

impl Db {
    /// 打开（或创建）数据库并执行迁移。
    pub fn open(path: &Path) -> AppResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        configure_writer(&conn)?;
        let prior_version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap_or(0);
        let mut db = Self {
            writer: Mutex::new(conn),
            readers: Vec::new(),
            path: Some(path.to_path_buf()),
            next_reader: AtomicUsize::new(0),
            read_calls: AtomicU64::new(0),
            read_nanos: AtomicU64::new(0),
            read_slow: AtomicU64::new(0),
        };
        db.migrate()?;
        db.seed(prior_version)?;
        db.readers = (0..READ_POOL_SIZE)
            .filter_map(|_| match open_reader(path) {
                Ok(c) => Some(Mutex::new(c)),
                Err(e) => {
                    tracing::warn!("只读连接打开失败（回退写连接读）: {}", e);
                    None
                }
            })
            .collect();
        Ok(db)
    }

    /// 内存数据库（测试用）。
    #[allow(dead_code)]
    pub fn open_in_memory() -> AppResult<Self> {
        let conn = Connection::open_in_memory()?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        let db = Self {
            writer: Mutex::new(conn),
            readers: Vec::new(),
            path: None,
            next_reader: AtomicUsize::new(0),
            read_calls: AtomicU64::new(0),
            read_nanos: AtomicU64::new(0),
            read_slow: AtomicU64::new(0),
        };
        db.migrate()?;
        db.seed(0)?;
        Ok(db)
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        // 锁中毒时不 panic：前一次 panic 的连接依然可用（SQLite 连接本身未损坏）。
        self.writer.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 只读查询：优先使用读连接池；内存库回退到写连接。
    /// 注意：只读连接上禁止执行写语句（PRAGMA query_only=ON 会直接报错）。
    pub fn with_read<T>(&self, f: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
        if self.readers.is_empty() {
            return self.with_conn(f);
        }
        let started = Instant::now();
        let start = self.next_reader.fetch_add(1, Ordering::Relaxed) % self.readers.len();
        // 跳过被长快照读占用的连接（如完整备份），否则普通查询会排队等整个备份结束。
        // 全部繁忙时仍阻塞在起始连接上（不失败，保持旧行为）。
        let mut conn = None;
        for offset in 0..self.readers.len() {
            match self.readers[(start + offset) % self.readers.len()].try_lock() {
                Ok(guard) => {
                    conn = Some(guard);
                    break;
                }
                Err(std::sync::TryLockError::Poisoned(e)) => {
                    conn = Some(e.into_inner());
                    break;
                }
                Err(std::sync::TryLockError::WouldBlock) => {}
            }
        }
        let conn = match conn {
            Some(guard) => guard,
            None => self.readers[start]
                .lock()
                .unwrap_or_else(|e| e.into_inner()),
        };
        let out = f(&conn);
        let elapsed = started.elapsed();
        self.read_calls.fetch_add(1, Ordering::Relaxed);
        self.read_nanos
            .fetch_add(elapsed.as_nanos() as u64, Ordering::Relaxed);
        if elapsed.as_millis() >= 100 {
            self.read_slow.fetch_add(1, Ordering::Relaxed);
        }
        out
    }

    /// 读查询延迟摘要（诊断面板）。采样 = 一次 with_read 调用（含排队等锁）。
    pub fn read_stats(&self) -> serde_json::Value {
        let calls = self.read_calls.load(Ordering::Relaxed);
        let nanos = self.read_nanos.load(Ordering::Relaxed);
        let avg_ms = if calls == 0 {
            0.0
        } else {
            ((nanos as f64 / calls as f64) / 1_000_000.0 * 100.0).round() / 100.0
        };
        serde_json::json!({
            "pool_size": self.readers.len(),
            "calls": calls,
            "avg_ms": avg_ms,
            "slow_queries_100ms": self.read_slow.load(Ordering::Relaxed),
        })
    }

    /// SQLite 文件与缓存诊断：页缓存/空闲页/WAL 大小，用于区分「SQLite 缓存增长」与其他内存。
    /// 只读 PRAGMA，不改变任何状态。
    pub fn storage_stats(&self) -> serde_json::Value {
        let pragmas = self
            .with_read(|conn| {
                let page_count: i64 = conn.query_row("PRAGMA page_count", [], |r| r.get(0))?;
                let page_size: i64 = conn.query_row("PRAGMA page_size", [], |r| r.get(0))?;
                let freelist: i64 =
                    conn.query_row("PRAGMA freelist_count", [], |r| r.get(0))?;
                let cache_size: i64 = conn.query_row("PRAGMA cache_size", [], |r| r.get(0))?;
                let journal: String =
                    conn.query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
                let autockpt: i64 = conn
                    .query_row("PRAGMA wal_autocheckpoint", [], |r| r.get(0))
                    .unwrap_or(-1);
                Ok(serde_json::json!({
                    "page_count": page_count,
                    "page_size": page_size,
                    "freelist_pages": freelist,
                    "cache_size": cache_size,
                    "cache_kib": if cache_size < 0 { -cache_size } else { cache_size * page_size / 1024 },
                    "journal_mode": journal,
                    "wal_autocheckpoint_pages": autockpt,
                }))
            })
            .unwrap_or_else(|e| serde_json::json!({ "error": e.to_string() }));
        let size_of = |p: &Path| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
        let (db_bytes, wal_bytes, shm_bytes) = match &self.path {
            Some(p) => {
                let wal = std::path::PathBuf::from(format!("{}-wal", p.display()));
                let shm = std::path::PathBuf::from(format!("{}-shm", p.display()));
                (size_of(p), size_of(&wal), size_of(&shm))
            }
            None => (0, 0, 0),
        };
        serde_json::json!({
            "read_pool": self.readers.len(),
            "db_bytes": db_bytes,
            "wal_bytes": wal_bytes,
            "shm_bytes": shm_bytes,
            "pragma": pragmas,
            "read": self.read_stats(),
        })
    }

    /// 库内已应用的最大事件受理序号（启动/恢复备份后抬高全局序号起点）。
    pub fn max_ingest_seq(&self) -> AppResult<u64> {
        self.with_read(|conn| {
            conn.query_row(
                "SELECT COALESCE(MAX(last_ingest_seq), 0) FROM agent_runs",
                [],
                |r| r.get::<_, i64>(0),
            )
            .map(|v| v.max(0) as u64)
            .map_err(AppError::from)
        })
    }

    pub fn migrate(&self) -> AppResult<()> {
        let conn = self.conn();
        let current: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        apply_migrations(&conn, current, MIGRATIONS)?;
        // v12 一次性回填：只在首次升级时扫描历史；导入备份后由 data 模块显式重跑。
        let backfilled: Option<String> = conn
            .query_row(
                "SELECT value FROM application_settings WHERE key = 'origin_backfill_v12'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if backfilled.is_none() {
            backfill_origin_labels(&conn)?;
            conn.execute(
                "INSERT OR REPLACE INTO application_settings (key, value, updated_at) VALUES ('origin_backfill_v12', 'true', ?1)",
                rusqlite::params![crate::agents::now_iso()],
            )?;
            tracing::info!("已回填事件来源分类（v12）");
        }
        Ok(())
    }

    /// 首次启动写入默认数据。
    ///
    /// `prior_version` 是迁移前的 `PRAGMA user_version`：0 表示全新库，
    /// < 7 表示从没有剪贴板模块的旧版本升级。剪贴板键不再每次启动补齐，
    /// 否则用户配置丢失会被默认值静默覆盖（详见 `seed_clipboard_config`）。
    fn seed(&self, prior_version: i64) -> AppResult<()> {
        let now = crate::agents::now_iso();
        let conn = self.conn();
        // 来源预置由迁移（含 v2 INSERT OR IGNORE）统一完成，避免两份清单漂移。
        // 默认设置
        let defaults: &[(&str, &str)] = &[
            ("theme", "\"system\""),
            ("mode", "\"full\""),
            ("material", "\"glass\""),
            ("snap_enabled", "true"),
            ("autostart", "false"),
            ("hotkey_enabled", "true"),
            ("http_enabled", "true"),
            ("http_port", "47821"),
            ("mock_enabled", "true"),
            ("notify_reminder", "true"),
            ("notify_agent", "true"),
            ("notify_muted", "false"),
            ("notify_burst_max", "3"),
            ("notify_rate_window_secs", "60"),
            ("notify_done_aggregate", "true"),
            ("agent_alert_sound", "true"),
            ("overdue_grace_hours", "24"),
            ("stale_run_minutes", "15"),
            ("auto_backup", "true"),
            ("backup_retain_days", "7"),
            // 事件接入管线与保留策略（v0.5 性能专项）
            ("ingest_queue_capacity", "1024"),
            ("ingest_batch_size", "100"),
            ("ingest_coalesce_ms", "250"),
            ("agent_event_retention_days", "30"),
            ("agent_event_max_rows", "200000"),
            ("agent_event_archive", "true"),
            ("agent_inbox_max_file_bytes", "4194304"),
            ("agent_inbox_max_files", "200"),
            ("perf_diagnostics_enabled", "true"),
        ];
        for (k, v) in defaults {
            conn.execute(
                "INSERT OR IGNORE INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)",
                rusqlite::params![k, v, now],
            )?;
        }
        // HTTP 接入令牌：首次启动生成随机令牌
        let has_token: i64 = conn.query_row(
            "SELECT COUNT(*) FROM application_settings WHERE key = 'http_token'",
            [],
            |r| r.get(0),
        )?;
        if has_token == 0 {
            let token = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO application_settings (key, value, updated_at) VALUES ('http_token', ?1, ?2)",
                rusqlite::params![serde_json::to_string(&token)?, now],
            )?;
        }
        seed_clipboard_config(&conn, prior_version)?;
        seed_clipboard_consent(&conn)?;
        Ok(())
    }

    pub fn get_setting(&self, key: &str) -> AppResult<Option<serde_json::Value>> {
        let conn = self.conn();
        let raw: Option<String> = conn
            .query_row(
                "SELECT value FROM application_settings WHERE key = ?1",
                rusqlite::params![key],
                |r| r.get(0),
            )
            .optional()?;
        Ok(raw.map(|s| serde_json::from_str(&s).unwrap_or(serde_json::Value::Null)))
    }

    pub fn set_setting(&self, key: &str, value: serde_json::Value) -> AppResult<()> {
        let now = crate::agents::now_iso();
        let conn = self.conn();
        conn.execute(
            "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            rusqlite::params![key, serde_json::to_string(&value)?, now],
        )?;
        Ok(())
    }

    /// 读取全部设置为 JSON 对象（前端一次性获取）。
    pub fn all_settings(&self) -> AppResult<serde_json::Value> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT key, value FROM application_settings")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut map = serde_json::Map::new();
        for row in rows {
            let (k, v) = row?;
            map.insert(
                k,
                serde_json::from_str(&v).unwrap_or(serde_json::Value::Null),
            );
        }
        Ok(serde_json::Value::Object(map))
    }

    /// 原始键值读取：保留 JSON 损坏的字符串，供剪贴板配置做 fail-closed 判断。
    ///
    /// `all_settings` 会把非法 JSON 静默转成 Null，无法区分「键缺失」「值损坏」
    /// 与「数据库读取失败」；剪贴板隐私开关不能建立在这种有损视图上。
    pub fn all_settings_raw(&self) -> AppResult<Vec<(String, String)>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT key, value FROM application_settings")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn get_setting_raw(&self, key: &str) -> AppResult<Option<String>> {
        let conn = self.conn();
        conn.query_row(
            "SELECT value FROM application_settings WHERE key = ?1",
            rusqlite::params![key],
            |r| r.get(0),
        )
        .optional()
        .map_err(AppError::from)
    }

    pub fn with_conn<T>(&self, f: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
        let conn = self.conn();
        f(&conn)
    }

    /// 为长耗时后台任务打开独立连接（WAL 下可与主写连接并发）：
    /// 用于回收站索引扫描等「分钟级、分批提交」的任务，避免长时间占用
    /// 唯一写连接导致其他模块的写入排队。
    pub fn open_worker_connection(&self) -> AppResult<Connection> {
        let path = self
            .path
            .as_ref()
            .ok_or_else(|| AppError::Validation("内存数据库不支持后台任务连接".into()))?;
        let conn = Connection::open(path)?;
        configure_writer(&conn)?;
        Ok(conn)
    }

    /// Execute a group of writes on the single writer connection as one transaction.
    /// The closure receives the transaction through `Connection` deref and must not
    /// start or commit a nested transaction. Returning an error rolls back all writes.
    pub fn with_transaction<T>(&self, f: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let value = f(&tx)?;
        tx.commit()?;
        Ok(value)
    }
}

/// 事务内写入设置：缺失时插入，已存在时覆盖。
fn put_setting(
    conn: &Connection,
    key: &str,
    value: &serde_json::Value,
    now: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        rusqlite::params![key, serde_json::to_string(value)?, now],
    )?;
    Ok(())
}

/// 事务内写入设置：已存在时不覆盖（初始化专用）。
fn insert_setting_if_absent(
    conn: &Connection,
    key: &str,
    value: &serde_json::Value,
    now: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT OR IGNORE INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)",
        rusqlite::params![key, serde_json::to_string(value)?, now],
    )?;
    Ok(())
}

/// 剪贴板配置的初始化策略。
///
/// - 已有来源标记：配置已初始化，绝不补齐缺失键；
/// - 全新库（user_version=0）：写入产品默认值但**默认不采集**（`clipboard_enabled=false`），
///   来源 `fresh_default`，等待首次隐私授权；
/// - 无剪贴板模块的旧库（0<version<7）：写入默认值但强制暂停，来源
///   `legacy_upgrade_paused`，等待用户确认后显式恢复；
/// - v7+ 已初始化库却没有任何剪贴板键：只记录 `missing`，保持缺失并
///   fail-closed，等待用户显式修复，不得按默认值自动开启；
/// - 只有部分键：记录 `existing`，不补齐，缺失键由读取路径 fail-closed。
///
/// 整个初始化在一个事务内完成，失败不留下半套配置。
fn seed_clipboard_config(conn: &Connection, prior_version: i64) -> AppResult<()> {
    let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let marker: i64 = tx.query_row(
        "SELECT COUNT(*) FROM application_settings WHERE key = ?1",
        rusqlite::params![CLIPBOARD_ORIGIN_KEY],
        |r| r.get(0),
    )?;
    if marker > 0 {
        return Ok(());
    }
    let now = crate::agents::now_iso();
    let mut present = 0usize;
    for key in CLIPBOARD_SETTING_KEYS {
        let exists: i64 = tx.query_row(
            "SELECT COUNT(*) FROM application_settings WHERE key = ?1",
            rusqlite::params![key],
            |r| r.get(0),
        )?;
        if exists > 0 {
            present += 1;
        }
    }
    let origin = if present > 0 {
        CLIPBOARD_ORIGIN_EXISTING
    } else if prior_version == 0 {
        write_clipboard_defaults(&tx, false, false, &now)?;
        CLIPBOARD_ORIGIN_FRESH
    } else if prior_version < 7 {
        write_clipboard_defaults(&tx, true, true, &now)?;
        CLIPBOARD_ORIGIN_LEGACY_PAUSED
    } else {
        CLIPBOARD_ORIGIN_MISSING
    };
    put_setting(&tx, CLIPBOARD_ORIGIN_KEY, &serde_json::json!(origin), &now)?;
    tx.commit()?;
    Ok(())
}

/// 授权记录的初始化：只写一次，缺失键按来源推导「待确认」状态。
///
/// 与设置初始化分开：`clipboard_config_origin` 只说明配置来源，
/// 授权记录说明「用户是否被告知并同意」。升级用户即使已经有关闭/开启偏好，
/// 也必须先经过一次确认；确认前不改写任何既有设置（不删历史、不改采集偏好）。
fn seed_clipboard_consent(conn: &Connection) -> AppResult<()> {
    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM application_settings WHERE key = ?1",
        rusqlite::params![crate::clipboard::consent::CONSENT_KEY],
        |r| r.get(0),
    )?;
    if exists > 0 {
        // 已存在（含损坏记录）：不覆盖，由读取路径 fail-closed 等用户重新决定。
        return Ok(());
    }
    let raw = read_all_settings_raw(conn)?;
    let origin = raw
        .get(CLIPBOARD_ORIGIN_KEY)
        .and_then(|s| serde_json::from_str::<String>(s).ok());
    let mut settings = Settings::default();
    if settings.reload_clipboard_raw(&raw).is_some() {
        // 配置本身不可靠时也仍要写入待确认记录，让界面能展示「未授权」而不是空白。
        tracing::warn!("剪贴板配置不可靠，授权记录按待确认写入");
    }
    let record = crate::clipboard::consent::pending_record(&settings, origin.as_deref(), None);
    insert_setting_if_absent(
        conn,
        crate::clipboard::consent::CONSENT_KEY,
        &serde_json::to_value(&record)?,
        &crate::agents::now_iso(),
    )?;
    Ok(())
}

fn write_clipboard_defaults(
    conn: &Connection,
    enabled: bool,
    paused: bool,
    now: &str,
) -> AppResult<()> {
    for key in CLIPBOARD_SETTING_KEYS {
        let Some(mut value) = Settings::clipboard_setting_default(key) else {
            continue;
        };
        if *key == "clipboard_paused" {
            value = serde_json::json!(paused);
        }
        if *key == "clipboard_enabled" {
            value = serde_json::json!(enabled);
        }
        insert_setting_if_absent(conn, key, &value, now)?;
    }
    Ok(())
}

fn configure_writer(conn: &Connection) -> AppResult<()> {
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    Ok(())
}

fn open_reader(path: &Path) -> AppResult<Connection> {
    let conn = Connection::open(path)?;
    conn.pragma_update(None, "query_only", true)?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    Ok(conn)
}

// rusqlite optional 扩展
use rusqlite::OptionalExtension;

/// 测试专用：迁移列表只读访问（用于构造历史 schema 夹具，生产代码不暴露迁移文本）。
#[cfg(debug_assertions)]
#[doc(hidden)]
pub fn migrations_for_test() -> &'static [(i64, &'static str)] {
    MIGRATIONS
}

/// 按序应用迁移：每一步迁移 SQL 与 user_version 更新在同一个事务内原子提交。
///
/// 修复缺陷：此前 execute_batch 与 pragma_update 是两条独立语句，迁移中途失败
/// （磁盘满/进程被杀）会留下「半套 DDL + 旧 user_version」，下次启动重放迁移
/// 必然撞「table already exists」，数据库永久打不开。原子化后失败整体回滚，
/// user_version 不变，可安全重试。
pub fn apply_migrations(
    conn: &Connection,
    current: i64,
    migrations: &[(i64, &str)],
) -> AppResult<()> {
    for (version, sql) in migrations {
        if *version > current {
            conn.execute_batch("BEGIN IMMEDIATE")?;
            let applied = conn
                .execute_batch(sql)
                .and_then(|_| conn.pragma_update(None, "user_version", *version));
            match applied {
                Ok(()) => {
                    conn.execute_batch("COMMIT")?;
                    tracing::info!("数据库迁移至 v{}", version);
                }
                Err(e) => {
                    // 回滚失败的迁移：schema 与 user_version 均保持迁移前状态
                    let _ = conn.execute_batch("ROLLBACK");
                    return Err(AppError::from(e));
                }
            }
        }
    }
    Ok(())
}

/// 前端设置对象（与 application_settings 键一一对应，缺失走默认值）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Settings {
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_mode")]
    pub mode: String,
    /// 窗口材质：solid（不透明）| glass（毛玻璃，不支持时自动回退 solid）
    #[serde(default = "default_material")]
    pub material: String,
    /// 视觉预设（2026-11 收口）：frosted（默认）| dream-gradient。
    /// 与 theme（明暗）/ material（材质）正交；历史值 liquid-glass / clear
    /// 以及缺失/非法值统一归一为 frosted（见 `normalized_visual_preset`）。
    #[serde(default = "default_visual_preset")]
    pub visual_preset: String,
    /// 已废弃（2026-11）：清透预设下线后不再读取，仅保留键与默认值以兼容旧库/旧备份。
    /// 不做破坏性迁移，旧值原样保留；前端不再写入 `html[data-clear-fg]`。
    #[serde(default = "default_clear_foreground")]
    pub clear_foreground: String,
    #[serde(default = "default_true")]
    pub snap_enabled: bool,
    /// 边缘吸附展示形态：`capsule`（默认，老库缺键自动兼容）| `full`。
    #[serde(default = "default_snap_display_mode")]
    pub snap_display_mode: String,
    /// 工具面板宽度（CSS px，280–480）：停靠期拖拽面板内侧边调整并持久化。
    /// 前端拖拽即设置入口；旧库缺键按默认 340，不做迁移。
    #[serde(default = "default_capsule_panel_width")]
    pub capsule_panel_width: u32,
    #[serde(default)]
    pub autostart: bool,
    #[serde(default = "default_true")]
    pub hotkey_enabled: bool,
    #[serde(default = "default_true")]
    pub http_enabled: bool,
    #[serde(default = "default_http_port")]
    pub http_port: u16,
    #[serde(default)]
    pub http_token: String,
    /// Agent MCP Server（v37）：loopback bridge 开关，默认关闭；
    /// 启用后 stdio MCP 子命令才能经 mcp-transport.json 连入。
    #[serde(default)]
    pub mcp_server_enabled: bool,
    /// Agent 共享工作空间根目录（空 = 数据目录下 `TaskDock-Agent-Workspace`）。
    /// 由用户显式选择，代码不扫描磁盘猜测；与 Git 仓库无绑定。
    #[serde(default)]
    pub agent_workspace_path: String,
    /// 文件监听（默认关闭）：开启后按 20s 轮询受控导入目录。
    #[serde(default)]
    pub agent_workspace_watch_enabled: bool,
    /// 本地 REST API（默认关闭，只监听 127.0.0.1；远程访问本轮不实现）。
    #[serde(default)]
    pub agent_api_enabled: bool,
    #[serde(default = "default_agent_api_port")]
    pub agent_api_port: u16,
    /// 手机接入（v0.16）：允许手机在同一局域网内配对与连接。默认关闭；
    /// 只有显式开启时才监听局域网端口，关闭后立即停止监听并作废配对会话。
    #[serde(default)]
    pub mobile_sync_enabled: bool,
    /// 手机接入监听端口（仅监听局域网 IPv4；默认 47822，需与 Agent 接入端口区分）。
    #[serde(default = "default_mobile_sync_port")]
    pub mobile_sync_port: u16,
    #[serde(default = "default_true")]
    pub mock_enabled: bool,
    #[serde(default = "default_true")]
    pub notify_reminder: bool,
    #[serde(default = "default_true")]
    pub notify_agent: bool,
    #[serde(default)]
    pub notify_muted: bool,
    /// 通知风暴治理：窗口内最多独立弹窗数（1~20）
    #[serde(default = "default_notify_burst")]
    pub notify_burst_max: u32,
    /// 通知风暴治理：限流窗口（秒，10~3600）
    #[serde(default = "default_notify_window")]
    pub notify_rate_window_secs: u32,
    /// 高频完成合并为一条摘要（关闭后逐个弹出，仍受频率上限约束）
    #[serde(default = "default_true")]
    pub notify_done_aggregate: bool,
    /// Agent 异常（waiting/failed）时隐藏态胶囊脉动 + 提示音（v0.6 异常变响）
    #[serde(default = "default_true")]
    pub agent_alert_sound: bool,
    #[serde(default = "default_grace")]
    pub overdue_grace_hours: u32,
    #[serde(default = "default_stale")]
    pub stale_run_minutes: u32,
    #[serde(default = "default_true")]
    pub auto_backup: bool,
    #[serde(default = "default_retain")]
    pub backup_retain_days: u32,
    // ── 事件接入管线 / 保留 / 诊断（v0.5 性能专项；带默认值，旧库无需迁移键）──
    /// 有界队列容量（事件数）
    #[serde(default = "default_ingest_capacity")]
    pub ingest_queue_capacity: usize,
    /// 单事务最大事件数
    #[serde(default = "default_ingest_batch")]
    pub ingest_batch_size: usize,
    /// 合并窗口（毫秒，200~500）
    #[serde(default = "default_ingest_coalesce")]
    pub ingest_coalesce_ms: u64,
    /// agent_events 保留天数（0 = 不按时间清理）
    #[serde(default = "default_event_retention")]
    pub agent_event_retention_days: u32,
    /// agent_events 最大行数（0 = 不按行数清理）
    #[serde(default = "default_event_max_rows")]
    pub agent_event_max_rows: u64,
    /// 清理前是否先归档为 JSONL（默认开启；不静默丢弃历史）
    #[serde(default = "default_true")]
    pub agent_event_archive: bool,
    /// 文件投递单文件上限（字节）
    #[serde(default = "default_inbox_max_file")]
    pub agent_inbox_max_file_bytes: u64,
    /// 文件投递每轮最多处理的文件数
    #[serde(default = "default_inbox_max_files")]
    pub agent_inbox_max_files: usize,
    /// 性能诊断采集开关（关闭后仅保留最小计数，不采样延迟分位）
    #[serde(default = "default_true")]
    pub perf_diagnostics_enabled: bool,
    // ── 导航偏好（v0.4；全部带默认值，旧库无键也能反序列化）──
    /// 优先唤醒现有窗口（而非重复启动）
    #[serde(default = "default_true")]
    pub nav_prefer_focus: bool,
    /// 允许启动未运行的程序（关闭后仅唤醒已有窗口）
    #[serde(default = "default_true")]
    pub nav_allow_launch: bool,
    /// 精准跳转失败时按层级降级（关闭则直接报错）
    #[serde(default = "default_true")]
    pub nav_fallback: bool,
    /// 记住上次选择的窗口（多窗口应用）
    #[serde(default = "default_true")]
    pub nav_remember_window: bool,
    /// 默认浏览器 app_key（空 = 系统默认浏览器）
    #[serde(default)]
    pub nav_default_browser: String,
    /// 生活记录默认货币（ISO 4217 三位代码；空 = 未配置）。
    ///
    /// 只用于「金额已填写但用户没选货币」时补齐；空值时必须让用户显式选择，
    /// 绝不默认假设人民币（任务书 5.1）。
    #[serde(default)]
    pub life_default_currency: String,
    /// 工作区批量启动数量上限
    #[serde(default = "default_workspace_max")]
    pub nav_workspace_max: u32,
    // ── 开发工作台（2026-11）──
    /// 当前关注的开发任务 ID（tasks.id 的字符串形式；空 = 未设置）。
    /// 只由用户显式设置/切换，不自动推断——关联必须有可靠身份依据。
    /// 任务被删除后保留原值，由前端读侧校验并如实展示失效状态，
    /// 不在删除路径联动清理设置（避免给 delete_task 增加隐藏副作用）。
    #[serde(default)]
    pub workbench_current_task: String,
    /// 当前关注的开发项目 ID（dev_projects.id；空 = 未设置）。
    /// 与 workbench_current_task 同一语义：只由用户显式设置/切换，不自动推断；
    /// 项目被删除后保留原值，由前端读侧校验并如实展示失效状态。
    #[serde(default)]
    pub workbench_current_project: String,
    // ── 模块独立启停（v0.5.2；关闭只停本模块的后台动作，Agent 接入不受影响）──
    /// 工作现场：关闭后停止捕获与后台恢复，历史数据保留
    #[serde(default = "default_true")]
    pub workspace_enabled: bool,
    /// 行动中心：长期停用。关闭后 `actions::feed` 返回空 Feed、徽标归零，
    /// 原始 Agent 事件仍照常入库；与临时暂停（`actions_paused`）语义分离。
    #[serde(default = "default_true")]
    pub actions_enabled: bool,
    /// 行动中心临时暂停：只停止自动聚合刷新与徽标更新；历史/通知仍可手动查看，
    /// 原始 Agent 事件继续入库。不得用它替代 `actions_enabled` 的长期停用语义。
    #[serde(default)]
    pub actions_paused: bool,
    /// 提醒调度暂停：暂停期间到期提醒**保持未触发**（不写 fired、不推进重复任务），
    /// 恢复后由既有过期补偿语义补触发。任务、提醒数据与通知历史都不删除。
    #[serde(default)]
    pub reminders_paused: bool,
    // ── 智能剪贴板（v0.5；全部带默认值，旧库无键也能反序列化）──
    /// 全局监听开关（关闭后不再记录任何新的剪贴板内容）
    #[serde(default = "default_true")]
    pub clipboard_enabled: bool,
    /// 临时暂停（与 enabled 区分：恢复时保留用户的总开关偏好）
    #[serde(default)]
    pub clipboard_paused: bool,
    #[serde(default = "default_true")]
    pub clipboard_capture_images: bool,
    #[serde(default = "default_true")]
    pub clipboard_capture_files: bool,
    #[serde(default = "default_true")]
    pub clipboard_capture_html: bool,
    /// 连续截图自动分组
    #[serde(default = "default_true")]
    pub clipboard_auto_group: bool,
    /// 连续截图分组窗口（秒）
    #[serde(default = "default_clip_group_window")]
    pub clipboard_group_window_secs: u32,
    /// 非收藏条目的保留天数
    #[serde(default = "default_clip_retention")]
    pub clipboard_retention_days: u32,
    /// Agent 导出目录保留天数（手动清理与自动清理共用）
    #[serde(default = "default_clip_export_retention")]
    pub clipboard_export_retention_days: u32,
    /// 启动时自动清理过期 Agent 导出（默认关闭，避免静默删除用户文件）
    #[serde(default)]
    pub clipboard_export_auto_purge: bool,
    /// 最大条目数（非收藏、非置顶）
    #[serde(default = "default_clip_max_items")]
    pub clipboard_max_items: u32,
    /// 资产最大占用（MB）
    #[serde(default = "default_clip_max_storage")]
    pub clipboard_max_storage_mb: u32,
    /// 应用排除名单（小写 exe 名，逗号/换行分隔）
    #[serde(default = "default_clip_exclude")]
    pub clipboard_exclude_apps: String,
    /// 逐项粘贴的步骤间隔（毫秒）；文本/链接基准值
    #[serde(default = "default_clip_paste_interval")]
    pub clipboard_paste_interval_ms: u32,
    /// 图片粘贴间隔：目标应用解码大图更慢，默认更保守
    #[serde(default = "default_clip_paste_image_interval")]
    pub clipboard_paste_interval_image_ms: u32,
    /// 富文本粘贴间隔
    #[serde(default = "default_clip_paste_html_interval")]
    pub clipboard_paste_interval_html_ms: u32,
    /// 文件列表粘贴间隔
    #[serde(default = "default_clip_paste_files_interval")]
    pub clipboard_paste_interval_files_ms: u32,
    /// 高置信敏感内容过滤（如 PEM 私钥）；不宣称能识别全部密码/令牌
    #[serde(default = "default_true")]
    pub clipboard_sensitive_filter: bool,
    /// 历史静态加密（ADR-0012）：开启后新采集的正文/HTML 落库前经剪贴板 CEK 加密。
    /// 默认关闭：升级用户保持现状，必须由用户显式开启并配合迁移工具批量加密旧记录；
    /// 未开启时读取路径仍兼容已加密记录（密文前缀驱动，不依赖本开关）。
    #[serde(default)]
    pub clipboard_encrypt_history: bool,
    /// 自动识别图片文字（默认关闭；第一阶段仅保存设置，不接入采集热路径）
    #[serde(default)]
    pub clipboard_ocr_auto: bool,
    /// 全局快速捕获上次选择的类型（task/idea/text/todo/link）
    #[serde(default = "default_capture_last_type")]
    pub quick_capture_last_type: String,
    // ── 文件暂存架（v0.8；全部带默认值，旧库无键也能反序列化）──
    /// 过期自动清理开关（默认关闭：只有用户主动启用才生效）
    #[serde(default)]
    pub shelf_auto_cleanup_enabled: bool,
    /// 无显式过期时间的条目按 created_at + 此天数参与自动清理
    #[serde(default = "default_shelf_retention")]
    pub shelf_retention_days: u32,
    /// 托管副本总配额（MB）；引用模式不计入配额
    #[serde(default = "default_shelf_max_storage")]
    pub shelf_max_storage_mb: u32,
    /// 暂存架可选收集规则（版本化 JSON）。默认空 = 无规则；规则默认关闭，
    /// 只支持「加标签 / 归组」两类可逆动作，不自动移动或删除文件。
    #[serde(default)]
    pub shelf_collect_rules: serde_json::Value,
    // ── 导航入口布局（v0.12；缺失时前端回退注册中心默认值）──
    /// 版本化 JSON：`{ version, left: [], capsule: [], known: {...} }`。
    /// 完整面板与停靠胶囊各自保存显隐与排序；后端只做结构校验，不参与语义合并。
    #[serde(default)]
    pub navigation_layout: serde_json::Value,
    // ── 统一工作台布局（U0；缺失时前端回退默认值）──
    /// 版本化 JSON：`{ version, route, projectId, detailOpen, navWidth, detailWidth }`。
    /// 与 `navigation_layout`（入口显隐/排序）正交：本键只保存工作台外壳自身的
    /// 上次路由、右栏显隐与分栏宽度；后端只做结构校验，不参与语义合并。
    #[serde(default)]
    pub workbench_layout: serde_json::Value,
    // ── 统一提示音 / 语音播报 / 本地语音缓存（v0.13；全部带默认值，旧库无键可反序列化）──
    /// 提示音总开关（与 TTS 总开关、系统通知显示开关相互独立）
    #[serde(default = "default_true")]
    pub audio_sound_enabled: bool,
    /// 提示音音量（0~100）
    #[serde(default = "default_sound_volume")]
    pub audio_sound_volume: u32,
    #[serde(default)]
    pub audio_sound_agent_started: bool,
    #[serde(default = "default_true")]
    pub audio_sound_agent_done: bool,
    #[serde(default = "default_true")]
    pub audio_sound_agent_waiting: bool,
    #[serde(default = "default_true")]
    pub audio_sound_agent_failed: bool,
    #[serde(default)]
    pub audio_sound_agent_disconnected: bool,
    #[serde(default = "default_true")]
    pub audio_sound_task_due: bool,
    #[serde(default = "default_true")]
    pub audio_sound_reminder: bool,
    /// 语音播报总开关（默认关闭；关闭时不初始化 WinRT 引擎）
    #[serde(default)]
    pub tts_enabled: bool,
    /// 自定义语音包功能总开关；默认停用以保持旧版播报行为。
    #[serde(default)]
    pub tts_voice_pack_enabled: bool,
    /// 当前语音包 ID；空值表示未选择。
    #[serde(default)]
    pub tts_voice_pack_id: String,
    /// 固定语音路由：auto | system | custom。
    #[serde(default = "default_tts_voice_route")]
    pub tts_voice_route: String,
    /// 用户选择的语音唯一 ID（空 = 按性别偏好自动选择中文语音）
    #[serde(default)]
    pub tts_voice_id: String,
    /// 性别偏好：auto | female | male（仅用于自动选择，不伪造缺省语音）
    #[serde(default = "default_tts_gender")]
    pub tts_voice_gender: String,
    /// 播报音量（0~100；仅影响播放，不参与合成缓存 Key）
    #[serde(default = "default_tts_volume")]
    pub tts_volume: u32,
    /// 语速百分比（50~200；由合成阶段决定，参与缓存 Key）
    #[serde(default = "default_tts_rate")]
    pub tts_rate: u32,
    #[serde(default = "default_true")]
    pub tts_speak_source: bool,
    #[serde(default)]
    pub tts_speak_title: bool,
    #[serde(default)]
    pub tts_agent_started: bool,
    #[serde(default = "default_true")]
    pub tts_agent_done: bool,
    #[serde(default = "default_true")]
    pub tts_agent_waiting: bool,
    #[serde(default = "default_true")]
    pub tts_agent_failed: bool,
    #[serde(default)]
    pub tts_agent_disconnected: bool,
    #[serde(default = "default_true")]
    pub tts_task_due: bool,
    #[serde(default = "default_true")]
    pub tts_reminder: bool,
    /// 固定语音持久化缓存开关（动态文本始终不落盘）
    #[serde(default = "default_true")]
    pub tts_cache_enabled: bool,
    /// 本地语音缓存容量上限（MB，1~2048，默认 50）
    #[serde(default = "default_tts_cache_max_mb")]
    pub tts_cache_max_mb: u32,
    // ── 项目工作空间（v49）──
    /// 当前打开/关注的工作空间项目 ID（workspace_projects.id；空 = 未设置）。
    /// 只由用户显式选择；项目删除后保留原值，由读侧校验并如实展示失效状态。
    /// 窗口几何 `workspace_window_rect` 属于窗口自管内部状态，不进入前端 Settings 快照。
    #[serde(default)]
    pub workspace_active_project: String,
    // ── 文件工作区布局（U2；缺失时前端回退默认布局）──
    /// 版本化 JSON：`{ version, states: {global|project:<id>}, templates, recentTemplates }`。
    /// 与 `workbench_layout`（工作台外壳）/`navigation_layout`（入口显隐排序）正交；
    /// 结构边界校验在 `commands/settings.rs`，后端只透传，不参与语义合并。
    #[serde(default)]
    pub file_workspace_layouts: serde_json::Value,
    /// 主界面关闭行为（2026-11-22 关闭策略）：`close_window`（默认，工作台关窗驻留
    /// 托盘）| `quit_app`（关闭入口统一走 request_exit 退出整个应用）。
    /// 旧库缺键按默认 `close_window`，不做破坏性迁移；读侧归一化见
    /// `normalized_window_close_behavior`。
    #[serde(default = "default_window_close_behavior")]
    pub window_close_behavior: String,
}

fn default_window_close_behavior() -> String {
    "close_window".into()
}

/// 关闭行为读侧归一化（与 `validate_setting` 的写侧枚举同一规则）：
/// 缺失由 serde 默认补齐；历史备份/手工改库带来的非法值一律回退 `close_window`。
pub fn normalized_window_close_behavior(value: &str) -> &'static str {
    match value {
        "quit_app" => "quit_app",
        _ => "close_window",
    }
}

fn default_theme() -> String {
    "system".into()
}
fn default_mode() -> String {
    "full".into()
}
fn default_material() -> String {
    "glass".into()
}
fn default_visual_preset() -> String {
    "frosted".into()
}

/// 视觉预设读侧归一化（与前端 `resolveVisualPreset` 同一规则）：
/// - `frosted` / `dream-gradient` 原样返回；
/// - 历史值 `liquid-glass` / `clear` → `frosted`；
/// - 缺失/损坏/非法 → `frosted`。
pub fn normalized_visual_preset(value: &str) -> &'static str {
    match value {
        "dream-gradient" => "dream-gradient",
        "frosted" => "frosted",
        "liquid-glass" | "clear" => "frosted",
        _ => "frosted",
    }
}

/// 显示模式读侧归一化（与前端 `resolveWindowMode` 同一规则）：
/// - `minimal` / `compact` / `full` 原样返回；
/// - 缺失/损坏/非法 → `full`（外壳始终存在一个有效视图槽）。
pub fn normalized_mode(value: &str) -> &'static str {
    match value {
        "minimal" => "minimal",
        "compact" => "compact",
        _ => "full",
    }
}
fn default_clear_foreground() -> String {
    "auto".into()
}
fn default_snap_display_mode() -> String {
    "capsule".into()
}
/// 工具面板默认宽度（与前端 `PANEL_WIDTH_CSS` / window_shape 常量一致）。
fn default_capsule_panel_width() -> u32 {
    340
}
fn default_true() -> bool {
    true
}
fn default_http_port() -> u16 {
    47821
}
fn default_mobile_sync_port() -> u16 {
    47822
}
/// Agent REST API 默认端口：与 http(47821)、手机接入(47822) 明确分段。
fn default_agent_api_port() -> u16 {
    47911
}
fn default_grace() -> u32 {
    24
}
fn default_stale() -> u32 {
    15
}
fn default_notify_burst() -> u32 {
    3
}
fn default_notify_window() -> u32 {
    60
}
fn default_retain() -> u32 {
    7
}
fn default_ingest_capacity() -> usize {
    1024
}
fn default_ingest_batch() -> usize {
    100
}
fn default_ingest_coalesce() -> u64 {
    250
}
fn default_event_retention() -> u32 {
    30
}
fn default_event_max_rows() -> u64 {
    200_000
}
fn default_inbox_max_file() -> u64 {
    4 * 1024 * 1024
}
fn default_inbox_max_files() -> usize {
    200
}
fn default_workspace_max() -> u32 {
    8
}
fn default_clip_group_window() -> u32 {
    45
}
fn default_clip_retention() -> u32 {
    30
}
fn default_clip_export_retention() -> u32 {
    7
}
fn default_clip_max_items() -> u32 {
    1000
}
fn default_clip_max_storage() -> u32 {
    512
}
fn default_clip_exclude() -> String {
    "keepass.exe,keepassxc.exe,1password.exe,bitwarden.exe,lastpass.exe,dashlane.exe,enpass.exe"
        .into()
}
fn default_clip_paste_interval() -> u32 {
    350
}
fn default_clip_paste_image_interval() -> u32 {
    1200
}
fn default_clip_paste_html_interval() -> u32 {
    600
}
fn default_clip_paste_files_interval() -> u32 {
    900
}
fn default_capture_last_type() -> String {
    "task".into()
}
fn default_sound_volume() -> u32 {
    70
}
fn default_tts_gender() -> String {
    "auto".into()
}
fn default_tts_voice_route() -> String {
    "auto".into()
}
fn default_tts_volume() -> u32 {
    80
}
fn default_tts_rate() -> u32 {
    100
}
fn default_tts_cache_max_mb() -> u32 {
    50
}
fn default_shelf_retention() -> u32 {
    30
}
fn default_shelf_max_storage() -> u32 {
    2048
}

impl Default for Settings {
    fn default() -> Self {
        serde_json::from_value(serde_json::json!({})).expect("Settings 默认值可反序列化")
    }
}

/// 剪贴板设置键白名单：安全读取、缺失兼容与显式修复都以此为准。
pub const CLIPBOARD_SETTING_KEYS: &[&str] = &[
    "clipboard_enabled",
    "clipboard_paused",
    "clipboard_capture_images",
    "clipboard_capture_files",
    "clipboard_capture_html",
    "clipboard_auto_group",
    "clipboard_group_window_secs",
    "clipboard_retention_days",
    "clipboard_export_retention_days",
    "clipboard_export_auto_purge",
    "clipboard_max_items",
    "clipboard_max_storage_mb",
    "clipboard_exclude_apps",
    "clipboard_paste_interval_ms",
    "clipboard_paste_interval_image_ms",
    "clipboard_paste_interval_html_ms",
    "clipboard_paste_interval_files_ms",
    "clipboard_sensitive_filter",
    "clipboard_encrypt_history",
    "clipboard_ocr_auto",
];

/// 剪贴板配置初始化来源（内部诊断标记，不出现在设置界面）。
///
/// 用来区分「首次安装默认值」「旧版本升级保守暂停」「已有配置」与
/// 「配置整体丢失」；只有后两者中的已有配置才谈得上用户授权。
pub const CLIPBOARD_ORIGIN_KEY: &str = "clipboard_config_origin";
pub const CLIPBOARD_ORIGIN_FRESH: &str = "fresh_default";
pub const CLIPBOARD_ORIGIN_LEGACY_PAUSED: &str = "legacy_upgrade_paused";
pub const CLIPBOARD_ORIGIN_EXISTING: &str = "existing";
pub const CLIPBOARD_ORIGIN_MISSING: &str = "missing";

/// 剪贴板配置读取失败的类别（只描述结构问题，不含任何设置值）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ClipboardConfigErrorKind {
    Database,
    /// 已初始化的配置缺少键：可能是用户配置丢失，不得按默认值自动开启。
    Missing,
    Json,
    Type,
    Range,
    /// 授权记录缺失/损坏/版本不认识：按未授权处理，需用户重新确认。
    Consent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardConfigError {
    pub kind: ClipboardConfigErrorKind,
    /// 只记录键名，绝不包含值（排除名单也可能含应用路径）。
    pub keys: Vec<String>,
}

impl ClipboardConfigError {
    pub fn message(&self) -> String {
        match self.kind {
            ClipboardConfigErrorKind::Database => {
                "无法读取剪贴板设置（数据库错误），已停止自动记录".into()
            }
            ClipboardConfigErrorKind::Json => format!(
                "剪贴板设置已损坏（{}），已停止自动记录",
                self.keys.join("、")
            ),
            ClipboardConfigErrorKind::Missing => format!(
                "剪贴板设置缺失（{}），无法确认用户授权，已停止自动记录",
                self.keys.join("、")
            ),
            ClipboardConfigErrorKind::Type => format!(
                "剪贴板设置类型错误（{}），已停止自动记录",
                self.keys.join("、")
            ),
            ClipboardConfigErrorKind::Range => format!(
                "剪贴板设置超出安全范围（{}），已停止自动记录",
                self.keys.join("、")
            ),
            ClipboardConfigErrorKind::Consent => {
                "剪贴板采集授权缺失或已损坏，已停止自动记录；请重新确认采集范围".into()
            }
        }
    }
}

/// 剪贴板配置的安全视图：任一相关键不可靠时 `capture_allowed=false`。
///
/// 授权记录（`consent`）是独立前置条件：只有 `Granted` 才允许采集，
/// 未授权/待确认/已撤回/记录损坏一律停止采集，但不删除历史、不影响粘贴。
#[derive(Debug, Clone)]
pub struct ClipboardConfig {
    pub settings: Settings,
    pub error: Option<ClipboardConfigError>,
    /// 初始化来源；缺失键被判定为异常时也保留来源用于诊断。
    pub origin: Option<String>,
    /// 版本化授权记录；缺失时读取路径按 `Consent` 异常 fail-closed。
    pub consent: Option<crate::clipboard::consent::ConsentRecord>,
}

impl ClipboardConfig {
    pub fn capture_allowed(&self) -> bool {
        self.error.is_none()
            && self
                .consent
                .as_ref()
                .is_some_and(|c| c.permits_capture())
            && self.settings.clipboard_enabled
            && !self.settings.clipboard_paused
    }

    /// 用户是否已完成授权（只看授权记录，不含临时暂停、模块开关与设置损坏）。
    ///
    /// 这样界面才能把「未授权」与「设置异常」分开显示：设置损坏时授权可能仍然
    /// 有效，此时应显示配置异常，而不是要求用户重新同意采集。
    pub fn consent_granted(&self) -> bool {
        self.consent.as_ref().is_some_and(|c| c.permits_capture())
    }

    /// 某一条目类型是否在已授权范围内。未授权一律 false。
    pub fn kind_allowed(&self, kind: &str) -> bool {
        self.consent_granted()
            && self
                .consent
                .as_ref()
                .is_some_and(|c| c.scopes.allows(kind))
    }
}

fn clipboard_value<T: serde::de::DeserializeOwned>(
    raw: &HashMap<String, String>,
    key: &str,
    json_keys: &mut Vec<String>,
    type_keys: &mut Vec<String>,
) -> Option<T> {
    let text = raw.get(key)?;
    match serde_json::from_str::<serde_json::Value>(text) {
        Ok(value) => match serde_json::from_value::<T>(value) {
            Ok(parsed) => Some(parsed),
            Err(_) => {
                type_keys.push(key.to_string());
                None
            }
        },
        Err(_) => {
            json_keys.push(key.to_string());
            None
        }
    }
}

fn clipboard_u32(
    raw: &HashMap<String, String>,
    key: &str,
    min: u32,
    max: u32,
    json_keys: &mut Vec<String>,
    type_keys: &mut Vec<String>,
    range_keys: &mut Vec<String>,
) -> Option<u32> {
    let value = clipboard_value::<u32>(raw, key, json_keys, type_keys)?;
    if !(min..=max).contains(&value) {
        range_keys.push(key.to_string());
        return None;
    }
    Some(value)
}

/// 反序列化失败时逐键定位类型不匹配的字段并剔除。
///
/// 只把真正损坏的键交给 serde 补默认值，其余合法设置原样保留；未知/内部键
/// （`window_rect`、`restore_commit_id` 等）会被 serde 忽略，不会被误删。
/// 返回被剔除的键名（不含值），由调用方记录诊断；本函数不写库。
fn salvage_invalid_settings(obj: &mut serde_json::Map<String, serde_json::Value>) -> Vec<String> {
    let mut dropped = Vec::new();
    for key in obj.keys().cloned().collect::<Vec<_>>() {
        let Some(value) = obj.get(&key).cloned() else {
            continue;
        };
        let mut single = serde_json::Map::new();
        single.insert(key.clone(), value);
        // 用单键对象验证该字段能否独立反序列化：失败即该字段类型/结构损坏。
        if serde_json::from_value::<Settings>(serde_json::Value::Object(single)).is_err() {
            dropped.push(key);
        }
    }
    for key in &dropped {
        obj.remove(key);
    }
    dropped
}

/// 单个剪贴板键的 JSON 值是否可安全采用（供 `Settings::load` 剔除损坏字段）。
fn clipboard_value_valid(key: &str, value: &serde_json::Value) -> bool {
    let boolean = matches!(
        key,
        "clipboard_enabled"
            | "clipboard_paused"
            | "clipboard_capture_images"
            | "clipboard_capture_files"
            | "clipboard_capture_html"
            | "clipboard_auto_group"
            | "clipboard_sensitive_filter"
            | "clipboard_encrypt_history"
            | "clipboard_export_auto_purge"
            | "clipboard_ocr_auto"
    );
    if boolean {
        return value.is_boolean();
    }
    if key == "clipboard_exclude_apps" {
        return value
            .as_str()
            .map(|v| {
                v.chars().count() <= 4096
                    && !v
                        .chars()
                        .any(|c| c.is_control() && c != '\n' && c != '\r' && c != '\t')
            })
            .unwrap_or(false);
    }
    let range = match key {
        "clipboard_group_window_secs" => Some((5, 600)),
        "clipboard_retention_days" => Some((1, 3650)),
        "clipboard_export_retention_days" => Some((1, 365)),
        "clipboard_max_items" => Some((20, 50_000)),
        "clipboard_max_storage_mb" => Some((16, 102_400)),
        "clipboard_paste_interval_ms"
        | "clipboard_paste_interval_image_ms"
        | "clipboard_paste_interval_html_ms"
        | "clipboard_paste_interval_files_ms" => Some((100, 5_000)),
        _ => None,
    };
    match range {
        Some((min, max)) => value
            .as_u64()
            .map(|n| n <= u32::MAX as u64 && (min..=max).contains(&(n as u32)))
            .unwrap_or(false),
        None => true,
    }
}

impl Settings {
    pub fn load(db: &Db) -> AppResult<Self> {
        let raw = db.all_settings()?;
        // 单个损坏的剪贴板键不能让整套设置回退默认（会连带影响任务/Agent 的
        // 端口、主题、通知等）。这里先剔除不可靠的剪贴板字段，剪贴板的
        // fail-closed 由 `load_clipboard` 单独负责。
        let mut obj = match raw {
            serde_json::Value::Object(obj) => obj,
            _ => serde_json::Map::new(),
        };
        for key in CLIPBOARD_SETTING_KEYS {
            if obj
                .get(*key)
                .map(|v| !clipboard_value_valid(key, v))
                .unwrap_or(false)
            {
                obj.remove(*key);
            }
        }
        // 显示模式是外壳唯一视图判据：反序列化前先剔除非法值（字符串但不在
        // 枚举内 / null / 数字），缺失时由 serde 默认补 "full"。
        // 这样单个损坏的 mode 只影响它自己，不会触发整套设置回退（连带主题、
        // 材质、布局等被重置），也不会把非法值送进前端让三个视图槽全部失活。
        let mode_invalid = obj
            .get("mode")
            .map(|v| !matches!(v.as_str(), Some("minimal" | "compact" | "full")))
            .unwrap_or(false);
        if mode_invalid {
            tracing::warn!("设置中的显示模式非法，已按默认 full 运行");
            obj.remove("mode");
        }
        // v0.13 旧配置兼容：v0.6 的 `agent_alert_sound=false` 只关闭等待/失败提示音；
        // 新库已有独立事件键时不再套用，避免覆盖用户此后在新设置页的选择。
        let legacy_alert_sound_off = obj.get("agent_alert_sound").and_then(|v| v.as_bool())
            == Some(false)
            && obj.get("audio_sound_agent_waiting").is_none()
            && obj.get("audio_sound_agent_failed").is_none();
        let mut s = match serde_json::from_value::<Settings>(serde_json::Value::Object(obj.clone()))
        {
            Ok(s) => s,
            Err(_) => {
                // 单个非关键字段类型损坏（如 theme 写成数字、http_port 写成字符串）
                // 不得让整套设置回退默认值：逐键剔除类型不匹配的字段，只让这些
                // 字段各自回退默认值，主题/导航/窗口等无关偏好保持原值。
                let dropped = salvage_invalid_settings(&mut obj);
                if !dropped.is_empty() {
                    // 只记录键名，不打印值（避免泄露 http_token 等敏感内容）；也不写库，
                    // 数据库原始值保留，供用户在设置页重新保存或人工排查。
                    tracing::warn!(keys = %dropped.join(","), "设置字段类型损坏，仅这些字段回退默认值");
                }
                match serde_json::from_value::<Settings>(serde_json::Value::Object(obj)) {
                    Ok(s) => s,
                    Err(e) => {
                        // 兜底（正常不会到达）：如实记录序列化错误，便于定位残余损坏键。
                        tracing::warn!("设置反序列化失败，本次按默认值运行：{e}");
                        Settings::default()
                    }
                }
            }
        };
        // 预设读侧归一化：旧库/旧备份里的 liquid-glass / clear / 损坏值都不会
        // 进入运行时；只改内存值，不在此写库（持久化回写由 v29 迁移负责）。
        s.visual_preset = normalized_visual_preset(&s.visual_preset).to_string();
        // 显示模式是外壳唯一视图判据：非法值会让前端三个视图槽全部失活
        // （只剩标题栏与背景）。与前端 `resolveWindowMode` 同一规则，读侧收敛。
        if s.mode != normalized_mode(&s.mode) {
            tracing::warn!(mode = %s.mode, "非法显示模式已回退为 full");
            s.mode = normalized_mode(&s.mode).to_string();
        }
        // 关闭行为读侧归一化：旧库缺键由 serde 默认补 close_window；非法值
        // （备份恢复/手工改库）回退默认，绝不把未知策略带进关闭生命周期。
        if s.window_close_behavior != normalized_window_close_behavior(&s.window_close_behavior) {
            tracing::warn!(
                value = %s.window_close_behavior,
                "非法关闭行为设置已回退为 close_window"
            );
            s.window_close_behavior = normalized_window_close_behavior(&s.window_close_behavior).to_string();
        }
        if legacy_alert_sound_off {
            // 只映射旧开关实际控制的两类事件，不清空其他默认可播事件。
            s.audio_sound_agent_waiting = false;
            s.audio_sound_agent_failed = false;
        }
        Ok(s)
    }

    /// 剪贴板字段的 fail-closed 解析：缺失键沿用默认（兼容旧库），
    /// 损坏/类型错误/越界/数据库失败都返回错误，调用方必须停止自动采集。
    pub fn reload_clipboard(&mut self, db: &Db) -> Option<ClipboardConfigError> {
        match db.all_settings_raw() {
            Ok(rows) => {
                let raw: HashMap<String, String> = rows.into_iter().collect();
                self.reload_clipboard_raw(&raw)
            }
            Err(_) => Some(ClipboardConfigError {
                kind: ClipboardConfigErrorKind::Database,
                keys: CLIPBOARD_SETTING_KEYS
                    .iter()
                    .map(|k| k.to_string())
                    .collect(),
            }),
        }
    }

    /// 从原始键值解析剪贴板字段；已初始化配置缺少键即 fail-closed。
    fn reload_clipboard_raw(
        &mut self,
        raw: &HashMap<String, String>,
    ) -> Option<ClipboardConfigError> {
        let missing: Vec<String> = CLIPBOARD_SETTING_KEYS
            .iter()
            .filter(|key| !raw.contains_key(**key))
            .map(|key| (*key).to_string())
            .collect();
        let mut json_keys = Vec::new();
        let mut type_keys = Vec::new();
        let mut range_keys = Vec::new();

        macro_rules! boolean {
            ($field:ident, $key:literal) => {
                if let Some(v) = clipboard_value::<bool>(&raw, $key, &mut json_keys, &mut type_keys)
                {
                    self.$field = v;
                }
            };
        }
        macro_rules! ranged {
            ($field:ident, $key:literal, $min:expr, $max:expr) => {
                if let Some(v) = clipboard_u32(
                    &raw,
                    $key,
                    $min,
                    $max,
                    &mut json_keys,
                    &mut type_keys,
                    &mut range_keys,
                ) {
                    self.$field = v;
                }
            };
        }

        boolean!(clipboard_enabled, "clipboard_enabled");
        boolean!(clipboard_paused, "clipboard_paused");
        boolean!(clipboard_capture_images, "clipboard_capture_images");
        boolean!(clipboard_capture_files, "clipboard_capture_files");
        boolean!(clipboard_capture_html, "clipboard_capture_html");
        boolean!(clipboard_auto_group, "clipboard_auto_group");
        boolean!(clipboard_sensitive_filter, "clipboard_sensitive_filter");
        boolean!(clipboard_encrypt_history, "clipboard_encrypt_history");
        boolean!(
            clipboard_export_auto_purge,
            "clipboard_export_auto_purge"
        );
        boolean!(clipboard_ocr_auto, "clipboard_ocr_auto");
        ranged!(
            clipboard_group_window_secs,
            "clipboard_group_window_secs",
            5,
            600
        );
        ranged!(
            clipboard_retention_days,
            "clipboard_retention_days",
            1,
            3650
        );
        ranged!(
            clipboard_export_retention_days,
            "clipboard_export_retention_days",
            1,
            365
        );
        ranged!(clipboard_max_items, "clipboard_max_items", 20, 50_000);
        ranged!(
            clipboard_max_storage_mb,
            "clipboard_max_storage_mb",
            16,
            102_400
        );
        ranged!(
            clipboard_paste_interval_ms,
            "clipboard_paste_interval_ms",
            100,
            5_000
        );
        ranged!(
            clipboard_paste_interval_image_ms,
            "clipboard_paste_interval_image_ms",
            100,
            5_000
        );
        ranged!(
            clipboard_paste_interval_html_ms,
            "clipboard_paste_interval_html_ms",
            100,
            5_000
        );
        ranged!(
            clipboard_paste_interval_files_ms,
            "clipboard_paste_interval_files_ms",
            100,
            5_000
        );

        if let Some(v) = clipboard_value::<String>(
            raw,
            "clipboard_exclude_apps",
            &mut json_keys,
            &mut type_keys,
        ) {
            let illegal = v.chars().count() > 4096
                || v.chars()
                    .any(|c| c.is_control() && c != '\n' && c != '\r' && c != '\t');
            if illegal {
                range_keys.push("clipboard_exclude_apps".into());
            } else {
                self.clipboard_exclude_apps = v;
            }
        }

        let had_missing = !missing.is_empty();
        let mut invalid: Vec<String> = missing;
        for key in json_keys.iter().chain(&type_keys).chain(&range_keys) {
            if !invalid.contains(key) {
                invalid.push(key.clone());
            }
        }
        if invalid.is_empty() {
            return None;
        }
        let kind = if had_missing {
            ClipboardConfigErrorKind::Missing
        } else if !json_keys.is_empty() {
            ClipboardConfigErrorKind::Json
        } else if !type_keys.is_empty() {
            ClipboardConfigErrorKind::Type
        } else {
            ClipboardConfigErrorKind::Range
        };
        Some(ClipboardConfigError {
            kind,
            keys: invalid,
        })
    }

    /// 只面向剪贴板调用方：非剪贴板字段为默认值，不能用于任务/Agent 设置。
    pub fn load_clipboard(db: &Db) -> ClipboardConfig {
        match db.all_settings_raw() {
            Ok(rows) => {
                let raw: HashMap<String, String> = rows.into_iter().collect();
                Self::clipboard_config_from_raw(&raw)
            }
            Err(_) => ClipboardConfig {
                settings: Settings::default(),
                error: Some(ClipboardConfigError {
                    kind: ClipboardConfigErrorKind::Database,
                    keys: CLIPBOARD_SETTING_KEYS
                        .iter()
                        .map(|k| k.to_string())
                        .collect(),
                }),
                origin: None,
                // 数据库不可读时授权状态同样未知：按未授权 fail-closed。
                consent: None,
            },
        }
    }

    fn clipboard_config_from_raw(raw: &HashMap<String, String>) -> ClipboardConfig {
        let mut settings = Settings::default();
        let settings_error = settings.reload_clipboard_raw(raw);
        let origin = raw
            .get(CLIPBOARD_ORIGIN_KEY)
            .and_then(|s| serde_json::from_str::<String>(s).ok());
        // 授权记录独立解析：缺失/损坏/版本不认识都按未授权处理（fail-closed）。
        let consent = match crate::clipboard::consent::parse_record(
            raw.get(crate::clipboard::consent::CONSENT_KEY)
                .map(|s| s.as_str()),
        ) {
            Ok(record) => record,
            Err(e) => {
                tracing::warn!("剪贴板授权记录不可用，按未授权处理：{e}");
                None
            }
        };
        let consent_error = if consent.is_none() {
            Some(ClipboardConfigError {
                kind: ClipboardConfigErrorKind::Consent,
                keys: vec![crate::clipboard::consent::CONSENT_KEY.to_string()],
            })
        } else {
            None
        };
        ClipboardConfig {
            settings,
            // 设置结构错误优先报告（更具体）；授权异常在其后补齐。
            error: settings_error.or(consent_error),
            origin,
            consent,
        }
    }

    /// 设置界面读取：配置异常时把剪贴板字段展示为「已停用 + 已暂停」，
    /// 其他模块设置保持原值（绝不因剪贴板损坏影响任务/Agent）。
    pub fn load_display(db: &Db) -> AppResult<Self> {
        let mut settings = Self::load(db)?;
        if settings.reload_clipboard(db).is_some() {
            settings.clipboard_enabled = false;
            settings.clipboard_paused = true;
        }
        Ok(settings)
    }

    pub fn clipboard_setting_default(key: &str) -> Option<serde_json::Value> {
        let d = Settings::default();
        Some(match key {
            "clipboard_enabled" => serde_json::json!(d.clipboard_enabled),
            "clipboard_paused" => serde_json::json!(d.clipboard_paused),
            "clipboard_capture_images" => serde_json::json!(d.clipboard_capture_images),
            "clipboard_capture_files" => serde_json::json!(d.clipboard_capture_files),
            "clipboard_capture_html" => serde_json::json!(d.clipboard_capture_html),
            "clipboard_auto_group" => serde_json::json!(d.clipboard_auto_group),
            "clipboard_group_window_secs" => serde_json::json!(d.clipboard_group_window_secs),
            "clipboard_retention_days" => serde_json::json!(d.clipboard_retention_days),
            "clipboard_export_retention_days" => {
                serde_json::json!(d.clipboard_export_retention_days)
            }
            "clipboard_export_auto_purge" => serde_json::json!(d.clipboard_export_auto_purge),
            "clipboard_max_items" => serde_json::json!(d.clipboard_max_items),
            "clipboard_max_storage_mb" => serde_json::json!(d.clipboard_max_storage_mb),
            "clipboard_exclude_apps" => serde_json::json!(d.clipboard_exclude_apps),
            "clipboard_paste_interval_ms" => serde_json::json!(d.clipboard_paste_interval_ms),
            "clipboard_paste_interval_image_ms" => {
                serde_json::json!(d.clipboard_paste_interval_image_ms)
            }
            "clipboard_paste_interval_html_ms" => {
                serde_json::json!(d.clipboard_paste_interval_html_ms)
            }
            "clipboard_paste_interval_files_ms" => {
                serde_json::json!(d.clipboard_paste_interval_files_ms)
            }
            "clipboard_sensitive_filter" => serde_json::json!(d.clipboard_sensitive_filter),
            "clipboard_encrypt_history" => serde_json::json!(d.clipboard_encrypt_history),
            "clipboard_ocr_auto" => serde_json::json!(d.clipboard_ocr_auto),
            _ => return None,
        })
    }

    /// 用户显式修复损坏的剪贴板配置。
    ///
    /// 整个「读取 → 备份 → 修复 → 校验」在一写事务内完成：监听线程读取设置
    /// 走同一写连接，事务提交前只能看到修复前的 fail-closed 状态，提交后
    /// 才能看到完整的合法状态；中途失败整体回滚。
    ///
    /// - `resume=false`：只修复，强制暂停，绝不自动恢复采集；
    /// - `resume=true`：仅由用户显式触发，全部键修复并校验通过后才恢复。
    pub fn repair_clipboard(db: &Db, resume: bool) -> AppResult<ClipboardConfig> {
        db.with_conn(|conn| Self::repair_clipboard_tx(conn, resume))?;
        Ok(Self::load_clipboard(db))
    }

    fn repair_clipboard_tx(conn: &Connection, resume: bool) -> AppResult<()> {
        let tx = match rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate) {
            Ok(tx) => tx,
            // 数据库不可用：不写任何东西，由调用方重新读取并 fail-closed。
            Err(_) => return Ok(()),
        };
        let raw = match read_all_settings_raw(&tx) {
            Ok(raw) => raw,
            Err(_) => return Ok(()),
        };
        repair_hook(RepairPhase::AfterRead)?;
        let config = Self::clipboard_config_from_raw(&raw);
        let now = crate::agents::now_iso();

        let Some(error) = config.error.as_ref() else {
            if !resume {
                // 配置本身健康且用户只要「仅修复」：不写库，避免无意义变更。
                return Ok(());
            }
            put_setting(&tx, "clipboard_enabled", &serde_json::json!(true), &now)?;
            put_setting(&tx, "clipboard_paused", &serde_json::json!(false), &now)?;
            verify_clipboard_repair(&tx, true)?;
            repair_hook(RepairPhase::BeforeCommit)?;
            tx.commit()?;
            return Ok(());
        };
        if error.kind == ClipboardConfigErrorKind::Consent {
            // 授权缺失/损坏不是「设置损坏」：修复命令不得代替用户的知情同意。
            // 保留原记录（供审计），由授权流程重新写入 Granted/Declined。
            tracing::warn!("剪贴板授权记录需用户重新确认，配置修复不做替代授权");
            return Ok(());
        }

        // 原始值备份（缺失键记 null），保留损坏原因与来源，绝不静默删除。
        let mut backup = match raw
            .get("clipboard_config_corrupt_backup")
            .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
            .and_then(|v| v.as_object().cloned())
        {
            Some(obj) => obj,
            None => {
                let mut obj = serde_json::Map::new();
                if let Some(prev) = raw.get("clipboard_config_corrupt_backup") {
                    obj.insert(
                        "_replaced_backup_raw".into(),
                        serde_json::Value::String(prev.clone()),
                    );
                }
                obj
            }
        };
        for key in &error.keys {
            backup.insert(
                key.clone(),
                match raw.get(key) {
                    Some(raw_value) => serde_json::Value::String(raw_value.clone()),
                    None => serde_json::Value::Null,
                },
            );
        }
        backup.insert(
            "_last_repair".into(),
            serde_json::json!({
                "kind": error.kind,
                "keys": error.keys,
                "origin": config.origin,
                "at": now,
                "resume": resume,
            }),
        );
        put_setting(
            &tx,
            "clipboard_config_corrupt_backup",
            &serde_json::Value::Object(backup),
            &now,
        )?;
        repair_hook(RepairPhase::AfterBackup)?;

        for key in &error.keys {
            let value = match (resume, key.as_str()) {
                // 无法解析/缺失的开关：仅修复时按最保守值落盘；
                // 显式恢复是唯一允许写 true 的路径。
                (true, "clipboard_enabled") => serde_json::json!(true),
                (false, "clipboard_enabled") => serde_json::json!(false),
                (_, "clipboard_paused") => serde_json::json!(!resume),
                _ => match Self::clipboard_setting_default(key) {
                    Some(v) => v,
                    None => continue,
                },
            };
            put_setting(&tx, key, &value, &now)?;
        }
        // 最终启停状态单独落定：即使开关键没坏，「仅修复」也必须保持暂停。
        if resume {
            put_setting(&tx, "clipboard_enabled", &serde_json::json!(true), &now)?;
            put_setting(&tx, "clipboard_paused", &serde_json::json!(false), &now)?;
        } else {
            put_setting(&tx, "clipboard_paused", &serde_json::json!(true), &now)?;
        }
        repair_hook(RepairPhase::AfterWrites)?;
        verify_clipboard_repair(&tx, resume)?;
        repair_hook(RepairPhase::BeforeCommit)?;
        tx.commit()?;
        Ok(())
    }
}

/// 修复事务内的校验：所有设置键可解析，且采集状态恰好等于用户选择。
///
/// 只校验设置层：授权记录由 `consent` 流程单独维护，修复不能授权，
/// 也不能把「未授权」当成修复失败。
fn verify_clipboard_repair(conn: &Connection, resume: bool) -> AppResult<()> {
    let raw = read_all_settings_raw(conn)?;
    let mut settings = Settings::default();
    if settings.reload_clipboard_raw(&raw).is_some() {
        return Err(AppError::Validation("剪贴板配置修复校验失败".into()));
    }
    let state_ok = if resume {
        settings.clipboard_enabled && !settings.clipboard_paused
    } else {
        settings.clipboard_paused
    };
    if !state_ok {
        return Err(AppError::Validation("剪贴板配置修复校验失败".into()));
    }
    Ok(())
}

fn read_all_settings_raw(conn: &Connection) -> AppResult<HashMap<String, String>> {
    let mut stmt = conn.prepare("SELECT key, value FROM application_settings")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    let mut out = HashMap::new();
    for row in rows {
        let (key, value) = row?;
        out.insert(key, value);
    }
    Ok(out)
}

/// 修复事务的测试检查点（生产构建为空实现，无运行时开销）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RepairPhase {
    AfterRead,
    AfterBackup,
    AfterWrites,
    BeforeCommit,
}

#[cfg(test)]
type RepairHook = std::sync::Arc<dyn Fn(RepairPhase) -> AppResult<()>>;

#[cfg(test)]
thread_local! {
    static REPAIR_HOOK: std::cell::RefCell<Option<RepairHook>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn set_repair_hook(hook: Option<RepairHook>) {
    REPAIR_HOOK.with(|slot| *slot.borrow_mut() = hook);
}

#[cfg(test)]
fn repair_hook(phase: RepairPhase) -> AppResult<()> {
    let hook = REPAIR_HOOK.with(|slot| slot.borrow().clone());
    match hook {
        Some(hook) => hook(phase),
        None => Ok(()),
    }
}

#[cfg(not(test))]
fn repair_hook(_phase: RepairPhase) -> AppResult<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::AppError;

    #[test]
    fn with_transaction_commits_success_and_rolls_back_errors() {
        let db = Db::open_in_memory().unwrap();

        db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO application_settings (key, value, updated_at) VALUES ('tx-commit', '1', 'now')",
                [],
            )?;
            Ok(())
        })
        .unwrap();

        let result = db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO application_settings (key, value, updated_at) VALUES ('tx-rollback', '1', 'now')",
                [],
            )?;
            Err::<(), _>(AppError::Validation("force rollback".into()))
        });
        assert!(result.is_err());

        db.with_read(|conn| {
            let committed: i64 = conn.query_row(
                "SELECT COUNT(*) FROM application_settings WHERE key = 'tx-commit'",
                [],
                |row| row.get(0),
            )?;
            let rolled_back: i64 = conn.query_row(
                "SELECT COUNT(*) FROM application_settings WHERE key = 'tx-rollback'",
                [],
                |row| row.get(0),
            )?;
            assert_eq!(committed, 1);
            assert_eq!(rolled_back, 0);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn clipboard_export_cleanup_settings_default_off_and_roundtrip() {
        let db = Db::open_in_memory().unwrap();
        let defaults = Settings::load(&db).unwrap();
        assert_eq!(defaults.clipboard_export_retention_days, 7);
        assert!(
            !defaults.clipboard_export_auto_purge,
            "自动清理默认关闭，不能在升级时静默删除用户导出"
        );

        db.set_setting("clipboard_export_retention_days", serde_json::json!(14))
            .unwrap();
        db.set_setting("clipboard_export_auto_purge", serde_json::json!(true))
            .unwrap();
        let loaded = Settings::load(&db).unwrap();
        assert_eq!(loaded.clipboard_export_retention_days, 14);
        assert!(loaded.clipboard_export_auto_purge);
        assert_eq!(
            Settings::clipboard_setting_default("clipboard_export_auto_purge"),
            Some(serde_json::json!(false))
        );
        assert_eq!(
            Settings::clipboard_setting_default("clipboard_export_retention_days"),
            Some(serde_json::json!(7))
        );
    }

    #[test]
    fn v39_voice_pack_migration_creates_tables_and_defaults_settings() {
        let db = Db::open_in_memory().unwrap();
        let tables: i64 = db
            .with_read(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN
                     ('voice_packs','voice_assets','voice_pack_assets','voice_bindings')",
                    [],
                    |row| row.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(tables, 4);

        let settings = Settings::load(&db).unwrap();
        assert!(!settings.tts_voice_pack_enabled);
        assert!(settings.tts_voice_pack_id.is_empty());
        assert_eq!(settings.tts_voice_route, "auto");

        let now = chrono::Utc::now().to_rfc3339();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO voice_packs (id,name,created_at,updated_at) VALUES ('p','pack',?1,?1)",
                [&now],
            )?;
            conn.execute(
                "INSERT INTO voice_assets (id,sha256,media_type,duration_ms,size_bytes,created_at) VALUES ('a',?1,'audio/wav',1000,4,?2)",
                rusqlite::params!["a".repeat(64), now],
            )?;
            conn.execute(
                "INSERT INTO voice_pack_assets (pack_id,asset_id,display_name,created_at) VALUES ('p','a','a.wav',?1)",
                [&now],
            )?;
            let invalid_event = conn.execute(
                "INSERT INTO voice_bindings (pack_id,event_kind,asset_id) VALUES ('p','unknown','a')",
                [],
            );
            assert!(invalid_event.is_err(), "event_kind CHECK 必须生效");
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    #[test]
    fn v56_dispatch_column_upgrades_existing_paste_job_without_losing_state() {
        // 用**非空库**验证升级：先在 v55 状态写入真实任务与逐项记录，再追加 v56。
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        let idx55 = MIGRATIONS.iter().position(|(v, _)| *v == 55).unwrap();
        apply_migrations(&conn, 0, &MIGRATIONS[..idx55 + 1]).unwrap();

        conn.execute(
            "INSERT INTO clipboard_paste_jobs
             (id, group_id, target_title, target_exe, status, total, sent, started_at,
              ended_at, message, remaining_items, uncertain_items, restored)
             VALUES ('job1','g','记事本','notepad.exe','paused',3,1,'t',NULL,'',?1,'[]',0)",
            [r#"["i2","i3"]"#],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO clipboard_paste_items
             (job_id, position, item_id, kind, state, error_message,
              started_at, finished_at, key_sent, confirmed, retry_safe)
             VALUES ('job1',0,'i1','image','input_sent','', 't', 't', 1, 0, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO clipboard_paste_items
             (job_id, position, item_id, kind, state, error_message,
              started_at, finished_at, key_sent, confirmed, retry_safe)
             VALUES ('job1',1,'i2','text','pending','', NULL, NULL, 0, 0, 1)",
            [],
        )
        .unwrap();

        apply_migrations(&conn, (idx55 + 1) as i64, &MIGRATIONS[idx55 + 1..]).unwrap();

        // 1) 旧数据仍在，顺序不变
        let (jobs, items, first_state, retry): (i64, i64, String, i64) = conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM clipboard_paste_jobs),
                        (SELECT COUNT(*) FROM clipboard_paste_items),
                        (SELECT state FROM clipboard_paste_items WHERE item_id='i1'),
                        (SELECT retry_safe FROM clipboard_paste_items WHERE item_id='i1')",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(jobs, 1, "升级不得丢任务");
        assert_eq!(items, 2, "升级不得丢逐项记录");
        assert_eq!(first_state, "input_sent");
        assert_eq!(retry, 0, "已发按键的条目升级后仍然不可安全重试");

        // 2) 新列可为空且能写入投递时刻
        let dispatch: Option<String> = conn
            .query_row(
                "SELECT dispatch_started_at FROM clipboard_paste_items WHERE item_id='i1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(dispatch.is_none(), "历史行默认无投递时刻，不得伪造成已发送");
        conn.execute(
            "UPDATE clipboard_paste_items SET dispatch_started_at='2026-11-15T09:00:00Z' WHERE item_id='i1'",
            [],
        )
        .unwrap();
        let dispatch: Option<String> = conn
            .query_row(
                "SELECT dispatch_started_at FROM clipboard_paste_items WHERE item_id='i1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(dispatch.as_deref(), Some("2026-11-15T09:00:00Z"));

        // 3) 索引可用于按状态筛选 dispatching
        let names: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_clip_paste_items_state'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(names, 1);
    }

    #[test]
    fn v40_window_geometry_column_preserves_rows_and_defaults_empty() {
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        let idx39 = MIGRATIONS.iter().position(|(v, _)| *v == 39).unwrap();
        apply_migrations(&conn, 0, &MIGRATIONS[..idx39 + 1]).unwrap();
        // 升级前写入既有规划数据
        conn.execute(
            "INSERT INTO workspace_snapshots (id, name, note, source, item_count, created_at, updated_at)
             VALUES ('s1', '现场', '', 'manual', 1, 't', 't')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO workspace_snapshot_items (id, snapshot_id, display_order, item_kind, display_name)
             VALUES ('i1', 's1', 0, 'application', '应用')",
            [],
        )
        .unwrap();
        // v39 → v40：ALTER 只加列，旧行保留
        apply_migrations(&conn, (idx39 + 1) as i64, &MIGRATIONS[idx39 + 1..]).unwrap();
        let (raw, total): (String, i64) = conn
            .query_row(
                "SELECT window_geometry_json, (SELECT COUNT(*) FROM workspace_snapshot_items)
                 FROM workspace_snapshot_items WHERE id = 'i1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(total, 1, "升级不得丢失既有条目");
        assert_eq!(raw, "", "历史条目默认无几何数据");
        // 新列可写入几何 JSON 并原样读回
        let json = r#"{"rect":{"x":-1820,"y":200,"w":800,"h":600},"monitor":"\\\\.\\DISPLAY1","monitor_rect":{"x":-1920,"y":0,"w":1920,"h":1080},"scale":1.25}"#;
        conn.execute(
            "UPDATE workspace_snapshot_items SET window_geometry_json = ?1 WHERE id = 'i1'",
            [json],
        )
        .unwrap();
        let back: String = conn
            .query_row(
                "SELECT window_geometry_json FROM workspace_snapshot_items WHERE id = 'i1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(back, json);
        assert_eq!(
            conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            MIGRATIONS[MIGRATIONS.len() - 1].0,
            "迁移应推进到最新版本"
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
    }

    #[test]
    fn v82_migration_84_adds_operation_pointer_to_existing_cache_rows() {
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        let idx = MIGRATIONS
            .iter()
            .position(|(v, _)| *v == 84)
            .expect("迁移 84 必须已登记");
        apply_migrations(&conn, 0, &MIGRATIONS[..idx]).unwrap();
        // v83 形态的历史行（无 operation 指针）。
        conn.execute(
            "INSERT INTO agent_request_cache
               (id, agent_row_id, interface, idempotency_key, request_hash, response_json,
                status_code, created_at, expires_at)
             VALUES ('legacy', NULL, 'rest', 'legacy-key', 'fp', '{}', 200,
                     '2026-01-01T00:00:00', '2030-01-01T00:00:00')",
            [],
        )
        .unwrap();
        apply_migrations(&conn, 83, &MIGRATIONS[idx..]).unwrap();
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert!(
            version >= 84,
            "必须至少推进到 84（后续迁移可能继续追加）：{version}"
        );
        let (kind, id, state): (String, String, String) = conn
            .query_row(
                "SELECT operation_kind, operation_id, state FROM agent_request_cache WHERE id='legacy'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(kind, "", "旧行默认没有 operation 指针");
        assert_eq!(id, "");
        assert_eq!(state, "done", "v83 默认把历史行视为已完成");
        let committed: Option<String> = conn
            .query_row(
                "SELECT committed_at FROM agent_request_cache WHERE id='legacy'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(committed.is_none());
        // 重复执行同一段迁移必须是空操作（按真实 user_version 续跑）。
        apply_migrations(&conn, version, MIGRATIONS).unwrap();
        assert_eq!(
            conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            MIGRATIONS[MIGRATIONS.len() - 1].0
        );
    }

    #[test]
    fn v5_to_v6_preserves_links_and_defaults_to_reselection() {
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        apply_migrations(&conn, 0, &MIGRATIONS[..5]).unwrap();
        conn.execute("INSERT INTO tasks (id, title, created_at, updated_at) VALUES ('task', '任务', 'now', 'now')", []).unwrap();
        conn.execute("INSERT INTO navigation_targets (id, display_name, target_type, app_key, created_at, updated_at) VALUES ('target', '浏览器', 'application', 'browser', 'now', 'now')", []).unwrap();
        conn.execute("INSERT INTO task_navigation_targets (id, task_id, target_id, created_at) VALUES ('link', 'task', 'target', 'now')", []).unwrap();
        apply_migrations(&conn, 5, MIGRATIONS).unwrap();
        let (identity, fallback): (Option<String>, String) = conn.query_row("SELECT window_identity, window_fallback FROM task_navigation_targets WHERE id = 'link'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert!(identity.is_none());
        assert_eq!(fallback, "reselect");
        assert_eq!(
            conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            MIGRATIONS[MIGRATIONS.len() - 1].0,
            "迁移应推进到最新版本（不依赖写死的版本号）"
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
    }

    #[test]
    fn v37_revision_columns_new_tables_and_idempotency_index() {
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        // 建到 v36，写入既有规划数据后应用 v37，验证 ALTER 保留旧行并给默认 revision
        let idx36 = MIGRATIONS.iter().position(|(v, _)| *v == 36).unwrap();
        apply_migrations(&conn, 0, &MIGRATIONS[..idx36 + 1]).unwrap();
        conn.execute(
            "INSERT INTO planning_projects (id, name, created_at, updated_at)
             VALUES ('p1', '项目', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO planning_features (id, project_id, title, created_at, updated_at)
             VALUES ('f1', 'p1', '功能', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        let idx37 = MIGRATIONS.iter().position(|(v, _)| *v == 37).unwrap();
        apply_migrations(
            &conn,
            MIGRATIONS[idx36].0,
            &[(MIGRATIONS[idx37].0, MIGRATIONS[idx37].1)],
        )
        .unwrap();

        // revision 列默认 1，不改写既有行
        let (pr, fr): (i64, i64) = conn
            .query_row(
                "SELECT (SELECT revision FROM planning_projects WHERE id='p1'),
                        (SELECT revision FROM planning_features WHERE id='f1')",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((pr, fr), (1, 1), "v37 应给既有行默认 revision=1");

        // 幂等部分唯一索引：同 (agent, action, request_id) 只允许一条成功记录
        conn.execute(
            "INSERT INTO mcp_agents (id, agent_id, token_hash, scope, created_at, updated_at)
             VALUES ('a1', 'codex-main', 'deadbeef', 'project_rw', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        for _ in 0..2 {
            conn.execute(
                "INSERT INTO mcp_audit_log (id, agent_row_id, agent_id, action, request_id, success, authz, created_at)
                 VALUES (lower(hex(randomblob(16))), 'a1', 'codex-main', 'taskdock_update_project', 'req-1', 1, 1, '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap_or_else(|e| {
                assert!(
                    matches!(e, rusqlite::Error::SqliteFailure(_, _)),
                    "重复幂等键应被唯一索引拒绝: {e}"
                );
                0usize
            });
        }
        let n: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM mcp_audit_log WHERE action='taskdock_update_project'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, 1, "第二次插入应触发 UNIQUE 冲突被拒绝");

        // 级联：删 Agent 清授权；删功能清会话关联
        conn.execute(
            "INSERT INTO mcp_agent_grants (id, agent_row_id, project_id, created_at)
             VALUES ('g1', 'a1', 'p1', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO feature_agent_links (id, feature_id, agent_source, session_id, last_event_at, created_at)
             VALUES ('l1', 'f1', 'codex', 's1', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute("DELETE FROM planning_features WHERE id='f1'", [])
            .unwrap();
        conn.execute("DELETE FROM mcp_agents WHERE id='a1'", [])
            .unwrap();
        let grants: i64 = conn
            .query_row("SELECT COUNT(*) FROM mcp_agent_grants", [], |r| r.get(0))
            .unwrap();
        let links: i64 = conn
            .query_row("SELECT COUNT(*) FROM feature_agent_links", [], |r| r.get(0))
            .unwrap();
        assert_eq!(grants, 0, "删 Agent 应级联清授权");
        assert_eq!(links, 0, "删功能应级联清会话关联");
    }

    #[test]
    fn v33_window_shortcut_columns_default_to_plain_app_and_preserve_existing_rows() {
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        apply_migrations(&conn, 0, &MIGRATIONS[..32]).unwrap();
        conn.execute(
            "INSERT INTO navigation_targets (id, display_name, target_type, app_key, exe_path, created_at, updated_at)
             VALUES ('old', '旧应用', 'application', 'C:\\App\\old.exe', 'C:\\App\\old.exe', 'now', 'now')",
            [],
        )
        .unwrap();
        apply_migrations(&conn, 32, MIGRATIONS).unwrap();
        let (kind, bound): (String, String) = conn
            .query_row(
                "SELECT shortcut_kind, bound_window_identity FROM navigation_targets WHERE id = 'old'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(kind, "app", "旧目标必须保持普通应用语义");
        assert!(bound.is_empty(), "旧目标不得凭空获得窗口绑定");
        let cols: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('navigation_targets') WHERE name IN ('shortcut_kind', 'bound_window_identity')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(cols, 2);
        assert_eq!(
            conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            MIGRATIONS[MIGRATIONS.len() - 1].0
        );
    }

    #[test]
    fn backfill_origin_marks_only_provable_test_data() {
        let db = Db::open_in_memory().unwrap();
        db.with_conn(|conn| {
            let now = "2026-10-20T10:00:00+00:00";
            // codex / mock 为迁移预置来源，直接复用
            for (id, source, external) in [
                ("real-sess", "codex", "real-1"),
                ("perf-sess", "codex", "http-perf-x-session-0"),
                ("perf-uncertain", "codex", "http-perf-y-session-0"),
                ("self-sess", "codex", "taskdock-selftest-codex"),
                ("mock-sess", "mock", "mock-1"),
            ] {
                conn.execute(
                    "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                     VALUES (?1, ?2, ?3, '', 'idle', ?4, ?4)",
                    rusqlite::params![id, source, external, now],
                )?;
            }
            conn.execute(
                "INSERT INTO agent_instances (id, source_id, instance_key, first_seen_at, last_seen_at)
                 VALUES ('perf-inst', 'codex', 'http-instance-0', ?1, ?1)",
                rusqlite::params![now],
            )?;
            conn.execute(
                "INSERT INTO agent_instances (id, source_id, instance_key, first_seen_at, last_seen_at)
                 VALUES ('shared-inst', 'codex', 'shared', ?1, ?1)",
                rusqlite::params![now],
            )?;
            for (id, session, run, state, instance) in [
                ("run-real", "real-sess", "real-run-1", "completed", "shared-inst"),
                ("run-perf", "perf-sess", "http-perf-x-run-0-0", "completed", "perf-inst"),
                ("run-shared", "real-sess", "real-run-2", "running", "shared-inst"),
            ] {
                conn.execute(
                    "INSERT INTO agent_runs (id, session_id, source_id, external_run_id, status, started_at, updated_at, instance_id)
                     VALUES (?1, ?2, 'codex', ?3, ?4, ?5, ?5, ?6)",
                    rusqlite::params![id, session, run, state, now, instance],
                )?;
            }
            for (id, session, run) in [
                ("ev-real", "real-1", Some("real-run-1")),
                ("ev-self", "taskdock-selftest-codex", None),
                ("ev-perf", "http-perf-x-session-0", Some("http-perf-x-run-0-0")),
                // 只有会话前缀命中、轮次不符合：不可证明，保持 real 待人工确认
                ("ev-uncertain", "http-perf-y-session-0", Some("custom-run")),
            ] {
                conn.execute(
                    "INSERT INTO agent_events (id, source_id, session_external_id, run_external_id, state, received_at)
                     VALUES (?1, 'codex', ?2, ?3, 'completed', ?4)",
                    rusqlite::params![id, session, run, now],
                )?;
            }
            conn.execute(
                "INSERT INTO agent_events (id, source_id, session_external_id, state, received_at)
                 VALUES ('ev-mock', 'mock', 'mock-1', 'waiting', ?1)",
                rusqlite::params![now],
            )?;
            conn.execute(
                "INSERT INTO notification_history (id, kind, title, ref_type, ref_id, occurrence, created_at)
                 VALUES ('n-perf', 'agent_done', '完成', 'agent_run', 'run-perf', 'run-perf:completed', ?1)",
                rusqlite::params![now],
            )?;
            conn.execute(
                "INSERT INTO notification_history (id, kind, title, ref_type, ref_id, occurrence, created_at)
                 VALUES ('n-lost', 'agent_done', '完成', 'agent_run', 'run-deleted', 'run-deleted:completed', ?1)",
                rusqlite::params![now],
            )?;
            backfill_origin_labels(conn)?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        let origin = |table: &str, id: &str| {
            db.with_conn(|conn| {
                conn.query_row(
                    &format!("SELECT origin FROM {} WHERE id = ?1", table),
                    rusqlite::params![id],
                    |r| r.get::<_, String>(0),
                )
                .map_err(AppError::from)
            })
            .unwrap()
        };
        assert_eq!(origin("agent_sessions", "real-sess"), "real");
        assert_eq!(origin("agent_sessions", "perf-sess"), "benchmark");
        assert_eq!(
            origin("agent_sessions", "perf-uncertain"),
            "real",
            "缺少轮次佐证时不标记"
        );
        assert_eq!(origin("agent_sessions", "self-sess"), "selftest");
        assert_eq!(origin("agent_sessions", "mock-sess"), "mock");
        assert_eq!(origin("agent_runs", "run-perf"), "benchmark");
        assert_eq!(origin("agent_runs", "run-real"), "real");
        assert_eq!(origin("agent_events", "ev-perf"), "benchmark");
        assert_eq!(origin("agent_events", "ev-self"), "selftest");
        assert_eq!(origin("agent_events", "ev-uncertain"), "real");
        assert_eq!(origin("agent_events", "ev-mock"), "mock");
        assert_eq!(origin("agent_instances", "perf-inst"), "benchmark");
        assert_eq!(
            origin("agent_instances", "shared-inst"),
            "real",
            "被真实轮次引用过的实例不得标记为测试"
        );
        let n_origin = |id: &str| {
            db.with_conn(|conn| {
                conn.query_row(
                    "SELECT agent_origin FROM notification_history WHERE id = ?1",
                    rusqlite::params![id],
                    |r| r.get::<_, String>(0),
                )
                .map_err(AppError::from)
            })
            .unwrap()
        };
        assert_eq!(n_origin("n-perf"), "benchmark");
        assert_eq!(n_origin("n-lost"), "real", "无法证明的通知保持 real");
        // 再一次回填必须幂等
        db.with_conn(|conn| {
            backfill_origin_labels(conn)?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        assert_eq!(
            db.with_conn(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM agent_sessions WHERE origin <> 'real'",
                    [],
                    |r| r.get::<_, i64>(0),
                )
                .map_err(AppError::from)
            })
            .unwrap(),
            3
        );
    }

    #[test]
    fn v1_to_v2_upgrade_preserves_data_and_fixes_run_ids() {
        let dir = std::env::temp_dir().join(format!("td-mig-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.db");
        {
            let conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "foreign_keys", "ON").unwrap();
            // 构造 v0.1 数据库：仅执行迁移 v1 + 手工预置数据
            conn.execute_batch(MIGRATIONS[0].1).unwrap();
            conn.pragma_update(None, "user_version", 1).unwrap();
            let now = "2026-10-20T10:00:00+00:00";
            conn.execute(
                "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
                 VALUES ('t1', '旧任务', '', 1, 'pending', '', '[]', 0, ?1, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO agent_sources (id, display_name, kind, enabled, verified, homepage, note, config, created_at, updated_at)
                 VALUES ('codex', 'Codex CLI', 'transport', 1, 1, '', '', '{}', ?1, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                 VALUES ('sess1', 'codex', 'old-sess', '旧会话', 'running', ?1, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
            // v0.1 缺陷现场：缺失 run_id 被写成空字符串
            conn.execute(
                "INSERT INTO agent_runs (id, session_id, source_id, external_run_id, task_title, status, started_at, updated_at, pending_items, meta)
                 VALUES ('run1', 'sess1', 'codex', '', '旧轮次', 'completed', ?1, ?1, '[]', '{}')",
                rusqlite::params![now],
            )
            .unwrap();
        }
        // 重新打开 → 应用迁移 v2/v3
        let db = Db::open(&path).unwrap();
        let version: i64 = db
            .with_conn(|c| {
                c.query_row("PRAGMA user_version", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        // 「最新版」以最后一条迁移的真实版本号为准：v87 被跳过后 len 不再等于版本号。
        assert_eq!(version, MIGRATIONS[MIGRATIONS.len() - 1].0, "应依次迁移至最新版");
        // v3：transport_verified 分层验证列已加入
        let cols: i64 = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT COUNT(*) FROM pragma_table_info('agent_sources') WHERE name = 'transport_verified'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(cols, 1, "v3 应添加 transport_verified 列");
        // 旧任务保留
        let title: String = db
            .with_conn(|c| {
                c.query_row("SELECT title FROM tasks WHERE id = 't1'", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(title, "旧任务");
        // 空字符串 run_id 修复为 NULL
        let ext: Option<String> = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT external_run_id FROM agent_runs WHERE id = 'run1'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert!(ext.is_none(), "空字符串 run_id 应修复为 NULL");
        // P1-5：无真实联调证据的 verified 一律重置
        let verified: i64 = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT verified FROM agent_sources WHERE id = 'codex'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(verified, 0);
        // 新来源已注册
        let n: i64 = db
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM agent_sources", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert!(n >= 9, "新来源已并入（mock/7 Agent/bridge），实际 {}", n);
        // 新表可用
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO agent_instances (id, source_id, instance_key, first_seen_at, last_seen_at)
                 VALUES ('i1', 'codex', 'proc-1', '2026-10-25T10:00:00+00:00', '2026-10-25T10:00:00+00:00')",
                [],
            )?;
            Ok::<_, crate::error::AppError>(())
        })
        .unwrap();
        std::fs::remove_dir_all(&dir).ok();
    }

    /// v12/v13（0.5 数据可信 + 分页索引）：从 v11 库升级 —— 老数据一行不少、
    /// 新列默认值正确、可证明的测试数据被回填隔离、v13 索引齐备、幂等重开不重复回填。
    #[test]
    fn v11_to_v13_upgrade_keeps_rows_and_isolates_provable_test_data() {
        let dir = std::env::temp_dir().join(format!("td-mig13-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.db");
        let now = "2026-10-27T09:00:00+00:00";
        {
            // 先按 v11 建库并放入旧结构数据（模拟用户升级前的真实库）
            let conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "foreign_keys", "ON").unwrap();
            apply_migrations(&conn, 0, &MIGRATIONS[..11]).unwrap();
            conn.execute(
                "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                 VALUES ('sess-real', 'codex', 'real-sess', '真实会话', 'failed', ?1, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO agent_runs (id, session_id, source_id, external_run_id, status, started_at, updated_at)
                 VALUES ('run-real', 'sess-real', 'codex', 'real-run', 'failed', ?1, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO agent_events (id, source_id, session_external_id, run_external_id, state, received_at)
                 VALUES ('evt-real', 'codex', 'real-sess', 'real-run', 'failed', ?1)",
                rusqlite::params![now],
            )
            .unwrap();
            // 自测会话：保留前缀，可证明
            conn.execute(
                "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                 VALUES ('sess-self', 'codex', 'taskdock-selftest-codex', '自测会话', 'idle', ?1, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO agent_events (id, source_id, session_external_id, state, received_at)
                 VALUES ('evt-self', 'codex', 'taskdock-selftest-codex', 'running', ?1)",
                rusqlite::params![now],
            )
            .unwrap();
            // 压测轮次：会话与轮次双前缀，可证明
            conn.execute(
                "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                 VALUES ('sess-perf', 'codex', 'http-perf-sess', '压测会话', 'idle', ?1, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO agent_runs (id, session_id, source_id, external_run_id, status, started_at, updated_at)
                 VALUES ('run-perf', 'sess-perf', 'codex', 'http-perf-run', 'failed', ?1, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO notification_history (id, kind, title, body, ref_type, ref_id, occurrence, is_read, created_at)
                 VALUES ('notif-1', 'agent_failed', '失败', '', 'agent_run', 'run-real', 'occ-1', 0, ?1)",
                rusqlite::params![now],
            )
            .unwrap();
        }

        // 用新版本打开同一文件 → 触发 v12/v13 迁移与一次性回填
        let db = Db::open(&path).unwrap();
        db.with_conn(|c| {
            let version: i64 = c
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(
                version,
                MIGRATIONS[MIGRATIONS.len() - 1].0,
                "升级后应到达最新迁移版本"
            );
            // 老数据一行不少
            for (table, expected) in [
                ("agent_sessions", 3),
                ("agent_runs", 2),
                ("agent_events", 2),
                ("notification_history", 1),
            ] {
                let n: i64 = c
                    .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                    .map_err(AppError::from)?;
                assert_eq!(n, expected, "{} 的行数在升级后不得变化", table);
            }
            // 旧行默认判为真实；可证明的自测/压测数据被回填隔离
            let origin_of = |table: &str, id: &str| -> AppResult<String> {
                c.query_row(
                    &format!("SELECT origin FROM {table} WHERE id = ?1"),
                    rusqlite::params![id],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            };
            assert_eq!(origin_of("agent_events", "evt-real")?, "real");
            assert_eq!(origin_of("agent_runs", "run-real")?, "real");
            assert_eq!(origin_of("agent_sessions", "sess-real")?, "real");
            assert_eq!(origin_of("agent_events", "evt-self")?, "selftest");
            assert_eq!(origin_of("agent_sessions", "sess-self")?, "selftest");
            assert_eq!(origin_of("agent_sessions", "sess-perf")?, "benchmark");
            assert_eq!(origin_of("agent_runs", "run-perf")?, "benchmark");
            // 通知按所属轮次归类
            let notif_origin: String = c
                .query_row(
                    "SELECT agent_origin FROM notification_history WHERE id = 'notif-1'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            assert_eq!(notif_origin, "real", "真实轮次的通知应保持 real");
            // 隐藏的压测来源已注册且被隔离
            let (category, hidden): (String, i64) = c
                .query_row(
                    "SELECT category, hidden FROM agent_sources WHERE id = 'bench'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(AppError::from)?;
            assert_eq!(category, "benchmark");
            assert_eq!(hidden, 1, "压测来源必须隐藏，不可被选中");
            // v13 的分页索引齐备
            for idx in [
                "idx_events_origin_received_id",
                "idx_events_origin_source_received_id",
                "idx_notifications_origin_created_id",
                "idx_notifications_origin_kind_created_id",
            ] {
                let n: i64 = c
                    .query_row(
                        "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name=?1",
                        rusqlite::params![idx],
                        |r| r.get(0),
                    )
                    .map_err(AppError::from)?;
                assert_eq!(n, 1, "v13 索引 {} 必须存在", idx);
            }
            // 外键无破损
            let fk: i64 = c
                .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                    r.get(0)
                })
                .map_err(AppError::from)?;
            assert_eq!(fk, 0, "升级后不得出现外键破损");
            Ok::<_, AppError>(())
        })
        .unwrap();

        // 幂等：再次打开不重复回填、不改写既有归类
        let db2 = Db::open(&path).unwrap();
        db2.with_conn(|c| {
            let n: i64 = c
                .query_row(
                    "SELECT COUNT(*) FROM application_settings WHERE key = 'origin_backfill_v12'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            assert_eq!(n, 1, "回填标记只应写一次");
            let origin: String = c
                .query_row(
                    "SELECT origin FROM agent_events WHERE id = 'evt-self'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            assert_eq!(origin, "selftest", "重复打开不得改变归类");
            Ok::<_, AppError>(())
        })
        .unwrap();
        std::fs::remove_dir_all(&dir).ok();
    }

    /// 逐个历史 schema 版本升级到最新：版本推进、任务行不丢、
    /// 外键零违规、重复打开幂等。覆盖 v0.1–v0.4 各历史库的真实升级入口。
    ///
    /// 前缀长度与版本号不再假设相等：v87 被有意跳过（v86.1 占用 v88），
    /// 夹具版本必须取「前缀最后一条迁移的真实版本号」。
    #[test]
    fn every_historical_schema_version_upgrades_to_latest_without_losing_rows() {
        let latest = MIGRATIONS[MIGRATIONS.len() - 1].0;
        let now = "2026-10-27T09:00:00+00:00";
        for (idx, (from, _)) in MIGRATIONS.iter().enumerate() {
            let dir = std::env::temp_dir().join(format!("td-migall-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            let path = dir.join("t.db");
            {
                let conn = Connection::open(&path).unwrap();
                conn.pragma_update(None, "foreign_keys", "ON").unwrap();
                apply_migrations(&conn, 0, &MIGRATIONS[..idx + 1]).unwrap();
                // 每个历史版本都放一条任务：验证升级前后任务行不丢
                conn.execute(
                    "INSERT INTO tasks (id, title, created_at, updated_at)
                     VALUES ('task-old', '历史任务', ?1, ?1)",
                    rusqlite::params![now],
                )
                .unwrap();
                let version: i64 = conn
                    .query_row("PRAGMA user_version", [], |r| r.get(0))
                    .unwrap();
                assert_eq!(version, *from, "夹具的 schema 版本应等于 {}", from);
            }

            let db = Db::open(&path).unwrap();
            db.with_conn(|c| {
                let version: i64 = c
                    .query_row("PRAGMA user_version", [], |r| r.get(0))
                    .map_err(AppError::from)?;
                assert_eq!(version, latest, "v{} 升级后应到达最新迁移版本", from);
                let tasks: i64 = c
                    .query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))
                    .map_err(AppError::from)?;
                assert_eq!(tasks, 1, "v{} 升级后历史任务不得丢失", from);
                let fk: i64 = c
                    .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                        r.get(0)
                    })
                    .map_err(AppError::from)?;
                assert_eq!(fk, 0, "v{} 升级后不得出现外键破损", from);
                Ok::<_, AppError>(())
            })
            .unwrap();

            // 幂等：再次打开版本不再推进、数据仍在
            let db2 = Db::open(&path).unwrap();
            db2.with_conn(|c| {
                let version: i64 = c
                    .query_row("PRAGMA user_version", [], |r| r.get(0))
                    .map_err(AppError::from)?;
                assert_eq!(version, latest, "v{} 重复打开不得再次推进版本", from);
                let tasks: i64 = c
                    .query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))
                    .map_err(AppError::from)?;
                assert_eq!(tasks, 1, "v{} 重复打开后历史任务不得丢失", from);
                Ok::<_, AppError>(())
            })
            .unwrap();
            std::fs::remove_dir_all(&dir).ok();
        }
    }

    /// v47 夹具：把 `shelf_file_ops` 还原成旧版单值 CHECK。
    ///
    /// 历史构建曾用 `op IN ('move')` 建表，随后源码把 v34 原地改成双值；
    /// 已有库的 `user_version` 已是 46，迁移不会重放，复制写日志必然失败。
    fn install_legacy_move_only_journal(conn: &Connection) {
        conn.execute_batch(
            r#"
DROP TABLE shelf_file_ops;
CREATE TABLE shelf_file_ops (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('move')),
  phase TEXT NOT NULL CHECK (phase IN ('intent','copied','moved')),
  source TEXT NOT NULL,
  target TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_shelf_file_ops_created ON shelf_file_ops(created_at);
"#,
        )
        .unwrap();
    }

    /// v47：旧版 move-only 约束库升级后允许 copy，未完成日志与索引原样保留，
    /// 重复启动不再改写；这是用户实际数据库（user_version=46 + 单值 CHECK）的回归。
    #[test]
    fn v47_repairs_legacy_move_only_journal_and_preserves_pending_rows() {
        let dir = std::env::temp_dir().join(format!("td-mig47-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.db");
        let now = "2026-11-12T10:00:00+00:00";
        {
            let conn = Connection::open(&path).unwrap();
            // 只应用到 v46（v47 之前的最后一条），再手工还原旧版约束；
            // 按版本号定位，避免依赖「最后一条迁移」（v48 之后 len-1 不再是 v46）。
            let idx46 = MIGRATIONS.iter().position(|(v, _)| *v == 46).unwrap();
            apply_migrations(&conn, 0, &MIGRATIONS[..idx46 + 1]).unwrap();
            install_legacy_move_only_journal(&conn);
            conn.execute(
                "INSERT INTO shelf_file_ops (id, item_id, op, phase, source, target, created_at) \
                 VALUES ('pending-move', 'item-1', 'move', 'intent', 'C:\\src\\a.png', 'C:\\dst\\a.png.part', ?1)",
                rusqlite::params![now],
            )
            .unwrap();
            // 旧约束现场：复制写日志必须失败（用户看到的就是这个错误文本）
            let err = conn
                .execute(
                    "INSERT INTO shelf_file_ops (id, item_id, op, phase, source, target, created_at) \
                     VALUES ('copy-1', 'item-1', 'copy', 'intent', 'C:\\src\\b.png', 'C:\\dst\\b.png.part', ?1)",
                    rusqlite::params![now],
                )
                .unwrap_err();
            assert!(
                err.to_string().contains("CHECK constraint failed"),
                "旧库夹具应复现单值约束: {err}"
            );
        }

        let db = Db::open(&path).unwrap();
        db.with_conn(|c| {
            let version: i64 = c
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(version, MIGRATIONS[MIGRATIONS.len() - 1].0);
            let sql: String = c
                .query_row(
                    "SELECT sql FROM sqlite_master WHERE type='table' AND name='shelf_file_ops'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            assert!(sql.contains("'move','copy'"), "约束应修正为双值: {sql}");
            let index: i64 = c
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_shelf_file_ops_created'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            assert_eq!(index, 1, "重建后必须恢复 created_at 索引");
            // 未完成操作日志逐字段保留
            let row = c
                .query_row(
                    "SELECT item_id, op, phase, source, target, created_at FROM shelf_file_ops WHERE id='pending-move'",
                    [],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, String>(4)?,
                            r.get::<_, String>(5)?,
                        ))
                    },
                )
                .map_err(AppError::from)?;
            assert_eq!(
                row,
                (
                    "item-1".to_string(),
                    "move".to_string(),
                    "intent".to_string(),
                    "C:\\src\\a.png".to_string(),
                    "C:\\dst\\a.png.part".to_string(),
                    now.to_string()
                )
            );
            // 升级后 copy 与 move 都能写入
            c.execute(
                "INSERT INTO shelf_file_ops (id, item_id, op, phase, source, target, created_at) \
                 VALUES ('copy-2', 'drop:batch-1', 'copy', 'intent', 'C:\\src\\b.png', 'C:\\dst\\b.png.part', ?1)",
                rusqlite::params![now],
            )
            .map_err(AppError::from)?;
            c.execute(
                "INSERT INTO shelf_file_ops (id, item_id, op, phase, source, target, created_at) \
                 VALUES ('move-2', 'item-2', 'move', 'copied', 'C:\\src\\c.png', 'C:\\dst\\c.png', ?1)",
                rusqlite::params![now],
            )
            .map_err(AppError::from)?;
            let n: i64 = c
                .query_row("SELECT COUNT(*) FROM shelf_file_ops", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(n, 3, "历史日志与新日志都必须保留");
            Ok::<_, AppError>(())
        })
        .unwrap();

        // 重复启动：版本不推进，日志行不被重复重建或丢失
        let db2 = Db::open(&path).unwrap();
        db2.with_conn(|c| {
            let version: i64 = c
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(version, MIGRATIONS[MIGRATIONS.len() - 1].0);
            let n: i64 = c
                .query_row("SELECT COUNT(*) FROM shelf_file_ops", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(n, 3, "重复启动不得丢失操作日志");
            Ok::<_, AppError>(())
        })
        .unwrap();
        std::fs::remove_dir_all(&dir).ok();
    }

    /// v47 失败路径：出现无法解释的 op（外部改库/绕过约束写入）时整条迁移回滚，
    /// 不静默丢行、不把 user_version 推到 47。
    #[test]
    fn v47_rolls_back_when_journal_has_unexpected_values() {
        let dir = std::env::temp_dir().join(format!("td-mig47bad-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.db");
        let conn = Connection::open(&path).unwrap();
        // 只应用到 v46，再手工还原旧版约束（模拟已发布构建留下的表结构）；
        // 按版本号定位 v47，避免依赖「最后一条迁移」。
        let idx47 = MIGRATIONS.iter().position(|(v, _)| *v == 47).unwrap();
        apply_migrations(&conn, 0, &MIGRATIONS[..idx47]).unwrap();
        install_legacy_move_only_journal(&conn);
        conn.pragma_update(None, "ignore_check_constraints", "ON")
            .unwrap();
        conn.execute(
            "INSERT INTO shelf_file_ops (id, item_id, op, phase, source, target, created_at) \
             VALUES ('weird', 'item-x', 'link', 'intent', 'C:\\src\\x', 'C:\\dst\\x', '2026-11-12T10:00:00+00:00')",
            [],
        )
        .unwrap();
        conn.pragma_update(None, "ignore_check_constraints", "OFF")
            .unwrap();

        let err = apply_migrations(&conn, 46, &MIGRATIONS[idx47..]).unwrap_err();
        assert!(
            matches!(err, AppError::Db(_)),
            "约束失败应映射为数据库错误: {err:?}"
        );
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, 46, "失败迁移不得推进 user_version");
        let sql: String = conn
            .query_row(
                "SELECT sql FROM sqlite_master WHERE type='table' AND name='shelf_file_ops'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(sql.contains("op IN ('move')"), "回滚后旧表保持不变");
        let n: i64 = conn
            .query_row("SELECT COUNT(*) FROM shelf_file_ops WHERE id='weird'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(n, 1, "无法解释的恢复日志必须保留，不能静默删除");
        let leftover: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name='shelf_file_ops_v47_rebuild'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(leftover, 0, "回滚后不得残留重建临时表");
        drop(conn);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// v4（0.4 统一导航）：从 v3 库升级 —— 新表齐备、旧数据原样、task_agent_links 兼容并存。
    #[test]
    fn v3_to_v4_upgrade_adds_navigation_tables_and_keeps_old_links() {
        let dir = std::env::temp_dir().join(format!("td-mig4-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.db");
        {
            let db = Db::open(&path).unwrap(); // 全新库 → v4
            let now = "2026-10-26T09:00:00+00:00";
            // 构造 v3 时代的旧数据：任务 + Agent 会话 + 旧式关联
            db.with_conn(|c| {
                c.execute(
                    "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
                     VALUES ('t1', '旧任务', '', 2, 'pending', '', '[]', 0, ?1, ?1)",
                    rusqlite::params![now],
                )?;
                c.execute(
                    "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                     VALUES ('sess1', 'codex', 'old-sess', '旧会话', 'running', ?1, ?1)",
                    rusqlite::params![now],
                )?;
                c.execute(
                    "INSERT INTO task_agent_links (id, task_id, source_id, session_external_id, created_at)
                     VALUES ('l1', 't1', 'codex', 'old-sess', ?1)",
                    rusqlite::params![now],
                )?;
                Ok::<_, AppError>(())
            })
            .unwrap();
        }
        // 重新打开（幂等重放已迁移库不应再执行任何迁移）
        let db2 = Db::open(&path).unwrap();
        let version: i64 = db2
            .with_conn(|c| {
                c.query_row("PRAGMA user_version", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(version, MIGRATIONS[MIGRATIONS.len() - 1].0);
        // 旧关联原样保留
        let old_links: i64 = db2
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM task_agent_links", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(old_links, 1, "旧 Agent 关联不得被迁移触碰");
        // 新表可写且约束生效
        db2.with_conn(|c| {
            c.execute(
                "INSERT INTO navigation_targets (id, display_name, target_type, app_key, created_at, updated_at)
                 VALUES ('n1', 'GitHub', 'url', 'https://github.com', ?1, ?1)",
                rusqlite::params!["2026-10-26T09:05:00+00:00"],
            )?;
            c.execute(
                "INSERT INTO task_navigation_targets (id, task_id, target_id, display_order, is_default, launch_behavior, created_at)
                 VALUES ('nl1', 't1', 'n1', 0, 1, 'open', '2026-10-26T09:05:00+00:00')",
                [],
            )?;
            // 同任务同目标唯一
            let dup = c.execute(
                "INSERT INTO task_navigation_targets (id, task_id, target_id, created_at)
                 VALUES ('nl2', 't1', 'n1', '2026-10-26T09:06:00+00:00')",
                [],
            );
            assert!(dup.is_err(), "UNIQUE(task_id, target_id) 必须生效");
            // 非法 launch_behavior 被 CHECK 拒绝
            let bad = c.execute(
                "INSERT INTO task_navigation_targets (id, task_id, target_id, launch_behavior, created_at)
                 VALUES ('nl3', 't1', 'n1', 'evil', '2026-10-26T09:06:00+00:00')",
                [],
            );
            assert!(bad.is_err(), "launch_behavior CHECK 必须生效");
            // 级联：删任务 → 新旧关联同时消失
            c.execute("DELETE FROM tasks WHERE id = 't1'", [])?;
            let nl: i64 =
                c.query_row("SELECT COUNT(*) FROM task_navigation_targets", [], |r| r.get(0))?;
            let ol: i64 =
                c.query_row("SELECT COUNT(*) FROM task_agent_links", [], |r| r.get(0))?;
            assert_eq!((nl, ol), (0, 0), "任务删除应级联清理两种关联");
            Ok::<_, AppError>(())
        })
        .unwrap();
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn migration_failure_rolls_back_atomically_and_can_retry() {
        // 迁移 SQL 中途失败：DDL + user_version 必须整体回滚，重试可成功
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        let broken: &[(i64, &str)] = &[
            (1, MIGRATIONS[0].1),
            (
                2,
                "CREATE TABLE partial_step (id TEXT PRIMARY KEY);
                 CREATE TABLE partial_step (id TEXT PRIMARY KEY);", // 第二条必失败
            ),
        ];
        conn.execute_batch("BEGIN").unwrap();
        conn.execute_batch(MIGRATIONS[0].1).unwrap();
        conn.pragma_update(None, "user_version", 1).unwrap();
        conn.execute_batch("COMMIT").unwrap();

        let err = apply_migrations(&conn, 1, broken).unwrap_err();
        assert!(!err.to_string().is_empty());
        // user_version 未推进
        let v: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v, 1, "失败的迁移不得推进 user_version");
        // 半套 DDL 已回滚：v2 特有表不存在
        let exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='agent_instances'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(exists, 0, "失败迁移创建的表必须回滚");
        // 修复后重试（真实迁移列表）成功
        apply_migrations(&conn, 1, MIGRATIONS).unwrap();
        let v: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v, MIGRATIONS[MIGRATIONS.len() - 1].0);
    }

    #[test]
    fn v3_adds_transport_verified_column() {
        let db = Db::open_in_memory().unwrap();
        let n: i64 = db
            .with_conn(|c| {
                c.query_row(
                    "SELECT COUNT(*) FROM pragma_table_info('agent_sources') WHERE name = 'transport_verified'",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(n, 1, "v3 必须新增 transport_verified 列");
    }

    /// v5：task_agent_links.origin 所有权语义。
    /// 手工关联（无同时间戳的导航关联）保持 user；v0.4-dev 自动补写的影子记录
    /// （created_at 与导航关联严格相等 + 同身份会话目标存在）回填为 auto。
    #[test]
    fn v5_backfills_auto_compat_links_and_keeps_user_links() {
        let dir = temp_dir("mig5");
        // 用正式历史迁移构造 v4 夹具：只应用 v1..v4，绝不在最新库上人工回滚 schema。
        // 后者会与后续迁移新增的列（如 v33 的 shortcut_kind）冲突，导致升级时重复加列。
        let path = db_file_with_version(&dir, 4);
        {
            let conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "foreign_keys", "ON").unwrap();
            let now_auto = "2026-10-27T08:00:00.123456789+00:00";
            let now_user = "2026-10-20T08:00:00+00:00";
            conn.execute(
                "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
                 VALUES ('t1','任务','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now_user],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
                 VALUES ('t2','任务2','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![now_user],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO agent_sessions (id, source_id, external_id, title, status, first_seen_at, last_seen_at)
                 VALUES ('s1','codex','sess-1','会话','running',?1,?1)",
                rusqlite::params![now_user],
            )
            .unwrap();
            // 手工关联（v0.3 时间戳，无导航关联）
            conn.execute(
                "INSERT INTO task_agent_links (id, task_id, source_id, session_external_id, created_at)
                 VALUES ('l-user','t1','codex','sess-1',?1)",
                rusqlite::params![now_user],
            )
            .unwrap();
            // v0.4-dev 自动影子记录：created_at 与导航关联严格相等
            conn.execute(
                "INSERT INTO navigation_targets (id, display_name, target_type, app_key, agent_source_id, agent_session_id, created_at, updated_at)
                 VALUES ('nt1','会话','agent_session','codex:sess-1','codex','sess-1',?1,?1)",
                rusqlite::params![now_auto],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO task_navigation_targets (id, task_id, target_id, display_order, is_default, launch_behavior, created_at)
                 VALUES ('nl1','t2','nt1',0,0,'default',?1)",
                rusqlite::params![now_auto],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO task_agent_links (id, task_id, source_id, session_external_id, created_at)
                 VALUES ('l-auto','t2','codex','sess-1',?1)",
                rusqlite::params![now_auto],
            )
            .unwrap();
        }
        // 重新打开 → 应用 v5 迁移
        let db = Db::open(&path).unwrap();
        let origin_of = |id: &str| -> AppResult<String> {
            db.with_conn(|c| {
                c.query_row(
                    "SELECT origin FROM task_agent_links WHERE id = ?1",
                    rusqlite::params![id],
                    |r| r.get(0),
                )
                .map_err(AppError::from)
            })
        };
        assert_eq!(
            origin_of("l-user").unwrap(),
            "user",
            "手工关联必须保持 user"
        );
        assert_eq!(
            origin_of("l-auto").unwrap(),
            "auto",
            "同事务影子记录应回填为 auto"
        );
        // 幂等：再次打开不重复回填/报错
        let db2 = Db::open(&path).unwrap();
        let n: i64 = db2
            .with_conn(|c| {
                c.query_row("SELECT COUNT(*) FROM task_agent_links", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(n, 2);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// 历史库升级回归：v4 旧库升到最新版本后旧数据保留、新列默认值正确、
    /// 迁移重复执行安全（不重复加列、不重复回填、不丢数据）。
    #[test]
    fn historical_v4_upgrade_to_latest_is_idempotent_and_preserves_data() {
        let dir = temp_dir("mig-upgrade");
        let path = db_file_with_version(&dir, 4);
        let created = "2026-10-20T08:00:00+00:00";
        {
            let conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "foreign_keys", "ON").unwrap();
            conn.execute(
                "INSERT INTO tasks (id, title, description, priority, status, category, tags, advance_minutes, created_at, updated_at)
                 VALUES ('t-old','旧任务','',2,'pending','','[]',0,?1,?1)",
                rusqlite::params![created],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO navigation_targets (id, display_name, target_type, app_key, created_at, updated_at)
                 VALUES ('nt-old','旧应用','application','c:/tools/old.exe',?1,?1)",
                rusqlite::params![created],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO task_navigation_targets (id, task_id, target_id, display_order, is_default, launch_behavior, created_at)
                 VALUES ('nl-old','t-old','nt-old',0,1,'default',?1)",
                rusqlite::params![created],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO task_agent_links (id, task_id, source_id, session_external_id, created_at)
                 VALUES ('l-old','t-old','codex','sess-old',?1)",
                rusqlite::params![created],
            )
            .unwrap();
        }

        let latest = MIGRATIONS[MIGRATIONS.len() - 1].0;
        let db = Db::open(&path).unwrap();
        let snapshot = |db: &Db| {
            db.with_conn(|c| {
                let version: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0))?;
                let tasks: i64 = c.query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))?;
                let navs: i64 =
                    c.query_row("SELECT COUNT(*) FROM navigation_targets", [], |r| r.get(0))?;
                let nav_links: i64 =
                    c.query_row("SELECT COUNT(*) FROM task_navigation_targets", [], |r| r.get(0))?;
                let links: i64 =
                    c.query_row("SELECT COUNT(*) FROM task_agent_links", [], |r| r.get(0))?;
                let (shortcut_kind, bound_identity): (String, String) = c.query_row(
                    "SELECT shortcut_kind, bound_window_identity FROM navigation_targets WHERE id='nt-old'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                let origin: String = c.query_row(
                    "SELECT origin FROM task_agent_links WHERE id='l-old'",
                    [],
                    |r| r.get(0),
                )?;
                Ok::<_, AppError>((
                    version,
                    tasks,
                    navs,
                    nav_links,
                    links,
                    shortcut_kind,
                    bound_identity,
                    origin,
                ))
            })
            .unwrap()
        };

        let first = snapshot(&db);
        assert_eq!(first.0, latest, "历史库必须升级到最新版本");
        assert_eq!(
            (first.1, first.2, first.3, first.4),
            (1, 1, 1, 1),
            "升级不得丢失旧任务 / 导航目标 / 关联"
        );
        assert_eq!(first.5, "app", "新增 shortcut_kind 对旧数据默认 app");
        assert_eq!(first.6, "", "新增 bound_window_identity 对旧数据默认空");
        assert_eq!(
            first.7, "user",
            "旧手工关联必须保持 user，不得被回填为 auto"
        );

        // 再次打开 = 在最新版本上重复执行迁移，必须安全且不改变数据。
        let again = snapshot(&Db::open(&path).unwrap());
        assert_eq!(again, first, "迁移重复执行必须幂等");

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn clipboard_paste_intervals_keep_conservative_defaults() {
        let s = Settings::default();
        assert_eq!(s.clipboard_paste_interval_ms, 350);
        assert_eq!(s.clipboard_paste_interval_html_ms, 600);
        assert_eq!(s.clipboard_paste_interval_files_ms, 900);
        assert_eq!(s.clipboard_paste_interval_image_ms, 1200);
    }

    // ── 剪贴板配置 fail-closed 故障注入（P0）──

    fn raw_setting(db: &Db, key: &str, raw: &str) {
        db.with_conn(|c| {
            c.execute(
                "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, '2026-10-29T00:00:00+00:00')
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                rusqlite::params![key, raw],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    /// 已授权（含全部范围）的测试前置：验证「配置健康时才可能采集」。
    /// 只影响本用例库，不触碰生产默认值（生产默认是待确认且不采集）。
    fn grant_full_consent(db: &Db) {
        let record = crate::clipboard::consent::ConsentRecord {
            version: crate::clipboard::consent::CONSENT_VERSION,
            state: crate::clipboard::consent::ConsentState::Granted,
            scopes: crate::clipboard::consent::ConsentScopes::full(),
            decided_at: Some("2026-11-28T00:00:00Z".into()),
            source: "test".into(),
            prior: None,
        };
        db.set_setting(
            crate::clipboard::consent::CONSENT_KEY,
            serde_json::to_value(record).unwrap(),
        )
        .unwrap();
    }

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("td-{}-{}", tag, uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 只执行迁移、不执行 seed 的文件库，用于模拟旧版本升级/配置丢失。
    fn db_file_with_version(dir: &Path, migration_count: usize) -> std::path::PathBuf {
        let path = dir.join("t.db");
        {
            let conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "foreign_keys", "ON").unwrap();
            apply_migrations(&conn, 0, &MIGRATIONS[..migration_count]).unwrap();
        }
        path
    }

    fn wait_flag(flag: &std::sync::atomic::AtomicBool, timeout: std::time::Duration) -> bool {
        let deadline = std::time::Instant::now() + timeout;
        while !flag.load(Ordering::SeqCst) {
            if std::time::Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        true
    }

    fn sorted_raw(db: &Db) -> Vec<(String, String)> {
        let mut rows = db.all_settings_raw().unwrap();
        rows.sort();
        rows
    }

    // ── 音频提示（2026-11）──

    /// 旧 `agent_alert_sound=false` 只映射等待/失败两类事件；新键存在后不再覆盖。
    #[test]
    fn legacy_agent_alert_sound_maps_to_event_switches() {
        let db = Db::open_in_memory().unwrap();
        raw_setting(&db, "agent_alert_sound", "false");
        let settings = Settings::load(&db).unwrap();
        assert!(!settings.audio_sound_agent_waiting);
        assert!(!settings.audio_sound_agent_failed);
        assert!(
            settings.audio_sound_agent_done,
            "旧开关不得连带关闭其他新事件默认值"
        );

        raw_setting(&db, "audio_sound_agent_waiting", "true");
        let settings = Settings::load(&db).unwrap();
        assert!(
            settings.audio_sound_agent_waiting,
            "用户已在新设置页显式开启时，旧键不得覆盖"
        );
    }

    // ── 视觉预设收口（2026-11）──

    /// 读侧归一化：缺失 / 历史值 / 损坏值都落到 frosted；不写库、不重置其他设置。
    #[test]
    fn visual_preset_normalizes_on_read_without_writing() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(
            Settings::load(&db).unwrap().visual_preset,
            "frosted",
            "全新库缺省必须为 frosted"
        );

        raw_setting(&db, "theme", "\"dark\"");
        raw_setting(&db, "material", "\"solid\"");
        for (raw, expected) in [
            ("\"liquid-glass\"", "frosted"),
            ("\"clear\"", "frosted"),
            ("\"frosted\"", "frosted"),
            ("\"dream-gradient\"", "dream-gradient"),
            ("\"neon\"", "frosted"),
        ] {
            raw_setting(&db, "visual_preset", raw);
            let before = sorted_raw(&db);
            let settings = Settings::load(&db).unwrap();
            assert_eq!(settings.visual_preset, expected, "输入 {}", raw);
            assert_eq!(settings.theme, "dark", "预设归一化不得重置主题");
            assert_eq!(settings.material, "solid", "预设归一化不得重置材质");
            assert_eq!(before, sorted_raw(&db), "读取归一化不得写库");
        }
    }

    /// 关闭行为（2026-11-22）：旧库缺键按 close_window 兼容，非法值读侧回退，
    /// 不写库、不重置其他设置（破坏性迁移被明确禁止）。
    #[test]
    fn window_close_behavior_defaults_and_normalizes_on_read() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(
            Settings::load(&db).unwrap().window_close_behavior,
            "close_window",
            "旧库/全新库缺省必须为 close_window"
        );

        raw_setting(&db, "theme", "\"dark\"");
        for (raw, expected) in [
            ("\"close_window\"", "close_window"),
            ("\"quit_app\"", "quit_app"),
            ("\"exit\"", "close_window"),
            ("\"\"", "close_window"),
            ("null", "close_window"),
        ] {
            raw_setting(&db, "window_close_behavior", raw);
            let before = sorted_raw(&db);
            let settings = Settings::load(&db).unwrap();
            assert_eq!(settings.window_close_behavior, expected, "输入 {}", raw);
            assert_eq!(settings.theme, "dark", "关闭行为归一化不得重置主题");
            assert_eq!(before, sorted_raw(&db), "读取归一化不得写库");
        }
    }

    /// 显示模式读侧归一化（P1 空白屏防线）：
    /// 非法/缺失/损坏值一律回退 `full`，其他设置不受影响，且不写库。
    /// 模式是前端外壳唯一的视图判据；非法值会让三个视图槽同时失活。
    #[test]
    fn invalid_mode_normalizes_to_full_on_read() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(
            Settings::load(&db).unwrap().mode,
            "full",
            "全新库缺省必须为 full"
        );

        raw_setting(&db, "theme", "\"dark\"");
        raw_setting(&db, "material", "\"solid\"");
        for (raw, expected) in [
            ("\"minimal\"", "minimal"),
            ("\"compact\"", "compact"),
            ("\"full\"", "full"),
            ("\"Full\"", "full"),
            ("\"complete\"", "full"),
            ("\"\"", "full"),
            ("null", "full"),
        ] {
            raw_setting(&db, "mode", raw);
            let before = sorted_raw(&db);
            let settings = Settings::load(&db).unwrap();
            assert_eq!(settings.mode, expected, "输入 {}", raw);
            assert_eq!(settings.theme, "dark", "模式归一化不得重置主题");
            assert_eq!(settings.material, "solid", "模式归一化不得重置材质");
            assert_eq!(before, sorted_raw(&db), "读取归一化不得写库");
        }
    }

    /// 单个字段类型损坏时只回退该字段，不得重置其他合法设置，且不写库。
    #[test]
    fn broken_field_only_falls_back_itself() {
        let db = Db::open_in_memory().unwrap();
        raw_setting(&db, "http_port", "\"not-a-port\"");
        raw_setting(&db, "theme", "\"dark\"");
        raw_setting(&db, "material", "\"solid\"");
        raw_setting(&db, "mode", "\"compact\"");
        raw_setting(
            &db,
            "navigation_layout",
            r#"{"left":["tasks","clipboard"],"right":["agents"]}"#,
        );
        raw_setting(&db, "clipboard_enabled", "false");
        let before = sorted_raw(&db);

        let s = Settings::load(&db).unwrap();
        assert_eq!(s.http_port, default_http_port(), "损坏字段单独回退默认值");
        assert_eq!(s.theme, "dark", "损坏无关字段不得重置主题");
        assert_eq!(s.material, "solid", "损坏无关字段不得重置材质");
        assert_eq!(s.mode, "compact", "损坏无关字段不得重置显示模式");
        assert_eq!(
            s.navigation_layout["left"],
            serde_json::json!(["tasks", "clipboard"]),
            "损坏无关字段不得重置导航布局"
        );
        assert!(!s.clipboard_enabled, "损坏无关字段不得重置剪贴板配置");
        assert_eq!(before, sorted_raw(&db), "读取不得写库覆盖原始值");
    }

    /// v29 数据迁移：只改 visual_preset 的旧值，其他键与数据不受影响，重复执行幂等。
    #[test]
    fn v29_normalizes_legacy_visual_preset_only() {
        let conn = Connection::open_in_memory().unwrap();
        // 只应用到 v28（v29 之前），按版本号定位，避免依赖「最后一条迁移」。
        let idx28 = MIGRATIONS.iter().position(|(v, _)| *v == 28).unwrap();
        apply_migrations(&conn, 0, &MIGRATIONS[..idx28 + 1]).unwrap();
        conn.execute(
            "INSERT INTO application_settings (key, value, updated_at) VALUES
             ('visual_preset', '\"liquid-glass\"', '2026-10-29T00:00:00+00:00'),
             ('theme', '\"dark\"', '2026-10-29T00:00:00+00:00'),
             ('material', '\"solid\"', '2026-10-29T00:00:00+00:00')",
            [],
        )
        .unwrap();

        // 并行任务随后追加了 v30，这里按版本号定位 v29，避免依赖「最后一条迁移」。
        let idx = MIGRATIONS.iter().position(|(v, _)| *v == 29).unwrap();
        let (version, sql) = MIGRATIONS[idx];
        apply_migrations(&conn, MIGRATIONS[idx - 1].0, &[(version, sql)]).unwrap();

        let read = |key: &str| -> String {
            conn.query_row(
                "SELECT value FROM application_settings WHERE key = ?1",
                [key],
                |r| r.get(0),
            )
            .unwrap()
        };
        assert_eq!(read("visual_preset"), "\"frosted\"");
        assert_eq!(read("theme"), "\"dark\"", "迁移不得重置主题");
        assert_eq!(read("material"), "\"solid\"", "迁移不得重置材质");
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM application_settings", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(count, 3, "迁移不得增删其他设置键");

        // 幂等：重复执行不产生额外变化
        conn.execute_batch(sql).unwrap();
        assert_eq!(read("visual_preset"), "\"frosted\"");
        assert_eq!(read("theme"), "\"dark\"");
    }

    /// 提醒暂停键（v0.15）：旧库缺键默认 false，写入 true 后可读回；
    /// 它是持久化意图，重启后保持不变（调度器每 tick 读取）。
    #[test]
    fn reminders_paused_defaults_false_and_persists() {
        let db = Db::open_in_memory().unwrap();
        assert!(
            !Settings::load(&db).unwrap().reminders_paused,
            "旧库/缺键必须默认不暂停"
        );
        db.set_setting("reminders_paused", serde_json::json!(true))
            .unwrap();
        assert!(Settings::load(&db).unwrap().reminders_paused);
        db.set_setting("reminders_paused", serde_json::json!(false))
            .unwrap();
        assert!(!Settings::load(&db).unwrap().reminders_paused);
    }

    /// 全新安装：seed 一次性写入默认值并标记来源，读取本身绝不自愈写入。
    /// 2026-11-28 起：模块默认关闭 + 授权待确认，双重保证「默认不采集」。
    #[test]
    fn clipboard_fresh_install_seeds_defaults_and_marks_origin() {
        let db = Db::open_in_memory().unwrap();
        let before = sorted_raw(&db);
        let config = Settings::load_clipboard(&db);
        assert!(config.error.is_none());
        assert!(!config.settings.clipboard_enabled, "全新安装默认不采集");
        assert!(!config.settings.clipboard_paused);
        assert!(!config.capture_allowed());
        assert_eq!(
            config.origin.as_deref(),
            Some(CLIPBOARD_ORIGIN_FRESH),
            "全新安装来源必须可追溯"
        );
        let consent = config.consent.expect("全新安装必须写入待确认授权记录");
        assert_eq!(
            consent.state,
            crate::clipboard::consent::ConsentState::PendingNew
        );
        assert_eq!(consent.version, crate::clipboard::consent::CONSENT_VERSION);
        assert!(!consent.scopes.any(), "未授权状态不得残留可用范围");
        assert_eq!(before, sorted_raw(&db), "读取不得自愈写入");
    }

    /// 未授权时即使开关被直接写成 true，后端仍然拒绝采集；授权后才放行。
    #[test]
    fn consent_is_the_backend_gate_not_the_settings_toggle() {
        let db = Db::open_in_memory().unwrap();
        raw_setting(&db, "clipboard_enabled", "true");
        raw_setting(&db, "clipboard_paused", "false");
        let config = Settings::load_clipboard(&db);
        assert!(
            !config.capture_allowed(),
            "前端/旧代码写开关不能绕过授权"
        );
        assert!(!config.consent_granted());

        grant_full_consent(&db);
        let granted = Settings::load_clipboard(&db);
        assert!(granted.consent_granted());
        assert!(granted.capture_allowed());
        assert!(granted.kind_allowed("image"));
    }

    /// 授权记录损坏：按未授权处理并给出独立的错误类别，修复命令不得代替同意。
    #[test]
    fn corrupt_consent_fails_closed_and_repair_does_not_grant() {
        let db = Db::open_in_memory().unwrap();
        raw_setting(&db, "clipboard_consent", "{\"version\":1,\"state\":\"granted\"}");
        let config = Settings::load_clipboard(&db);
        assert_eq!(
            config.error.as_ref().map(|e| e.kind),
            Some(ClipboardConfigErrorKind::Consent)
        );
        assert!(config.consent.is_none());
        assert!(!config.capture_allowed());
        assert!(!config.consent_granted());

        let repaired = Settings::repair_clipboard(&db, true).unwrap();
        assert!(
            !repaired.consent_granted(),
            "配置修复不得把「未同意」变成「已同意」"
        );
        assert!(!repaired.capture_allowed());
        // 原始损坏记录保留，用户重新决定时才会覆盖。
        assert!(db.get_setting("clipboard_consent").unwrap().is_some());
    }

    /// 旧用户升级：只新增待确认记录，历史与采集偏好保持原样，确认前不采集。
    #[test]
    fn legacy_install_gets_pending_upgrade_without_touching_preferences() {
        let db = Db::open_in_memory().unwrap();
        let before_items: i64 = db
            .with_conn(|c| {
                Ok(c.query_row("SELECT COUNT(*) FROM clipboard_items", [], |r| {
                    r.get::<_, i64>(0)
                })?)
            })
            .unwrap();
        // 模拟「已有配置的旧库」：删掉授权记录、改写来源与用户偏好，再走一次 seed。
        db.with_conn(|c| {
            c.execute(
                "DELETE FROM application_settings WHERE key = 'clipboard_consent'",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        raw_setting(&db, CLIPBOARD_ORIGIN_KEY, "\"existing\"");
        raw_setting(&db, "clipboard_enabled", "true");
        raw_setting(&db, "clipboard_paused", "false");
        raw_setting(&db, "clipboard_capture_images", "false");
        db.with_conn(|c| seed_clipboard_consent(c)).unwrap();

        let config = Settings::load_clipboard(&db);
        let consent = config
            .consent
            .clone()
            .expect("升级后必须有待确认记录");
        assert_eq!(
            consent.state,
            crate::clipboard::consent::ConsentState::PendingUpgrade
        );
        let prior = consent.prior.expect("必须保留升级前偏好");
        assert!(prior.enabled);
        assert!(!prior.paused);
        assert!(!prior.scopes.images, "原始图片偏好必须被保留");
        assert!(!config.capture_allowed(), "确认前停止新采集");
        assert!(config.settings.clipboard_enabled, "不得静默改变用户设置");
        assert_eq!(
            before_items,
            db.with_conn(|c| {
                Ok(c.query_row("SELECT COUNT(*) FROM clipboard_items", [], |r| {
                    r.get::<_, i64>(0)
                })?)
            })
            .unwrap(),
            "升级流程不得删除历史"
        );
    }

    /// 授权状态跨重启保持：重新打开同一数据库仍是已授权。
    #[test]
    fn consent_survives_restart() {
        let dir = temp_dir("clip-consent-restart");
        let path = dir.join("app.db");
        {
            let db = Db::open(&path).unwrap();
            grant_full_consent(&db);
            assert!(Settings::load_clipboard(&db).capture_allowed());
        }
        let reopened = Db::open(&path).unwrap();
        let config = Settings::load_clipboard(&reopened);
        assert!(config.consent_granted(), "授权必须跨重启保持");
        assert!(config.capture_allowed());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 单个剪贴板键 JSON 损坏：停止采集，但不得把整套设置回退默认。
    #[test]
    fn clipboard_corrupt_json_fails_closed_and_keeps_unrelated_settings() {
        let db = Db::open_in_memory().unwrap();
        raw_setting(&db, "theme", "\"dark\"");
        raw_setting(&db, "http_port", "50123");
        raw_setting(&db, "clipboard_enabled", "{not-json");
        let before = sorted_raw(&db);

        let config = Settings::load_clipboard(&db);
        let error = config.error.as_ref().expect("损坏配置必须报错");
        assert_eq!(error.kind, ClipboardConfigErrorKind::Json);
        assert!(error.keys.iter().any(|k| k == "clipboard_enabled"));
        assert!(!config.capture_allowed(), "配置损坏时绝不能采集");
        assert!(error.message().contains("clipboard_enabled"));
        assert!(
            !error.message().contains("not-json"),
            "错误信息不得包含原始值"
        );

        let settings = Settings::load(&db).unwrap();
        assert_eq!(settings.theme, "dark", "剪贴板损坏不得重置主题");
        assert_eq!(settings.http_port, 50123, "剪贴板损坏不得重置端口");
        let _ = Settings::load_display(&db).unwrap();
        assert_eq!(before, sorted_raw(&db), "所有读取路径都不得改写设置");
    }

    /// 类型错误（布尔键给字符串、字符串键给数字）→ fail-closed。
    #[test]
    fn clipboard_type_errors_fail_closed() {
        let db = Db::open_in_memory().unwrap();
        raw_setting(&db, "clipboard_sensitive_filter", "\"yes\"");
        raw_setting(&db, "clipboard_exclude_apps", "42");
        let config = Settings::load_clipboard(&db);
        let error = config.error.as_ref().expect("类型错误必须报错");
        assert_eq!(error.kind, ClipboardConfigErrorKind::Type);
        assert!(error.keys.iter().any(|k| k == "clipboard_sensitive_filter"));
        assert!(error.keys.iter().any(|k| k == "clipboard_exclude_apps"));
        assert!(!config.capture_allowed());
    }

    /// 越界值（间隔、条目数）与非法排除名单（控制字符）→ fail-closed。
    #[test]
    fn clipboard_range_errors_fail_closed() {
        let db = Db::open_in_memory().unwrap();
        raw_setting(&db, "clipboard_paste_interval_ms", "50");
        raw_setting(&db, "clipboard_max_items", "1");
        raw_setting(&db, "clipboard_exclude_apps", "\"a.exe\\u0000b.exe\"");
        let config = Settings::load_clipboard(&db);
        let error = config.error.as_ref().expect("越界必须报错");
        assert_eq!(error.kind, ClipboardConfigErrorKind::Range);
        for key in [
            "clipboard_paste_interval_ms",
            "clipboard_max_items",
            "clipboard_exclude_apps",
        ] {
            assert!(error.keys.iter().any(|k| k == key), "缺少 {}", key);
        }
        assert!(!config.capture_allowed());
    }

    /// 数据库读取失败：不得默认开启采集。
    #[test]
    fn clipboard_database_failure_fails_closed() {
        let db = Db::open_in_memory().unwrap();
        db.with_conn(|c| {
            c.execute("DROP TABLE application_settings", [])?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        let config = Settings::load_clipboard(&db);
        let error = config.error.as_ref().expect("数据库失败必须报错");
        assert_eq!(error.kind, ClipboardConfigErrorKind::Database);
        assert!(!config.capture_allowed());
    }

    /// 用户已关闭/暂停时，其他键损坏不得把开关自动打开。
    #[test]
    fn clipboard_config_never_enables_after_user_disabled() {
        let db = Db::open_in_memory().unwrap();
        raw_setting(&db, "clipboard_enabled", "false");
        raw_setting(&db, "clipboard_paused", "true");
        raw_setting(&db, "clipboard_group_window_secs", "0");
        let config = Settings::load_clipboard(&db);
        assert!(config.error.is_some());
        assert!(!config.settings.clipboard_enabled);
        assert!(config.settings.clipboard_paused);
        assert!(!config.capture_allowed());
        let repaired = Settings::repair_clipboard(&db, false).unwrap();
        assert!(!repaired.capture_allowed(), "修复后仍须保持暂停");
    }

    /// 显式修复：备份原始损坏值、只重写损坏键、默认保持暂停，恢复需显式 resume。
    #[test]
    fn clipboard_repair_backs_up_raw_values_and_requires_explicit_resume() {
        let db = Db::open_in_memory().unwrap();
        grant_full_consent(&db);
        raw_setting(&db, "clipboard_enabled", "true");
        raw_setting(&db, "clipboard_paused", "false");
        raw_setting(&db, "clipboard_max_items", "oops");

        let repaired = Settings::repair_clipboard(&db, false).unwrap();
        assert!(repaired.error.is_none(), "修复后应可解析");
        assert!(!repaired.capture_allowed(), "仅修复必须保持暂停");
        assert!(repaired.settings.clipboard_paused);

        let backup = db
            .get_setting("clipboard_config_corrupt_backup")
            .unwrap()
            .expect("原始损坏值必须备份");
        assert_eq!(
            backup.get("clipboard_max_items").and_then(|v| v.as_str()),
            Some("oops"),
            "备份必须是原始字符串，不得静默删除"
        );
        let raw: HashMap<_, _> = db.all_settings_raw().unwrap().into_iter().collect();
        assert_eq!(
            raw.get("clipboard_enabled").map(String::as_str),
            Some("true"),
            "用户的总开关偏好不得被改写"
        );
        assert_eq!(
            raw.get("clipboard_max_items").map(String::as_str),
            Some("1000"),
            "只重写损坏键"
        );

        let resumed = Settings::repair_clipboard(&db, true).unwrap();
        assert!(resumed.error.is_none());
        assert!(resumed.capture_allowed(), "显式恢复后应重新允许采集");
        assert!(
            db.get_setting("clipboard_config_corrupt_backup")
                .unwrap()
                .is_some(),
            "恢复采集不得丢弃备份"
        );
    }

    #[test]
    fn with_read_skips_reader_held_by_long_snapshot() {
        use std::sync::atomic::Ordering;
        use std::time::{Duration, Instant};

        let dir = std::env::temp_dir().join(format!("td-readpool-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open(&dir.join("t.db")).unwrap();
        assert_eq!(db.readers.len(), READ_POOL_SIZE);

        // 0 号读连接被完整备份式的长快照占用，且下一次轮询起点也指向它。
        let held = db.readers[0].lock().unwrap();
        db.next_reader.store(0, Ordering::Relaxed);
        let started = Instant::now();
        let value: i64 = db
            .with_read(|c| {
                c.query_row("SELECT 1", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(value, 1);
        assert!(
            started.elapsed() < Duration::from_millis(500),
            "普通读不应排队等待长快照结束，实际 {:?}",
            started.elapsed()
        );
        drop(held);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 数据库损坏时 repair 不得假装成功写入。
    #[test]
    fn clipboard_repair_does_not_write_when_database_broken() {
        let db = Db::open_in_memory().unwrap();
        db.with_conn(|c| {
            c.execute("DROP TABLE application_settings", [])?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        let config = Settings::repair_clipboard(&db, true).unwrap();
        assert_eq!(
            config.error.as_ref().map(|e| e.kind),
            Some(ClipboardConfigErrorKind::Database)
        );
        assert!(!config.capture_allowed());
    }

    // ── 缺失键初始化策略（P1-02）──

    /// 没有剪贴板模块的旧库升级：写入默认值但强制暂停，其他设置不受影响。
    #[test]
    fn clipboard_legacy_upgrade_starts_paused() {
        let dir = temp_dir("legacy-clip");
        let path = db_file_with_version(&dir, 6);
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute(
                "INSERT INTO application_settings (key, value, updated_at) VALUES ('theme', '\"dark\"', '2026-10-01T00:00:00+00:00')",
                [],
            )
            .unwrap();
        }
        let db = Db::open(&path).unwrap();
        let config = Settings::load_clipboard(&db);
        assert!(config.error.is_none());
        assert!(config.settings.clipboard_enabled);
        assert!(
            config.settings.clipboard_paused,
            "旧版本升级不得默认开始采集"
        );
        assert!(!config.capture_allowed());
        assert_eq!(
            config.origin.as_deref(),
            Some(CLIPBOARD_ORIGIN_LEGACY_PAUSED)
        );
        assert_eq!(Settings::load(&db).unwrap().theme, "dark");
        drop(db);

        let db = Db::open(&path).unwrap();
        assert!(
            Settings::load_clipboard(&db).settings.clipboard_paused,
            "重启后仍保持升级时的暂停状态"
        );
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 已初始化库的剪贴板键全部丢失：只记录 missing，绝不按默认值自动开启。
    #[test]
    fn clipboard_missing_config_never_reenables_across_restarts() {
        let dir = temp_dir("missing-clip");
        let path = db_file_with_version(&dir, MIGRATIONS.len());
        let db = Db::open(&path).unwrap();
        let config = Settings::load_clipboard(&db);
        let error = config
            .error
            .as_ref()
            .expect("已初始化库缺少全部剪贴板键必须报错");
        assert_eq!(error.kind, ClipboardConfigErrorKind::Missing);
        assert!(!config.capture_allowed());
        assert_eq!(config.origin.as_deref(), Some(CLIPBOARD_ORIGIN_MISSING));
        let raw: HashMap<_, _> = db.all_settings_raw().unwrap().into_iter().collect();
        for key in CLIPBOARD_SETTING_KEYS {
            assert!(
                !raw.contains_key(*key),
                "配置丢失后不得自动补默认键: {}",
                key
            );
        }
        drop(db);

        let db = Db::open(&path).unwrap();
        let config = Settings::load_clipboard(&db);
        assert_eq!(
            config.error.as_ref().map(|e| e.kind),
            Some(ClipboardConfigErrorKind::Missing),
            "重启不得把缺失配置当成首次安装"
        );
        assert!(!config.capture_allowed());
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 部分键缺失：不补齐、不恢复采集，重启后仍然 fail-closed。
    #[test]
    fn clipboard_partial_missing_is_not_filled_on_restart() {
        let dir = temp_dir("partial-clip");
        let path = dir.join("t.db");
        let db = Db::open(&path).unwrap();
        db.with_conn(|c| {
            c.execute(
                "DELETE FROM application_settings WHERE key = 'clipboard_paused'",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        drop(db);

        let db = Db::open(&path).unwrap();
        let config = Settings::load_clipboard(&db);
        let error = config.error.as_ref().expect("缺失键必须 fail-closed");
        assert_eq!(error.kind, ClipboardConfigErrorKind::Missing);
        assert!(error.keys.iter().any(|k| k == "clipboard_paused"));
        assert!(!config.capture_allowed());
        let raw: HashMap<_, _> = db.all_settings_raw().unwrap().into_iter().collect();
        assert!(
            !raw.contains_key("clipboard_paused"),
            "重启不得静默补齐缺失键"
        );
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 用户明确关闭后某个键丢失：修复只能还原损坏键，不得静默恢复开启。
    #[test]
    fn clipboard_user_disabled_survives_key_loss_and_repair_only() {
        let db = Db::open_in_memory().unwrap();
        raw_setting(&db, "clipboard_enabled", "false");
        raw_setting(&db, "clipboard_paused", "true");
        db.with_conn(|c| {
            c.execute(
                "DELETE FROM application_settings WHERE key = 'clipboard_max_items'",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        let config = Settings::load_clipboard(&db);
        assert_eq!(
            config.error.as_ref().map(|e| e.kind),
            Some(ClipboardConfigErrorKind::Missing)
        );
        assert!(!config.settings.clipboard_enabled);
        assert!(!config.capture_allowed());

        let repaired = Settings::repair_clipboard(&db, false).unwrap();
        assert!(repaired.error.is_none());
        assert!(
            !repaired.settings.clipboard_enabled,
            "用户关闭意图不得因缺失键修复而改变"
        );
        assert!(repaired.settings.clipboard_paused);
        assert!(!repaired.capture_allowed());
    }

    /// 缺失的开关按最保守值修复；只有显式 resume 才允许恢复采集。
    #[test]
    fn clipboard_repair_missing_switch_is_conservative() {
        let db = Db::open_in_memory().unwrap();
        grant_full_consent(&db);
        db.with_conn(|c| {
            c.execute(
                "DELETE FROM application_settings WHERE key IN
                 ('clipboard_enabled', 'clipboard_paused', 'clipboard_capture_images')",
                [],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        let config = Settings::load_clipboard(&db);
        assert_eq!(
            config.error.as_ref().map(|e| e.kind),
            Some(ClipboardConfigErrorKind::Missing)
        );

        let repaired = Settings::repair_clipboard(&db, false).unwrap();
        assert!(repaired.error.is_none());
        assert!(
            !repaired.settings.clipboard_enabled,
            "缺失的开关必须视为未授权"
        );
        assert!(repaired.settings.clipboard_paused);
        assert!(!repaired.capture_allowed());

        let backup = db
            .get_setting("clipboard_config_corrupt_backup")
            .unwrap()
            .expect("缺失键必须留下备份记录");
        assert!(
            backup.get("clipboard_enabled").map(|v| v.is_null()) == Some(true),
            "缺失键应以 null 记录，便于追溯"
        );
        let diagnostic = backup.get("_last_repair").expect("必须记录修复诊断");
        assert_eq!(
            diagnostic.get("kind").and_then(|v| v.as_str()),
            Some("missing")
        );
        assert_eq!(
            diagnostic.get("resume").and_then(|v| v.as_bool()),
            Some(false)
        );

        let resumed = Settings::repair_clipboard(&db, true).unwrap();
        assert!(resumed.capture_allowed(), "显式恢复是唯一允许采集的路径");
    }

    // ── P0-01 修复事务的并发与故障注入 ──

    fn repair_concurrency_case(resume: bool) {
        use std::sync::atomic::AtomicBool;
        use std::sync::Arc;
        use std::time::{Duration, Instant};

        let db = Arc::new(Db::open_in_memory().unwrap());
        grant_full_consent(&db);
        raw_setting(&db, "clipboard_max_items", "oops");
        let before = Settings::load_clipboard(&db);
        assert!(before.error.is_some());
        assert!(!before.capture_allowed());

        let history_before: i64 = db
            .with_conn(|c| {
                Ok(c.query_row("SELECT COUNT(*) FROM clipboard_items", [], |r| {
                    r.get::<_, i64>(0)
                })?)
            })
            .unwrap();

        let tx_open = Arc::new(AtomicBool::new(false));
        let monitor_attempted = Arc::new(AtomicBool::new(false));
        let monitor_done = Arc::new(AtomicBool::new(false));
        let theme_started = Arc::new(AtomicBool::new(false));
        let theme_done = Arc::new(AtomicBool::new(false));
        let observed = Arc::new(Mutex::new(None));

        let repair_db = Arc::clone(&db);
        let tx_open_hook = Arc::clone(&tx_open);
        let monitor_attempted_hook = Arc::clone(&monitor_attempted);
        let monitor_done_hook = Arc::clone(&monitor_done);
        let theme_started_hook = Arc::clone(&theme_started);
        let theme_done_hook = Arc::clone(&theme_done);
        let repair = std::thread::spawn(move || {
            set_repair_hook(Some(Arc::new(move |phase| {
                if phase == RepairPhase::AfterWrites {
                    tx_open_hook.store(true, Ordering::SeqCst);
                    let deadline = Instant::now() + Duration::from_secs(5);
                    while !(monitor_attempted_hook.load(Ordering::SeqCst)
                        && theme_started_hook.load(Ordering::SeqCst))
                    {
                        assert!(
                            Instant::now() < deadline,
                            "并发线程未能在超时前发起读取/写入"
                        );
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    std::thread::sleep(Duration::from_millis(250));
                    assert!(
                        !monitor_done_hook.load(Ordering::SeqCst),
                        "事务未提交时监听线程不得读到任何配置"
                    );
                    assert!(
                        !theme_done_hook.load(Ordering::SeqCst),
                        "事务未提交时其他设置写入不得穿透"
                    );
                }
                Ok(())
            })));
            let result = Settings::repair_clipboard(&repair_db, resume);
            set_repair_hook(None);
            result
        });

        assert!(
            wait_flag(&tx_open, Duration::from_secs(5)),
            "修复事务未进入写入阶段"
        );

        let monitor_db = Arc::clone(&db);
        let m_attempt = Arc::clone(&monitor_attempted);
        let m_done = Arc::clone(&monitor_done);
        let seen = Arc::clone(&observed);
        let monitor = std::thread::spawn(move || {
            m_attempt.store(true, Ordering::SeqCst);
            let config = Settings::load_clipboard(&monitor_db);
            *seen.lock().unwrap() = Some(config);
            m_done.store(true, Ordering::SeqCst);
        });
        let theme_db = Arc::clone(&db);
        let t_started = Arc::clone(&theme_started);
        let t_done = Arc::clone(&theme_done);
        let theme = std::thread::spawn(move || {
            t_started.store(true, Ordering::SeqCst);
            theme_db
                .set_setting("theme", serde_json::json!("dark"))
                .unwrap();
            t_done.store(true, Ordering::SeqCst);
        });

        let repaired = repair.join().unwrap().unwrap();
        monitor.join().unwrap();
        theme.join().unwrap();

        assert!(repaired.error.is_none());
        assert_eq!(repaired.capture_allowed(), resume);
        let seen = observed
            .lock()
            .unwrap()
            .take()
            .expect("监听线程必须读到提交后的配置");
        assert!(
            seen.error.is_none(),
            "监听线程不得观察到半修复状态（resume={}）",
            resume
        );
        assert_eq!(
            seen.capture_allowed(),
            resume,
            "监听线程只能看到修复前 fail-closed 或完整提交后的状态"
        );
        assert_eq!(
            Settings::load(&db).unwrap().theme,
            "dark",
            "修复不得覆盖并发写入的其他设置"
        );
        let history_after: i64 = db
            .with_conn(|c| {
                Ok(c.query_row("SELECT COUNT(*) FROM clipboard_items", [], |r| {
                    r.get::<_, i64>(0)
                })?)
            })
            .unwrap();
        assert_eq!(history_before, history_after, "修复过程不得新增剪贴板历史");
    }

    #[test]
    fn clipboard_repair_blocks_monitor_until_commit_without_resume() {
        repair_concurrency_case(false);
    }

    #[test]
    fn clipboard_repair_blocks_monitor_until_commit_with_resume() {
        repair_concurrency_case(true);
    }

    /// 事务中途失败：备份与已修复键一起回滚，不留下半修复状态。
    #[test]
    fn clipboard_repair_fault_after_writes_rolls_back() {
        use std::sync::Arc;

        let db = Db::open_in_memory().unwrap();
        raw_setting(&db, "clipboard_max_items", "oops");
        let before = sorted_raw(&db);
        set_repair_hook(Some(Arc::new(|phase| {
            if phase == RepairPhase::AfterWrites {
                return Err(AppError::Validation("injected failure".into()));
            }
            Ok(())
        })));
        let result = Settings::repair_clipboard(&db, false);
        set_repair_hook(None);

        assert!(result.is_err(), "注入失败必须向外报告");
        assert_eq!(
            before,
            sorted_raw(&db),
            "失败后所有写入（含备份）都必须回滚"
        );
        assert!(db
            .get_setting("clipboard_config_corrupt_backup")
            .unwrap()
            .is_none());
        let config = Settings::load_clipboard(&db);
        assert!(config.error.is_some());
        assert!(!config.capture_allowed());
    }

    /// 真实数据库写入失败（触发器 ABORT）：已写入的部分与备份一并回滚。
    #[test]
    fn clipboard_repair_database_write_failure_rolls_back_backup() {
        let db = Db::open_in_memory().unwrap();
        raw_setting(&db, "clipboard_max_items", "oops");
        raw_setting(&db, "clipboard_auto_group", "\"yes\"");
        let before = sorted_raw(&db);
        db.with_conn(|c| {
            c.execute_batch(
                "CREATE TRIGGER fail_clipboard_repair
                 BEFORE UPDATE ON application_settings
                 WHEN NEW.key = 'clipboard_auto_group'
                 BEGIN SELECT RAISE(ABORT, 'injected write failure'); END;",
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        let result = Settings::repair_clipboard(&db, true);
        assert!(result.is_err(), "数据库写入失败必须向外报告");
        assert_eq!(before, sorted_raw(&db), "回滚后原始值必须完全一致");
        assert!(db
            .get_setting("clipboard_config_corrupt_backup")
            .unwrap()
            .is_none());
        let config = Settings::load_clipboard(&db);
        assert!(config.error.is_some());
        assert!(!config.capture_allowed());
    }

    /// 进程在提交前异常终止：未提交的修复（含备份）必须由 WAL 回滚。
    ///
    /// 父进程准备真实文件库并拉起当前测试二进制；子进程在 BeforeCommit
    /// 直接 exit(9)，模拟崩溃/断电，然后父进程重开数据库核对。
    #[test]
    fn clipboard_repair_process_death_rolls_back_on_reopen() {
        use std::process::{Command, Stdio};

        const ENV_DIR: &str = "TASKDOCK_REPAIR_CRASH_DIR";
        if let Some(dir) = std::env::var_os(ENV_DIR) {
            let dir = std::path::PathBuf::from(dir);
            let db = Db::open(&dir.join("t.db")).unwrap();
            raw_setting(&db, "clipboard_max_items", "oops");
            set_repair_hook(Some(std::sync::Arc::new(|phase| {
                if phase == RepairPhase::BeforeCommit {
                    std::process::exit(9);
                }
                Ok(())
            })));
            let _ = Settings::repair_clipboard(&db, false);
            std::process::exit(0);
        }

        let dir = temp_dir("crash-clip");
        let path = dir.join("t.db");
        {
            let db = Db::open(&path).unwrap();
            raw_setting(&db, "clipboard_enabled", "true");
            raw_setting(&db, "clipboard_paused", "false");
            raw_setting(&db, "clipboard_max_items", "oops");
        }
        let before: HashMap<_, _> = {
            let db = Db::open(&path).unwrap();
            db.all_settings_raw().unwrap().into_iter().collect()
        };

        let status = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "db::tests::clipboard_repair_process_death_rolls_back_on_reopen",
                "--nocapture",
            ])
            .env(ENV_DIR, &dir)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(9), "子进程必须在提交前异常退出");

        let db = Db::open(&path).unwrap();
        let after: HashMap<_, _> = db.all_settings_raw().unwrap().into_iter().collect();
        assert_eq!(after, before, "进程终止后未提交的修复必须完整回滚");
        let config = Settings::load_clipboard(&db);
        assert!(config.error.is_some());
        assert!(!config.capture_allowed());
        assert!(db
            .get_setting("clipboard_config_corrupt_backup")
            .unwrap()
            .is_none());
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// v48（开发工作台）：版本号、三张表、索引与 CHECK 约束一次性验证。
    #[test]
    fn v48_dev_workbench_migration_creates_tables_indexes_and_checks() {
        let db = Db::open_in_memory().unwrap();
        let version: i64 = db
            .with_read(|conn| {
                conn.query_row("PRAGMA user_version", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(
            version,
            MIGRATIONS[MIGRATIONS.len() - 1].0,
            "新库必须迁移到最新版（v48 之后追加了 v49/v50）"
        );

        // 三张表 + 五个索引（1 个唯一 + 2 个 handoff + 1 个 acceptance）
        db.with_read(|conn| {
            let tables: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN
                     ('dev_projects','dev_handoff_packs','dev_acceptance_records')",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            assert_eq!(tables, 3, "三张新表必须存在");
            let indexes: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN
                     ('idx_dev_projects_root_path','idx_dev_handoff_packs_task',
                      'idx_dev_handoff_packs_recent','idx_dev_acceptance_records_subject')",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            assert_eq!(indexes, 4, "四个新索引必须存在");
            Ok::<_, AppError>(())
        })
        .unwrap();

        let now = chrono::Utc::now().to_rfc3339();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO dev_projects (id, name, root_path, note, created_at, updated_at)
                 VALUES ('p1', '项目', 'C:/repo', '', ?1, ?1)",
                [&now],
            )
            .map_err(AppError::from)?;
            // root_path 唯一索引必须生效
            let dup = conn.execute(
                "INSERT INTO dev_projects (id, name, root_path, note, created_at, updated_at)
                 VALUES ('p2', '重复', 'C:/repo', '', ?1, ?1)",
                [&now],
            );
            assert!(dup.is_err(), "root_path 唯一约束必须生效");

            conn.execute(
                "INSERT INTO dev_handoff_packs (id, task_id, title, version, content_md, created_at)
                 VALUES ('h1', NULL, '交接', 1, '# 内容', ?1)",
                [&now],
            )
            .map_err(AppError::from)?;

            conn.execute(
                "INSERT INTO dev_acceptance_records (id, subject_kind, subject_id, verdict, summary, created_at)
                 VALUES ('a1', 'task', 't1', 'pass', '通过', ?1)",
                [&now],
            )
            .map_err(AppError::from)?;
            // CHECK 约束：非法 verdict / subject_kind 必须被拦截
            let bad_verdict = conn.execute(
                "INSERT INTO dev_acceptance_records (id, subject_kind, subject_id, verdict, summary, created_at)
                 VALUES ('a2', 'task', 't1', 'maybe', '', ?1)",
                [&now],
            );
            assert!(bad_verdict.is_err(), "verdict CHECK 必须生效");
            let bad_kind = conn.execute(
                "INSERT INTO dev_acceptance_records (id, subject_kind, subject_id, verdict, summary, created_at)
                 VALUES ('a3', 'note', 't1', 'pass', '', ?1)",
                [&now],
            );
            assert!(bad_kind.is_err(), "subject_kind CHECK 必须生效");
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    /// v49（项目工作空间）：版本号、四张表、索引、CHECK 约束与级联删除。
    #[test]
    fn v49_workspace_projects_migration_creates_tables_indexes_and_checks() {
        let db = Db::open_in_memory().unwrap();
        let version: i64 = db
            .with_read(|conn| {
                conn.query_row("PRAGMA user_version", [], |r| r.get(0))
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(
            version,
            MIGRATIONS[MIGRATIONS.len() - 1].0,
            "新库必须迁移到最新版（v49 之后继续追加了 v50+）"
        );

        db.with_read(|conn| {
            let tables: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN
                     ('workspace_projects','workspace_instances','workspace_items',
                      'workspace_task_links')",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            assert_eq!(tables, 4, "四张新表必须存在");
            let indexes: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN
                     ('idx_workspace_projects_status','idx_workspace_projects_dev',
                      'idx_workspace_items_project','idx_workspace_items_parent',
                      'idx_workspace_task_links_task')",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            assert_eq!(indexes, 5, "五个新索引必须存在");
            Ok::<_, AppError>(())
        })
        .unwrap();

        let now = chrono::Utc::now().to_rfc3339();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO workspace_projects
                 (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
                 VALUES ('w1', '项目', 'development', 'active', 'C:/repo', NULL, '', ?1, ?1)",
                [&now],
            )
            .map_err(AppError::from)?;
            // 非法 kind / status 必须被拦截
            assert!(conn
                .execute(
                    "INSERT INTO workspace_projects
                     (id, name, kind, status, created_at, updated_at)
                     VALUES ('w2', '非法', 'music', 'active', ?1, ?1)",
                    [&now],
                )
                .is_err());
            assert!(conn
                .execute(
                    "INSERT INTO workspace_projects
                     (id, name, kind, status, created_at, updated_at)
                     VALUES ('w3', '非法', 'general', 'paused', ?1, ?1)",
                    [&now],
                )
                .is_err());

            conn.execute(
                "INSERT INTO workspace_instances (project_id, active_module, layout_json, last_opened_at)
                 VALUES ('w1', 'overview', '{}', ?1)",
                [&now],
            )
            .map_err(AppError::from)?;
            conn.execute(
                "INSERT INTO workspace_items
                 (id, project_id, parent_id, title, stage, status, sort_order, metadata_json, created_at, updated_at)
                 VALUES ('i1', 'w1', NULL, '第一集', 'storyboard', 'todo', 0, '{}', ?1, ?1)",
                [&now],
            )
            .map_err(AppError::from)?;
            conn.execute(
                "INSERT INTO workspace_items
                 (id, project_id, parent_id, title, stage, status, sort_order, metadata_json, created_at, updated_at)
                 VALUES ('i2', 'w1', 'i1', '镜头 1', '', 'doing', 0, '{}', ?1, ?1)",
                [&now],
            )
            .map_err(AppError::from)?;
            assert!(conn
                .execute(
                    "INSERT INTO workspace_items
                     (id, project_id, title, status, created_at, updated_at)
                     VALUES ('i3', 'w1', '非法状态', 'unknown', ?1, ?1)",
                    [&now],
                )
                .is_err());

            conn.execute(
                "INSERT INTO tasks (id, title, created_at, updated_at) VALUES ('t1', '任务', ?1, ?1)",
                [&now],
            )
            .map_err(AppError::from)?;
            conn.execute(
                "INSERT INTO workspace_task_links (project_id, task_id, created_at)
                 VALUES ('w1', 't1', ?1)",
                [&now],
            )
            .map_err(AppError::from)?;

            // 项目删除级联到实例/事项/关联
            conn.execute("DELETE FROM workspace_projects WHERE id = 'w1'", [])
                .map_err(AppError::from)?;
            for table in [
                "workspace_instances",
                "workspace_items",
                "workspace_task_links",
            ] {
                let left: i64 = conn
                    .query_row(&format!("SELECT COUNT(*) FROM {}", table), [], |r| r.get(0))
                    .map_err(AppError::from)?;
                assert_eq!(left, 0, "{} 必须随项目级联删除", table);
            }
            Ok::<_, AppError>(())
        })
        .unwrap();
    }

    /// v57（小说项目类型 A 阶段）：把 `workspace_projects.kind` 的 CHECK 从四类扩为
    /// 五类必须重建父表，而父表被四张表外键引用（ON DELETE CASCADE）。本测试锁定：
    /// 1. 四种历史项目的每一列（ID/名称/类型/状态/根目录/dev 弱引用/备注/时间）原样保留；
    /// 2. 实例、多级父子事项（含 sort_order / metadata_json）、任务关联、暂存关联全部保留；
    /// 3. 重建后的外键真实生效：`PRAGMA foreign_key_check` 无违例，删除项目仍级联清理；
    /// 4. `novel` 可写入、可级联，非法类型仍被 CHECK 拒绝。
    #[test]
    fn v57_novel_kind_migration_preserves_workspace_rows_and_fk_integrity() {
        let dir = std::env::temp_dir().join(format!("td-mig57-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.db");
        let now = "2026-11-15T09:00:00+00:00";
        let layout_dev = r#"{"version":1,"moduleOrder":["items","overview"],"hiddenModules":[],"activeModule":"items"}"#;
        let layout_comic = r#"{"version":1,"moduleOrder":["overview","items"],"hiddenModules":["links"],"activeModule":"overview"}"#;

        {
            let conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "foreign_keys", "ON").unwrap();
            // 只应用到 v56（v57 之前最后一条），模拟真实用户库。
            let idx56 = MIGRATIONS.iter().position(|(v, _)| *v == 56).unwrap();
            apply_migrations(&conn, 0, &MIGRATIONS[..idx56 + 1]).unwrap();

            conn.execute(
                "INSERT INTO dev_projects (id, name, root_path, note, created_at, updated_at)
                 VALUES ('dev-1', '开发登记', 'C:/repo', '', ?1, ?1)",
                [now],
            )
            .unwrap();

            for (id, name, kind) in [
                ("p-dev", "开发项目", "development"),
                ("p-game", "游戏项目", "game"),
                ("p-comic", "漫剧项目", "ai_comic"),
                ("p-gen", "通用项目", "general"),
            ] {
                conn.execute(
                    "INSERT INTO workspace_projects
                     (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
                     VALUES (?1, ?2, ?3, 'active', ?4, NULL, ?5, ?6, ?6)",
                    rusqlite::params![
                        id,
                        name,
                        kind,
                        format!("C:/ws/{id}"),
                        format!("备注-{name}"),
                        now
                    ],
                )
                .unwrap();
            }
            // 归档状态与开发项目弱引用也是迁移必须保留的列。
            conn.execute(
                "UPDATE workspace_projects SET status = 'archived', updated_at = ?1 WHERE id = 'p-gen'",
                [now],
            )
            .unwrap();
            conn.execute(
                "UPDATE workspace_projects SET dev_project_id = 'dev-1' WHERE id = 'p-dev'",
                [],
            )
            .unwrap();

            for (pid, module, layout, opened) in [
                ("p-dev", "items", layout_dev, Some("2026-11-15T08:00:00+00:00")),
                ("p-game", "overview", "{}", None),
                ("p-comic", "overview", layout_comic, Some("2026-11-14T20:00:00+00:00")),
                ("p-gen", "settings", "{}", None),
            ] {
                conn.execute(
                    "INSERT INTO workspace_instances (project_id, active_module, layout_json, last_opened_at)
                     VALUES (?1, ?2, ?3, ?4)",
                    rusqlite::params![pid, module, layout, opened],
                )
                .unwrap();
            }

            // 多级父子事项：父 → 子 → 孙，含 stage / status / sort_order / metadata_json。
            for (id, pid, parent, title, stage, status, sort, meta) in [
                ("i-root", "p-comic", None, "第一集", "episode", "doing", 0, r#"{"episode":1}"#),
                ("i-child", "p-comic", Some("i-root"), "镜头 1", "shot", "todo", 1, r#"{"shot":1}"#),
                ("i-grand", "p-comic", Some("i-child"), "镜头 1 细节", "", "done", 2, r#"{"note":"细节"}"#),
                ("i-gen", "p-gen", None, "通用事项", "", "archived", 3, "{}"),
            ] {
                conn.execute(
                    "INSERT INTO workspace_items
                     (id, project_id, parent_id, title, stage, status, sort_order, metadata_json,
                      created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
                    rusqlite::params![id, pid, parent, title, stage, status, sort, meta, now],
                )
                .unwrap();
            }

            conn.execute(
                "INSERT INTO tasks (id, title, created_at, updated_at) VALUES ('t-1', '任务一', ?1, ?1)",
                [now],
            )
            .unwrap();
            for pid in ["p-dev", "p-comic"] {
                conn.execute(
                    "INSERT INTO workspace_task_links (project_id, task_id, created_at)
                     VALUES (?1, 't-1', ?2)",
                    rusqlite::params![pid, now],
                )
                .unwrap();
            }

            conn.execute(
                "INSERT INTO shelf_items
                 (id, kind, display_name, source_kind, storage_mode, content, created_at, updated_at)
                 VALUES ('s-1', 'text', '暂存片段', 'manual', 'link', '正文', ?1, ?1)",
                [now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO shelf_project_links (project_id, item_id, created_at)
                 VALUES ('p-gen', 's-1', ?1)",
                [now],
            )
            .unwrap();
        }

        // 升级到 v57：迁移自检不通过会直接让 Db::open 失败（事务回滚）。
        let db = Db::open(&path).unwrap();
        db.with_read(|conn| {
            let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            assert_eq!(version, MIGRATIONS[MIGRATIONS.len() - 1].0, "必须升级到最新版（v57 五类型 + v58 卷/章）");

            let fk_violations: i64 = conn
                .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(fk_violations, 0, "迁移后不得存在外键错误");

            let projects: Vec<(String, String, String, String, String, Option<String>, String, String, String)> =
                conn.prepare(
                    "SELECT id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at
                     FROM workspace_projects ORDER BY id",
                )
                .map_err(AppError::from)?
                .query_map([], |r| {
                    Ok((
                        r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?,
                        r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?,
                    ))
                })
                .map_err(AppError::from)?
                .collect::<Result<_, _>>()
                .map_err(AppError::from)?;
            assert_eq!(projects.len(), 4, "四个历史项目都必须保留");
            assert_eq!(
                projects,
                vec![
                    (
                        String::from("p-comic"),
                        String::from("漫剧项目"),
                        String::from("ai_comic"),
                        String::from("active"),
                        String::from("C:/ws/p-comic"),
                        None,
                        String::from("备注-漫剧项目"),
                        String::from(now),
                        String::from(now),
                    ),
                    (
                        String::from("p-dev"),
                        String::from("开发项目"),
                        String::from("development"),
                        String::from("active"),
                        String::from("C:/ws/p-dev"),
                        Some(String::from("dev-1")),
                        String::from("备注-开发项目"),
                        String::from(now),
                        String::from(now),
                    ),
                    (
                        String::from("p-game"),
                        String::from("游戏项目"),
                        String::from("game"),
                        String::from("active"),
                        String::from("C:/ws/p-game"),
                        Option::<String>::None,
                        String::from("备注-游戏项目"),
                        String::from(now),
                        String::from(now),
                    ),
                    (
                        String::from("p-gen"),
                        String::from("通用项目"),
                        String::from("general"),
                        String::from("archived"),
                        String::from("C:/ws/p-gen"),
                        Option::<String>::None,
                        String::from("备注-通用项目"),
                        String::from(now),
                        String::from(now),
                    ),
                ]
            );

            let instances: Vec<(String, String, String, Option<String>)> = conn
                .prepare(
                    "SELECT project_id, active_module, layout_json, last_opened_at
                     FROM workspace_instances ORDER BY project_id",
                )
                .map_err(AppError::from)?
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .map_err(AppError::from)?
                .collect::<Result<_, _>>()
                .map_err(AppError::from)?;
            assert_eq!(instances.len(), 4, "四个窗口实例都必须保留");
            assert_eq!(instances[0].0, "p-comic");
            assert_eq!(instances[0].1, "overview");
            assert_eq!(instances[0].2, layout_comic, "布局 JSON 必须原样保留");
            assert_eq!(instances[0].3.as_deref(), Some("2026-11-14T20:00:00+00:00"));
            assert_eq!(instances[1].2, layout_dev);
            assert_eq!(instances[1].1, "items");
            assert_eq!(instances[3].1, "settings");

            let items: Vec<(String, String, Option<String>, String, String, String, i64, String)> = conn
                .prepare(
                    "SELECT id, project_id, parent_id, title, stage, status, sort_order, metadata_json
                     FROM workspace_items ORDER BY sort_order, id",
                )
                .map_err(AppError::from)?
                .query_map([], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?))
                })
                .map_err(AppError::from)?
                .collect::<Result<_, _>>()
                .map_err(AppError::from)?;
            assert_eq!(items.len(), 4, "事项不得丢行");
            assert_eq!(items[0].0, "i-root");
            assert_eq!(items[1].2.as_deref(), Some("i-root"), "父子关系必须保留");
            assert_eq!(items[2].2.as_deref(), Some("i-child"), "多级父子关系必须保留");
            assert_eq!(items[1].5, "todo");
            assert_eq!(items[2].7, r#"{"note":"细节"}"#, "metadata_json 必须原样保留");
            assert_eq!(items[3].7, "{}");

            let task_links: i64 = conn.query_row(
                "SELECT COUNT(*) FROM workspace_task_links WHERE task_id = 't-1'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(task_links, 2, "项目任务关联必须保留");
            let shelf_links: i64 = conn.query_row(
                "SELECT COUNT(*) FROM shelf_project_links WHERE project_id = 'p-gen'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(shelf_links, 1, "暂存条目与项目关联必须保留");

            let indexes: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN
                     ('idx_workspace_projects_status','idx_workspace_projects_dev',
                      'idx_workspace_items_project','idx_workspace_items_parent',
                      'idx_workspace_task_links_task','idx_shelf_project_links_item')",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            assert_eq!(indexes, 6, "重建后索引必须全部恢复");

            Ok::<_, AppError>(())
        })
        .unwrap();

        // 五种类型全部合法；非法类型仍被 CHECK 拒绝。
        // 读连接带 query_only，写入必须走写连接。
        db.with_conn(|conn| {
            for kind in ["development", "game", "ai_comic", "general", "novel"] {
                conn.execute(
                    "INSERT INTO workspace_projects
                     (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
                     VALUES (?1, ?1, ?2, 'active', '', NULL, '', ?3, ?3)",
                    rusqlite::params![format!("kind-{kind}"), kind, now],
                )
                .map_err(AppError::from)?;
            }
            assert!(conn
                .execute(
                    "INSERT INTO workspace_projects
                     (id, name, kind, status, created_at, updated_at)
                     VALUES ('kind-music', '非法', 'music', 'active', ?1, ?1)",
                    [now],
                )
                .is_err());
            Ok::<_, AppError>(())
        })
        .unwrap();

        // 重建后的外键真实生效：novel 项目删除时级联清理实例与事项。
        let novel = crate::commands::project_workspace::workspace_project_save_impl(
            &db,
            None,
            "小说项目".into(),
            "novel".into(),
            None,
            None,
            Some("简介".into()),
        )
        .unwrap();
        crate::commands::project_workspace::workspace_instance_save_impl(
            &db, &novel.id, "items".into(), Some("{}".into()),
        )
        .unwrap();
        crate::commands::project_workspace::workspace_item_save_impl(
            &db, None, novel.id.clone(), None, "第一章".into(), None, None, None, None,
        )
        .unwrap();
        crate::commands::project_workspace::workspace_project_delete_impl(&db, &novel.id).unwrap();
        db.with_read(|conn| {
            for table in ["workspace_instances", "workspace_items"] {
                let left: i64 = conn.query_row(
                    &format!("SELECT COUNT(*) FROM {table} WHERE project_id = ?1"),
                    rusqlite::params![novel.id],
                    |r| r.get(0),
                )?;
                assert_eq!(left, 0, "{table} 必须随 novel 项目级联删除");
            }
            Ok::<_, AppError>(())
        })
        .unwrap();

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// v58（B1）：新增小说卷/章两表与索引；升级只加表，不动任何既有行。
    /// 同时锁定：章节 volume_id 可为 NULL（未分卷）；删除项目级联清理卷/章；
    /// 删除卷级联清理其章节；升级后无外键违例。
    #[test]
    fn v58_novel_chapter_tables_preserve_existing_rows_and_cascade() {
        let dir = std::env::temp_dir().join(format!("td-mig58-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.db");
        let now = "2026-11-16T10:00:00+00:00";
        {
            let conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "foreign_keys", "ON").unwrap();
            // 只应用到 v57（v58 之前最后一条），模拟升级前的真实用户库。
            let idx57 = MIGRATIONS.iter().position(|(v, _)| *v == 57).unwrap();
            apply_migrations(&conn, 0, &MIGRATIONS[..idx57 + 1]).unwrap();

            conn.execute(
                "INSERT INTO workspace_projects
                 (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
                 VALUES ('p-novel', '长篇小说', 'novel', 'active', 'C:/novel', NULL, '简介', ?1, ?1)",
                [now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO workspace_instances (project_id, active_module, layout_json, last_opened_at)
                 VALUES ('p-novel', 'items', '{\"version\":1}', ?1)",
                [now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO workspace_items
                 (id, project_id, parent_id, title, stage, status, sort_order, metadata_json,
                  created_at, updated_at)
                 VALUES ('i-1', 'p-novel', NULL, '第一章提纲', 'chapter', 'doing', 0, '{}', ?1, ?1)",
                [now],
            )
            .unwrap();
        }

        let db = Db::open(&path).unwrap();
        db.with_read(|conn| {
            let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            assert_eq!(
                version,
                MIGRATIONS[MIGRATIONS.len() - 1].0,
                "必须升级到最新版（v58）"
            );

            let tables: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table'
                     AND name IN ('novel_volumes','novel_chapters')",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            assert_eq!(tables, 2, "v58 必须创建卷、章两张表");

            let indexes: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN
                     ('idx_novel_volumes_project','idx_novel_chapters_project',
                      'idx_novel_chapters_volume')",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            assert_eq!(indexes, 3, "v58 索引必须全部创建");

            let volumes: i64 = conn
                .query_row("SELECT COUNT(*) FROM novel_volumes", [], |r| r.get(0))
                .map_err(AppError::from)?;
            let chapters: i64 = conn
                .query_row("SELECT COUNT(*) FROM novel_chapters", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!((volumes, chapters), (0, 0), "升级不得预置演示数据");

            let project: (String, String, String) = conn.query_row(
                "SELECT name, kind, note FROM workspace_projects WHERE id = 'p-novel'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?;
            assert_eq!(project, ("长篇小说".into(), "novel".into(), "简介".into()));
            let items: i64 = conn
                .query_row("SELECT COUNT(*) FROM workspace_items", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(items, 1, "既有事项不得因 v58 丢行");
            let instances: i64 = conn
                .query_row("SELECT COUNT(*) FROM workspace_instances", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(instances, 1, "既有窗口实例不得因 v58 丢行");

            let fk: i64 = conn
                .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(fk, 0, "升级后不得存在外键错误");
            Ok::<_, AppError>(())
        })
        .unwrap();

        // 卷 → 章（含未分卷草稿）可写入；删除卷/项目按外键级联。
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_volumes (id, project_id, title, sort_order, created_at, updated_at)
                 VALUES ('v-1', 'p-novel', '第一卷', 0, ?1, ?1)",
                [now],
            )?;
            conn.execute(
                "INSERT INTO novel_chapters
                 (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
                 VALUES ('c-1', 'p-novel', 'v-1', '第一章', '正文', 2, 0, ?1, ?1)",
                [now],
            )?;
            conn.execute(
                "INSERT INTO novel_chapters
                 (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
                 VALUES ('c-2', 'p-novel', NULL, '未分卷', '', 0, 0, ?1, ?1)",
                [now],
            )?;
            Ok::<_, AppError>(())
        })
        .unwrap();

        db.with_conn(|conn| {
            conn.execute("DELETE FROM novel_volumes WHERE id = 'v-1'", [])?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        db.with_read(|conn| {
            let left: i64 = conn
                .query_row("SELECT COUNT(*) FROM novel_chapters", [], |r| r.get(0))?;
            assert_eq!(left, 1, "删除卷必须级联删除其章节，未分卷章节保留");
            Ok::<_, AppError>(())
        })
        .unwrap();

        db.with_conn(|conn| {
            conn.execute("DELETE FROM workspace_projects WHERE id = 'p-novel'", [])?;
            Ok::<_, AppError>(())
        })
        .unwrap();
        db.with_read(|conn| {
            let left: i64 = conn
                .query_row("SELECT COUNT(*) FROM novel_chapters", [], |r| r.get(0))?;
            assert_eq!(left, 0, "删除项目必须级联清理剩余章节");
            let fk: i64 =
                conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r.get(0))?;
            assert_eq!(fk, 0, "级联删除后不得留下外键违例");
            Ok::<_, AppError>(())
        })
        .unwrap();

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// v50（效率中枢 U2）：两张既有表新增 Agent 弱引用列与索引；
    /// 用户从 v49 升级时旧版本行必须原样保留，新列默认 NULL（不伪造关联）。
    #[test]
    fn v50_agent_links_migration_adds_columns_and_preserves_v49_rows() {
        let dir = std::env::temp_dir().join(format!("td-mig50-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.db");
        let now = "2026-11-14T10:00:00+00:00";
        {
            let conn = Connection::open(&path).unwrap();
            // 只应用到 v49（v50 之前最后一条），模拟真实用户库
            let idx49 = MIGRATIONS.iter().position(|(v, _)| *v == 49).unwrap();
            apply_migrations(&conn, 0, &MIGRATIONS[..idx49 + 1]).unwrap();
            conn.execute(
                "INSERT INTO dev_handoff_packs
                 (id, task_id, title, version, content_md, source_summary, secret_scan, created_at)
                 VALUES ('pack-old', 'task-a', '旧交接包', 1, '# 内容', '{}', '{}', ?1)",
                [now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO dev_acceptance_records
                 (id, subject_kind, subject_id, verdict, summary, evidence, created_at)
                 VALUES ('acc-old', 'task', 'task-a', 'pass', '旧结论', '[]', ?1)",
                [now],
            )
            .unwrap();
        }

        let db = Db::open(&path).unwrap();
        db.with_conn(|c| {
            let version: i64 = c
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .map_err(AppError::from)?;
            assert_eq!(
                version,
                MIGRATIONS[MIGRATIONS.len() - 1].0,
                "升级后必须到最新版"
            );
            let pack_cols: Vec<String> = c
                .prepare("PRAGMA table_info(dev_handoff_packs)")
                .map_err(AppError::from)?
                .query_map([], |r| r.get::<_, String>(1))
                .map_err(AppError::from)?
                .collect::<Result<_, _>>()
                .map_err(AppError::from)?;
            assert!(pack_cols.contains(&"agent_source_id".to_string()));
            assert!(pack_cols.contains(&"agent_session_external_id".to_string()));
            let acc_cols: Vec<String> = c
                .prepare("PRAGMA table_info(dev_acceptance_records)")
                .map_err(AppError::from)?
                .query_map([], |r| r.get::<_, String>(1))
                .map_err(AppError::from)?
                .collect::<Result<_, _>>()
                .map_err(AppError::from)?;
            for col in [
                "agent_source_id",
                "agent_session_external_id",
                "agent_run_external_id",
            ] {
                assert!(acc_cols.contains(&col.to_string()), "缺少列 {col}");
            }
            let indexes: i64 = c
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN
                     ('idx_dev_handoff_packs_agent','idx_dev_acceptance_records_agent')",
                    [],
                    |r| r.get(0),
                )
                .map_err(AppError::from)?;
            assert_eq!(indexes, 2, "两个反向查询索引必须存在");

            // 旧行保留，新列 NULL（不是空串，不伪造「已关联」）
            let pack = c
                .query_row(
                    "SELECT title, version, content_md, agent_source_id, agent_session_external_id
                     FROM dev_handoff_packs WHERE id = 'pack-old'",
                    [],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, i64>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, Option<String>>(3)?,
                            r.get::<_, Option<String>>(4)?,
                        ))
                    },
                )
                .map_err(AppError::from)?;
            assert_eq!(pack, ("旧交接包".into(), 1, "# 内容".into(), None, None));
            let acc = c
                .query_row(
                    "SELECT verdict, summary, agent_source_id, agent_session_external_id,
                            agent_run_external_id
                     FROM dev_acceptance_records WHERE id = 'acc-old'",
                    [],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, Option<String>>(2)?,
                            r.get::<_, Option<String>>(3)?,
                            r.get::<_, Option<String>>(4)?,
                        ))
                    },
                )
                .map_err(AppError::from)?;
            assert_eq!(acc, ("pass".into(), "旧结论".into(), None, None, None));
            Ok::<_, AppError>(())
        })
        .unwrap();
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
