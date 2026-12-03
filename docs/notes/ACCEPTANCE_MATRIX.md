# 笔记验收矩阵（Notes Acceptance Matrix）

> 文档生命周期：Accepted（2026-11-29）｜实现状态：implemented｜
> 状态口径：**已实现**（代码存在）／**已测试**（自动化通过）／**已验证**（运行态证据）／
> **未验证**（尚无证据）／**BLOCKED**（环境阻塞）。四者不可互相冒充。
> 基线（2026-12-03 复核）：前端定向 4 文件 37 例通过；Rust `cargo test --lib notes` 21 例通过；
> 真实 Tauri 窗口运行态未验证。核对基准 `82ca810` + 当前未提交工作树。

## 1. 功能验收

| 编号 | 验收项 | 实现 | 自动化 | 运行态 | 证据/备注 |
|---|---|---|---|---|---|
| NA-01 | 新建空笔记 | 已实现 | 已测试 | 未验证 | store/组件 |
| NA-02 | 新建于搜索/筛选：复位并可见 | 已实现 | 已测试 | 未验证 | store 复位用例 |
| NA-03 | 编辑标题/正文 | 已实现 | 已测试 | 未验证 | — |
| NA-04 | 700ms 自动保存 | 已实现 | 已测试 | 未验证 | — |
| NA-05 | 保存失败重试 | 已实现 | 已测试 | 未验证 | — |
| NA-06 | revision 冲突 + 覆盖 | 已实现 | 已测试 | 未验证 | — |
| NA-07 | 冲突放弃/重载 | 已实现 | 已测试 | 未验证 | — |
| NA-08 | 本地草稿同版本恢复 | 已实现 | 已测试 | 未验证 | — |
| NA-09 | 草稿旧版本不自动覆盖 | 已实现 | 已测试 | 未验证 | `localDraftOffer` |
| NA-10 | 列表分页 50 + loadMore | 已实现 | 已测试 | 未验证 | store + NotesPanel |
| NA-11 | 真实总数 notes_count | 已实现 | 已测试 | 未验证 | Rust 计数断言本轮通过 |
| NA-12 | 搜索分页/筛选分页 | 已实现 | 已测试 | 未验证 | store 搜索总数 |
| NA-13 | 搜索无结果空态 | 已实现 | 未测试 | 未验证 | 文案 `notes.noMatch` |
| NA-14 | 全局搜索定位越页 | 已实现 | 已测试 | 未验证 | `locateItem` 独立字段 |
| NA-15 | 置顶/收藏 | 已实现 | 已测试 | 未验证 | — |
| NA-16 | 删除笔记 | 已实现 | 已测试 | 未验证 | 硬删除，无回收站 |
| NA-17 | 模板追加 | 已实现 | 已测试 | 未验证 | — |
| NA-18 | 任务/现场关联 | 已实现 | 已测试 | 未验证 | 删除 SET NULL |
| NA-19 | 来源捕获展示/定位 | 已实现 | 已测试 | 未验证 | NoteEditor 来源跳转用例 |
| NA-20 | 收集箱转笔记幂等 | 已实现 | 已测试（历史） | 未验证 | Rust 本轮未重跑 |
| NA-21 | 编辑/预览切换 | 已实现 | 已测试 | 未验证 | 分段控件 |
| NA-22 | 安全 Markdown 渲染 | 已实现 | 已测试 | 未验证 | 无 dangerouslySetInnerHTML |
| NA-23 | 正文字体标准阅读 | 已实现 | 未测试 | 未验证 | `--font-sans` 14px/1.75 |
| NA-24 | 阅读宽度/长文滚动 | 已实现 | 未测试 | 未验证 | 760px + `.notes-body` 滚动 |
| NA-25 | 窄窗单列上下布局 | 已实现 | 已测试 | 未验证 | `@container <=719px` |
| NA-26 | 来源删除容错 | 已实现 | 已测试 | 未验证 | 失效来源 `exists=false` 保留弱引用，前端禁用并标记「来源已删除」 |

## 2. UI 验收（运行态）

| 宽度 | 125% DPI | 要求 | 状态 |
|---|---|---|---|
| 720 CSS px | 是 | 单列；列表限高；标题/工具条不截断 | 未验证 |
| 960 CSS px | 是 | 双列；左栏 ≥200；正文不溢出 | 未验证 |
| 1200 CSS px | 是 | 双列；阅读宽度生效 | 未验证 |
| 1440 CSS px | 是 | 阅读宽度 760 居中，不拉满 | 未验证 |
| 1920 CSS px | 是 | 同上；无超宽行 | 未验证 |

检查项：无横向溢出、无按钮挤压、无弹层越界、滚动独立、详情不遮正文、明暗主题、
键盘焦点/Escape、reduced-motion。

## 3. 测试门禁

