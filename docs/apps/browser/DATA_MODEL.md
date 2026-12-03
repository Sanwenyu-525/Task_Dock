# 浏览器应用数据模型

> 最后更新：2026-12-01
> 事实依据：`src-tauri/src/db/migrations.rs`（v4 / v33 / v120）、
> `src-tauri/src/navigation/target_resolver.rs`、`src/lib/contracts/navigation.ts`

## 1. 总原则

浏览器功能**不新建表**。网址与浏览器覆盖都落在既有导航目标表：

- 网址 = 一行 `navigation_targets`，`target_type = 'url'`；
- 浏览器 = 一行 `navigation_targets`，`target_type = 'application'` 且
  `category = 'browser'`（由应用扫描写入）；
- 单网址覆盖 = 网址行上的 `browser_target_id` 指向浏览器行。

## 2. 新增列（迁移 v120）

```sql
ALTER TABLE navigation_targets
  ADD COLUMN browser_target_id TEXT
  REFERENCES navigation_targets(id) ON DELETE SET NULL;
CREATE INDEX idx_nav_targets_browser
  ON navigation_targets(browser_target_id);
```

约束与理由：

| 约束 | 说明 |
|---|---|
| 可空 | 旧数据与「跟随默认」都是 NULL；迁移后行为不变 |
| 自引用外键 | 只指向同一张表的 application 行；删除浏览器目标自动置 NULL |
| `ON DELETE SET NULL` | 不级联删除网址，也不留下悬空 ID |
| 只对 url 目标生效 | 由后端 `save_target` / `update_target` 校验，写其他类型会被拒绝 |
| 不复制浏览器配置 | 名称/路径仍以关联的 application 行为唯一事实源 |

迁移号追加为 **v120**，注册在 `MIGRATIONS` 末尾；已发布迁移不原地修改，
升级失败整体回滚（`apply_migrations` 单事务语义不变）。

## 3. 列语义

| 列 | 来源 | 浏览器页用途 |
|---|---|---|
| `id` | 生成 UUID | 打开/编辑/删除的身份 |
| `display_name` | 用户输入或域名默认 | 卡片标题 |
| `target_type` | 固定 `'url'` | 视图过滤 |
| `app_key` | URL 原文（后端截断/校验后） | 同一 URL 幂等去重 |
| `url` | 用户输入 | 打开目标、域名展示、favicon origin |
| `favorite` | 用户收藏 | 「收藏网址」视图与卡片星标 |
| `hidden` | 显示在应用库与否 | 隐藏项不出现在浏览器页（与应用库一致） |
| `last_used_at` / `use_count` | `bump_use` | 「最近打开」排序与计数 |
| `category` | 可空 | 不参与浏览器页筛选，保留给应用库分类 |
| `browser_target_id` | 用户选择 | 单网址覆盖；NULL = 跟随全局默认 |
| `created_at` / `updated_at` | UTC RFC3339 | 展示与并发排查 |

## 4. 读模型（前端）

```ts
interface NavTarget {
  // 既有字段…
  /** 仅 url 目标：指定浏览器（application 目标 id）；null = 跟随全局默认 */
  browser_target_id: string | null;
}
```

- `browser_target_id` 由 `nav_list_targets` 原样返回；
- 前端用它与 `targets` 中 `application` 行做名称/可用性展示；
- 目标行不存在（被删除）时展示「跟随默认」，不显示悬空名称。

## 5. 打开方式的解析顺序

1. `url.browser_target_id` → application 行 → `validate_exe_path` 通过 → 直接启动；
2. 否则 `settings.nav_default_browser`（app_key）→ 找到 application 行 → 启动；
3. 否则系统默认浏览器（`opener.open_url`）。

「跟随默认」是动态解析：修改全局默认后，所有 `browser_target_id IS NULL` 的网址
立即使用新值，不需要回写网址行。

## 6. 删除与回退

| 操作 | 数据结果 |
|---|---|
| 删除浏览器应用目标 | 所有引用它的网址 `browser_target_id` 置 NULL → 自动回退默认 |
| 删除网址 | 仅删除该 url 行；同 origin 的其他网址不受影响 |
| 删除网址后清理图标 | 见 [FAVICON_SPECIFICATION §6](FAVICON_SPECIFICATION.md#6-清理与引用计数) |
| 应用扫描清掉已卸载应用 | 目标行删除时同上；Favicon 缓存不受影响 |

## 7. 兼容与回滚

- 旧库升级：新增列默认 NULL，所有既有网址行为 = 跟随全局默认；
- 旧前端（不认识新列）：忽略该字段，保存时不会清空（更新 SQL 只在显式补丁时写入）；
- 回滚：不推荐降级；若必须回滚代码，保留列不影响旧版本读写（SQLite 忽略未知列）；
- 备份/恢复：`navigation_targets` 已在既有备份清单内，无需新增表项。

## 8. 索引与查询

- 列表：`SELECT … FROM navigation_targets WHERE target_type='url' AND hidden=0`；
- 浏览器候选：`WHERE target_type='application' AND category='browser'`；
- 最近打开：前端按 `last_used_at DESC` 排序，NULL 排最后；
- `idx_nav_targets_browser` 服务于「该浏览器被哪些网址引用」的清理/诊断查询。
