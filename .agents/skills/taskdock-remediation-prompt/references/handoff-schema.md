# 任务输入

必填 `task`、`context` 为非空文本，`scope`、`acceptance` 为非空字符串列表。逐项写出观察动作与预期结果，包含相关失败边界。
可选 `out_of_scope`、`constraints`、`risks` 为字符串列表。

| task_type | 执行范围 |
|---|---|
| bug_fix | 修复已有现象，兼容 defect_fix（省略类型时的默认值） |
| feature | 新功能，兼容 feature_delivery |
| refactor | 保持契约的重构 |
| ui_polish | 局部界面精修 |
| audit | 只读调查 |
| audit_repair | 审计并修复 |
| performance | 只读性能诊断 |
| acceptance | 只读验收 |

风险键按需选用 `ipc`、`data`、`sync`、`native`、`performance`、`release`。性能审计并修复选 `audit_repair` 加 `performance`。验收遗留缺陷选 `bug_fix`，仅复验选 `acceptance`。
仅缺陷修复要求至少一条 `findings`。每项含非空文本 id、severity（P0–P3）、status（CONFIRMED 或 NEEDS_VERIFICATION）、observed、expected、evidence，可选 suspected_cause。用户描述可作为待核实线索。
[示例](../assets/templates/findings.template.json)为占位输入。替换后运行
`python .agents/skills/taskdock-remediation-prompt/scripts/render_prompt.py --input tmp/acceptance/my-task/findings.json`。
