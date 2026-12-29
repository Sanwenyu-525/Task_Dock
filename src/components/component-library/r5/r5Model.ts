//! 组件库 R5 探索版的纯逻辑：治理信息、API 代码、提示词生成与参数调试 Schema 规范。
import {
  R5_API,
  R5_CHANGELOG,
  R5_GOVERNANCE,
  R5_GUIDE_A11Y,
  R5_GUIDE_COPY,
  R5_LIFECYCLE,
  R5_PG_SCHEMAS,
  R5_SPEC_LABELS,
  R5_SPEC_USE,
} from "./r5Data";
import type {
  ApiRow,
  AssetKind,
  ChangelogEntry,
  GovernanceStatus,
  PgField,
  PgValues,
  PromptMode,
  PromptQuality,
  R5Asset,
  R5Governance,
} from "./r5Types";

export const GOVERNANCE_LABELS: Record<GovernanceStatus, string> = {
  draft: "草稿",
  preview: "预览",
  stable: "稳定",
  deprecated: "已弃用",
};

export const LIFECYCLE_DESCRIPTIONS: Record<string, string> = Object.fromEntries(
  R5_LIFECYCLE.map(([id, , desc]) => [id, desc]),
);

const API_FALLBACK: ApiRow[] = [
  ["className", "string", "—", "追加样式类"],
  ["aria-label", "string", "—", "无障碍名称"],
  ["disabled", "boolean", "false", "禁用交互"],
  ["...props", "原生属性", "—", "其余属性透传"],
];

export const BASE_CODE: Record<string, string> = {
  button: '<button class="btn primary">创建任务</button>\n<button class="btn">查看详情</button>',
  select: '<Select label="优先级" value={priority} onChange={setPriority} options={priorityOptions} />',
  switch: '<Switch label="开启通知" checked={notify} onCheckedChange={setNotify} />',
  search:
    '<SearchField value={q} onChange={setQ} onClear={() => setQ(\'\')} placeholder="搜索资产…" />',
  dialog:
    '<Dialog open={open} onOpenChange={setOpen} title="编辑名称"\n  footer={<><button className="btn primary">保存</button><button className="btn ghost">取消</button></>}>\n  修改当前记录的名称。\n</Dialog>',
  confirm:
    '<ConfirmDialog open={open} title="确认删除" tone="danger"\n  onConfirm={remove} onCancel={() => setOpen(false)} />',
  tabs:
    '<SectionTabs items={[{id:\'overview\',label:\'概览\'},{id:\'detail\',label:\'详情\'},{id:\'log\',label:\'记录\'}]} value={tab} onChange={setTab} />',
  table:
    '<div className="ui-list-card" style={{maxHeight: 320}}>\n  <header>版本发布计划</header>\n  <VirtualRows rows={rows} rowHeight={36} />\n</div>',
  default: '<EmptyState title="暂无记录" action={<button className="btn primary">新建</button>} />',
};

export const STATE_CODE: Record<string, string> = {
  button:
    '<button class="btn">次要操作</button>\n<button class="btn" disabled>不可用</button>\n<button class="btn primary" aria-busy="true">处理中…</button>',
  select: '<Select label="优先级" value={p} options={opts} disabled />\n<Select label="优先级" value={p} options={opts} invalid />',
  switch: '<Switch label="自动保存" checked={autoSave} onCheckedChange={setAutoSave} />\n<Switch label="仅 Wi-Fi 同步" checked={wifiOnly} disabled />',
  search: '<SearchField value="" placeholder="搜索资产…" />\n<SearchField value="version" invalid placeholder="搜索资产…" />',
  dialog: '<Dialog open={open} title="编辑名称" />\n<Dialog open={open} title="编辑名称" loading />',
  tabs: '<SectionTabs items={items} value={tab} onChange={setTab} />\n<SectionTabs items={items} value={tab} onChange={setTab} disabled />',
  table: '<VirtualRows rows={[]} emptyText="暂无记录" />\n<VirtualRows rows={rows} loading />',
  default: '<Checkbox label="通知相关成员" checked={checked} onCheckedChange={setChecked} />',
};

export function kindOf(asset: R5Asset): AssetKind {
  const known: AssetKind[] = [
    "button",
    "select",
    "switch",
    "search",
    "dialog",
    "confirm",
    "tabs",
    "check",
    "menu",
    "collapse",
    "empty",
    "table",
    "code",
    "color",
  ];
  return (known as string[]).includes(asset.kind) ? (asset.kind as AssetKind) : "code";
}

export function pgKeyOf(asset: R5Asset): string | null {
  const key = asset.name === ".ui-list-card" ? "listcard" : kindOf(asset);
  return R5_PG_SCHEMAS[key] ? key : null;
}

export function pgFieldsOf(asset: R5Asset): PgField[] {
  const key = pgKeyOf(asset);
  return key ? R5_PG_SCHEMAS[key] : [];
}

export function pgHas(asset: R5Asset): boolean {
  return Boolean(pgKeyOf(asset));
}

