#!/usr/bin/env python3
"""Render a reviewable Codex task draft from supplied findings (no repo changes)."""
import argparse
import json
from pathlib import Path
import sys

SEVERITIES = {'P0', 'P1', 'P2', 'P3'}
CONFIDENCE = {'CONFIRMED', 'NEEDS_VERIFICATION'}
ALIASES = {'defect_fix': 'bug_fix', 'feature_delivery': 'feature'}
TASK_TYPES = {
    'bug_fix': ('缺陷修复', '先复现或用代码证实，再定位根因、最小修复并回归原场景。'),
    'feature': ('新功能', '按用户旅程实现需求，验证成功和失败路径，保留已有行为。'),
    'refactor': ('重构', '先建立行为基线，保持对外契约，比较修改前后的结果。'),
    'ui_polish': ('界面精修', '只调整指定范围，复查相关状态、实际渲染和受影响的周边。'),
    'audit': ('只读审计', '追踪相关调用与证据，报告影响、置信度和建议。'),
    'audit_repair': ('审计并修复', '先调查，分批修复已确认缺陷，按原触发条件独立复验后关闭。'),
    'performance': ('性能诊断', '记录基线、负载、采样窗口、干扰因素与恢复情况，注明结论边界。'),
    'acceptance': ('验收', '逐项对照预期和实际，按 docs/ACCEPTANCE_ROUTING.md 分环境给出四态结论。'),
}
READ_ONLY = {'audit', 'performance', 'acceptance'}
RISKS = {
    'ipc': '核对 IPC 参数、权限、返回值和错误契约。',
    'data': '使用隔离数据验证 SQLite 迁移、持久化、备份与旧数据兼容。',
    'sync': '验证跨端同步、断线恢复、重复提交与冲突处理。',
    'native': '按 docs/ACCEPTANCE_ROUTING.md 在独立桌面验证真实窗口，物理操作前确认授权。',
    'performance': '按相同条件对照资源指标与恢复情况，正式性能结论使用 Release。',
    'release': '使用绑定 buildId 的 Release 构建核对正式交付行为，报告与集成状态分开。',
}


def require_text(obj: dict, key: str) -> str:
    value = obj.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f'{key} 必须是非空字符串')
    return value.strip()


def require_list(obj: dict, key: str) -> list[str]:
    value = obj.get(key)
    if not isinstance(value, list) or any(not isinstance(x, str) or not x.strip() for x in value):
        raise ValueError(f'{key} 必须是字符串数组')
    return value


def lines(items: list[str]) -> str:
    return '\n'.join('- ' + x for x in items)


def render(data: dict) -> str:
    if not isinstance(data, dict):
        raise ValueError('顶层必须是对象')
    task, context = require_text(data, 'task'), require_text(data, 'context')
    supplied = data.get('task_type', 'defect_fix')
    if not isinstance(supplied, str) or supplied not in (*TASK_TYPES, *ALIASES):
        raise ValueError('task_type 仅允许 ' + ', '.join([*TASK_TYPES, *ALIASES]))
    task_type = ALIASES.get(supplied, supplied)
    title, action = TASK_TYPES[task_type]
    scope, acceptance = require_list(data, 'scope'), require_list(data, 'acceptance')
    if not scope or not acceptance:
        raise ValueError('scope 和 acceptance 均须至少一项')
    extra = {key: require_list(data, key) if key in data else []
             for key in ('out_of_scope', 'constraints', 'risks')}
    unknown = set(extra['risks']) - RISKS.keys()
    if unknown:
        raise ValueError('未知风险: ' + ', '.join(sorted(unknown)))
    found = data.get('findings', [])
    if not isinstance(found, list) or (task_type == 'bug_fix' and not found):
        raise ValueError('findings 必须为数组，缺陷修复至少提供一条现象')
    issues = []
    for i, obj in enumerate(found):
        if not isinstance(obj, dict):
            raise ValueError(f'findings[{i}] 必须是对象')
        id_, severity, status = (require_text(obj, k) for k in ('id', 'severity', 'status'))
        if severity not in SEVERITIES or status not in CONFIDENCE:
            raise ValueError(f'findings[{i}] severity/status 不合法')
        observed, expected, evidence = (require_text(obj, k) for k in ('observed', 'expected', 'evidence'))
        cause = obj.get('suspected_cause', '')
        if not isinstance(cause, str):
            raise ValueError(f'findings[{i}].suspected_cause 必须是字符串')
        issues.append(f"### {id_} · {severity} · {status}\n- 现象：{observed}\n- 预期：{expected}\n- 证据（须复核）：{evidence}\n- 根因：{cause or '待定位'}（未经过代码复核不可视为定论）")
    sections = [f'# Task Dock · {title} · {task}', f'任务类型：{supplied}', '## 背景\n' + context]
    if issues:
        sections.append('## 待复核的观察\n' + '\n'.join(issues))
        action = '先核实观察，NEEDS_VERIFICATION 仅为线索。' + action
    limits = extra['constraints'] + [RISKS[key] for key in dict.fromkeys(extra['risks'])]
    for label, items in [('目标范围', scope), ('非目标', extra['out_of_scope']),
                         ('约束', limits), ('验收标准', acceptance)]:
        if items:
            sections.append(f'## {label}\n' + lines(items))
    if task_type in READ_ONLY:
        action = '只读，不修改项目代码或推进集成状态。' + action
    else:
        action += '保留已有工作，检查相关差异，验证失败时在范围内修复并复验。'
    sections.extend(['## 执行\n' + action + '单项受阻时继续独立工作。',
                     '## 交付\n按验收标准说明实际结果、相关改动或发现、证据、未覆盖项与风险。'])
    return '\n\n'.join(sections)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--input', type=Path, required=True, help='任务 JSON')
    args = ap.parse_args()
    try:
        data = json.loads(args.input.read_text(encoding='utf-8-sig'))
        print(render(data))
        return 0
    except (OSError, UnicodeError, json.JSONDecodeError, ValueError) as exc:
        print('INVALID_FINDINGS:', exc, file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
