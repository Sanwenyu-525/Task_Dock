import type { CatalogAsset } from "./catalogModel";

export const ASSET_PROMPT_VERSION = "R2.1";
export const PROMPT_RULESET_VERSION = "R2.1";
export type AssetPromptQuality = 1 | 2 | 3;

export interface AssetPromptOptions {
  quality?: AssetPromptQuality;
  targetStack?: string;
  targetDesignSystem?: string;
  userContext?: string;
}

type Mode = "reuse" | "portable";

export function promptQuality(options?: AssetPromptOptions): AssetPromptQuality {
  return options?.quality === 1 || options?.quality === 3 ? options.quality : 2;
}

export function promptHeader(quality: AssetPromptQuality): string {
  return "资产提示词 " + ASSET_PROMPT_VERSION + " · Level " + quality;
}

export function targetInstructions(asset: CatalogAsset, mode: Mode, options?: AssetPromptOptions): string[] {
  const stack = options?.targetStack?.trim();
  const design = options?.targetDesignSystem?.trim();
  const context = options?.userContext?.trim();
  const lines = ["目标适配（实现要求，不是原资产事实）"];
  if (mode === "reuse") {
    lines.push("先检查目标调用点实际可用的公开入口、依赖与主题，优先复用本项目已存在且语义匹配的组件和 Token；保持现有 API 与调用方兼容，核对改动影响；看不到文件时，明确未核实，不声称检查过。");
  } else {
    const fallback = {
      "react-component": "React + TypeScript",
      hook: "React + TypeScript",
      style: "HTML + CSS",
      "design-token": "CSS Custom Properties",
    }[asset.assetType];
    lines.push(stack ? "目标技术栈（用户提供）：" + stack : "目标技术栈未提供：默认假设 " + fallback + "；确认实际目标栈后再替换。");
    lines.push("使用能在目标项目独立运行的接口、结构和样例；不得要求取得原仓库、私有导出或私有 Token。");
  }
  if (mode === "reuse" && stack) lines.push("目标技术栈（用户提供，仍以实际项目为准）：" + stack);
  if (design) lines.push("目标设计系统（用户提供）：" + design);
  else if (asset.assetType !== "hook") lines.push("目标设计系统未提供；优先映射目标系统已存在的语义，无法确认时列出需要明确补齐的设计值。");
  if (!design && mode === "portable" && asset.assetType === "react-component") {
    lines.push("独立默认视觉契约（实现起点，未实测）：中性浅表面与深色文字，正文 14px、行高 1.5；间距基准 4px，普通内距 8–12px，圆角 6px。交互控件区分默认、悬停、按下、键盘焦点与禁用，焦点环清晰且不只靠轻微底色。长文案可换行，窄容器不溢出；以需求方已确认的尺寸、主题和对比度要求替换这些默认值。");
  }
  if (context) lines.push("用户提供的场景与限制（不作为源事实）：" + context);
  return lines;
}

type SourceContract = {
  source: readonly string[];
  core: string;
  full: readonly string[];
  expert: string;
};

const SELECT: SourceContract = {
  source: [
    "已登记/核对：单选触发器与列表、点击打开/收起、外部点击关闭及 Escape 只关闭当前浮层。",
    "已核对：方向键移动高亮，Enter/Space 提交当前可用项，Home/End 跳到首尾可用项，禁用项不能提交；焦点留在或回到触发器，长列表把活动项滚入可视区。",
    "已核对：combobox/listbox/option、aria-expanded、aria-controls 和 aria-activedescendant 表达展开及活动项；高亮与已选值分离。",
  ],
  core: "验收选择与取消：打开、选中可用项更新值、不接受禁用选择；用基本键盘与指针用例验证。",
  full: [
    "覆盖外部点击、Escape、Enter/Space、↑/↓、Home/End、Tab，以及无选中值、空列表、全部禁用；取消或无选项时不能触发提交。",
    "核对焦点、活动项 ARIA 引用及长列表滚动；窄容器及长文案不溢出，外部点击和 Escape 不误关上级弹层。",
  ],
  expert: "仅在数据规模或需求命中时，验证大量选项更新时选中与高亮差异、虚拟化的 ARIA 引用完整性，以及翻译长标签和不同主题；不默认引入搜索、异步加载或新依赖。",
};