| 项 | 结果 | 证据 |
|---|---|---|
| `npx vitest run src/store/useNotesStore.test.ts src/components/notes/NoteEditor.test.tsx src/components/notes/NotesPanel.test.tsx src/components/inbox/CaptureAppendDialog.test.tsx` | 37 例通过（store 16 + editor 10 + panel 8 + append dialog 3） | 本轮定向 vitest 记录 |
| `cargo test --lib notes` | 21 例通过 / 0 失败（含 `append_without_baseline_rejects_new_content_but_allows_pure_duplicate`、修正后的 `append_captures_blocks_duplicates_and_cas`） | 本轮 Rust 定向测试记录 |
| `npx tsc --noEmit` | 本模块零类型错误；仅剩外部 `NavIcons.test.tsx:49` TS6133（已知不修） | 本轮 typecheck 记录 |
| `npx vite build` | BLOCKED（外部 `scanWorkerClient.ts` worker.format=iife 错误，不在本任务文件） | 既有外部阻断 |
| 运行态 | 未验证（真实 Tauri 窗口 UI 未做验收） | — |

## 5. 2026-12-01 第三轮补充（来源定位与主窗口事件）

> 不修改 2026-11-29 历史结论。本轮定向 8 文件 212/212 通过；
> 运行态 UI 因 Windows 会话锁屏（LogonUI 存在，GCU 输入被拒）统一记为 BLOCKED。

| # | 验收项 | 实现 | 自动化 | 运行态 | 备注 |
|---|---|---|---|---|---|
| NA-27 | 笔记来源跳转先 flushSave，失败/冲突阻断 | 已实现 | 已测试 | BLOCKED | NoteEditor 7 例含 flushSave 与冲突阻断 |
| NA-28 | 来源定位使用全局递增 Token | 已实现 | 已测试 | BLOCKED | GlobalSearch 40 例 + NoteEditor 连续点击 1 例 |
| NA-29 | 来源删除/定位失败文案 | 已实现 | 未测试 | BLOCKED | 文案已实现；无独立自动化用例 |
| NA-30 | 主窗口 quick-capture 事件按 task_id 刷新 | 已实现 | 已测试 | BLOCKED | App 22 例，本轮新增 6 例 |

**证据**：`C:\taskdock-work\vitest-round3-final.log`、`typecheck-round3.log`、
`build-round3.log`；第三阶段报告记录 UI 阻断细节。

## 6. 2026-12-03 第二轮复核（收集与暂存 V2 第二轮）

> 仅校正自动化口径；运行态一律「未验证」，不写成 PASS。

| # | 验收项 | 实现 | 自动化 | 运行态 | 备注 |
|---|---|---|---|---|---|
| NA-31 | 多来源列表：存在/失效/legacy `source_capture_id` 回退 | 已实现 | 已测试 | 未验证 | `notes_capture_sources`；Rust 存在/失效/回退用例 |
| NA-32 | 追加 CAS：有新增内容时基线必填，缺失返回 Validation；旧 revision 冲突回滚 | 已实现 | 已测试 | 未验证 | `append_without_baseline...`、冲突回滚用例 |
| NA-33 | 追加幂等：重复来源 skipped，不重复计数、不重复写正文 | 已实现 | 已测试 | 未验证 | 入参先去重，重复只跳过 |
| NA-34 | 正文拼装与来源插入同事务，失败整体回滚 | 已实现 | 已测试 | 未验证 | 冲突/校验失败无半成品 |
| NA-35 | 分类/标签/置顶收藏等元数据修改不递增正文 revision | 已实现 | 已测试 | 未验证 | `metadata_edits_do_not_bump_body_revision` |
| NA-36 | 标签自动补全（基于全量已有标签）+ 全量标签筛选展开 | 已实现 | 已测试 | 未验证 | NotesPanel 展开长尾标签；Editor 补全建议 |
| NA-37 | 分类排序失败前端恢复原本地顺序 | 已实现 | 未测试 | 未验证 | 后端非法重排有断言；前端回滚缺专项自动化 |
| NA-38 | Shelf 引用多选 + 分页/搜索；`missing` 禁用；界面仅显示 `display_name` | 已实现 | 已测试 | 未验证 | 不回显 `original_path` |
| NA-39 | 删笔记只删关系、不动 Shelf 条目；失效/恢复/永久清理生命周期 | 已实现 | 已测试 | 未验证 | `shelf_links_lifecycle...` 用例 |
| NA-40 | 全局标签重命名（跨笔记合并） | 未实现 | 未测试 | 未验证 | 任何文档不得写成已支持；待后续迭代 |

## 7. 结论口径

- 第一阶段只能声明「文档完成/审核」，不能声明功能通过。
- 第二阶段完成后逐项更新为「已实现/已测试/已验证」；无证据保持「未验证」。
- 第三阶段只修复第二阶段验收发现的具体缺陷；历史 27 例/126 例不冒充本轮结果。
- Rust 未取得结果不写通过；环境阻塞单列 BLOCKED。
