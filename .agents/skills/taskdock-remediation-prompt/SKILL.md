---
name: taskdock-remediation-prompt
description: 仅在请求生成或整理 Task Dock 任务提示词时使用。直接修复、审查或验收请求按原任务执行。
---

# 生成可复制的任务提示词

1. 提取原始目标、用户可观察的结果、范围与不应改变的行为。优先使用已有证据，必要时核对相关入口。无法核实时标明假设，不编造缺陷、文件或根因。
2. 从[任务类型和风险](references/handoff-schema.md)选择执行方式。新功能可直接描述旅程，缺陷给出已知现象与复现条件。把验收遗留按实际目的交给修复或复验。按需补充专项风险，省去无关清单。
3. 依据[模板](assets/templates/prompt.template.md)直接写，或用 `scripts/render_prompt.py` 从 JSON 生成初稿。按[质量检查](references/prompt-quality-gates.md)复核后交付一份完整正文。
4. 每个目标都有可检查的结果，权限与非目标清楚后结束。生成任务不代表已执行。
