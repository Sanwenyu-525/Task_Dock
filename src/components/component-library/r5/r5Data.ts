// 由 prototypes/component-library-r5 的 R10 数据整理而来；内容与原型保持一致，
// 仅作为组件库探索版的策展数据，后续可由真实扫描结果逐步替换。
import type {
  ApiRow, ChangelogEntry, PgField, R5Asset, R5Governance, R5PatternRow, R5Policy, R5RuleCategory, R5Token, PatternDefinition,
} from "./r5Types";

export const R5_ASSETS: R5Asset[] = [
  {
    "id": 0,
    "name": "Button",
    "code": ".btn",
    "cn": "按钮与操作",
    "group": "基础交互",
    "type": "样式",
    "desc": "按钮尺寸、语义变体和状态",
    "kind": "button",
    "path": "src/styles-components.css",
    "visual": true,
    "reach": "全局复用"
  },
  {
    "id": 1,
    "name": "Select",
    "code": "Select",
    "cn": "选择器",
    "group": "表单输入",
    "type": "React 组件",
    "desc": "单选下拉、键盘导航与禁用状态",
    "kind": "select",
    "path": "src/components/ui/Select.tsx",
    "visual": true,
    "reach": "全局复用"
  },
  {
    "id": 2,
    "name": "Switch",
    "code": "Switch",
    "cn": "开关",
    "group": "表单输入",
    "type": "React 组件",
    "desc": "在两个设置状态之间快速切换",
    "kind": "switch",
    "path": "src/components/ui/Switch.tsx",
    "visual": true,
    "reach": "全局复用"
  },
  {
    "id": 3,
    "name": "SearchField",
    "code": "SearchField",
    "cn": "搜索框",
    "group": "表单输入",
    "type": "React 组件",
    "desc": "搜索、清空与统一聚焦样式",
    "kind": "search",
    "path": "src/components/ui/SearchField.tsx",
    "visual": true,
    "reach": "全局复用"
  },
  {
    "id": 4,
    "name": "Dialog",
    "code": "Dialog",
    "cn": "弹窗",
    "group": "反馈与弹层",
    "type": "React 组件",
    "desc": "单层模态容器与焦点管理",
    "kind": "dialog",
    "path": "src/components/ui/Dialog.tsx",
    "visual": true,
    "reach": "全局复用"
  },
  {
    "id": 5,
    "name": "ConfirmDialog",
    "code": "ConfirmDialog",
    "cn": "确认弹窗",
    "group": "反馈与弹层",
    "type": "React 组件",
    "desc": "确认操作与风险提示",
    "kind": "confirm",
    "path": "src/components/ui/ConfirmDialog.tsx",
    "visual": true,
    "reach": "全局复用"
  },
  {
    "id": 6,
    "name": "SectionTabs",
    "code": "SectionTabs",
    "cn": "页签",
    "group": "导航与布局",
    "type": "React 组件",
    "desc": "统一横向页签、悬停短横线与选中指示",
    "kind": "tabs",
    "path": "src/components/ui/SectionTabs.tsx",
    "visual": true,
    "reach": "全局复用"
  },
  {
    "id": 7,
    "name": "Checkbox",
    "code": "Checkbox",
    "cn": "复选框",
    "group": "表单输入",
    "type": "React 组件",
    "desc": "多选、选中与禁用",
    "kind": "check",
    "path": "src/components/ui/Checkbox.tsx",
    "visual": true,
    "reach": "全局复用"
  },
  {
    "id": 8,
    "name": "DropdownMenu",
    "code": "DropdownMenu",
    "cn": "菜单",
    "group": "反馈与弹层",
    "type": "React 组件",
    "desc": "菜单定位、分组与动作",
    "kind": "menu",
    "path": "src/components/ui/DropdownMenu.tsx",
    "visual": true,
    "reach": "全局复用"
  },
  {
    "id": 9,
    "name": "CollapsibleSection",
    "code": "CollapsibleSection",
    "cn": "折叠分组",
    "group": "导航与布局",
    "type": "React 组件",
    "desc": "父子层级及折叠控制",
    "kind": "collapse",
    "path": "src/components/ui/CollapsibleSection.tsx",
    "visual": true,
    "reach": "全局复用"
  },
  {
    "id": 10,
    "name": "EmptyState",
    "code": "EmptyState",
    "cn": "空状态",
    "group": "反馈与弹层",
    "type": "React 组件",
    "desc": "空列表的反馈和下一步入口",
    "kind": "empty",
    "path": "src/components/ui/EmptyState.tsx",
    "visual": true,
    "reach": "全局复用"
  },
  {
    "id": 11,
    "name": "VirtualRows",
    "code": "VirtualRows",
    "cn": "虚拟列表",
    "group": "数据展示",
    "type": "工程组件",
    "desc": "长目录的可视区域渲染",
    "kind": "table",
    "path": "src/components/component-library/VirtualRows.tsx",
    "visual": false,
    "reach": "模块内"
  },
  {
    "id": 12,
    "name": "useInspectorDrawer",
    "code": "useInspectorDrawer",
    "cn": "详情抽屉 Hook",
    "group": "工程实现",
    "type": "Hook",
    "desc": "适配详情区域与窄窗口",
    "kind": "code",
    "path": "src/components/component-library/useInspectorDrawer.ts",
    "visual": false,
    "reach": "模块内"
  },
  {
    "id": 13,
    "name": "--color-brand",
    "code": "--color-brand",
    "cn": "品牌色",
    "group": "设计规范",
    "type": "设计 Token",
    "desc": "品牌语义颜色与主题映射",
    "kind": "color",
    "path": "src/styles-tokens.css",
    "visual": false,
    "reach": "全局复用"
  },
  {
    "id": 14,
    "name": "--color-bg-surface",
    "code": "--color-bg-surface",
    "cn": "表面背景",
    "group": "设计规范",
    "type": "设计 Token",
    "desc": "卡片、弹窗、工具栏背景",
    "kind": "color",
    "path": "src/styles-tokens.css",
    "visual": false,
    "reach": "全局复用"
  },
  {
    "id": 15,
    "name": "--color-border-default",
    "code": "--color-border-default",
    "cn": "默认边框",
    "group": "设计规范",
    "type": "设计 Token",
    "desc": "边框与分隔线的语义色",
    "kind": "color",
    "path": "src/styles-tokens.css",
    "visual": false,
    "reach": "全局复用"
  },
  {
    "id": 16,
    "name": ".ui-list-card",
    "code": ".ui-list-card",
    "cn": "定高列表卡片",
    "group": "数据展示",
    "type": "样式",
    "desc": "标题固定，内容过长内部滚动",
    "kind": "table",
    "path": "src/styles-ui/primitives.css",
    "visual": true,
    "reach": "全局复用"
  },
  {
    "id": 17,
    "name": "CatalogWorkbench",
    "code": "CatalogWorkbench",
    "cn": "资产工作台",
    "group": "工程实现",
    "type": "工程组件",
    "desc": "目录筛选、列表与分页",
    "kind": "table",
    "path": "src/components/component-library/CatalogWorkbench.tsx",
    "visual": false,
    "reach": "模块内"
  }
];

