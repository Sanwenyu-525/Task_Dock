# 笔记验收矩阵（Notes Acceptance Matrix）

> 文档生命周期：Accepted（2026-11-29）｜实现状态：implemented｜
> 状态口径：**已实现**（代码存在）／**已测试**（自动化通过）／**已验证**（运行态证据）／
> **未验证**（尚无证据）／**BLOCKED**（环境阻塞）。四者不可互相冒充。
> 基线：前端定向 27 例通过；Rust notes 专项被外部 clipboard 编译错误 BLOCKED；运行态未执行。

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
| NA-11 | 真实总数 notes_count | 已实现 | 已测试（前端） | 未验证 | Rust count 断言 BLOCKED |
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
| NA-26 | 来源删除容错 | 未实现 | 未测试 | 未验证 | 删除后仅定位失败 Toast，无独立文案 |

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
| `pnpm vitest run src/store/useNotesStore.test.ts src/components/notes` | 27 例通过（store 16 + panel 6 + editor 5） | `phase2-notes-store.log`、`phase2-notes-panel.log`、`phase2-note-editor.log` |
| `npm run cargo -- test notes::store::tests` | BLOCKED（外部 clipboard 编译错误） | 第二阶段报告 |
| `pnpm typecheck` | 第二阶段早期通过；当前被外部 `NovelManuscriptPanel.tsx` 阻断 | `typecheck-phase2-2.log` |
| `pnpm build` | BLOCKED（同上，错误不在本任务文件） | `build.log` |
| 运行态 | 未执行 | — |

## 4. 结论口径

- 第一阶段只能声明「文档完成/审核」，不能声明功能通过。
- 第二阶段完成后逐项更新为「已实现/已测试/已验证」；无证据保持「未验证」。
- Rust 未取得结果不写通过；环境阻塞单列 BLOCKED。
