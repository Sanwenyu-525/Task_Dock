pub(crate) const MIGRATIONS_PART_01: &[(i64, &'static str)] = &[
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
];