export const R5_GOVERNANCE: Record<string, R5Governance> = {
  "0": {
    "s": "stable",
    "v": "2.4.0",
    "o": "设计系统组",
    "u": "2026-12-18",
    "since": "2025-03-12"
  },
  "1": {
    "s": "stable",
    "v": "2.2.1",
    "o": "设计系统组",
    "u": "2026-12-10",
    "since": "2025-03-12"
  },
  "2": {
    "s": "stable",
    "v": "2.1.0",
    "o": "设计系统组",
    "u": "2026-11-28",
    "since": "2025-04-02"
  },
  "3": {
    "s": "stable",
    "v": "1.6.0",
    "o": "设计系统组",
    "u": "2026-12-12",
    "since": "2025-05-20"
  },
  "4": {
    "s": "stable",
    "v": "2.3.0",
    "o": "交互体验组",
    "u": "2026-12-20",
    "since": "2025-03-12"
  },
  "5": {
    "s": "stable",
    "v": "2.3.0",
    "o": "交互体验组",
    "u": "2026-12-20",
    "since": "2025-03-12"
  },
  "6": {
    "s": "stable",
    "v": "1.8.0",
    "o": "设计系统组",
    "u": "2026-12-06",
    "since": "2025-06-18"
  },
  "7": {
    "s": "stable",
    "v": "2.0.3",
    "o": "设计系统组",
    "u": "2026-11-16",
    "since": "2025-04-02"
  },
  "8": {
    "s": "preview",
    "v": "0.9.4",
    "o": "交互体验组",
    "u": "2026-12-09",
    "since": "2026-09-01"
  },
  "9": {
    "s": "stable",
    "v": "1.4.1",
    "o": "设计系统组",
    "u": "2026-10-24",
    "since": "2025-07-08"
  },
  "10": {
    "s": "stable",
    "v": "1.2.0",
    "o": "设计系统组",
    "u": "2026-10-18",
    "since": "2025-08-14"
  },
  "11": {
    "s": "preview",
    "v": "0.8.6",
    "o": "工程效能组",
    "u": "2026-12-15",
    "since": "2026-08-20"
  },
  "12": {
    "s": "preview",
    "v": "0.7.2",
    "o": "工程效能组",
    "u": "2026-12-02",
    "since": "2026-09-10"
  },
  "13": {
    "s": "stable",
    "v": "1.0.0",
    "o": "设计系统组",
    "u": "2026-11-20",
    "since": "2025-02-18"
  },
  "14": {
    "s": "stable",
    "v": "1.0.0",
    "o": "设计系统组",
    "u": "2026-11-20",
    "since": "2025-02-18"
  },
  "15": {
    "s": "stable",
    "v": "1.0.0",
    "o": "设计系统组",
    "u": "2026-11-20",
    "since": "2025-02-18"
  },
  "16": {
    "s": "preview",
    "v": "0.9.2",
    "o": "工程效能组",
    "u": "2026-12-22",
    "since": "2026-09-15"
  },
  "17": {
    "s": "preview",
    "v": "0.6.0",
    "o": "工程效能组",
    "u": "2026-12-11",
    "since": "2026-10-08"
  }
};

