// 由 scripts/component-manifest.mjs 生成，请勿手改。
// 重新生成：node scripts/component-manifest.mjs
// 事实源：src/components/ui/index.ts 与各组件模块的 Props 声明。

import type { BuiltinManifest } from "./manifestTypes";

export const BUILTIN_MANIFEST: BuiltinManifest = {
  "meta": {
    "generatedAt": "2026-11-29",
    "sourceHash": "d6f42c3275d19a9f",
    "counts": {
      "components": 25,
      "hooks": 5,
      "functions": 1,
      "types": 43,
      "tokens": 361
    },
    "exportedComponents": [
      "AgentIcon",
      "Checkbox",
      "CollapsibleSection",
      "Combobox",
      "ConfirmDialog",
      "DataCard",
      "DatePicker",
      "DateTimePicker",
      "Dialog",
      "DropdownMenu",
      "EmptyState",
      "NumberInput",
      "PageHeader",
      "PointerClickIcon",
      "Popover",
      "SearchField",
      "SectionNavigation",
      "SectionTabs",
      "Select",
      "SplitButton",
      "StatusBadge",
      "Switch",
      "Tooltip",
      "WorkspacePanel",
      "WorkspaceState"
    ]
  },
  "components": [
    {
      "id": "AgentIcon",
      "name": "AgentIcon",
      "exportName": "AgentIcon",
      "exportKind": "default",
      "modulePath": "src/components/ui/AgentIcon.tsx",
      "category": "basic",
      "description": "Agent 统一图标「智能体核心」。",
      "propsTypeName": "AgentIconProps",
      "props": [
        {
          "name": "size",
          "type": "number",
          "required": false,
          "description": "图标边长（px）。宽高同值，保持 1:1 等比缩放。",
          "values": null,
          "control": "number",
          "defaultValue": "18"
        },
        {
          "name": "strokeWidth",
          "type": "number",
          "required": false,
          "description": "线宽。小尺寸（≤12px）下轮廓会略微发虚，调用方可单独提到 1.9~2 兼顾辨识度。",
          "values": null,
          "control": "number",
          "defaultValue": "1.75"
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "style",
          "type": "CSSProperties",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "\"aria-hidden\"",
          "type": "boolean | \"true\" | \"false\"",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "Checkbox",
      "name": "Checkbox",
      "exportName": "Checkbox",
      "exportKind": "named",
      "modulePath": "src/components/ui/Toggle.tsx",
      "category": "basic",
      "description": "选择与开关控件。",
      "propsTypeName": "CheckboxProps",
      "props": [
        {
          "name": "checked",
          "type": "boolean",
          "required": true,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": null
        },
        {
          "name": "onChange",
          "type": "(checked: boolean) => void",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "label",
          "type": "ReactNode",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "disabled",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "id",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "ariaLabel",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "CollapsibleSection",
      "name": "CollapsibleSection",
      "exportName": "CollapsibleSection",
      "exportKind": "default",
      "modulePath": "src/components/ui/CollapsibleSection.tsx",
      "category": "composite",
      "description": "可折叠分组（公共组件）：标题 + 可选图标/描述/徽标/右侧操作区 + 内容。",
      "propsTypeName": "CollapsibleSectionProps",
      "props": [
        {
          "name": "title",
          "type": "string",
          "required": true,
          "description": "标题（纯文本，稳定展示；不用中文标题做持久化键）",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "icon",
          "type": "ReactNode",
          "required": false,
          "description": "可选图标（Lucide 图标节点）",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "description",
          "type": "ReactNode",
          "required": false,
          "description": "可选描述，显示在标题下方",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "badge",
          "type": "ReactNode",
          "required": false,
          "description": "可选状态 / 数量徽标，显示在标题同一行",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "actions",
          "type": "ReactNode",
          "required": false,
          "description": "可选标题右侧操作区（与折叠触发按钮分离，不误触折叠）",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "expanded",
          "type": "boolean",
          "required": false,
          "description": "受控展开状态（优先）；不传时使用内部状态",
          "values": null,
          "control": "switch",
          "defaultValue": null
        },
        {
          "name": "defaultExpanded",
          "type": "boolean",
          "required": false,
          "description": "非受控初始展开状态（默认折叠）",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "onExpandedChange",
          "type": "(expanded: boolean) => void",
          "required": false,
          "description": "展开状态变化回调（受控与非受控都会调用）",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "disabled",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "id",
          "type": "string",
          "required": false,
          "description": "稳定 ID，用于 aria-controls；缺省时由 useId 生成",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "children",
          "type": "ReactNode",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "Combobox",
      "name": "Combobox",
      "exportName": "Combobox",
      "exportKind": "default",
      "modulePath": "src/components/ui/Combobox.tsx",
      "category": "basic",
      "description": "可搜索下拉（Combobox）：输入关键字动态过滤，支持键盘全流程。",
      "propsTypeName": "ComboboxProps",
      "props": [
        {
          "name": "value",
          "type": "T | \"\" | null | undefined",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "options",
          "type": "ReadonlyArray<SelectOption<T>>",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "onChange",
          "type": "(value: T) => void",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "searchPlaceholder",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": "\"搜索…\""
        },
        {
          "name": "emptyText",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": "\"无匹配结果\""
        },
        {
          "name": "ariaLabel",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "id",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "disabled",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "size",
          "type": "\"sm\" | \"md\"",
          "required": false,
          "description": "",
          "values": [
            "sm",
            "md"
          ],
          "control": "select",
          "defaultValue": "\"md\""
        },
        {
          "name": "filter",
          "type": "(option: SelectOption<T>, query: string) => boolean",
          "required": false,
          "description": "自定义过滤（默认按 label 子串匹配）",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "placeholder",
          "type": "string",
          "required": false,
          "description": "未选中时的占位文案",
          "values": null,
          "control": "text",
          "defaultValue": "\"请选择\""
        },
        {
          "name": "browse",
          "type": "boolean",
          "required": false,
          "description": "是否允许「空查询展开完整列表」（默认 true）。",
          "values": null,
          "control": "switch",
          "defaultValue": "true"
        },
        {
          "name": "clearLabel",
          "type": "string",
          "required": false,
          "description": "纯搜索模式清空按钮的可访问名称",
          "values": null,
          "control": "text",
          "defaultValue": "\"清除搜索\""
        },
        {
          "name": "align",
          "type": "\"start\" | \"center\" | \"end\" | \"auto\"",
          "required": false,
          "description": "浮层水平对齐：默认 start，与 Select 保持一致；`auto` 按可用空间切换",
          "values": [
            "start",
            "center",
            "end",
            "auto"
          ],
          "control": "select",
          "defaultValue": "\"start\""
        },
        {
          "name": "placement",
          "type": "Placement",
          "required": false,
          "description": "显式 placement 覆盖（含上下方向与对齐）；提供后优先于 align",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "ConfirmDialog",
      "name": "ConfirmDialog",
      "exportName": "ConfirmDialog",
      "exportKind": "named",
      "modulePath": "src/components/ui/Dialog.tsx",
      "category": "composite",
      "description": "危险操作确认框：主按钮用 danger 样式，默认聚焦在「取消」上。",
      "propsTypeName": "ConfirmDialogProps",
      "props": [
        {
          "name": "open",
          "type": "boolean",
          "required": true,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": null
        },
        {
          "name": "title",
          "type": "string",
          "required": true,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "detail",
          "type": "ReactNode",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "confirmLabel",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": "i18n(\"dialog.confirm\")"
        },
        {
          "name": "cancelLabel",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": "i18n(\"dialog.cancel\")"
        },
        {
          "name": "danger",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "busy",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "onConfirm",
          "type": "() => void",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "onCancel",
          "type": "() => void",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "DataCard",
      "name": "DataCard",
      "exportName": "DataCard",
      "exportKind": "default",
      "modulePath": "src/components/ui/DataCard.tsx",
      "category": "layout",
      "description": "指标 / 数据卡（2026-11-29，UI 治理 §5.4）。",
      "propsTypeName": "DataCardProps",
      "props": [
        {
          "name": "label",
          "type": "ReactNode",
          "required": true,
          "description": "指标标题（例如「总字数」）。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "value",
          "type": "ReactNode",
          "required": false,
          "description": "指标数值；不传时渲染 `—`，加载中渲染骨架。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "description",
          "type": "ReactNode",
          "required": false,
          "description": "口径、时间范围或来源说明。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "tone",
          "type": "DataCardTone",
          "required": false,
          "description": "状态色调；只改语义色，不替代文字表达。",
          "values": null,
          "control": "readonly",
          "defaultValue": "\"default\""
        },
        {
          "name": "action",
          "type": "ReactNode",
          "required": false,
          "description": "下钻 / 查看入口；没有真实目标时不要传。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "loading",
          "type": "boolean",
          "required": false,
          "description": "加载中：渲染骨架并标记 aria-busy，不渲染数值。",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "loadingLabel",
          "type": "string",
          "required": false,
          "description": "加载中的读屏文案。",
          "values": null,
          "control": "text",
          "defaultValue": "\"加载中\""
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "testId",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "DatePicker",
      "name": "DatePicker",
      "exportName": "DatePicker",
      "exportKind": "default",
      "modulePath": "src/components/ui/DatePicker.tsx",
      "category": "composite",
      "description": "纯日期选择器：只处理 `YYYY-MM-DD`，不携带时间与时区语义。",
      "propsTypeName": "DatePickerProps",
      "props": [
        {
          "name": "value",
          "type": "string",
          "required": true,
          "description": "`YYYY-MM-DD`；空串表示未设置",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "onChange",
          "type": "(value: string) => void",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "placeholder",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "ariaLabel",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "disabled",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "clearable",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "true"
        },
        {
          "name": "size",
          "type": "\"sm\" | \"md\"",
          "required": false,
          "description": "",
          "values": [
            "sm",
            "md"
          ],
          "control": "select",
          "defaultValue": "\"md\""
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "DateTimePicker",
      "name": "DateTimePicker",
      "exportName": "DateTimePicker",
      "exportKind": "default",
      "modulePath": "src/components/ui/DateTimePicker.tsx",
      "category": "composite",
      "description": "日期时间选择器：日历 + 时间 + 可直接键入。",
      "propsTypeName": "DateTimePickerProps",
      "props": [
        {
          "name": "value",
          "type": "string",
          "required": true,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "onChange",
          "type": "(value: string) => void",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "onClear",
          "type": "() => void",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "placeholder",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "ariaLabel",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "id",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "disabled",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "size",
          "type": "\"sm\" | \"md\"",
          "required": false,
          "description": "",
          "values": [
            "sm",
            "md"
          ],
          "control": "select",
          "defaultValue": "\"md\""
        },
        {
          "name": "clearable",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "true"
        },
        {
          "name": "minuteStep",
          "type": "number",
          "required": false,
          "description": "分钟步进",
          "values": null,
          "control": "number",
          "defaultValue": "1"
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "Dialog",
      "name": "Dialog",
      "exportName": "Dialog",
      "exportKind": "named",
      "modulePath": "src/components/ui/Dialog.tsx",
      "category": "composite",
      "description": "模态对话框与确认框。",
      "propsTypeName": "DialogProps",
      "props": [
        {
          "name": "open",
          "type": "boolean",
          "required": true,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": null
        },
        {
          "name": "onClose",
          "type": "() => void",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "title",
          "type": "ReactNode",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "children",
          "type": "ReactNode",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "footer",
          "type": "ReactNode",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "size",
          "type": "\"sm\" | \"md\" | \"lg\"",
          "required": false,
          "description": "",
          "values": [
            "sm",
            "md",
            "lg"
          ],
          "control": "select",
          "defaultValue": "\"md\""
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "ariaLabel",
          "type": "string",
          "required": false,
          "description": "面板的无障碍名称（不给则用标题文本兜底）",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "dismissOnScrim",
          "type": "boolean",
          "required": false,
          "description": "点击遮罩关闭（危险确认框应关掉它）",
          "values": null,
          "control": "switch",
          "defaultValue": "true"
        },
        {
          "name": "panelClassName",
          "type": "string",
          "required": false,
          "description": "面板上额外的 class（如任务编辑器的 modal）",
          "values": null,
          "control": "text",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "DropdownMenu",
      "name": "DropdownMenu",
      "exportName": "DropdownMenu",
      "exportKind": "default",
      "modulePath": "src/components/ui/DropdownMenu.tsx",
      "category": "composite",
      "description": "操作菜单（DropdownMenu）：锚定触发器 + role=\"menu\" 列表。",
      "propsTypeName": "DropdownMenuProps",
      "props": [
        {
          "name": "trigger",
          "type": "(props: DropdownMenuTriggerProps) => ReactNode",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "items",
          "type": "ReadonlyArray<DropdownMenuItem>",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "menuLabel",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "placement",
          "type": "\"bottom\" | \"bottom-start\" | \"bottom-end\" | \"top\" | \"top-start\" | \"top-end\" | \"right-start\" | \"right-end\"",
          "required": false,
          "description": "bottom/top = 相对触发器水平居中；start/end 对齐左右缘（旧接口，仍有效）",
          "values": [
            "bottom",
            "bottom-start",
            "bottom-end",
            "top",
            "top-start",
            "top-end",
            "right-start",
            "right-end"
          ],
          "control": "select",
          "defaultValue": "\"bottom-end\""
        },
        {
          "name": "side",
          "type": "PopupSide",
          "required": false,
          "description": "首选主方向与对齐（优先于 placement）：操作菜单默认 bottom-end（右缘对齐）",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "alignment",
          "type": "PopupAlignment",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "collisionPadding",
          "type": "number",
          "required": false,
          "description": "",
          "values": null,
          "control": "number",
          "defaultValue": null
        },
        {
          "name": "maxHeight",
          "type": "number",
          "required": false,
          "description": "菜单高度上限；不传时跟随本次可用高度（超出即滚动）",
          "values": null,
          "control": "number",
          "defaultValue": null
        },
        {
          "name": "flipToSide",
          "type": "boolean",
          "required": false,
          "description": "主方向放不下时是否允许翻到左右侧边（默认 true）；指针锚定的右键菜单",
          "values": null,
          "control": "switch",
          "defaultValue": "true"
        },
        {
          "name": "widthMode",
          "type": "PopoverWidthMode",
          "required": false,
          "description": "宽度策略：默认 `content`（按内容自然宽度，操作菜单不应被按钮宽度压缩）。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "matchWidth",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "menuMinWidth",
          "type": "number",
          "required": false,
          "description": "菜单目标最小宽度（px）：按最长选项文本 + 图标 + 勾选标记 + 内边距声明，",
          "values": null,
          "control": "number",
          "defaultValue": null
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "disabled",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "onOpenChange",
          "type": "(open: boolean) => void",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "EmptyState",
      "name": "EmptyState",
      "exportName": "EmptyState",
      "exportKind": "default",
      "modulePath": "src/components/ui/EmptyState.tsx",
      "category": "feedback",
      "description": "空状态基元（验收 UI-09）。",
      "propsTypeName": "EmptyStateProps",
      "props": [
        {
          "name": "title",
          "type": "string",
          "required": false,
          "description": "可选：只有一句说明、没有独立标题的空态可省略。",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "hint",
          "type": "ReactNode",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "icon",
          "type": "ReactNode",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "action",
          "type": "ReactNode",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "secondaryAction",
          "type": "ReactNode",
          "required": false,
          "description": "次操作插槽：渲染在主操作之后，视觉降级由调用方按钮样式决定。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "children",
          "type": "ReactNode",
          "required": false,
          "description": "追加在标题/说明/操作之后的自定义内容：多段说明、次操作、错误块。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "framed",
          "type": "boolean",
          "required": false,
          "description": "添加类空态：虚线描边 + 近白底，与「筛选为空」区分。",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "size",
          "type": "EmptyStateSize",
          "required": false,
          "description": "尺寸档位；默认 md，不改变既有调用方类名与视觉。",
          "values": null,
          "control": "readonly",
          "defaultValue": "\"md\""
        },
        {
          "name": "role",
          "type": "\"alert\" | \"status\"",
          "required": false,
          "description": "根节点语义：错误空态传 alert，加载/状态说明传 status。",
          "values": [
            "alert",
            "status"
          ],
          "control": "select",
          "defaultValue": null
        },
        {
          "name": "titleAs",
          "type": "\"div\" | \"h3\"",
          "required": false,
          "description": "需要参与文档大纲时传 h3；默认 div（不制造多余标题层级）。",
          "values": [
            "div",
            "h3"
          ],
          "control": "select",
          "defaultValue": "\"div\""
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "testId",
          "type": "string",
          "required": false,
          "description": "渲染到根节点的 data-testid；用于替换手写 `.empty-state` 时保持测试锚点。",
          "values": null,
          "control": "text",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "NumberInput",
      "name": "NumberInput",
      "exportName": "NumberInput",
      "exportKind": "default",
      "modulePath": "src/components/ui/NumberInput.tsx",
      "category": "basic",
      "description": "数值输入：原生 number 输入（去系统外观）+ 自绘步进按钮。",
      "propsTypeName": "NumberInputProps",
      "props": [
        {
          "name": "value",
          "type": "number",
          "required": true,
          "description": "",
          "values": null,
          "control": "number",
          "defaultValue": null
        },
        {
          "name": "onChange",
          "type": "(value: number) => void",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "min",
          "type": "number",
          "required": false,
          "description": "",
          "values": null,
          "control": "number",
          "defaultValue": null
        },
        {
          "name": "max",
          "type": "number",
          "required": false,
          "description": "",
          "values": null,
          "control": "number",
          "defaultValue": null
        },
        {
          "name": "step",
          "type": "number",
          "required": false,
          "description": "",
          "values": null,
          "control": "number",
          "defaultValue": "1"
        },
        {
          "name": "disabled",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "id",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "inputClassName",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "ariaLabel",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "size",
          "type": "\"sm\" | \"md\"",
          "required": false,
          "description": "",
          "values": [
            "sm",
            "md"
          ],
          "control": "select",
          "defaultValue": "\"md\""
        },
        {
          "name": "suffix",
          "type": "ReactNode",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "showSteppers",
          "type": "boolean",
          "required": false,
          "description": "显示步进按钮",
          "values": null,
          "control": "switch",
          "defaultValue": "true"
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "PageHeader",
      "name": "PageHeader",
      "exportName": "PageHeader",
      "exportKind": "default",
      "modulePath": "src/components/ui/PageHeader.tsx",
      "category": "layout",
      "description": "页面内容区标题区（2026-11-29，UI 治理 §7.1 / §5.4）。",
      "propsTypeName": "PageHeaderProps",
      "props": [
        {
          "name": "title",
          "type": "ReactNode",
          "required": true,
          "description": "页面唯一主标题。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "subtitle",
          "type": "ReactNode",
          "required": false,
          "description": "一句话说明页面目的，最多两行。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "context",
          "type": "ReactNode",
          "required": false,
          "description": "标题上方的上下文：面包屑 / Eyebrow / 计数。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "primary",
          "type": "ReactNode",
          "required": false,
          "description": "主操作；最多一个视觉主按钮。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "secondary",
          "type": "ReactNode",
          "required": false,
          "description": "次操作；渲染在主操作左侧，使用次级 / ghost 样式。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "titleAs",
          "type": "\"h1\" | \"h2\"",
          "required": false,
          "description": "标题层级；默认 h2，需要参与文档大纲时按页面调整。",
          "values": [
            "h1",
            "h2"
          ],
          "control": "select",
          "defaultValue": "\"h2\""
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "testId",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "PointerClickIcon",
      "name": "PointerClickIcon",
      "exportName": "PointerClickIcon",
      "exportKind": "default",
      "modulePath": "src/components/ui/PointerClickIcon.tsx",
      "category": "basic",
      "description": "行动入口统一图标「Pointer Click（指针点击）」。",
      "propsTypeName": "PointerClickIconProps",
      "props": [
        {
          "name": "size",
          "type": "number",
          "required": false,
          "description": "图标边长（px）。宽高同值，保持 1:1 等比缩放。",
          "values": null,
          "control": "number",
          "defaultValue": "18"
        },
        {
          "name": "strokeWidth",
          "type": "number",
          "required": false,
          "description": "线宽。默认 1.75，与相邻导航图标一致。",
          "values": null,
          "control": "number",
          "defaultValue": "1.75"
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "style",
          "type": "CSSProperties",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "\"aria-hidden\"",
          "type": "boolean | \"true\" | \"false\"",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "Popover",
      "name": "Popover",
      "exportName": "Popover",
      "exportKind": "default",
      "modulePath": "src/components/ui/Popover.tsx",
      "category": "composite",
      "description": "锚定式弹层：定位、翻转、边界收敛、外部点击关闭、Escape 交给全局弹层栈。",
      "propsTypeName": "PopoverProps",
      "props": [
        {
          "name": "open",
          "type": "boolean",
          "required": true,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": null
        },
        {
          "name": "onOpenChange",
          "type": "(open: boolean) => void",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "anchorRef",
          "type": "RefObject<HTMLElement | null>",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "children",
          "type": "ReactNode",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "placement",
          "type": "Placement",
          "required": false,
          "description": "完整 placement 字符串（旧接口，仍然优先于组件默认值；被 side/alignment 覆盖）",
          "values": null,
          "control": "readonly",
          "defaultValue": "\"bottom-start\""
        },
        {
          "name": "side",
          "type": "PopupSide",
          "required": false,
          "description": "首选主方向；提供后覆盖 placement 的主方向",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "alignment",
          "type": "PopupAlignment",
          "required": false,
          "description": "首选对齐；`auto` = 允许 start/end 按可用空间切换",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "layer",
          "type": "OverlayKind | null",
          "required": false,
          "description": "注册到弹层栈的层级，决定 Escape 优先级；null = 不参与（提示条等瞬时层）",
          "values": null,
          "control": "readonly",
          "defaultValue": "\"menu\""
        },
        {
          "name": "widthMode",
          "type": "PopoverWidthMode",
          "required": false,
          "description": "宽度策略。未给出时按旧的 `matchWidth` 推断（false → content / true → min-match）。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "matchWidth",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "offsetPx",
          "type": "number",
          "required": false,
          "description": "",
          "values": null,
          "control": "number",
          "defaultValue": "6"
        },
        {
          "name": "collisionPadding",
          "type": "number",
          "required": false,
          "description": "与窗口边缘的最小留白（默认 8）",
          "values": null,
          "control": "number",
          "defaultValue": "8"
        },
        {
          "name": "minWidth",
          "type": "number",
          "required": false,
          "description": "尺寸约束：min 会被收到 max 以内，绝不为满足最小宽度而越界",
          "values": null,
          "control": "number",
          "defaultValue": null
        },
        {
          "name": "maxWidth",
          "type": "number",
          "required": false,
          "description": "",
          "values": null,
          "control": "number",
          "defaultValue": null
        },
        {
          "name": "maxHeight",
          "type": "number",
          "required": false,
          "description": "",
          "values": null,
          "control": "number",
          "defaultValue": null
        },
        {
          "name": "allowFlip",
          "type": "boolean",
          "required": false,
          "description": "主方向放不下时是否允许翻转到对侧（默认 true）",
          "values": null,
          "control": "switch",
          "defaultValue": "true"
        },
        {
          "name": "allowAlignmentFlip",
          "type": "boolean",
          "required": false,
          "description": "是否允许 start/end 自动切换；默认仅 alignment=\"auto\" 时开启",
          "values": null,
          "control": "switch",
          "defaultValue": null
        },
        {
          "name": "role",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "ariaLabel",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "id",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "style",
          "type": "CSSProperties",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "onKeyDown",
          "type": "(e: ReactKeyboardEvent<HTMLDivElement>) => void",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "restoreFocus",
          "type": "boolean",
          "required": false,
          "description": "关闭时是否把焦点还给触发元素（提示条必须为 false，否则会抢焦点）",
          "values": null,
          "control": "switch",
          "defaultValue": "true"
        },
        {
          "name": "dismissOnOutsidePress",
          "type": "boolean",
          "required": false,
          "description": "点击浮层外部是否关闭（提示条必须为 false：它不接收指针事件）",
          "values": null,
          "control": "switch",
          "defaultValue": "true"
        },
        {
          "name": "flipToSide",
          "type": "boolean",
          "required": false,
          "description": "主方向放不下时是否允许翻到垂直侧边（默认 true）。",
          "values": null,
          "control": "switch",
          "defaultValue": "true"
        },
        {
          "name": "positionOverride",
          "type": "{ left: number; top: number } | null",
          "required": false,
          "description": "显式定位覆盖（提示条用）：给出 left/top 时覆盖 floating-ui 写位，仍保留其",
          "values": null,
          "control": "readonly",
          "defaultValue": "null"
        },
        {
          "name": "floatingRef",
          "type": "RefObject<HTMLDivElement | null>",
          "required": false,
          "description": "暴露定位外壳元素，供调用方测量气泡实际尺寸（避免把尺寸写死成魔法数）。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "SearchField",
      "name": "SearchField",
      "exportName": "SearchField",
      "exportKind": "default",
      "modulePath": "src/components/ui/SearchField.tsx",
      "category": "basic",
      "description": "搜索输入（公共组件）：搜索图标 + 内嵌输入 + 清空按钮。",
      "propsTypeName": "SearchFieldProps",
      "props": [
        {
          "name": "value",
          "type": "string",
          "required": true,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "onChange",
          "type": "(value: string) => void",
          "required": true,
          "description": "输入变化（只回传字符串，不暴露原生事件）",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "placeholder",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "ariaLabel",
          "type": "string",
          "required": true,
          "description": "输入框可访问名称（必填）",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "clearLabel",
          "type": "string",
          "required": false,
          "description": "清空按钮的可访问名称与提示文案",
          "values": null,
          "control": "text",
          "defaultValue": "\"清除搜索\""
        },
        {
          "name": "icon",
          "type": "ReactNode",
          "required": false,
          "description": "自定义搜索图标；缺省使用 Search",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "onClear",
          "type": "() => void",
          "required": false,
          "description": "清空后的额外回调（组件会先调用 onChange(\"\")）",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "onKeyDown",
          "type": "(event: KeyboardEvent<HTMLInputElement>) => void",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "disabled",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "autoFocus",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "size",
          "type": "SearchFieldSize",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": "\"default\""
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "inputRef",
          "type": "RefObject<HTMLInputElement | null>",
          "required": false,
          "description": "需要主动聚焦输入框时由调用方传入；组件内部清空后也复用该引用",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "SectionNavigation",
      "name": "SectionNavigation",
      "exportName": "SectionNavigation",
      "exportKind": "default",
      "modulePath": "src/components/ui/SectionNavigation.tsx",
      "category": "navigation",
      "description": "模块 / 页面级导航（<nav> + aria-current=\"page\"）。",
      "propsTypeName": "SectionNavigationProps",
      "props": [
        {
          "name": "items",
          "type": "readonly SectionNavItem<T>[]",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "activeId",
          "type": "T",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "onSelect",
          "type": "(id: T) => void",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "\"aria-label\"",
          "type": "string",
          "required": true,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "size",
          "type": "\"md\" | \"sm\"",
          "required": false,
          "description": "",
          "values": [
            "md",
            "sm"
          ],
          "control": "select",
          "defaultValue": "\"md\""
        },
        {
          "name": "orientation",
          "type": "SectionNavOrientation",
          "required": false,
          "description": "轨道方向，默认 `horizontal`；所有既有调用方不传即保持原横向行为。",
          "values": null,
          "control": "readonly",
          "defaultValue": "\"horizontal\""
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "SectionTabs",
      "name": "SectionTabs",
      "exportName": "SectionTabs",
      "exportKind": "default",
      "modulePath": "src/components/ui/SectionTabs.tsx",
      "category": "navigation",
      "description": "页面内内容面板切换（WAI-ARIA Tabs，自动激活）。",
      "propsTypeName": "SectionTabsProps",
      "props": [
        {
          "name": "items",
          "type": "readonly SectionTabItem<T>[]",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "activeId",
          "type": "T",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "onChange",
          "type": "(id: T) => void",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "\"aria-label\"",
          "type": "string",
          "required": true,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "idPrefix",
          "type": "string",
          "required": true,
          "description": "稳定 ID 基：tab `${idPrefix}-tab-${id}`，panel `${idPrefix}-panel-${id}`。",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "size",
          "type": "\"md\" | \"sm\"",
          "required": false,
          "description": "",
          "values": [
            "md",
            "sm"
          ],
          "control": "select",
          "defaultValue": "\"md\""
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "Select",
      "name": "Select",
      "exportName": "Select",
      "exportKind": "default",
      "modulePath": "src/components/ui/Select.tsx",
      "category": "basic",
      "description": "单选下拉（Select-Only Combobox 模式）。",
      "propsTypeName": "SelectProps",
      "props": [
        {
          "name": "value",
          "type": "T | \"\" | null | undefined",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "options",
          "type": "ReadonlyArray<SelectOption<T>>",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "onChange",
          "type": "(value: T) => void",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "placeholder",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": "i18n(\"select.placeholder\")"
        },
        {
          "name": "disabled",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "ariaLabel",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "id",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "triggerClassName",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "size",
          "type": "\"sm\" | \"md\"",
          "required": false,
          "description": "",
          "values": [
            "sm",
            "md"
          ],
          "control": "select",
          "defaultValue": "\"md\""
        },
        {
          "name": "align",
          "type": "\"start\" | \"center\" | \"end\" | \"auto\"",
          "required": false,
          "description": "浮层与触发按钮的水平对齐：默认 start（左边缘对齐，向右展开）。",
          "values": [
            "start",
            "center",
            "end",
            "auto"
          ],
          "control": "select",
          "defaultValue": "\"start\""
        },
        {
          "name": "placement",
          "type": "Placement",
          "required": false,
          "description": "显式 placement 覆盖（含上下方向与对齐）；提供后优先于 align",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "block",
          "type": "boolean",
          "required": false,
          "description": "触发按钮宽度策略",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "menuMinWidth",
          "type": "number",
          "required": false,
          "description": "列表目标最小宽度（px）：只在极少数需要额外留白的场景使用。",
          "values": null,
          "control": "number",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "SplitButton",
      "name": "SplitButton",
      "exportName": "SplitButton",
      "exportKind": "default",
      "modulePath": "src/components/ui/SplitButton.tsx",
      "category": "composite",
      "description": "全局「快捷 + 更多菜单」分裂按钮：左侧执行主操作，右侧独立展开菜单。",
      "propsTypeName": "SplitButtonProps",
      "props": [
        {
          "name": "label",
          "type": "string",
          "required": true,
          "description": "左侧快捷按钮文案。",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "icon",
          "type": "ReactNode",
          "required": false,
          "description": "左侧快捷按钮图标；busy 时替换为加载图标。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "onQuickAction",
          "type": "() => void",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "quickAriaLabel",
          "type": "string",
          "required": false,
          "description": "左侧按钮的无障碍名称；缺省用 label。",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "quickTip",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "disabled",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "busy",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "menuItems",
          "type": "ReadonlyArray<DropdownMenuItem>",
          "required": true,
          "description": "右侧菜单项。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "menuAriaLabel",
          "type": "string",
          "required": true,
          "description": "菜单无障碍名称，例如「更多添加方式」。",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "menuLabel",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "menuTip",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "menuPlacement",
          "type": "\"bottom\" | \"bottom-start\" | \"bottom-end\" | \"top\" | \"top-start\" | \"top-end\"",
          "required": false,
          "description": "",
          "values": [
            "bottom",
            "bottom-start",
            "bottom-end",
            "top",
            "top-start",
            "top-end"
          ],
          "control": "select",
          "defaultValue": "\"bottom-start\""
        },
        {
          "name": "menuSide",
          "type": "PopupSide",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "menuAlignment",
          "type": "PopupAlignment",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "menuMinWidth",
          "type": "number",
          "required": false,
          "description": "",
          "values": null,
          "control": "number",
          "defaultValue": null
        },
        {
          "name": "variant",
          "type": "SplitButtonVariant",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": "\"secondary\""
        },
        {
          "name": "size",
          "type": "SplitButtonSize",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": "\"sm\""
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "外层容器附加类；用于页面级宽度/隐藏策略，不改两段的分割外观。",
          "values": null,
          "control": "text",
          "defaultValue": "\"\""
        },
        {
          "name": "labelClassName",
          "type": "string",
          "required": false,
          "description": "左侧文案附加类；页面可在窄容器隐藏文字、只留图标。",
          "values": null,
          "control": "text",
          "defaultValue": "\"\""
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "StatusBadge",
      "name": "StatusBadge",
      "exportName": "StatusBadge",
      "exportKind": "default",
      "modulePath": "src/components/ui/StatusBadge.tsx",
      "category": "feedback",
      "description": "状态徽标（公共组件）：只负责「语义色 + 尺寸 + 图标」的视觉呈现。",
      "propsTypeName": "StatusBadgeProps",
      "props": [
        {
          "name": "tone",
          "type": "StatusTone",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "size",
          "type": "\"sm\" | \"md\"",
          "required": false,
          "description": "",
          "values": [
            "sm",
            "md"
          ],
          "control": "select",
          "defaultValue": "\"md\""
        },
        {
          "name": "icon",
          "type": "ReactNode",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "children",
          "type": "ReactNode",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "dataTip",
          "type": "string",
          "required": false,
          "description": "统一提示气泡内容（使用 data-tip，不用原生 title）",
          "values": null,
          "control": "text",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "Switch",
      "name": "Switch",
      "exportName": "Switch",
      "exportKind": "named",
      "modulePath": "src/components/ui/Toggle.tsx",
      "category": "basic",
      "description": "选择与开关控件。",
      "propsTypeName": "SwitchProps",
      "props": [
        {
          "name": "checked",
          "type": "boolean",
          "required": true,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": null
        },
        {
          "name": "onChange",
          "type": "(checked: boolean) => void",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "label",
          "type": "ReactNode",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "disabled",
          "type": "boolean",
          "required": false,
          "description": "",
          "values": null,
          "control": "switch",
          "defaultValue": "false"
        },
        {
          "name": "id",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "ariaLabel",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "Tooltip",
      "name": "Tooltip",
      "exportName": "Tooltip",
      "exportKind": "default",
      "modulePath": "src/components/ui/Tooltip.tsx",
      "category": "feedback",
      "description": "控件提示（Tooltip）：悬停或键盘聚焦时出现，离开即消失。",
      "propsTypeName": "TooltipProps",
      "props": [
        {
          "name": "content",
          "type": "ReactNode",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "children",
          "type": "ReactNode",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "placement",
          "type": "Placement",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": "\"top\""
        },
        {
          "name": "as",
          "type": "\"span\" | \"div\"",
          "required": false,
          "description": "触发元素",
          "values": [
            "span",
            "div"
          ],
          "control": "select",
          "defaultValue": "\"span\""
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "WorkspacePanel",
      "name": "WorkspacePanel",
      "exportName": "WorkspacePanel",
      "exportKind": "default",
      "modulePath": "src/components/ui/WorkspacePanel.tsx",
      "category": "layout",
      "description": "业务页面面板外壳（2026-11-29，UI 治理 §5.4）。",
      "propsTypeName": "WorkspacePanelProps",
      "props": [
        {
          "name": "title",
          "type": "ReactNode",
          "required": true,
          "description": "面板标题；默认渲染为 h3，可按页面层级调整。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "subtitle",
          "type": "ReactNode",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "actions",
          "type": "ReactNode",
          "required": false,
          "description": "标题栏右侧操作；最多一个视觉主操作。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "toolbar",
          "type": "ReactNode",
          "required": false,
          "description": "标题栏与内容之间的工具栏（搜索 / 筛选 / 视图切换）。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "children",
          "type": "ReactNode",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "state",
          "type": "WorkspacePanelState",
          "required": false,
          "description": "三态；设置后内容区不渲染 children。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "stateContent",
          "type": "ReactNode",
          "required": false,
          "description": "三态内容；未传时使用通用兜底文案。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "titleAs",
          "type": "\"h2\" | \"h3\" | \"h4\"",
          "required": false,
          "description": "",
          "values": [
            "h2",
            "h3",
            "h4"
          ],
          "control": "select",
          "defaultValue": "\"h3\""
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "bodyClassName",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "testId",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    },
    {
      "id": "WorkspaceState",
      "name": "WorkspaceState",
      "exportName": "WorkspaceState",
      "exportKind": "default",
      "modulePath": "src/components/ui/WorkspaceState.tsx",
      "category": "feedback",
      "description": "工作空间状态渲染统一入口（2026-11-28，UI 治理 02 §3）。",
      "propsTypeName": "WorkspaceStateProps",
      "props": [
        {
          "name": "kind",
          "type": "WorkspaceStateKind",
          "required": true,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "title",
          "type": "string",
          "required": true,
          "description": "一句话说明「当前发生什么」。必填：禁止用「暂无内容」兜底所有状态。",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "hint",
          "type": "ReactNode",
          "required": false,
          "description": "为什么为空、缺少什么前置条件；刷新失败时说明展示的是旧数据。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "action",
          "type": "ReactNode",
          "required": false,
          "description": "一个主要下一步动作；没有可执行动作时不要传无效按钮。",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "density",
          "type": "\"block\" | \"inline\"",
          "required": false,
          "description": "行内密度：工具栏 / 卡片内的单行提示；默认块级。",
          "values": [
            "block",
            "inline"
          ],
          "control": "select",
          "defaultValue": "\"block\""
        },
        {
          "name": "icon",
          "type": "ReactNode",
          "required": false,
          "description": "",
          "values": null,
          "control": "readonly",
          "defaultValue": null
        },
        {
          "name": "className",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        },
        {
          "name": "testId",
          "type": "string",
          "required": false,
          "description": "",
          "values": null,
          "control": "text",
          "defaultValue": null
        }
      ],
      "propsExtends": null,
      "parseStatus": "complete",
      "hasJSDoc": true
    }
  ],
  "tokens": [
    {
      "name": "--accent",
      "value": "var(--color-brand)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 556,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--accent-gradient",
      "value": "linear-gradient(135deg, #6366f1 0%, #6366f1 100%)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 560,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--accent-hover",
      "value": "var(--color-brand-hover)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 557,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--accent-soft",
      "value": "var(--color-brand-subtle)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 558,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--accent-text-on",
      "value": "#ffffff",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 559,
      "themes": []
    },
    {
      "name": "--border-strong",
      "value": "#94a3b8",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 800,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--border-subtle",
      "value": "#64748b",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 799,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--btn-danger-face",
      "value": "#b91c1c",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 634,
      "themes": []
    },
    {
      "name": "--btn-danger-face-hover",
      "value": "#991b1b",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 635,
      "themes": []
    },
    {
      "name": "--btn-danger-soft-border",
      "value": "var(--color-error-border)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 638,
      "themes": []
    },
    {
      "name": "--btn-danger-soft-face",
      "value": "var(--color-error-bg)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 637,
      "themes": []
    },
    {
      "name": "--btn-danger-soft-text",
      "value": "var(--color-error)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 639,
      "themes": []
    },
    {
      "name": "--btn-danger-text",
      "value": "#ffffff",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 636,
      "themes": []
    },
    {
      "name": "--btn-disabled-border",
      "value": "var(--color-border-subtle)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 642,
      "themes": []
    },
    {
      "name": "--btn-disabled-face",
      "value": "#182231",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 640,
      "themes": []
    },
    {
      "name": "--btn-disabled-text",
      "value": "var(--color-text-disabled)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 641,
      "themes": []
    },
    {
      "name": "--btn-ghost-text",
      "value": "var(--color-text-secondary)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 632,
      "themes": []
    },
    {
      "name": "--btn-primary-face",
      "value": "#6366f1",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 623,
      "themes": []
    },
    {
      "name": "--btn-primary-face-active",
      "value": "#4f46e5",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 625,
      "themes": []
    },
    {
      "name": "--btn-primary-face-hover",
      "value": "#7c83f7",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 624,
      "themes": []
    },
    {
      "name": "--btn-primary-text",
      "value": "#ffffff",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 626,
      "themes": []
    },
    {
      "name": "--btn-secondary-border",
      "value": "var(--color-border-default)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 629,
      "themes": []
    },
    {
      "name": "--btn-secondary-border-hover",
      "value": "var(--color-border-strong)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 630,
      "themes": []
    },
    {
      "name": "--btn-secondary-face",
      "value": "#1a2537",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 627,
      "themes": []
    },
    {
      "name": "--btn-secondary-face-hover",
      "value": "#1f2c40",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 628,
      "themes": []
    },
    {
      "name": "--btn-secondary-text",
      "value": "#cbd5e1",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 631,
      "themes": []
    },
    {
      "name": "--c-accent",
      "value": "var(--color-brand)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 759,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--c-accent-deep",
      "value": "#6366f1",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 760,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"clear\""
      ]
    },
    {
      "name": "--c-danger",
      "value": "var(--color-error)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 761,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--cap-accent-soft",
      "value": "var(--color-brand-subtle)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 723,
      "themes": []
    },
    {
      "name": "--cap-card-face",
      "value": "#1b2638",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 704,
      "themes": []
    },
    {
      "name": "--cap-card-face-hover",
      "value": "#1f2c40",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 705,
      "themes": []
    },
    {
      "name": "--cap-chip-face",
      "value": "#1e293b",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 714,
      "themes": []
    },
    {
      "name": "--cap-chip-face-hover",
      "value": "#263449",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 715,
      "themes": []
    },
    {
      "name": "--cap-ind-hot",
      "value": "rgba(165, 180, 252, 0.42)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 712,
      "themes": []
    },
    {
      "name": "--cap-orb-face",
      "value": "#6366f1",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 698,
      "themes": []
    },
    {
      "name": "--cap-orb-glyph",
      "value": "#ffffff",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 699,
      "themes": []
    },
    {
      "name": "--cap-orb-quiet",
      "value": "#1e293b",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 700,
      "themes": []
    },
    {
      "name": "--cap-panel-base",
      "value": "#161f2e",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 703,
      "themes": []
    },
    {
      "name": "--cap-seg-active",
      "value": "#263449",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 717,
      "themes": []
    },
    {
      "name": "--cap-seg-face",
      "value": "#1e293b",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 716,
      "themes": []
    },
    {
      "name": "--cap-tile-face",
      "value": "#1b2638",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 718,
      "themes": []
    },
    {
      "name": "--cap-track",
      "value": "#334155",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 722,
      "themes": []
    },
    {
      "name": "--capsule-face",
      "value": "#162032",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 682,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--clip-card-face",
      "value": "#1b2638",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 738,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"  data-theme=\"dark\"",
        "data-preset=\"clear\"  data-theme=\"light\""
      ]
    },
    {
      "name": "--clip-detail-face",
      "value": "#162032",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 737,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--clip-lightbox-scrim",
      "value": "rgba(2, 4, 10, 0.92)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 750,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--color-bg-active",
      "value": "#263449",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 503,
      "themes": []
    },
    {
      "name": "--color-bg-app",
      "value": "#0f172a",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 497,
      "themes": []
    },
    {
      "name": "--color-bg-disabled",
      "value": "#182231",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 505,
      "themes": []
    },
    {
      "name": "--color-bg-elevated",
      "value": "#1b2638",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 501,
      "themes": []
    },
    {
      "name": "--color-bg-hover",
      "value": "#1e293b",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 502,
      "themes": []
    },
    {
      "name": "--color-bg-inverse",
      "value": "#e2e8f0",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 506,
      "themes": []
    },
    {
      "name": "--color-bg-selected",
      "value": "rgba(99, 102, 241, 0.18)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 504,
      "themes": []
    },
    {
      "name": "--color-bg-sidebar",
      "value": "#0b1220",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 498,
      "themes": []
    },
    {
      "name": "--color-bg-surface",
      "value": "#162032",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 499,
      "themes": []
    },
    {
      "name": "--color-bg-surface-secondary",
      "value": "#111c2e",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 500,
      "themes": []
    },
    {
      "name": "--color-border-default",
      "value": "#64748b",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 796,
      "themes": []
    },
    {
      "name": "--color-border-focus",
      "value": "#818cf8",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 517,
      "themes": []
    },
    {
      "name": "--color-border-strong",
      "value": "#94a3b8",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 797,
      "themes": []
    },
    {
      "name": "--color-border-subtle",
      "value": "#475569",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 798,
      "themes": []
    },
    {
      "name": "--color-brand",
      "value": "#818cf8",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 519,
      "themes": []
    },
    {
      "name": "--color-brand-active",
      "value": "#c7d2fe",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 521,
      "themes": []
    },
    {
      "name": "--color-brand-hover",
      "value": "#a5b4fc",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 520,
      "themes": []
    },
    {
      "name": "--color-brand-subtle",
      "value": "rgba(99, 102, 241, 0.16)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 522,
      "themes": []
    },
    {
      "name": "--color-brand-text",
      "value": "#c7d2fe",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 523,
      "themes": []
    },
    {
      "name": "--color-chip-bg",
      "value": "#1e293b",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 649,
      "themes": []
    },
    {
      "name": "--color-chip-border",
      "value": "var(--color-border-default)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 651,
      "themes": []
    },
    {
      "name": "--color-chip-text",
      "value": "var(--color-text-secondary)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 650,
      "themes": []
    },
    {
      "name": "--color-error",
      "value": "#f87171",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 531,
      "themes": []
    },
    {
      "name": "--color-error-bg",
      "value": "rgba(239, 68, 68, 0.12)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 532,
      "themes": []
    },
    {
      "name": "--color-error-border",
      "value": "rgba(248, 113, 113, 0.28)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 533,
      "themes": []
    },
    {
      "name": "--color-info",
      "value": "#60a5fa",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 534,
      "themes": []
    },
    {
      "name": "--color-info-bg",
      "value": "rgba(59, 130, 246, 0.12)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 535,
      "themes": []
    },
    {
      "name": "--color-info-border",
      "value": "rgba(96, 165, 250, 0.28)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 536,
      "themes": []
    },
    {
      "name": "--color-neutral",
      "value": "#94a3b8",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 537,
      "themes": []
    },
    {
      "name": "--color-neutral-bg",
      "value": "#1e293b",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 538,
      "themes": []
    },
    {
      "name": "--color-neutral-border",
      "value": "#334155",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 539,
      "themes": []
    },
    {
      "name": "--color-success",
      "value": "#4ade80",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 525,
      "themes": []
    },
    {
      "name": "--color-success-bg",
      "value": "rgba(34, 197, 94, 0.12)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 526,
      "themes": []
    },
    {
      "name": "--color-success-border",
      "value": "rgba(74, 222, 128, 0.28)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 527,
      "themes": []
    },
    {
      "name": "--color-text-disabled",
      "value": "#5f6d80",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 511,
      "themes": []
    },
    {
      "name": "--color-text-inverse",
      "value": "#0f172a",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 512,
      "themes": []
    },
    {
      "name": "--color-text-muted",
      "value": "#cbd5e1",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 795,
      "themes": []
    },
    {
      "name": "--color-text-primary",
      "value": "#ffffff",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 793,
      "themes": []
    },
    {
      "name": "--color-text-secondary",
      "value": "#e2e8f0",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 794,
      "themes": []
    },
    {
      "name": "--color-warning",
      "value": "#fbbf24",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 528,
      "themes": []
    },
    {
      "name": "--color-warning-bg",
      "value": "rgba(245, 158, 11, 0.12)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 529,
      "themes": []
    },
    {
      "name": "--color-warning-border",
      "value": "rgba(251, 191, 36, 0.28)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 530,
      "themes": []
    },
    {
      "name": "--control-face",
      "value": "#1a2537",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 602,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"  data-theme=\"dark\"",
        "data-theme=\"dark\"  data-preset"
      ]
    },
    {
      "name": "--dialog-border",
      "value": "var(--color-border-strong)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 678,
      "themes": []
    },
    {
      "name": "--dialog-scrim",
      "value": "rgba(2, 6, 23, 0.52)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 680,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--divider",
      "value": "#64748b",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 801,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--ds-amber-200",
      "value": "#fde68a",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 59,
      "themes": []
    },
    {
      "name": "--ds-amber-400",
      "value": "#fbbf24",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 62,
      "themes": []
    },
    {
      "name": "--ds-amber-50",
      "value": "#fffbeb",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 58,
      "themes": []
    },
    {
      "name": "--ds-amber-600",
      "value": "#d97706",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 60,
      "themes": []
    },
    {
      "name": "--ds-amber-700",
      "value": "#b45309",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 61,
      "themes": []
    },
    {
      "name": "--ds-blue-200",
      "value": "#bfdbfe",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 74,
      "themes": []
    },
    {
      "name": "--ds-blue-400",
      "value": "#60a5fa",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 77,
      "themes": []
    },
    {
      "name": "--ds-blue-50",
      "value": "#eff6ff",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 73,
      "themes": []
    },
    {
      "name": "--ds-blue-600",
      "value": "#2563eb",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 75,
      "themes": []
    },
    {
      "name": "--ds-blue-700",
      "value": "#1d4ed8",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 76,
      "themes": []
    },
    {
      "name": "--ds-green-200",
      "value": "#bbf7d0",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 52,
      "themes": []
    },
    {
      "name": "--ds-green-400",
      "value": "#4ade80",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 56,
      "themes": []
    },
    {
      "name": "--ds-green-50",
      "value": "#f0fdf4",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 51,
      "themes": []
    },
    {
      "name": "--ds-green-500",
      "value": "#22c55e",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 53,
      "themes": []
    },
    {
      "name": "--ds-green-600",
      "value": "#16a34a",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 54,
      "themes": []
    },
    {
      "name": "--ds-green-700",
      "value": "#15803d",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 55,
      "themes": []
    },
    {
      "name": "--ds-indigo-100",
      "value": "#e0e7ff",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 41,
      "themes": []
    },
    {
      "name": "--ds-indigo-200",
      "value": "#c7d2fe",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 42,
      "themes": []
    },
    {
      "name": "--ds-indigo-300",
      "value": "#a5b4fc",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 43,
      "themes": []
    },
    {
      "name": "--ds-indigo-400",
      "value": "#818cf8",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 44,
      "themes": []
    },
    {
      "name": "--ds-indigo-50",
      "value": "#eef2ff",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 40,
      "themes": []
    },
    {
      "name": "--ds-indigo-500",
      "value": "#6366f1",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 45,
      "themes": []
    },
    {
      "name": "--ds-indigo-600",
      "value": "#4f46e5",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 46,
      "themes": []
    },
    {
      "name": "--ds-indigo-700",
      "value": "#4338ca",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 47,
      "themes": []
    },
    {
      "name": "--ds-indigo-800",
      "value": "#3730a3",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 48,
      "themes": []
    },
    {
      "name": "--ds-indigo-900",
      "value": "#312e81",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 49,
      "themes": []
    },
    {
      "name": "--ds-orange-400",
      "value": "#fb923c",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 63,
      "themes": []
    },
    {
      "name": "--ds-orange-500",
      "value": "#f97316",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 64,
      "themes": []
    },
    {
      "name": "--ds-purple-50",
      "value": "#f5f3ff",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 79,
      "themes": []
    },
    {
      "name": "--ds-purple-600",
      "value": "#7c3aed",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 80,
      "themes": []
    },
    {
      "name": "--ds-purple-700",
      "value": "#6d28d9",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 81,
      "themes": []
    },
    {
      "name": "--ds-red-200",
      "value": "#fecaca",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 67,
      "themes": []
    },
    {
      "name": "--ds-red-400",
      "value": "#f87171",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 71,
      "themes": []
    },
    {
      "name": "--ds-red-50",
      "value": "#fef2f2",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 66,
      "themes": []
    },
    {
      "name": "--ds-red-600",
      "value": "#dc2626",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 68,
      "themes": []
    },
    {
      "name": "--ds-red-700",
      "value": "#b91c1c",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 69,
      "themes": []
    },
    {
      "name": "--ds-red-800",
      "value": "#991b1b",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 70,
      "themes": []
    },
    {
      "name": "--ds-slate-100",
      "value": "#f1f5f9",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 29,
      "themes": []
    },
    {
      "name": "--ds-slate-200",
      "value": "#e2e8f0",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 30,
      "themes": []
    },
    {
      "name": "--ds-slate-300",
      "value": "#cbd5e1",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 31,
      "themes": []
    },
    {
      "name": "--ds-slate-400",
      "value": "#94a3b8",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 32,
      "themes": []
    },
    {
      "name": "--ds-slate-50",
      "value": "#f8fafc",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 28,
      "themes": []
    },
    {
      "name": "--ds-slate-500",
      "value": "#64748b",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 33,
      "themes": []
    },
    {
      "name": "--ds-slate-600",
      "value": "#475569",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 34,
      "themes": []
    },
    {
      "name": "--ds-slate-700",
      "value": "#334155",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 35,
      "themes": []
    },
    {
      "name": "--ds-slate-800",
      "value": "#1e293b",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 36,
      "themes": []
    },
    {
      "name": "--ds-slate-900",
      "value": "#0f172a",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 37,
      "themes": []
    },
    {
      "name": "--ds-slate-950",
      "value": "#020617",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 38,
      "themes": []
    },
    {
      "name": "--field-bg",
      "value": "#101b2a",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 614,
      "themes": []
    },
    {
      "name": "--field-border",
      "value": "#94a3b8",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 802,
      "themes": []
    },
    {
      "name": "--field-border-focus",
      "value": "var(--color-brand)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 617,
      "themes": []
    },
    {
      "name": "--field-border-hover",
      "value": "var(--color-border-strong)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 616,
      "themes": []
    },
    {
      "name": "--field-disabled-bg",
      "value": "var(--color-bg-disabled)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 619,
      "themes": []
    },
    {
      "name": "--field-disabled-border",
      "value": "var(--color-border-subtle)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 621,
      "themes": []
    },
    {
      "name": "--field-disabled-text",
      "value": "var(--color-text-disabled)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 620,
      "themes": []
    },
    {
      "name": "--field-placeholder",
      "value": "#7c8aa0",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 618,
      "themes": []
    },
    {
      "name": "--glass-tint",
      "value": "rgba(22, 32, 50, 0.92)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 547,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"clear\""
      ]
    },
    {
      "name": "--icon-accent",
      "value": "var(--color-brand)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 561,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--icon-violet",
      "value": "#c4b5fd",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 562,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--icon-warn",
      "value": "#fb923c",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 563,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--input-caret-color",
      "value": "var(--color-brand)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 762,
      "themes": []
    },
    {
      "name": "--menu-active-text",
      "value": "var(--color-brand-text)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 670,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--menu-border",
      "value": "var(--color-border-default)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 665,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--menu-danger",
      "value": "var(--color-error)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 673,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--menu-danger-hover",
      "value": "var(--color-error-bg)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 674,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--menu-face",
      "value": "#161f2e",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 664,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--menu-text",
      "value": "var(--color-text-primary)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 671,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--menu-text-dim",
      "value": "var(--color-text-muted)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 672,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--orb-cool-tone",
      "value": "#818cf8",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 756,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--orb-warm-tone",
      "value": "#a78bfa",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 757,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--pill-active-face",
      "value": "#263449",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 645,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--pill-active-text",
      "value": "var(--color-text-primary)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 647,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--pill-face",
      "value": "#1e293b",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 644,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--pill-soft-active-face",
      "value": "#263449",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 648,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--rail-active-text",
      "value": "var(--color-brand-text)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 657,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--rail-add-border",
      "value": "var(--color-border-default)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 661,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--rail-bg",
      "value": "var(--color-bg-sidebar)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 653,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--snap-alert-ring-failed",
      "value": "rgba(248, 113, 113, 0.55)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 734,
      "themes": []
    },
    {
      "name": "--snap-alert-ring-waiting",
      "value": "rgba(251, 146, 60, 0.55)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 735,
      "themes": []
    },
    {
      "name": "--snap-capsule-border",
      "value": "var(--color-border-default)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 726,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--snap-capsule-face",
      "value": "#162032",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 725,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--snap-capsule-text",
      "value": "var(--color-text-secondary)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 727,
      "themes": []
    },
    {
      "name": "--snap-feedback-bg",
      "value": "#161f2e",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 730,
      "themes": [
        "data-preset"
      ]
    },
    {
      "name": "--snap-feedback-border",
      "value": "var(--color-border-default)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 731,
      "themes": []
    },
    {
      "name": "--snap-feedback-text",
      "value": "var(--color-brand)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 732,
      "themes": []
    },
    {
      "name": "--status-danger",
      "value": "var(--color-error)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 569,
      "themes": []
    },
    {
      "name": "--status-danger-border",
      "value": "var(--color-error-border)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 578,
      "themes": []
    },
    {
      "name": "--status-danger-soft",
      "value": "var(--color-error-bg)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 577,
      "themes": []
    },
    {
      "name": "--status-success",
      "value": "var(--color-success)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 567,
      "themes": []
    },
    {
      "name": "--status-success-soft",
      "value": "var(--color-success-bg)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 573,
      "themes": []
    },
    {
      "name": "--status-waiting",
      "value": "#fdba74",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 566,
      "themes": []
    },
    {
      "name": "--status-warning",
      "value": "var(--color-warning)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 570,
      "themes": []
    },
    {
      "name": "--status-warning-border",
      "value": "var(--color-warning-border)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 576,
      "themes": []
    },
    {
      "name": "--status-warning-soft",
      "value": "var(--color-warning-bg)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 575,
      "themes": []
    },
    {
      "name": "--surface-base",
      "value": "var(--color-bg-app)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 541,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"clear\""
      ]
    },
    {
      "name": "--surface-hover",
      "value": "var(--color-bg-hover)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 544,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--surface-overlay",
      "value": "var(--color-bg-elevated)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 543,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--surface-raised",
      "value": "var(--color-bg-surface)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 542,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"clear\""
      ]
    },
    {
      "name": "--surface-sunken",
      "value": "var(--color-bg-surface-secondary)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 546,
      "themes": []
    },
    {
      "name": "--text-primary",
      "value": "var(--color-text-primary)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 553,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--text-secondary",
      "value": "var(--color-text-secondary)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 554,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--text-tertiary",
      "value": "var(--color-text-muted)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 555,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--window-border",
      "value": "#243144",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 550,
      "themes": []
    },
    {
      "name": "--window-fill",
      "value": "linear-gradient(180deg, #0f1826 0%, #0d1522 58%, #0a1220 100%)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 767,
      "themes": [
        "data-preset=\"clear\"  data-material=\"solid\"",
        "data-preset=\"clear\"  data-theme=\"dark\"  data-material=\"solid\"",
        "data-preset=\"frosted\"  data-material=\"solid\"",
        "data-preset=\"frosted\"  data-theme=\"dark\"  data-material=\"solid\""
      ]
    },
    {
      "name": "--wing-badge-ring",
      "value": "#162032",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 692,
      "themes": []
    },
    {
      "name": "--wing-far",
      "value": "#1e293b",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 685,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--wing-mid",
      "value": "#1e293b",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 684,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--wing-near",
      "value": "#1e293b",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 683,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--wing-panel-base",
      "value": "#161f2e",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 694,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--wing-panel-border",
      "value": "var(--color-border-default)",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 695,
      "themes": []
    },
    {
      "name": "--wing-panel-face",
      "value": "#161f2e",
      "category": "color",
      "source": "src/styles-tokens.css",
      "line": 693,
      "themes": []
    },
    {
      "name": "--font-size-10",
      "value": "10px",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 108,
      "themes": []
    },
    {
      "name": "--font-size-10-5",
      "value": "10.5px",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 109,
      "themes": []
    },
    {
      "name": "--font-size-11-5",
      "value": "11.5px",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 110,
      "themes": []
    },
    {
      "name": "--font-size-12-5",
      "value": "12.5px",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 111,
      "themes": []
    },
    {
      "name": "--font-size-body",
      "value": "14px",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 98,
      "themes": []
    },
    {
      "name": "--font-size-caption",
      "value": "12px",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 102,
      "themes": []
    },
    {
      "name": "--font-size-card-title",
      "value": "15px",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 95,
      "themes": []
    },
    {
      "name": "--font-size-micro",
      "value": "11px",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 104,
      "themes": []
    },
    {
      "name": "--font-size-page-title",
      "value": "24px",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 89,
      "themes": []
    },
    {
      "name": "--font-size-secondary",
      "value": "13px",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 100,
      "themes": []
    },
    {
      "name": "--font-size-section-title",
      "value": "18px",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 92,
      "themes": []
    },
    {
      "name": "--font-weight-card-title",
      "value": "600",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 97,
      "themes": []
    },
    {
      "name": "--font-weight-medium",
      "value": "500",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 113,
      "themes": []
    },
    {
      "name": "--font-weight-page-title",
      "value": "650",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 91,
      "themes": []
    },
    {
      "name": "--font-weight-regular",
      "value": "400",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 112,
      "themes": []
    },
    {
      "name": "--font-weight-section-title",
      "value": "600",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 94,
      "themes": []
    },
    {
      "name": "--font-weight-semibold",
      "value": "600",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 114,
      "themes": []
    },
    {
      "name": "--line-height-body",
      "value": "1.55",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 99,
      "themes": []
    },
    {
      "name": "--line-height-caption",
      "value": "1.45",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 103,
      "themes": []
    },
    {
      "name": "--line-height-card-title",
      "value": "1.4",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 96,
      "themes": []
    },
    {
      "name": "--line-height-page-title",
      "value": "1.28",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 90,
      "themes": []
    },
    {
      "name": "--line-height-secondary",
      "value": "1.5",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 101,
      "themes": []
    },
    {
      "name": "--line-height-section-title",
      "value": "1.4",
      "category": "typography",
      "source": "src/styles-tokens.css",
      "line": 93,
      "themes": []
    },
    {
      "name": "--card-gap",
      "value": "16px",
      "category": "spacing",
      "source": "src/styles-tokens.css",
      "line": 135,
      "themes": []
    },
    {
      "name": "--card-pad-x",
      "value": "18px",
      "category": "spacing",
      "source": "src/styles-tokens.css",
      "line": 133,
      "themes": []
    },
    {
      "name": "--card-pad-y",
      "value": "16px",
      "category": "spacing",
      "source": "src/styles-tokens.css",
      "line": 134,
      "themes": []
    },
    {
      "name": "--inset-face",
      "value": "#101b2a",
      "category": "spacing",
      "source": "src/styles-tokens.css",
      "line": 608,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--page-pad-x",
      "value": "20px",
      "category": "spacing",
      "source": "src/styles-tokens.css",
      "line": 131,
      "themes": []
    },
    {
      "name": "--page-pad-y",
      "value": "16px",
      "category": "spacing",
      "source": "src/styles-tokens.css",
      "line": 132,
      "themes": []
    },
    {
      "name": "--space-1",
      "value": "4px",
      "category": "spacing",
      "source": "src/styles-tokens.css",
      "line": 117,
      "themes": []
    },
    {
      "name": "--space-1-5",
      "value": "6px",
      "category": "spacing",
      "source": "src/styles-tokens.css",
      "line": 128,
      "themes": []
    },
    {
      "name": "--space-2",
      "value": "8px",
      "category": "spacing",
      "source": "src/styles-tokens.css",
      "line": 118,
      "themes": []
    },
    {
      "name": "--space-2-5",
      "value": "10px",
      "category": "spacing",
      "source": "src/styles-tokens.css",
      "line": 129,
      "themes": []
    },
    {
      "name": "--space-3",
      "value": "12px",
      "category": "spacing",
      "source": "src/styles-tokens.css",
      "line": 119,
      "themes": []
    },
    {
      "name": "--space-3-5",
      "value": "14px",
      "category": "spacing",
      "source": "src/styles-tokens.css",
      "line": 130,
      "themes": []
    },
    {
      "name": "--space-4",
      "value": "16px",
      "category": "spacing",
      "source": "src/styles-tokens.css",
      "line": 120,
      "themes": []
    },
    {
      "name": "--space-5",
      "value": "20px",
      "category": "spacing",
      "source": "src/styles-tokens.css",
      "line": 121,
      "themes": []
    },
    {
      "name": "--space-6",
      "value": "24px",
      "category": "spacing",
      "source": "src/styles-tokens.css",
      "line": 122,
      "themes": []
    },
    {
      "name": "--space-7",
      "value": "28px",
      "category": "spacing",
      "source": "src/styles-tokens.css",
      "line": 123,
      "themes": []
    },
    {
      "name": "--space-8",
      "value": "32px",
      "category": "spacing",
      "source": "src/styles-tokens.css",
      "line": 124,
      "themes": []
    },
    {
      "name": "--menu-radius",
      "value": "10px",
      "category": "radius",
      "source": "src/styles-tokens.css",
      "line": 156,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"clear\""
      ]
    },
    {
      "name": "--radius-2xl",
      "value": "16px",
      "category": "radius",
      "source": "src/styles-tokens.css",
      "line": 144,
      "themes": []
    },
    {
      "name": "--radius-4",
      "value": "4px",
      "category": "radius",
      "source": "src/styles-tokens.css",
      "line": 147,
      "themes": []
    },
    {
      "name": "--radius-5",
      "value": "5px",
      "category": "radius",
      "source": "src/styles-tokens.css",
      "line": 148,
      "themes": []
    },
    {
      "name": "--radius-7",
      "value": "7px",
      "category": "radius",
      "source": "src/styles-tokens.css",
      "line": 149,
      "themes": []
    },
    {
      "name": "--radius-9",
      "value": "9px",
      "category": "radius",
      "source": "src/styles-tokens.css",
      "line": 150,
      "themes": []
    },
    {
      "name": "--radius-card",
      "value": "12px",
      "category": "radius",
      "source": "src/styles-tokens.css",
      "line": 152,
      "themes": []
    },
    {
      "name": "--radius-control",
      "value": "8px",
      "category": "radius",
      "source": "src/styles-tokens.css",
      "line": 151,
      "themes": []
    },
    {
      "name": "--radius-dialog",
      "value": "12px",
      "category": "radius",
      "source": "src/styles-tokens.css",
      "line": 155,
      "themes": []
    },
    {
      "name": "--radius-lg",
      "value": "12px",
      "category": "radius",
      "source": "src/styles-tokens.css",
      "line": 142,
      "themes": []
    },
    {
      "name": "--radius-md",
      "value": "10px",
      "category": "radius",
      "source": "src/styles-tokens.css",
      "line": 141,
      "themes": []
    },
    {
      "name": "--radius-sm",
      "value": "8px",
      "category": "radius",
      "source": "src/styles-tokens.css",
      "line": 140,
      "themes": []
    },
    {
      "name": "--radius-xl",
      "value": "14px",
      "category": "radius",
      "source": "src/styles-tokens.css",
      "line": 143,
      "themes": []
    },
    {
      "name": "--radius-xs",
      "value": "6px",
      "category": "radius",
      "source": "src/styles-tokens.css",
      "line": 139,
      "themes": []
    },
    {
      "name": "--cap-card-shadow",
      "value": "0 0 0 1px var(--color-border-default)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 706,
      "themes": []
    },
    {
      "name": "--cap-panel-shadow",
      "value": "var(--elev-3)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 411,
      "themes": []
    },
    {
      "name": "--cap-shadow-soft",
      "value": "0 1px 2px rgba(0, 0, 0, 0.28)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 724,
      "themes": []
    },
    {
      "name": "--cap-tile-shadow",
      "value": "none",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 720,
      "themes": []
    },
    {
      "name": "--card-shadow",
      "value": "0 0 0 1px var(--color-border-default)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 597,
      "themes": [
        "data-theme=\"dark\"  data-preset"
      ]
    },
    {
      "name": "--clip-card-shadow",
      "value": "0 0 0 1px var(--color-border-default)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 741,
      "themes": []
    },
    {
      "name": "--clip-card-shadow-press",
      "value": "0 0 0 1px var(--color-brand)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 744,
      "themes": []
    },
    {
      "name": "--clip-chip-shadow",
      "value": "0 0 0 1px var(--color-border-default)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 745,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--clip-icon-shadow-hover",
      "value": "none",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 747,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--clip-thumb-shadow",
      "value": "none",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 749,
      "themes": []
    },
    {
      "name": "--control-shadow",
      "value": "0 0 0 1px var(--color-border-default)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 603,
      "themes": [
        "data-theme=\"dark\"  data-preset"
      ]
    },
    {
      "name": "--control-shadow-hover",
      "value": "0 0 0 1px var(--color-border-strong)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 604,
      "themes": []
    },
    {
      "name": "--control-shadow-press",
      "value": "0 0 0 1px var(--color-brand)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 605,
      "themes": []
    },
    {
      "name": "--dialog-shadow",
      "value": "0 6px 20px rgba(0, 0, 0, 0.34), 0 2px 4px rgba(0, 0, 0, 0.24)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 679,
      "themes": [
        "data-preset"
      ]
    },
    {
      "name": "--inset-shadow",
      "value": "0 0 0 1px var(--color-border-default)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 609,
      "themes": [
        "data-theme=\"dark\"  data-preset"
      ]
    },
    {
      "name": "--inset-shadow-hover",
      "value": "0 0 0 1px var(--color-border-strong)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 611,
      "themes": [
        "data-theme=\"dark\"  data-preset"
      ]
    },
    {
      "name": "--inset-shadow-sm",
      "value": "0 0 0 1px var(--color-border-subtle)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 610,
      "themes": [
        "data-theme=\"dark\"  data-preset"
      ]
    },
    {
      "name": "--orb-shadow",
      "value": "0 0 0 1px rgba(255, 255, 255, 0.14)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 754,
      "themes": [
        "data-preset=\"dream-gradient\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--pill-active-shadow",
      "value": "0 0 0 1px var(--color-border-strong)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 646,
      "themes": []
    },
    {
      "name": "--rail-active-shadow",
      "value": "none",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 658,
      "themes": [
        "data-theme=\"dark\"  data-preset"
      ]
    },
    {
      "name": "--rail-add-shadow",
      "value": "none",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 662,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--shadow-overlay",
      "value": "var(--elev-3)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 593,
      "themes": []
    },
    {
      "name": "--shadow-raised",
      "value": "var(--elev-1)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 594,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"clear\""
      ]
    },
    {
      "name": "--window-shadow-maximized",
      "value": "none",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 592,
      "themes": []
    },
    {
      "name": "--wing-panel-shadow",
      "value": "0 0 0 1px var(--color-border-default), var(--elev-3)",
      "category": "shadow",
      "source": "src/styles-tokens.css",
      "line": 697,
      "themes": []
    },
    {
      "name": "--badge-ring",
      "value": "var(--color-bg-surface)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 552,
      "themes": [
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--btn-ghost-face-hover",
      "value": "var(--color-bg-hover)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 633,
      "themes": []
    },
    {
      "name": "--btn-height",
      "value": "32px",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 327,
      "themes": []
    },
    {
      "name": "--btn-height-lg",
      "value": "36px",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 329,
      "themes": []
    },
    {
      "name": "--btn-height-sm",
      "value": "28px",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 328,
      "themes": []
    },
    {
      "name": "--c-ink",
      "value": "var(--color-text-primary)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 758,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"clear\""
      ]
    },
    {
      "name": "--cap-divider",
      "value": "var(--color-border-default)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 721,
      "themes": []
    },
    {
      "name": "--cap-ind-active",
      "value": "var(--color-brand)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 713,
      "themes": []
    },
    {
      "name": "--cap-orb-inner",
      "value": "none",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 405,
      "themes": []
    },
    {
      "name": "--cap-orb-quiet-glyph",
      "value": "var(--color-brand-text)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 701,
      "themes": []
    },
    {
      "name": "--cap-orb-quiet-inner",
      "value": "none",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 408,
      "themes": []
    },
    {
      "name": "--cap-panel-inner",
      "value": "none",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 410,
      "themes": []
    },
    {
      "name": "--cap-panel-ring",
      "value": "0 0 0 1px var(--color-border-default)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 702,
      "themes": []
    },
    {
      "name": "--cap-tab-edge",
      "value": "transparent",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 420,
      "themes": []
    },
    {
      "name": "--cap-tab-edge-hover",
      "value": "transparent",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 421,
      "themes": []
    },
    {
      "name": "--cap-tab-face",
      "value": "transparent",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 707,
      "themes": []
    },
    {
      "name": "--cap-tab-face-hover",
      "value": "var(--color-bg-hover)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 708,
      "themes": []
    },
    {
      "name": "--cap-tab-focus",
      "value": "var(--color-brand)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 711,
      "themes": []
    },
    {
      "name": "--cap-tab-ring",
      "value": "var(--color-border-strong)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 709,
      "themes": []
    },
    {
      "name": "--cap-tab-ring-hover",
      "value": "var(--color-brand)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 710,
      "themes": []
    },
    {
      "name": "--cap-tile-ring",
      "value": "0 0 0 1px var(--color-border-default)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 719,
      "themes": []
    },
    {
      "name": "--card-face",
      "value": "var(--color-bg-surface)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 596,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"  data-theme=\"dark\"",
        "data-preset=\"clear\"  data-material=\"solid\""
      ]
    },
    {
      "name": "--clip-card-edge",
      "value": "var(--color-border-default)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 740,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--clip-card-sheen",
      "value": "none",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 739,
      "themes": []
    },
    {
      "name": "--clip-chip-sheen",
      "value": "none",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 746,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--clip-thumb-edge",
      "value": "var(--color-border-default)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 748,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--control-height",
      "value": "32px",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 136,
      "themes": []
    },
    {
      "name": "--decor",
      "value": "radial-gradient(120% 80% at 10% -16%, rgba(56, 132, 255, 0.06), transparent 62%)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 768,
      "themes": []
    },
    {
      "name": "--decor-opacity",
      "value": "0.8",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 588,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--dialog-face",
      "value": "var(--color-bg-elevated)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 677,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--elev-1",
      "value": "0 1px 2px rgba(15, 23, 42, 0.04)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 158,
      "themes": []
    },
    {
      "name": "--elev-2",
      "value": "0 2px 8px -5px rgba(15, 23, 42, 0.10)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 159,
      "themes": []
    },
    {
      "name": "--elev-3",
      "value": "0 12px 28px -16px rgba(15, 23, 42, 0.18)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 160,
      "themes": []
    },
    {
      "name": "--elev-4",
      "value": "0 24px 56px -24px rgba(15, 23, 42, 0.24)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 161,
      "themes": []
    },
    {
      "name": "--header-wash",
      "value": "none",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 586,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--menu-active-face",
      "value": "var(--color-bg-selected)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 669,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--menu-edge",
      "value": "none",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 360,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--menu-highlight",
      "value": "none",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 361,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--menu-hover",
      "value": "var(--color-bg-hover)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 668,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--menu-ring",
      "value": "none",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 359,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--orb-face",
      "value": "transparent",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 753,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--orb-gradient",
      "value": "linear-gradient(135deg, #7c83f7 0%, #a78bfa 100%)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 752,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--orb-spec",
      "value": "transparent",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 755,
      "themes": [
        "data-theme=\"dark\"  .brand-orb::before"
      ]
    },
    {
      "name": "--p0",
      "value": "var(--color-error)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 579,
      "themes": []
    },
    {
      "name": "--p1",
      "value": "var(--color-warning)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 580,
      "themes": []
    },
    {
      "name": "--p2",
      "value": "var(--color-info)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 581,
      "themes": []
    },
    {
      "name": "--p3",
      "value": "var(--color-neutral)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 582,
      "themes": []
    },
    {
      "name": "--rail-active-bar",
      "value": "var(--color-brand)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 659,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--rail-active-face",
      "value": "var(--color-bg-selected)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 656,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"liquid-glass\"  data-theme=\"light\"  data-glass-render=\"css\"",
        "data-preset=\"clear\"  data-material=\"solid\""
      ]
    },
    {
      "name": "--rail-add-face",
      "value": "transparent",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 660,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--rail-divider",
      "value": "var(--color-border-default)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 654,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--rail-hover-face",
      "value": "var(--color-bg-surface)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 655,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--rail-w",
      "value": "62px",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 342,
      "themes": []
    },
    {
      "name": "--shell-wall",
      "value": "none",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 589,
      "themes": []
    },
    {
      "name": "--snap-capsule-num",
      "value": "var(--color-text-primary)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 728,
      "themes": []
    },
    {
      "name": "--snap-dock-line",
      "value": "var(--color-brand)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 733,
      "themes": []
    },
    {
      "name": "--snap-hint-band",
      "value": "var(--color-brand)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 729,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"dream-gradient\"  data-theme=\"dark\"",
        "data-preset=\"clear\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--status-disconnected",
      "value": "var(--color-neutral)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 571,
      "themes": []
    },
    {
      "name": "--status-error",
      "value": "var(--color-error)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 568,
      "themes": []
    },
    {
      "name": "--status-error-soft",
      "value": "var(--color-error-bg)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 574,
      "themes": []
    },
    {
      "name": "--status-ok",
      "value": "var(--color-success)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 572,
      "themes": []
    },
    {
      "name": "--status-running",
      "value": "var(--color-info)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 565,
      "themes": []
    },
    {
      "name": "--task-flow",
      "value": "none",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 600,
      "themes": [
        "data-theme=\"dark\"  data-preset",
        "data-preset=\"clear\"  data-theme=\"light\"",
        "data-preset=\"clear\"  data-theme=\"dark\""
      ]
    },
    {
      "name": "--window-edge",
      "value": "0 0 0 1px var(--window-border)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 585,
      "themes": []
    },
    {
      "name": "--wing-active",
      "value": "var(--color-bg-selected)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 688,
      "themes": []
    },
    {
      "name": "--wing-active-inner",
      "value": "transparent",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 392,
      "themes": []
    },
    {
      "name": "--wing-badge",
      "value": "var(--color-brand)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 691,
      "themes": []
    },
    {
      "name": "--wing-collapse",
      "value": "var(--color-text-secondary)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 690,
      "themes": []
    },
    {
      "name": "--wing-divider",
      "value": "var(--color-border-default)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 686,
      "themes": []
    },
    {
      "name": "--wing-haze",
      "value": "transparent",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 385,
      "themes": []
    },
    {
      "name": "--wing-hover",
      "value": "var(--color-bg-hover)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 687,
      "themes": []
    },
    {
      "name": "--wing-icon",
      "value": "var(--color-text-secondary)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 689,
      "themes": []
    },
    {
      "name": "--wing-panel-edge",
      "value": "var(--color-border-default)",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 696,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"clear\""
      ]
    },
    {
      "name": "--wing-panel-inner",
      "value": "none",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 400,
      "themes": []
    },
    {
      "name": "--wing-rim-a",
      "value": "0",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 387,
      "themes": []
    },
    {
      "name": "--wing-rim-b",
      "value": "0.08",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 388,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"clear\""
      ]
    },
    {
      "name": "--wing-shade",
      "value": "0",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 386,
      "themes": []
    },
    {
      "name": "--wing-spec",
      "value": "0",
      "category": "other",
      "source": "src/styles-tokens.css",
      "line": 384,
      "themes": [
        "data-preset=\"dream-gradient\"",
        "data-preset=\"clear\""
      ]
    }
  ]
} as const;