const DIALOG: SourceContract = {
  source: [
    "已核对：模态面板、标题或 aria-label、关闭按钮及可配置遮罩点击；Escape 由弹层栈处理，先关闭真正的顶层。",
    "已核对：Tab 焦点限制在对话框内；关闭后向仍连接的原触发元素恢复焦点。对话框内弹层可以成为其子层。",
  ],
  core: "验收对话框打开、有明确标题、按关闭路径退出，并测试调用方收到关闭回调。",
  full: [
    "分别验证 Escape、遮罩可关或禁关以及嵌套弹层顺序；检查焦点陷阱、Tab/Shift+Tab、初始焦点和关闭后恢复焦点。",
    "目标适配：提供可读标题，按需关联描述，验证背景不可交互且不滚动、短窗口时正文独立滚动；这些是目标验收，不声称都有源行为。",
  ],
  expert: "仅在确有嵌套或长内容时覆盖多层弹窗、软键盘、滚动恢复、状态不同步、读屏及跨主题；不能为测试节奏改变原关闭语义。",
};

const CONFIRM_DIALOG: SourceContract = {
  ...DIALOG,
  source: [
    "已核对：确认框禁止点击遮罩关闭；当它位于弹层栈顶，Escape 或关闭按钮调用取消回调，不提交确认。",
    DIALOG.source[1],
    "已核对：危险确认优先将焦点给取消；busy 时确认和取消按钮禁用，确认按钮显示处理中指示。",
  ],
  full: [
    "验证点击遮罩不会关闭，顶部 Escape 和关闭按钮调用取消；嵌套弹层先处理其自身 Escape，不能误触发确认。",
    "检查焦点陷阱、Tab/Shift+Tab、危险操作默认焦点和关闭后恢复焦点；分别测试确认、取消和 busy 下禁用的动作按钮。",
    DIALOG.full[1],
  ],
};

const BUTTON: SourceContract = {
  source: [
    "已登记：公共原生按钮样式有 hover、active、focus、disabled，含常用变体和标准/小尺寸；这是 CSS 样式资产，不是独立的 React Button 接口。",
  ],
  core: "用原生 button 验收可触发、键盘可用和禁用不执行；基本测试覆盖点击和禁用。",
  full: [
    "目标适配：保留原生 button 与明确 type，覆盖 hover/active/可见焦点/disabled；验收变体和尺寸，明确图标按钮名称。",
    "若该按钮绑定异步动作，明确 loading、可理解的忙状态、连续触发防重复及失败后的恢复；这些不是 .btn CSS 自带业务能力。",
  ],
  expert: "按需覆盖鼠标、键盘和触控的重复激活、密集布局、长翻译、明暗主题以及宿主表单提交差异；不用自造一套跨栈按钮框架。",
};

type RuleReview = {
  reviewState: "reviewed" | "pending";
  fingerprint: string;
  version: string;
  contract: SourceContract;
} & (
  | { assetType: "react-component"; source: string; symbol: string }
  | { assetType: "style"; source: string; selector: string }
);

// These are fingerprints from reviewed or historical indexed file snapshots,
// not AST fingerprints or proof of the user's live working tree. Only an explicit
// review can flip a pending rule; a regenerated hash never approves itself.
const REVIEW_RULES = new Map<string, RuleReview>([
  ["taskdock:src/components/ui/Select.tsx#Select", {
    assetType: "react-component", source: "src/components/ui/Select.tsx", symbol: "Select",
    version: "R2.1", reviewState: "reviewed",
    fingerprint: "4206720f68b2bf237b989a70b5e5c3ed46a25519feffd5729457d631fe0a3ace",
    contract: SELECT,
  }],
  ["taskdock:src/components/ui/Dialog.tsx#Dialog", {
    assetType: "react-component", source: "src/components/ui/Dialog.tsx", symbol: "Dialog",
    version: "R2.1", reviewState: "pending",
    fingerprint: "35a5248b4d318bfd11c71b4d5e44b08770fc2c5d121be215320ecfe353e6052a",
    contract: DIALOG,
  }],
  ["taskdock:src/components/ui/Dialog.tsx#ConfirmDialog", {
    assetType: "react-component", source: "src/components/ui/Dialog.tsx", symbol: "ConfirmDialog",
    version: "R2.1", reviewState: "pending",
    fingerprint: "35a5248b4d318bfd11c71b4d5e44b08770fc2c5d121be215320ecfe353e6052a",
    contract: CONFIRM_DIALOG,
  }],
  ["taskdock:style:button", {
    assetType: "style", source: "src/styles-components.css", selector: ".btn",
    version: "R2.1", reviewState: "pending",
    fingerprint: "256983f98576ede792b8018c5ccef056a21947ef3270a6d82b5c06d1bcc4132e",
    contract: BUTTON,
  }],
]);