export const R5_CHANGELOG: Record<string, ChangelogEntry[]> = {
  "0": [
    [
      "2.4.0",
      "2026-12-18",
      "变更",
      "补齐 loading 态禁用重复提交，并统一 focus-visible 外环样式。"
    ],
    [
      "2.3.2",
      "2026-12-02",
      "修复",
      "修正危险语义次按钮在深色主题下对比度不足。"
    ],
    [
      "2.3.0",
      "2026-11-14",
      "新增",
      "增加 ghost 弱化层级与 sm / lg 两档尺寸。"
    ]
  ],
  "1": [
    [
      "2.2.1",
      "2026-12-10",
      "修复",
      "修复下拉打开时 Tab 焦点逃逸、禁用项被跳过的问题。"
    ],
    [
      "2.2.0",
      "2026-11-26",
      "新增",
      "支持 invalid 无效态与自定义空选项提示。"
    ],
    [
      "2.1.0",
      "2026-10-30",
      "变更",
      "统一控件高度为 --control，与输入框基线对齐。"
    ]
  ],
  "2": [
    [
      "2.1.0",
      "2026-11-28",
      "新增",
      "支持空格 / 回车切换与 role=\"switch\" 语义，补全禁用说明。"
    ],
    [
      "2.0.0",
      "2026-10-18",
      "变更",
      "标签文案改为描述开启后的效果，移除纯名词标签示例。"
    ],
    [
      "1.9.1",
      "2026-09-22",
      "修复",
      "修复关闭态滑块位置偏移 1px 的问题。"
    ]
  ],
  "3": [
    [
      "1.6.0",
      "2026-12-12",
      "新增",
      "清空按钮支持键盘聚焦，清空后把焦点还给输入框。"
    ],
    [
      "1.5.0",
      "2026-11-08",
      "变更",
      "聚焦态统一为 2px 强调色外环，不再叠加阴影。"
    ],
    [
      "1.4.2",
      "2026-10-12",
      "修复",
      "长关键词输入不再挤压右侧图标。"
    ]
  ],
  "4": [
    [
      "2.3.0",
      "2026-12-20",
      "变更",
      "补齐 aria-labelledby / aria-describedby，打开时聚焦首个可操作元素。"
    ],
    [
      "2.2.0",
      "2026-12-01",
      "新增",
      "长正文默认只在内容区滚动，标题与底部操作固定。"
    ],
    [
      "2.1.2",
      "2026-11-05",
      "修复",
      "关闭后焦点返回触发按钮，避免键盘位置丢失。"
    ]
  ],
  "6": [
    [
      "1.8.0",
      "2026-12-06",
      "新增",
      "支持左右方向键、Home / End 与 roving tabindex。"
    ],
    [
      "1.7.0",
      "2026-11-19",
      "变更",
      "悬停短横线与选中指示线几何统一，贴齐文字宽度。"
    ],
    [
      "1.6.1",
      "2026-10-26",
      "修复",
      "页签较多时横向滚动不再挤压右侧操作。"
    ]
  ],
  "16": [
    [
      "0.9.2",
      "2026-12-22",
      "变更",
      "标题与表头固定在滚动区外，仅数据区内部滚动。"
    ],
    [
      "0.9.0",
      "2026-12-04",
      "新增",
      "支持空态插槽与行状态胶囊。"
    ],
    [
      "0.8.0",
      "2026-11-12",
      "新增",
      "预览版接入 VirtualRows 虚拟滚动。"
    ]
  ]
};

export const R5_TOKENS: R5Token[] = [
  {
    "name": "--color-brand",
    "label": "品牌强调",
    "light": "#4F46E5",
    "dark": "#818CF8",
    "cssVar": "--accent",
    "usage": "主要操作、选中与焦点"
  },
  {
    "name": "--color-bg-app",
    "label": "应用背景",
    "light": "#F5F7FA",
    "dark": "#0F172A",
    "cssVar": "--bg",
    "usage": "窗口底色"
  },
  {
    "name": "--color-bg-surface",
    "label": "内容表面",
    "light": "#FFFFFF",
    "dark": "#162032",
    "cssVar": "--surface",
    "usage": "卡片、弹窗、工具栏"
  },
  {
    "name": "--color-bg-surface-secondary",
    "label": "次级表面",
    "light": "#F8FAFC",
    "dark": "#1B2639",
    "cssVar": "--sub",
    "usage": "表头、次级容器"
  },
  {
    "name": "--color-bg-hover",
    "label": "悬停背景",
    "light": "#F1F5F9",
    "dark": "#223047",
    "cssVar": "--hover",
    "usage": "行与控件悬停"
  },
  {
    "name": "--color-text-primary",
    "label": "主要文本",
    "light": "#111827",
    "dark": "#E5EAF3",
    "cssVar": "--text",
    "usage": "主信息"
  },
  {
    "name": "--color-text-secondary",
    "label": "次要文本",
    "light": "#475569",
    "dark": "#A8B4C7",
    "cssVar": "--secondary",
    "usage": "说明与辅助信息"
  },
  {
    "name": "--color-border-default",
    "label": "默认边框",
    "light": "#E2E8F0",
    "dark": "#2A3648",
    "cssVar": "--line",
    "usage": "边框与分隔线"
  },
  {
    "name": "--color-good",
    "label": "成功",
    "light": "#15803D",
    "dark": "#86EFAC",
    "cssVar": "--good",
    "usage": "完成、通过等真实成功状态"
  },
  {
    "name": "--color-warn",
    "label": "警告",
    "light": "#B45309",
    "dark": "#FCD34D",
    "cssVar": "--warn",
    "usage": "等待、注意与待确认"
  },
  {
    "name": "--color-bad",
    "label": "危险",
    "light": "#B91C1C",
    "dark": "#F87171",
    "cssVar": "--bad",
    "usage": "删除、不可逆操作与错误"
  }
];

export const R5_PATTERNS: PatternDefinition[] = [
  {
    "id": "search",
    "label": "搜索、筛选与批量操作",
    "icon": "list",
    "desc": "把搜索、过滤、列表与多选组合成一条完整的筛选流程。"
  },
  {
    "id": "form",
    "label": "编辑与确认",
    "icon": "file",
    "desc": "表单填写、校验、取消与危险操作的连续确认。"
  },
  {
    "id": "detail",
    "label": "列表与详情",
    "icon": "panel",
    "desc": "从列表定位对象、阅读详情，再返回保留原来的筛选与位置。"
  },
  {
    "id": "feedback",
    "label": "加载、空态与错误",
    "icon": "spark",
    "desc": "展示加载、空、错误和成功四种状态及恢复入口。"
  }
];

