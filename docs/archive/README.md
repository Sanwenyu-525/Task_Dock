# 归档目录

这里放**已停止维护**的历史交付、验收与专项报告。归档不等于作废：结论仍可作为当时的事实，但**不能当作当前状态**。

当前状态请看 [长期待办清单](../BACKLOG.md) 与 [待验收队列](../acceptance/待验收队列.md)。

## 2026-10-reports

2026-10 至 11 月的版本交付与验收记录（v0.2 / v0.3 / v0.4 / R12）。归档前已确认：全仓无其它文档引用它们，仅彼此互引。内部链接已改为相对路径。

| 文档 | 内容 |
|---|---|
| [ACCEPTANCE_REPORT](2026-10-reports/ACCEPTANCE_REPORT.md) | v0.2 验收报告 |
| [BACKEND_ACCEPTANCE_REPORT](2026-10-reports/BACKEND_ACCEPTANCE_REPORT.md) | 后端 P0/P1 缺陷修复与回归验收 |
| [UI_UX_ACCEPTANCE](2026-10-reports/UI_UX_ACCEPTANCE.md) | v0.3 UI/UX 重构与毛玻璃主题验收 |
| [V04_DELIVERY_REPORT](2026-10-reports/V04_DELIVERY_REPORT.md) | v0.4 统一应用跳转与窗口唤醒交付 |
| [V04_RELEASE_ACCEPTANCE](2026-10-reports/V04_RELEASE_ACCEPTANCE.md) | v0.4 发布前整改与回归验收 |
| [V04_FINAL_RELEASE_ACCEPTANCE](2026-10-reports/V04_FINAL_RELEASE_ACCEPTANCE.md) | v0.4 最终发布验收 |
| [R12_PREVIEW_DELIVERY_REPORT](2026-10-reports/R12_PREVIEW_DELIVERY_REPORT.md) | R12 文件工作区交互收尾与内容预览第一阶段 |

## 归档规则

- 移入前先确认：外部引用为 0，或引用方也已归档。
- 每份文件在标题下加 `> 文档状态：Archived（…）`，这样 `npm run docs:check` 会把它内部的失效链接降级为警告，不阻断当前门禁。
- 移动后把内部链接改成相对路径，不要留下指向旧位置的路标。
- 仍在被引用的文档**不要归档**：例如 `AGENT_COVERAGE_MATRIX.md`、`APP_NAVIGATION_MATRIX.md`、`TaskDock_Personal_Hub_Agent_Execution_Prompt.md` 仍在根目录并被多处引用。