export function pgDefaults(fields: ReadonlyArray<PgField>): PgValues {
  const out: PgValues = {};
  for (const field of fields) out[field.id] = field.def;
  return out;
}

export function pgTabItems(preset: PgValues["items"]): string[] {
  if (preset === "2") return ["概览", "详情"];
  if (preset === "4") return ["概览", "详情", "记录", "设置"];
  return ["概览", "详情", "记录"];
}

export function pgTabId(label: string): string {
  return ({ 概览: "overview", 详情: "detail", 记录: "history", 设置: "settings" } as Record<string, string>)[
    label
  ] ?? label;
}

export function clampPgValues(asset: R5Asset, values: PgValues): PgValues {
  if (pgKeyOf(asset) === "tabs") {
    const items = pgTabItems(values.items);
    if (typeof values.value !== "string" || !items.includes(values.value)) {
      return { ...values, value: items[0] };
    }
  }
  return values;
}

/** 与「参数调试」同源的属性数：任何偏离默认值的字段都计入修改。 */
export function pgDiffCount(fields: ReadonlyArray<PgField>, values: PgValues): number {
  return fields.filter(field => values[field.id] !== field.def).length;
}

export function escapeAttr(value: unknown): string {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function escapeJsxText(value: unknown): string {
  return String(value).replace(/[{}]/g, m => `{'${m}'}`);
}

export function apiRowsOf(asset: R5Asset): ReadonlyArray<ApiRow> {
  return R5_API[kindOf(asset)] ?? API_FALLBACK;
}

export function apiCodeOf(asset: R5Asset): string {
  const base = BASE_CODE[kindOf(asset)] ?? BASE_CODE.default;
  if (asset.type === "React 组件") {
    const from = asset.path.replace(/^src\//, "").replace(/\.tsx?$/, "");
    return `import { ${asset.code} } from "${from}";\n\n${base}`;
  }
  return base;
}

export function governanceOf(asset: R5Asset): R5Governance {
  return (
    R5_GOVERNANCE[String(asset.id)] ?? {
      s: "preview",
      v: "0.1.0",
      o: "设计系统组",
      u: "2026-12-26",
      since: "2026-12-26",
    }
  );
}

export function changelogOf(asset: R5Asset): ChangelogEntry[] {
  const gov = governanceOf(asset);
  return (
    R5_CHANGELOG[String(asset.id)] ?? [
      [
        gov.v,
        gov.u,
        gov.s === "preview" ? "新增" : "维护",
        `${asset.desc}；同步全局语义 Token、键盘焦点样式与明暗主题验收项。`,
      ],
    ]
  );
}

export function changelogTagClass(tag: string): string {
  return tag === "新增" ? "is-added" : tag === "修复" ? "is-fixed" : tag === "弃用" ? "is-deprecated" : "is-changed";
}

export function specLabelsOf(asset: R5Asset): string[] | null {
  const key = kindOf(asset);
  return R5_SPEC_LABELS[key] ?? null;
}

export function specUseOf(asset: R5Asset): string[] {
  return R5_SPEC_USE[kindOf(asset)] ?? R5_SPEC_USE.button;
}

export function guideCopyOf(asset: R5Asset): string {
  return R5_GUIDE_COPY[kindOf(asset)] ?? R5_GUIDE_COPY.button;
}

export function guideA11yOf(asset: R5Asset): ReadonlyArray<readonly [string, string]> {
  return R5_GUIDE_A11Y[kindOf(asset)] ?? R5_GUIDE_A11Y.default;
}

export function specStatesOf(asset: R5Asset): string[] {
  if (asset.kind === "button") return ["default", "hover", "active", "focus", "disabled", "loading"];
  if (asset.kind === "select" || asset.kind === "search") return ["default", "hover", "focus", "disabled", "error"];
  if (asset.kind === "switch") return ["default", "selected", "focus", "disabled"];
  return ["default", "hover", "focus", "selected"];
}

export function stateNameOf(state: string): string {
  return (
    {
      default: "默认",
      hover: "悬停",
      active: "按压",
      focus: "键盘焦点",
      disabled: "禁用",
      loading: "加载",
      error: "错误",
      selected: "选中",
    } as Record<string, string>
  )[state] ?? state;
}

export function promptTextOf(
  asset: R5Asset,
  mode: PromptMode,
  quality: PromptQuality,
): string {
  const key = kindOf(asset);
  const labels = (specLabelsOf(asset) ?? [asset.cn, "容器", "主信息", "辅助操作", "加载指示"]).slice(1);
  const states = specStatesOf(asset).map(stateNameOf).join("、");
  const a11y = guideA11yOf(asset);
  const reuse = mode === "reuse";
  const lines = [
    `# 为 Task Dock 实现 ${asset.name}（${asset.cn}）`,
    "",
    "## 目标",
    `在现有界面中复用 ${asset.name}：${asset.desc}。遵循项目语义 Token 与既有交互规范，不引入新的视觉风格。`,
    "",
    "## 结构与状态",
    `- 结构：${labels.join("、")}。`,
    `- 状态：${states}。`,
    `- 交互：${R5_SPEC_USE[key]?.[3] ?? "覆盖核心交互、禁用与加载等边界。"}`,
    "",
    "## 无障碍",
    ...a11y.map(([, text]) => `- ${text}`),
    "",
    "## 复用方式",
    reuse
      ? `优先复用项目已有实现（源码位置：${asset.path}）与语义 Token；能力不足时在现有实现上增量扩展，不新建近似组件。`
      : "如项目暂无对应实现，按上述结构与状态实现，并复用全局语义 Token；不要硬编码颜色、圆角或焦点样式。",
    "",
    "## 验收",
    "- 覆盖明暗主题、键盘操作与禁用 / 加载 / 错误等边界状态。",
    `- 提供与设计契约一致的状态示例${quality >= 3 ? "，并补充性能、主题切换与国际化检查。" : "。"}`,
    "",
  ];
  return lines.join("\n");
}

/** 生成「参数调试」底部随参数实时更新的 JSX 代码。 */
export function playgroundCodeOf(asset: R5Asset, values: PgValues): string {
  const key = pgKeyOf(asset);
  if (!key) return "";
  const v = values;
  const text = (id: string) => escapeJsxText(v[id] ?? "");
  const attr = (id: string) => escapeAttr(v[id] ?? "");
  switch (key) {
    case "button":
      return [
        "<Button",
        `  variant="${v.variant}"`,
        `  size="${v.size}"`,
        `  icon={${v.icon ? "<PlusIcon />" : "null"}}`,
        `  loading={${v.loading}}`,
        `  disabled={${v.disabled}}`,
        ">",
        `  ${text("children")}`,
        "</Button>",
      ].join("\n");
    case "select":
      return [
        "<Select",
        `  label="${attr("label")}"`,
        `  value="${v.value}"`,
        "  options={[",
        '    { value: "p1", label: "P1 · 高" },',
        '    { value: "p2", label: "P2 · 中" },',
        '    { value: "p3", label: "P3 · 低" },',
        "  ]}",
        `  helper="${attr("helper")}"`,
        `  invalid={${v.invalid}}`,
        `  disabled={${v.disabled}}`,
        "  onChange={setPriority}",
        "/>",
      ].join("\n");
    case "switch":
      return [
        "<Switch",
        `  label="${attr("label")}"`,
        `  description="${attr("description")}"`,
        `  checked={${v.checked}}`,
        `  disabled={${v.disabled}}`,
        "  onCheckedChange={setAutoSave}",
        "/>",
      ].join("\n");
    case "search":
      return [
        "<SearchField",
        `  value="${attr("value")}"`,
        `  placeholder="${attr("placeholder")}"`,
        `  clearable={${v.clearable}}`,
        `  invalid={${v.invalid}}`,
        `  disabled={${v.disabled}}`,
        "  onChange={setQuery}",
        '  onClear={() => setQuery("")}',
        "/>",
      ].join("\n");
    case "dialog":
      return [
        "<Dialog",
        "  open={open}",
        "  onOpenChange={setOpen}",
        `  title="${attr("title")}"`,
        "  footer={",
        "    <>",
        `      <button className="btn primary">${text("confirmLabel")}</button>`,
        '      <button className="btn ghost">取消</button>',
        "    </>",
        "  }",
        ">",
        `  ${text("children")}`,
        "</Dialog>",
      ].join("\n");
    case "confirm":
      return [
        "<ConfirmDialog",
        "  open={open}",
        `  tone="${v.tone === "danger" ? "danger" : "default"}"`,
        `  title="${attr("title")}"`,
        `  confirmLabel="${attr("confirmLabel")}"`,
        "  onConfirm={handleDelete}",
        "  onCancel={() => setOpen(false)}",
        ">",
        `  ${text("children")}`,
        "</ConfirmDialog>",
      ].join("\n");
    case "tabs": {
      const items = pgTabItems(v.items);
      const active = typeof v.value === "string" && items.includes(v.value) ? v.value : items[0];
      return [
        "<SectionTabs",
        "  items={[",
        ...items.map(name => `    { id: "${pgTabId(name)}", label: "${name}" },`),
        "  ]}",
        `  value="${pgTabId(active)}"`,
        `  disabled={${v.disabled}}`,
        "  onChange={setActiveTab}",
        "/>",
      ].join("\n");
    }
    case "listcard": {
      const n = Math.max(1, Number(v.rowCount) || 6);
      const rh = Number(v.rowHeight) || 36;
      const mh = Number(v.maxHeight) || 132;
      return [
        `const rows = useMemo(() => createRows(${n}), []);`,
        "",
        `<div className="ui-list-card" style={{ maxHeight: ${mh} }}>`,
        `  <header>${text("title")}</header>`,
        "  <VirtualRows",
        "    rows={rows}",
        `    rowHeight={${rh}}`,
        `    columns={[${v.showStatus ? '"名称", "状态"' : '"名称"'}]}`,
        "  />",
        "</div>",
      ].join("\n");
    }
    default:
      return "";
  }
}