export const R5_PATTERN_RULES: Record<string, ReadonlyArray<readonly [string, string]>> = {
  "search": [
    [
      "范围明确",
      "搜索框说明对象或范围，结果计数随筛选实时更新。"
    ],
    [
      "批量可撤销",
      "选择后显示已选数量，提供清空选择与明确的下一步。"
    ],
    [
      "状态保留",
      "筛选、排序与列表状态保持一致，空结果给出恢复入口。"
    ]
  ],
  "form": [
    [
      "标签常在",
      "标签与帮助文字先于输入出现，不使用占位符替代标签。"
    ],
    [
      "校验就近",
      "错误提示紧贴对应字段并保留已输入内容，提交后聚焦首个错误。"
    ],
    [
      "危险确认",
      "不可逆操作使用危险语义并二次确认，取消放在右侧。"
    ]
  ],
  "detail": [
    [
      "来源保留",
      "从列表进入详情再返回时，保留筛选条件与滚动位置。"
    ],
    [
      "主从清晰",
      "窄窗口下用抽屉代替并列栏，关闭后焦点回到来源行。"
    ],
    [
      "状态一致",
      "列表与详情读取同一份状态，不出现两处口径不一致。"
    ]
  ],
  "feedback": [
    [
      "状态互斥",
      "加载、空、错误、成功各有独立文案和下一步。"
    ],
    [
      "可恢复",
      "错误说明原因并提供重试；重试期间禁用重复点击。"
    ],
    [
      "真实措辞",
      "只描述真正完成的结果；等待或未知状态不写成成功。"
    ]
  ]
};

export const R5_API: Record<string, ApiRow[]> = {
  "button": [
    [
      "variant",
      "'primary' | 'secondary' | 'ghost'",
      "secondary",
      "操作层级"
    ],
    [
      "size",
      "'sm' | 'md' | 'lg'",
      "md",
      "控件尺寸"
    ],
    [
      "disabled",
      "boolean",
      "false",
      "禁用，不触发点击"
    ],
    [
      "loading",
      "boolean",
      "false",
      "提交中，阻止重复点击"
    ],
    [
      "icon",
      "ReactNode",
      "—",
      "前置图标"
    ],
    [
      "children",
      "ReactNode",
      "—",
      "按钮文案"
    ],
    [
      "onClick",
      "() => void",
      "—",
      "点击回调"
    ]
  ],
  "select": [
    [
      "label",
      "string",
      "—",
      "字段标签"
    ],
    [
      "value",
      "string",
      "—",
      "当前选项值"
    ],
    [
      "options",
      "Option[]",
      "[]",
      "选项列表，支持 disabled"
    ],
    [
      "helper",
      "string",
      "''",
      "辅助说明"
    ],
    [
      "invalid",
      "boolean",
      "false",
      "无效态"
    ],
    [
      "onChange",
      "(value) => void",
      "—",
      "选择变化回调"
    ],
    [
      "placeholder",
      "string",
      "'请选择'",
      "未选择时的提示"
    ],
    [
      "disabled",
      "boolean",
      "false",
      "禁用整个选择器"
    ]
  ],
  "switch": [
    [
      "checked",
      "boolean",
      "false",
      "当前是否开启"
    ],
    [
      "onCheckedChange",
      "(checked) => void",
      "—",
      "切换回调"
    ],
    [
      "label",
      "string",
      "—",
      "说明开启效果的标签"
    ],
    [
      "description",
      "string",
      "''",
      "补充说明文字"
    ],
    [
      "disabled",
      "boolean",
      "false",
      "禁用切换"
    ]
  ],
  "search": [
    [
      "value",
      "string",
      "''",
      "当前关键词"
    ],
    [
      "onChange",
      "(value) => void",
      "—",
      "输入变化回调"
    ],
    [
      "onClear",
      "() => void",
      "—",
      "清空关键词"
    ],
    [
      "placeholder",
      "string",
      "'搜索…'",
      "占位提示"
    ],
    [
      "clearable",
      "boolean",
      "true",
      "显示清空按钮"
    ],
    [
      "invalid",
      "boolean",
      "false",
      "无效态"
    ],
    [
      "disabled",
      "boolean",
      "false",
      "禁用输入"
    ]
  ],
  "dialog": [
    [
      "open",
      "boolean",
      "false",
      "是否显示弹窗"
    ],
    [
      "onOpenChange",
      "(open) => void",
      "—",
      "打开状态变化回调"
    ],
    [
      "title",
      "string",
      "—",
      "弹窗标题"
    ],
    [
      "footer",
      "ReactNode",
      "—",
      "底部操作区"
    ],
    [
      "children",
      "ReactNode",
      "—",
      "正文内容，超出时内部滚动"
    ]
  ],
  "confirm": [
    [
      "open",
      "boolean",
      "false",
      "是否显示确认弹窗"
    ],
    [
      "tone",
      "'default' | 'danger'",
      "default",
      "危险操作使用 danger"
    ],
    [
      "title",
      "string",
      "—",
      "确认标题"
    ],
    [
      "confirmLabel",
      "string",
      "'确认'",
      "主操作按钮文案"
    ],
    [
      "onConfirm",
      "() => void",
      "—",
      "确认回调"
    ],
    [
      "onCancel",
      "() => void",
      "—",
      "取消回调"
    ],
    [
      "children",
      "ReactNode",
      "—",
      "确认正文内容"
    ]
  ],
  "tabs": [
    [
      "items",
      "{ id, label }[]",
      "[]",
      "页签列表"
    ],
    [
      "value",
      "string",
      "—",
      "当前选中页签"
    ],
    [
      "onChange",
      "(id) => void",
      "—",
      "切换回调"
    ],
    [
      "disabled",
      "boolean",
      "false",
      "禁用整组页签"
    ]
  ],
  "table": [
    [
      "rows",
      "T[]",
      "[]",
      "数据行"
    ],
    [
      "columns",
      "Column[]",
      "—",
      "列定义"
    ],
    [
      "rowHeight",
      "number",
      "36",
      "虚拟化行高"
    ],
    [
      "maxHeight",
      "number",
      "320",
      "列表卡最大高度"
    ],
    [
      "emptyText",
      "string",
      "'暂无记录'",
      "空态文案"
    ],
    [
      "loading",
      "boolean",
      "false",
      "加载状态"
    ]
  ]
};

