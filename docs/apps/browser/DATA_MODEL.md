# 浏览器应用数据模型

> 最后更新：2026-12-05（V2）
> 事实依据：`src-tauri/src/db/migrations.rs`（v4 / v33 / v120 / v128）、
> `src-tauri/src/db/migrations/part_05.rs`、`src-tauri/src/navigation/browser_groups.rs`、
> `src-tauri/src/navigation/target_resolver.rs`、`src-tauri/src/commands/backup/*`、
> `src-tauri/src/commands/data/*`、`src/lib/contracts/navigation.ts`

## 1. 总原则

网址仍然只有一张事实表：`navigation_targets`（`target_type='url'`）。
V2 只新增**浏览器分区实体**与两个归属/排序列，不新建第二张网址表：

- 网址 = `navigation_targets` 的一行；
- 浏览器 = `navigation_targets` 中 `target_type='application' AND category='browser'` 的行；
- 单网址覆盖 = 网址行 `browser_target_id`；
- 浏览器分区 = `browser_groups` 的一行（与 `shelf_groups` 完全独立）。

## 2. 既有列（迁移 v120）

```sql
ALTER TABLE navigation_targets
  ADD COLUMN browser_target_id TEXT
  REFERENCES navigation_targets(id) ON DELETE SET NULL;
CREATE INDEX idx_nav_targets_browser
  ON navigation_targets(browser_target_id);
```

| 约束 | 说明 |
|---|---|
| 可空 | 旧数据与「跟随默认」都是 NULL |
| 自引用外键 | 只指向同一张表的 application 行 |
| `ON DELETE SET NULL` | 删除浏览器目标不级联删除网址 |
| 只对 url 目标生效 | 后端保存/更新时校验 |

## 3. V2 新增（迁移 v128）

注册位置：`part_05.rs` → `MIGRATIONS_PART_05` → `migrations.rs` 末尾追加。
已发布迁移（≤127）不原地修改。

```sql
CREATE TABLE IF NOT EXISTS browser_groups (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  sort_order  INTEGER NOT NULL,
  icon_key    TEXT NOT NULL DEFAULT 'globe',
  color_token TEXT NOT NULL DEFAULT 'neutral',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

ALTER TABLE navigation_targets
  ADD COLUMN browser_group_id TEXT
  REFERENCES browser_groups(id) ON DELETE SET NULL;

ALTER TABLE navigation_targets
  ADD COLUMN browser_sort_order INTEGER NOT NULL DEFAULT 0;

CREATE INDEX idx_nav_targets_browser_group
  ON navigation_targets(browser_group_id, browser_sort_order);
```

约束：

| 约束 | 说明 |
|---|---|
| `browser_group_id` 可空 | NULL = 未分组（虚拟区域，不创建伪记录） |
| 只允许 url 类型 | application 目标写入分区由服务层拒绝，不依赖前端 |
| `ON DELETE SET NULL` | 删除分区后网址自动回到未分组；**绝不删除网址** |
| `browser_sort_order` | 分区内手动位次；0 = 未手动排序（按名称稳定排序） |
| `icon_key` / `color_token` | 只存语义键，白名单由 Rust/TS 双端校验，禁止 HEX/RGB/SVG |
| `category` | 继续承担应用分类，不改造成分区字段 |
| 不使用多态外键/通用 JSON | 关系约束直接由 SQLite 外键承担 |

## 4. 作用域

浏览器网址、分区、收藏与排序都是**全局作用域**：切换当前项目不改变集合。
浏览器是全局效率工具，不属于某个项目工作空间；未来如需项目专属网址，
另建项目关联能力，不改变现有全局收藏语义。

## 5. 列语义（V2 追加）