function mappedRule(asset: CatalogAsset): RuleReview | undefined {
  if (asset.sourceId !== "builtin") return undefined;
  const rule = REVIEW_RULES.get(asset.id);
  if (!rule || rule.assetType !== asset.assetType || rule.source !== asset.modulePath) return undefined;
  if (rule.assetType === "style") return asset.style?.selector === rule.selector
    && asset.style.source === rule.source ? rule : undefined;
  return (asset.builtin?.name ?? asset.exportName) === rule.symbol ? rule : undefined;
}

export function registeredBehavior(asset: CatalogAsset, quality: AssetPromptQuality): string[] {
  const rule = mappedRule(asset);
  if (!rule) return [];
  const observed = rule.assetType === "style" ? asset.style?.sourceHash : asset.builtin?.declarationHash;
  const reasons = [
    !observed ? "索引未提供源文件指纹"
      : observed !== rule.fingerprint ? "索引的源文件指纹与审核基线不一致" : "",
    rule.reviewState === "pending" ? "规则审核尚未完成或索引快照待更新复审" : "",
    rule.version !== PROMPT_RULESET_VERSION ? "行为规则版本与审核记录不一致" : "",
  ].filter(Boolean);
  if (reasons.length) {
    return [`行为规则 ${PROMPT_RULESET_VERSION} · 待核验：${reasons.join("；")}。指纹是索引记录的源文件快照，不证明行为发生变化；以下目标验收仅作参考，并非已核对的源事实。`];
  }
  const facts = quality === 1 ? rule.contract.source.slice(0, 1) : rule.contract.source;
  return [`行为规则 ${PROMPT_RULESET_VERSION} · 已审核基线：当前索引的源文件指纹与人工审核记录一致；不代表已核实工作区最新文件或其运行行为。`, ...facts];
}

export function acceptanceRules(asset: CatalogAsset, quality: AssetPromptQuality): string[] {
  const contract = mappedRule(asset)?.contract;
  const visual = asset.assetType !== "hook";
  const interactive = asset.assetType === "react-component" || Boolean(contract);
  const lines = [
    "实现与测试要求（目标验收；未执行，不是观测结果）",
    contract?.core ?? (visual ? "交付最小可运行示例；测试核心用途、已明确的基础状态和结果。"
      : "交付最小调用示例；测试输入、返回值与已明确的基本状态，不发明未登记的副作用。"),
  ];
  if (quality >= 2) {
    if (contract) lines.push(...contract.full);
    else if (interactive) lines.push("覆盖登记的完整交互、边界/空状态/错误、键盘、焦点与语义；验证窄窗口、长文本和容器变化。没有证据的状态先说明是否适用，不猜测源实现。");
    else if (visual) lines.push("验收选择器作用域、覆盖顺序、现有状态及响应式边界；涉及可操作控件再验证焦点与对比度，纯样式不强加业务交互。");
    else lines.push("覆盖边界值、错误路径和已有生命周期；对适用的状态更新验证不产生重复副作用。纯逻辑资产的视觉、布局和 ARIA 默认不适用。");
    lines.push("工程约束：为适用的接口保留类型检查，卸载或关闭时清理监听、计时器与异步订阅；优先用现有轻量能力，并记录依赖与维护边界。",
      "同时提供基本与边界测试，列出实际覆盖项；没有把握的约定明确需要确认。");
  }
  if (quality === 3) {
    const guidance = asset.assetType === "hook"
      ? "仅对适用场景补充复杂或大规模输入、性能、数据格式与目标运行环境兼容性；纯逻辑不要求视觉示例。"
      : "仅对适用场景补充复杂或大规模输入、性能、国际化、主题与目标运行环境兼容性；把不适用项标明，不叠加无关功能。";
    lines.push(contract?.expert ?? guidance,
      "交付关键权衡、适用环境与验证证据；没实际执行的测试标为未验证。");
  }
  return lines;
}