export const R5_PG_SCHEMAS: Record<string, PgField[]> = {
  "button": [
    {
      "id": "variant",
      "label": "语义变体",
      "prop": "variant",
      "type": "seg",
      "def": "primary",
      "options": [
        [
          "primary",
          "主要"
        ],
        [
          "secondary",
          "次要"
        ],
        [
          "ghost",
          "弱化"
        ]
      ]
    },
    {
      "id": "size",
      "label": "尺寸",
      "prop": "size",
      "type": "seg",
      "def": "md",
      "options": [
        [
          "sm",
          "小"
        ],
        [
          "md",
          "中"
        ],
        [
          "lg",
          "大"
        ]
      ]
    },
    {
      "id": "children",
      "label": "按钮文案",
      "prop": "children",
      "type": "text",
      "def": "创建任务"
    },
    {
      "id": "icon",
      "label": "前置图标",
      "prop": "icon",
      "type": "switch",
      "def": true
    },
    {
      "id": "loading",
      "label": "加载态",
      "prop": "loading",
      "type": "switch",
      "def": false
    },
    {
      "id": "disabled",
      "label": "禁用",
      "prop": "disabled",
      "type": "switch",
      "def": false
    }
  ],
  "select": [
    {
      "id": "label",
      "label": "字段标签",
      "prop": "label",
      "type": "text",
      "def": "优先级"
    },
    {
      "id": "value",
      "label": "当前值",
      "prop": "value",
      "type": "select",
      "def": "p2",
      "options": [
        [
          "p1",
          "P1 · 高"
        ],
        [
          "p2",
          "P2 · 中"
        ],
        [
          "p3",
          "P3 · 低"
        ]
      ]
    },
    {
      "id": "helper",
      "label": "辅助说明",
      "prop": "helper",
      "type": "text",
      "def": "用于任务排序与筛选"
    },
    {
      "id": "invalid",
      "label": "无效态",
      "prop": "invalid",
      "type": "switch",
      "def": false
    },
    {
      "id": "disabled",
      "label": "禁用",
      "prop": "disabled",
      "type": "switch",
      "def": false
    }
  ],
  "switch": [
    {
      "id": "label",
      "label": "标签",
      "prop": "label",
      "type": "text",
      "def": "自动保存"
    },
    {
      "id": "description",
      "label": "说明文字",
      "prop": "description",
      "type": "text",
      "def": "修改后立即生效"
    },
    {
      "id": "checked",
      "label": "开启状态",
      "prop": "checked",
      "type": "switch",
      "def": true
    },
    {
      "id": "disabled",
      "label": "禁用",
      "prop": "disabled",
      "type": "switch",
      "def": false
    }
  ],
  "search": [
    {
      "id": "placeholder",
      "label": "占位提示",
      "prop": "placeholder",
      "type": "text",
      "def": "搜索资产…"
    },
    {
      "id": "value",
      "label": "输入值",
      "prop": "value",
      "type": "text",
      "def": "version"
    },
    {
      "id": "clearable",
      "label": "显示清空按钮",
      "prop": "clearable",
      "type": "switch",
      "def": true
    },
    {
      "id": "invalid",
      "label": "错误态",
      "prop": "invalid",
      "type": "switch",
      "def": false
    },
    {
      "id": "disabled",
      "label": "禁用",
      "prop": "disabled",
      "type": "switch",
      "def": false
    }
  ],
  "dialog": [
    {
      "id": "title",
      "label": "标题",
      "prop": "title",
      "type": "text",
      "def": "编辑名称"
    },
    {
      "id": "children",
      "label": "正文",
      "prop": "children",
      "type": "text",
      "def": "修改当前记录的名称，保存后立即生效。"
    },
    {
      "id": "confirmLabel",
      "label": "主操作文案",
      "prop": "footer",
      "type": "text",
      "def": "保存"
    }
  ],
  "confirm": [
    {
      "id": "title",
      "label": "标题",
      "prop": "title",
      "type": "text",
      "def": "确认删除"
    },
    {
      "id": "children",
      "label": "正文",
      "prop": "children",
      "type": "text",
      "def": "删除这条记录？删除后不可恢复。"
    },
    {
      "id": "confirmLabel",
      "label": "主操作文案",
      "prop": "confirmLabel",
      "type": "text",
      "def": "删除"
    },
    {
      "id": "tone",
      "label": "语义",
      "prop": "tone",
      "type": "seg",
      "def": "danger",
      "options": [
        [
          "danger",
          "危险"
        ],
        [
          "default",
          "默认"
        ]
      ]
    }
  ],
  "tabs": [
    {
      "id": "items",
      "label": "页签集合",
      "prop": "items",
      "type": "select",
      "def": "3",
      "options": [
        [
          "3",
          "概览 / 详情 / 记录"
        ],
        [
          "4",
          "再加「设置」"
        ],
        [
          "2",
          "仅 概览 / 详情"
        ]
      ]
    },
    {
      "id": "value",
      "label": "当前页签",
      "prop": "value",
      "type": "select",
      "def": "详情",
      "options": [
        [
          "概览",
          "概览"
        ],
        [
          "详情",
          "详情"
        ],
        [
          "记录",
          "记录"
        ],
        [
          "设置",
          "设置"
        ]
      ]
    },
    {
      "id": "disabled",
      "label": "禁用",
      "prop": "disabled",
      "type": "switch",
      "def": false
    }
  ],
  "listcard": [
    {
      "id": "title",
      "label": "标题",
      "prop": "title",
      "type": "text",
      "def": "版本发布计划"
    },
    {
      "id": "rowCount",
      "label": "数据行数",
      "prop": "rows",
      "type": "select",
      "def": "6",
      "options": [
        [
          "3",
          "3 行"
        ],
        [
          "6",
          "6 行"
        ],
        [
          "10",
          "10 行"
        ]
      ]
    },
    {
      "id": "rowHeight",
      "label": "行高密度",
      "prop": "rowHeight",
      "type": "select",
      "def": "36",
      "options": [
        [
          "28",
          "紧凑 · 28px"
        ],
        [
          "36",
          "标准 · 36px"
        ],
        [
          "44",
          "宽松 · 44px"
        ]
      ]
    },
    {
      "id": "maxHeight",
      "label": "滚动高度",
      "prop": "style.maxHeight",
      "type": "select",
      "def": "132",
      "options": [
        [
          "100",
          "100px"
        ],
        [
          "132",
          "132px"
        ],
        [
          "180",
          "180px"
        ]
      ]
    },
    {
      "id": "showStatus",
      "label": "状态列",
      "prop": "columns",
      "type": "switch",
      "def": true
    }
  ]
};