| 列 | 来源 | 浏览器页用途 |
|---|---|---|
| `browser_target_id` | 用户选择 | 单网址覆盖；NULL = 跟随全局默认 |
| `browser_group_id` | 分区服务 | 左栏/看板分桶；NULL = 未分组 |
| `browser_sort_order` | 分区内排序 | 同分区拖拽排序；不跨分区移动 |
| `id` | UUID | 打开/编辑/删除/归组身份，修改 URL 不变 |
| `display_name` | 用户输入或默认建议 | 卡片标题；用户名称优先，不静默覆盖 |
| `app_key` | URL 归一（后端截断/校验后） | 同一 URL 幂等去重；修改 URL 时与 url 同步 |
| `url` | 用户输入 | 打开目标、展示路径、favicon origin；复制永远用它 |
| `favorite` | 用户收藏 | 收藏视图与卡片星标，独立于分区 |
| `hidden` | 应用库可见性 | 隐藏项不出现在浏览器页 |
| `last_used_at` / `use_count` | `bump_use` | 最近打开排序与计数 |

## 6. 读模型（前端）

```ts
interface NavTarget {
  // 既有字段…
  browser_target_id: string | null;
  browser_group_id: string | null;
  browser_sort_order: number;
}

interface BrowserGroup {
  id: string;
  name: string;
  sort_order: number;
  icon_key: GroupIconKey;
  color_token: GroupColorToken;
  item_count: number; // 后端只计 target_type='url' AND hidden=0
}
```

前端权威状态：`useNavigationStore.targets` + `useNavigationStore.browserGroups`。
分区计数与看板分桶一律从 targets 派生（`browserGroupCounts` /
`buildBrowserGroupSections`），不长期保留组件级副本。

## 7. 打开方式解析顺序

1. `url.browser_target_id` → application 行 → `validate_exe_path` 通过 → 直接启动；
2. 否则 `settings.nav_default_browser`（app_key）→ application 行 → 启动；
3. 否则系统默认浏览器（`opener.open_url`）。

「跟随默认」动态解析：修改全局默认后所有 NULL 覆盖的网址立即使用新值，不回写网址行。

## 8. 删除与回退

| 操作 | 数据结果 |
|---|---|
| 删除浏览器应用目标 | 引用它的网址 `browser_target_id` 置 NULL |
| 删除网址 | 只删该 url 行；同 origin 其他网址不受影响 |
| 删除分区 | 该分区网址 `browser_group_id` 置 NULL；`browser_sort_order` 归 0；网址全部保留 |
| 删除分区内全部网址 | 分区仍存在（空分区），需用户显式删除分区 |
| 应用扫描清掉已卸载应用 | 目标行删除；Favicon 缓存按引用清理 |

## 9. 迁移与兼容

- 旧库升级（≤127 → 128）：既有网址 `browser_group_id = NULL`、`browser_sort_order = 0`，
  全部进入未分组；URL、名称、收藏、历史、浏览器覆盖与 ID 不变；
- SQLite 约束要求非网址目标的 `browser_group_id` 为 `NULL`、`browser_sort_order` 为 `0`，覆盖导入和改变目标类型的路径；
- **不按域名自动改名或自动归类**；
- 备份/恢复：`browser_groups` 已加入 `BACKUP_TABLES`（`restore_order=118`，
  `extended:false`），`navigation_targets.depends_on = ["browser_groups"]`，恢复时先写分区再写网址；
- 导入/导出：`ParsedImport.browser_groups`，`NavTargetRowData` 三个新字段带 serde default，
  旧导出包仍可导入；引用不存在/重复 ID/非法名称与外观会被拒绝；
- 删除顺序：先删 `navigation_targets` 再删 `browser_groups`，避免外键阻塞；
- 回滚代码：SQLite 忽略未知列，旧版本仍可读写；不推荐降级已有分区数据。

## 10. 索引与查询

- 全部网址：`WHERE target_type='url' AND hidden=0`；
- 分区计数：`GROUP BY browser_group_id`，只看 url 且 `hidden=0`；
- 分区看板：按 `browser_groups.sort_order`，未分组固定最后；
- 分区内排序：`browser_sort_order > 0` 优先，其余按名称稳定排序；
- `idx_nav_targets_browser` 服务浏览器引用清理；`idx_nav_targets_browser_group`
  服务分区列表/排序查询。
