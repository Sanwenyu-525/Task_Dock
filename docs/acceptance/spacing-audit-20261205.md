# 组件间距审计与收口（2026-12-05）

规范事实源：`docs/ui-themes/14-enterprise-design-system.md` §5。

## 范围与方法

- 全仓 `src/**/*.css` 共 139 个文件、2520 条硬编码间距声明；没有逐条清零历史微调，而是按内容关系检查：
  页面留白、卡片网格、卡片内距、标题组、操作组、首页上下留白、共享按钮/芯片。
- 2/3/5/7px 等值中，位于图标内衬、描边、时间轴节点的局部微调保留；内容块间距统一走 Token。
- 未修改其他任务正在编辑的 `shelf-ui.css`。

## 发现与修复

| 位置 | 问题 | 修复 |
|---|---|---|
| 全局页面留白 | `--page-pad-x` 20px，与规范桌面 24px 不符 | 24px；新增 ≤640px 窄窗 16px 兜底 |
| 全局卡片网格 | `--layout-gap` 8px、`--card-gap` 16px，与规范 14px 不符 | 均收口到 14px；工作区/场景卡网格改用 `--layout-gap` |
| 共享 `DataCard` | 内距 12/14、内部 gap 4，比卡片规范更紧 | 内距 16/18、gap 8 |
| 页面/面板标题组 | 标题组 gap 4，标题与上下文过挤 | 统一为 8 |
| 项目概览统计卡 | 网格 gap 8、内距 10/12、内部 gap 2 | 网格 14、内距 12/14、内部 gap 4 |
| 工作台首页 | 上下留白 20/26 不对称；窄容器 14/18 | 桌面 24/24；窄容器 16/16 |
| 全局按钮/芯片 | 横向内距 13/9 字面值 | 12/8 Token |

## 验证

- `src/styles-spacing.test.ts`：4/4 PASS，锁定上述全局 Token、DataCard、项目统计卡和首页留白。
- 回归：间距/响应式/应用网格/DataCard 四文件 **25/25 PASS**。
- 定向 CSS Guard：7 个改动文件未新增字面值，PASS。
- 原生 1272/1600/960：**11/11 PASS**，6 张截图，页面错误 0。
- 全量 CSS Guard 当前仍失败：`src/components/shelf/shelf-ui.css` 新增 4 处间距字面值和 1 处裸 `z-index`，属其他模块未提交改动；本次未越权修改。
- `npm run typecheck` 仍被其他模块 `GitRiskPanel.tsx` 2 项、`ProjectTaskLinksPanel.tsx` 1 项错误阻塞，与本次间距改动无关。

日志见本目录 `spacing-*.log`。