export const R5_SPEC_LABELS: Record<string, string[]> = {
  "button": [
    "按钮",
    "容器",
    "图标槽",
    "文字标签",
    "加载指示"
  ],
  "select": [
    "选择器",
    "标签",
    "当前值",
    "展开箭头",
    "下拉面板"
  ],
  "switch": [
    "开关",
    "轨道",
    "滑块",
    "状态文本",
    "标签"
  ],
  "search": [
    "搜索框",
    "搜索图标",
    "输入区域",
    "清空操作",
    "辅助说明"
  ],
  "dialog": [
    "弹窗",
    "标题",
    "内容区",
    "操作区",
    "关闭"
  ],
  "confirm": [
    "确认弹窗",
    "标题",
    "正文",
    "操作区",
    "关闭"
  ],
  "tabs": [
    "页签",
    "标签",
    "导航轨",
    "选中指示",
    "内容面板"
  ],
  "table": [
    "列表卡",
    "标题",
    "表头",
    "内容区",
    "滚动边界"
  ]
};

export const R5_SPEC_USE: Record<string, string[]> = {
  "button": [
    "单一主动作，次要操作不抢主视觉。",
    "区分按钮、普通文本链接和导航入口。",
    "不要将所有按钮画满描边。",
    "使用明确动词，重复提交期间禁止点击。"
  ],
  "select": [
    "用于有限、相互排斥的选项。",
    "选项名称应具体，禁用项可辨认。",
    "不要将多步骤复杂表单塞进下拉。",
    "打开、键盘、Escape 及关闭后的焦点需要完整验证。"
  ],
  "switch": [
    "用于立即生效的二元设置。",
    "标签表达开启的对象或效果。",
    "不要替代提交或多项选择。",
    "使用 role=switch 或原生语义与明确状态。"
  ],
  "search": [
    "搜索范围、空态和结果计数必须明确。",
    "清空后恢复完整列表，键盘可达。",
    "不要用占位符代替持久标签。",
    "搜索框与同排按钮使用统一高度、焦点和光标。"
  ],
  "dialog": [
    "简单确认或小型编辑在单一模态容器。",
    "固定标题和操作，长正文内部滚动。",
    "不要在详情里叠加第二个大弹窗。",
    "Escape、焦点陷阱与关闭后恢复需验证。"
  ],
  "tabs": [
    "同层页面复用一条连续底线，悬停显示文字下方短横线。",
    "悬停不铺底色；标签切换应同步真实内容与选中态。",
    "不要用多个没有内容差异的页签。",
    "键盘可切换、窄窗保持可读和可滚。"
  ],
  "table": [
    "表头与内容同列，滚动仅在列表内部。",
    "数据量大启用已有分页或虚拟化。",
    "不要让长数据撑高整个卡片。",
    "区分加载、空、错误和真实已加载。"
  ]
};

export const R5_GUIDE_COPY: Record<string, string> = {
  "button": "使用“动词 + 对象”命名按钮，如“创建任务”“复制全文”；同一区域只保留一个主要操作，不要用“确定”“提交”这类缺少上下文的词。",
  "select": "选项名称具体、互斥；未选择时用占位提示说明用途，而不是预选一个可能被忽略的值。",
  "switch": "标签直接描述开启后的效果，例如“自动保存”“仅 Wi-Fi 同步”，不要只写“开 / 关”。",
  "search": "说明搜索对象或范围；空结果时保留关键词并给出清空或调整条件的入口。",
  "dialog": "标题使用动词短语，正文只保留完成任务所需的信息；危险操作的确认按钮写明后果。",
  "confirm": "标题与确认按钮描述同一动作，如“删除记录”；正文说明影响范围与是否可恢复。",
  "tabs": "页签名称使用名词或短名词短语，长度相近；不要用含糊的“其他”。",
  "table": "表头使用简短名词，状态列使用统一措辞；空态与错误文案说明下一步，而不是只写“无数据”。"
};

