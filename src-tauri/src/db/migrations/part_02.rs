pub(crate) const MIGRATIONS_PART_02: &[(i64, &'static str)] = &[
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
];