export const R5_GUIDE_A11Y: Record<string, ReadonlyArray<readonly [string, string]>> = {
  "button": [
    [
      "键盘",
      "Tab 聚焦，Enter 或 Space 触发；焦点环始终清晰可见。"
    ],
    [
      "状态",
      "加载时用 aria-busy 并阻止重复点击；禁用态使用原生 disabled 或 aria-disabled。"
    ]
  ],
  "select": [
    [
      "键盘",
      "上下方向键切换选项，Enter 确认，Escape 关闭并恢复焦点。"
    ],
    [
      "语义",
      "标签与当前值保持可见，禁用项保留上下文但不可选。"
    ]
  ],
  "switch": [
    [
      "键盘",
      "Space 切换；使用 role=\"switch\" 与 aria-checked 表达状态。"
    ],
    [
      "语义",
      "点击标签同样生效，不能只靠颜色区分开与关。"
    ]
  ],
  "search": [
    [
      "键盘",
      "清空按钮可被 Tab 聚焦并有可访问名称，清空后焦点回到输入框。"
    ],
    [
      "语义",
      "搜索框有持久标签或 aria-label，结果计数变化通过状态区域播报。"
    ]
  ],
  "dialog": [
    [
      "键盘",
      "打开后焦点进入弹窗并限制在其中；Escape 关闭，关闭后焦点回到触发按钮。"
    ],
    [
      "语义",
      "使用 role=\"dialog\" 与 aria-modal=\"true\"，标题通过 aria-labelledby 关联。"
    ]
  ],
  "confirm": [
    [
      "键盘",
      "初始焦点落在取消或最安全的操作上；Escape 取消并恢复焦点。"
    ],
    [
      "语义",
      "危险确认的后果写入正文，主按钮使用危险样式且不能自动获得焦点。"
    ]
  ],
  "tabs": [
    [
      "键盘",
      "左右方向键切换页签，Home / End 跳到首尾；选中态用 aria-selected 表达。"
    ],
    [
      "语义",
      "页签与内容面板通过 aria-controls / aria-labelledby 关联。"
    ]
  ],
  "table": [
    [
      "键盘",
      "滚动容器可被键盘聚焦和滚动，行内操作保留可访问名称。"
    ],
    [
      "语义",
      "使用真实 table 结构或完整的 role 语义；空态和加载态在数据区域播报。"
    ]
  ],
  "default": [
    [
      "键盘",
      "所有可交互元素可通过 Tab 到达，并有清晰的焦点样式。"
    ],
    [
      "语义",
      "提供可访问名称，状态变化不只依赖颜色表达。"
    ]
  ]
};

export const R5_RULE_CATEGORIES: R5RuleCategory[] = [
  {
    "id": "colors",
    "label": "颜色与主题",
    "icon": "palette"
  },
  {
    "id": "typography",
    "label": "字体与层级",
    "icon": "file"
  },
  {
    "id": "icons",
    "label": "图标与形状",
    "icon": "boxes"
  },
  {
    "id": "elevation",
    "label": "层级与动效",
    "icon": "layers"
  },
  {
    "id": "layout",
    "label": "布局与间距",
    "icon": "boxes"
  },
  {
    "id": "buttons",
    "label": "按钮与状态",
    "icon": "check"
  },
  {
    "id": "forms",
    "label": "表单与输入",
    "icon": "filter"
  },
  {
    "id": "navigation",
    "label": "导航与层级",
    "icon": "layers"
  },
  {
    "id": "feedback",
    "label": "反馈与空态",
    "icon": "spark"
  },
  {
    "id": "overlays",
    "label": "弹窗与抽屉",
    "icon": "panel"
  },
  {
    "id": "access",
    "label": "无障碍与响应式",
    "icon": "code"
  },
  {
    "id": "content",
    "label": "内容与文案",
    "icon": "file"
  }
];

export const R5_POLICY: Record<string, R5Policy> = {
  "colors": {
    "title": "颜色与主题",
    "intro": "语义 Token 管理全局颜色与主题，状态色只表达真实状态。",
    "rules": [
      [
        "单一品牌色",
        "关键动作、选中及焦点使用品牌色；辅助操作优先中性。"
      ],
      [
        "语义状态",
        "成功、警告、危险和普通信息使用对应语义色，不将装饰色当作状态。"
      ],
      [
        "明暗适配",
        "用语义变量切换主题；不得硬编码黑色图标或白色背景。"
      ]
    ]
  },
  "typography": {
    "title": "字体与信息层级",
    "intro": "用字号、字重和对比度组织信息，而不是堆叠说明。",
    "rules": [
      [
        "唯一页面标题",
        "页面标题 24px / 650，模块 18px / 600，卡片 15px / 600。"
      ],
      [
        "标题大于内容",
        "分组标题 13px / 700，条目 14px，说明 13px，辅助信息 12px。"
      ],
      [
        "数字稳定",
        "计数与尺寸使用等宽数字；超长标题可截断，但提供原文入口。"
      ]
    ]
  },
  "layout": {
    "title": "布局、间距与结构",
    "intro": "统一边界和内容轴，长列表仅滚动自己的内容。",
    "rules": [
      [
        "4px 基础刻度",
        "主要间距来自 4、8、12、16、20、24、32px；遵循现有 Token。"
      ],
      [
        "同行等高 / 同列等宽",
        "输入框、按钮共用高度，表头与内容列同轨；卡片边线对齐。"
      ],
      [
        "内部滚动",
        "长列表限制高度，标题与不透明表头保留在滚动区外，空态仍保留结构。"
      ]
    ]
  },
  "buttons": {
    "title": "按钮语义与交互状态",
    "intro": "主次关系通过操作语义表达，而非统一描边。",
    "rules": [
      [
        "Primary",
        "一个任务上下文内突出主要动作，其他辅助入口不抢视觉重心。"
      ],
      [
        "Secondary / Ghost",
        "独立次要动作有边界；弱化工具默认不描边，Hover 才提供背景。"
      ],
      [
        "状态完整",
        "Hover、Active、Focus、Disabled、Loading 各自有可辨识反馈；重复提交失效。"
      ]
    ]
  },
  "forms": {
    "title": "输入、表单与校验",
    "intro": "输入可见、信息一致，错误必须指向真实字段。",
    "rules": [
      [
        "统一焦点与光标",
        "复用全局输入焦点态，文字光标一致；同排按钮与输入框等高。"
      ],
      [
        "明确标签",
        "占位符不代替标签；帮助和错误文案与字段关联。"
      ],
      [
        "可恢复错误",
        "字段错误和提交失败保留输入；取消在右侧，危险提交需要明确确认。"
      ]
    ]
  },
  "navigation": {
    "title": "导航与父子层级",
    "intro": "外部导航、页面页签、对象目录各自承担明确职责。",
    "rules": [
      [
        "横向页签",
        "全组连续底线；选中线与悬停线都覆盖标签内容（图标、文字与相邻计数）并居中对齐，仅颜色不同，悬停不铺底色。"
      ],
      [
        "父子关系",
        "子节点缩进包含图标与高亮背景；折叠箭头对准标题首行。"
      ],
      [
        "滚动和返回",
        "切页签不移动外框。详情返回后恢复来源状态，长目录仅内部滚动。"
      ]
    ]
  },
  "feedback": {
    "title": "反馈、加载与空状态",
    "intro": "状态要准确地对应实际对象和操作。",
    "rules": [
      [
        "Toast",
        "水平居中、接近高度 80%；成功/失败有正确语义，不能伪造结果。"
      ],
      [
        "空态",
        "列表空态保留表头和数据区域；只展示真实可用行动。"
      ],
      [
        "异常与加载",
        "明确加载、错误和无数据的区别；重试反馈真实，不无限加载。"
      ]
    ]
  },
  "overlays": {
    "title": "弹窗、抽屉与焦点",
    "intro": "单一操作上下文，不堆叠竞争模态层。",
    "rules": [
      [
        "单容器优先",
        "详情里的附加信息或复用提示词在同一容器切换；复杂任务用独立页。"
      ],
      [
        "固定操作区",
        "标题与底部操作固定，正文独立滚动；按钮取消放右侧。"
      ],
      [
        "键盘一致",
        "Escape 按层级关闭；打开焦点进入、关闭焦点恢复；危险确认按真实语义。"
      ]
    ]
  },
  "access": {
    "title": "无障碍与响应式",
    "intro": "同一流程应在不同窗口宽度及输入方式下可用。",
    "rules": [
      [
        "键盘可达",
        "所有控件有可访问名称和清晰 Focus Visible；不只依赖颜色。"
      ],
      [
        "宽度断点",
        "检查 960、1280、1600 桌面宽度；窄窗口不裁切按钮。"
      ],
      [
        "减弱动画",
        "尊重 prefers-reduced-motion；视觉指示不使卡片跳动或变化位置。"
      ]
    ]
  },
  "icons": {
    "title": "图标、边界与形状",
    "intro": "图标是命令和对象的视觉标识，需要一眼可辨。",
    "rules": [
      [
        "同一语义同一图标",
        "搜索、刷新、历史、关闭使用标准表意；标题文字与图标保持共同轴线。"
      ],
      [
        "匹配轮廓",
        "悬停覆盖组件本身的完整形状，矩形不另加圆角；禁止内缩空隙。"
      ],
      [
        "边界可预测",
        "普通卡片使用语义边框；焦点独立，禁用不能只靠淡化颜色。"
      ]
    ]
  },
  "elevation": {
    "title": "层级、叠放与动效",
    "intro": "用少量稳定表面建立结构，避免阴影与装饰喧宾夺主。",
    "rules": [
      [
        "三种表面职责",
        "基础背景、内容表面、浮层各有明确职责；同级内容不滥用卡片嵌套。"
      ],
      [
        "避免剪裁阴影",
        "轻量阴影不能与父容器矩形边界冲突；长列表内部边界清楚。"
      ],
      [
        "减少动效",
        "尊重减少动画偏好，过渡不改变内容位置；反馈只增强可感知状态。"
      ]
    ]
  },
  "content": {
    "title": "内容、文案与国际化",
    "intro": "文字帮助完成任务，设计语言应适应长文案和不同语言。",
    "rules": [
      [
        "用可执行动词",
        "按钮描述动作和对象，例如“打开目录”“复制全文”，不用含混的通用词。"
      ],
      [
        "可信状态",
        "未接入、待核验、加载、失败、已完成明确区分，不能把示例或未知状态写成成功。"
      ],
      [
        "中文一致性",
        "用户可读文案保持中文；源码标识和真实字段保留原名。适配长中文与英文标签。"
      ]
    ]
  }
};

export const R5_PATTERN_ROWS: R5PatternRow[] = [
  {
    "id": 1,
    "name": "按钮",
    "type": "组件",
    "status": "已登记"
  },
  {
    "id": 2,
    "name": "搜索框",
    "type": "组件",
    "status": "待核验"
  },
  {
    "id": 3,
    "name": "表单布局",
    "type": "模式",
    "status": "已登记"
  },
  {
    "id": 4,
    "name": "列表卡片",
    "type": "样式",
    "status": "待核验"
  },
  {
    "id": 5,
    "name": "确认弹窗",
    "type": "组件",
    "status": "已登记"
  }
];

export const R5_LIFECYCLE: ReadonlyArray<readonly [string, string, string]> = [
  [
    "draft",
    "草稿",
    "内部探索阶段，接口与视觉随时可能变化"
  ],
  [
    "preview",
    "预览",
    "接口可能调整，建议先在小范围试用"
  ],
  [
    "stable",
    "稳定",
    "API 与视觉稳定，可用于生产环境"
  ],
  [
    "deprecated",
    "已弃用",
    "不再新增使用，仅保留迁移窗口"
  ]
];
