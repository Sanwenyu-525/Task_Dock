//! 搜索结果图标：能拿到真实图标就用真实图标，拿不到再按子类型渲染线性图标。
//!
//! 分三层，边界互不重叠：
//! 1. **有真实图标身份**：
//!    - 「应用」「网址」分类携带 `navigation_targets.id`，可解析到目标真实图标：
//!      可执行应用 → `nav_app_icon` 提取的 exe 图标（与「应用」页磁贴同一份缓存）；
//!      网址目标 → 站点 favicon（与「网址」页同一套抓取/缓存），URL 由目标清单补全。
//!    - 链接类条目（剪贴板 `url` / 收集箱 `link`）结果里本身带网址，
//!      直接复用同一个 `WebsiteFavicon` + `nav_website_favicon` 缓存，不另做一套抓取。
//! 2. **拿不到真实图标**一律按 `kind`（回落到 `category`）取线性图标：任务 / 剪贴板 /
//!    收集箱 / 文件暂存 / 笔记 / 知识…后端只返回元数据与短摘要，这里用图标语言表达条目类型。
//! 3. **真实图标自己取不到**（`AppIcon` / `WebsiteFavicon` 内部）：提取失败、超时、
//!    图片解码失败时回退到名称首字母头像；线性图标不参与这条回退，
//!    保证「图标存在就显示真实图标」不会被类型图标覆盖。
//!
//! 为什么不再用「两字占位字形」：图标位只有 30px，中文字形在 10px 下会折断/叠字
//! （剪贴板链接条目显示成上半截「链」压着「接」），读起来既不像图标也不像标签；
//! 命令分组的 `gs-cmd-icon` 早已是线性图标，数据条目统一到同一套图标语言。
//!
//! 注意：favicon 请求只在结果本身是链接类条目、且能解析出 http(s) 网址时发起；
//! 纯文本/图片/文件等结果不触网，搜索链路依旧不额外拉取任何远程资源。

import { useEffect } from "react";
import {
  AppWindow,
  Bot,
  Boxes,
  CalendarDays,
  Code2,
  File,
  Files,
  FileText,
  Flag,
  Folder,
  FolderKanban,
  GitBranch,
  Globe,
  History,
  Image as ImageIcon,
  Lightbulb,
  Link2,
  ListTodo,
  NotebookText,
  PanelsTopLeft,
  Receipt,
  ShoppingBag,
  SquareCheck,
  StickyNote,
  Type,
} from "lucide-react";

import type { GlobalSearchResult } from "../../lib/globalSearchBridge";
import AgentIcon from "../ui/AgentIcon";
import AppIcon from "../ui/AppIcon";
import WebsiteFavicon from "../ui/WebsiteFavicon";
import { ensureTargetUrlsLoaded, useSearchTargetUrl } from "./searchTargetUrls";

/** 搜索面板里的真实图标视觉尺寸（图标位 30px，留 4px 呼吸）。 */
const ICON_SIZE = 22;
/** 线性图标在 30px 图标位里的视觉尺寸（与命令分组一致）。 */
const GLYPH_SIZE = 16;
const GLYPH_STROKE = 1.9;

export type SearchIconSource =
  | { type: "app"; targetId: string }
  | { type: "placeholder" };

/**
 * 子类型 → 线性图标。用词与「剪贴板卡片」「收集箱」保持一致，
 * 用户在两个页面看到的是同一套类型语义（链接=Globe/Link2、文本=Type…）。
 */
const KIND_ICONS: Record<string, typeof Type> = {
  task: ListTodo,
  todo: SquareCheck,
  idea: Lightbulb,
  text: Type,
  html: Code2,
  image: ImageIcon,
  files: Files,
  file: File,
  folder: Folder,
  directory: Folder,
  url: Globe,
  link: Link2,
  note: NotebookText,
  capture: StickyNote,
  knowledge: FileText,
  application: AppWindow,
  agent_session: Bot,
  session: Bot,
  run: History,
  snapshot: PanelsTopLeft,
  project: FolderKanban,
  feature: GitBranch,
  milestone: Flag,
  life_item: ShoppingBag,
  life_event: CalendarDays,
  life_receipt: Receipt,
};

/** 分类兜底：`kind` 未登记（后端新增子类型）时按分类取图标，不比登记表更脆。 */
const CATEGORY_ICONS: Record<string, typeof Type> = {
  tasks: ListTodo,
  clipboard: Type,
  capture: StickyNote,
  shelf: File,
  apps: AppWindow,
  websites: Globe,
  components: Boxes,
  agents: Bot,
  workspace: PanelsTopLeft,
  planning: FolderKanban,
  notes: NotebookText,
  life: ShoppingBag,
  knowledge: FileText,
};

/** 最后一层兜底：分类也未知时用通用文档图标，保证任何结果都有图标、不空一位。 */
const FALLBACK_ICON: typeof Type = FileText;

/**
 * 选线性图标（纯函数，便于单测）：kind 优先，category 次之，最后通用图标。
 * 未知 kind 不崩、不显示空白。
 */
export function resolveKindIcon(kind: string, category: string): typeof Type {
  return KIND_ICONS[kind] ?? CATEGORY_ICONS[category] ?? FALLBACK_ICON;
}

/**
 * 判定结果项可用的真实图标来源（纯函数，便于单测）。
 *
 * - 只有 `apps` / `websites` 分类的 `target_id` 是可信目标身份；其他分类的 `target_id` 是跳转定位主键
 *   （任务 id、剪贴板条目 id…），不能拿去提取应用图标。
 * - 空字符串/空白按「没有身份」处理，不把空 id 透传给后端。
 */
export function resolveSearchIcon(item: {
  category: string;
  kind: string;
  target_id: string | null;
}): SearchIconSource {
  const isTargetCategory = item.category === "apps" || item.category === "websites";
  const targetId = isTargetCategory ? (item.target_id ?? "").trim() : "";
  if (targetId) return { type: "app", targetId };
  return { type: "placeholder" };
}

/**
 * 从结果文本里取首个可用的 http(s) 网址。
 * 后端 `validate_http_url` 只认带 scheme 的地址，所以这里也只在文本里出现
 * `http://` / `https://` 时才算数，不猜裸域名（避免把「report.docx」当站点）。
 */
export function extractHttpUrl(text: string | null | undefined): string | null {
  if (!text) return null;
  // 只吃 ASCII 区段：中文标点（，。）与中文正文会终止匹配，避免把说明文字并进网址。
  const match = /https?:\/\/[^\s\u0080-\uffff<>"'`]+/i.exec(text);
  if (!match) return null;
  // 摘要/标题常把网址和标点连在一起，去掉尾部标点再交给后端。
  const raw = match[0].replace(/[.,;:!?。，；：！？）)\]】}]+$/u, "");
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return raw;
  } catch {
    return null;
  }
}

/**
 * 链接类条目自带的网址（剪贴板 `url` / 收集箱 `link`）。
 *
 * - 剪贴板：`snippet` 就是正文预览（原链接），标题是去掉 scheme 的域名+路径，所以先看摘要。
 * - 收集箱：标题是正文首行（链接本体），摘要可能是备注，所以先看标题。
 * - 文件暂存 `link` 是「引用文件」的链接态，不是网址，不参与。
 */
export function resolveResultUrl(item: {
  category: string;
  kind: string;
  title: string;
  snippet: string;
}): string | null {
  if (item.kind !== "url" && item.kind !== "link") return null;
  if (item.category === "shelf") return null;
  const texts =
    item.category === "capture" ? [item.title, item.snippet] : [item.snippet, item.title];
  for (const text of texts) {
    const url = extractHttpUrl(text);
    if (url) return url;
  }
  return null;
}

export function SearchResultIcon({ item }: { item: GlobalSearchResult }) {
  const source = resolveSearchIcon(item);
  const targetId = source.type === "app" ? source.targetId : null;
  // 网址目标的真实图标是站点 favicon，需要目标清单里的 URL 才能取。
  const kind = String(item.kind ?? "");
  const isSite = targetId !== null && kind === "url";
  const siteUrl = useSearchTargetUrl(isSite ? targetId : null);
  // 非应用分类的链接条目（剪贴板 url / 收集箱 link）自带网址，直接复用同一条 favicon 链路。
  const derivedUrl = targetId === null ? resolveResultUrl(item) : null;

  useEffect(() => {
    if (isSite) ensureTargetUrlsLoaded();
  }, [isSite]);

  const faviconUrl = isSite ? siteUrl : derivedUrl;
  if (faviconUrl) {
    // 真实站点图标：与「网址」页共用 WebsiteFavicon 的抓取、缓存、失败回退。
    return (
      <span className="gs-item-icon is-real" data-gs-icon="site" aria-hidden="true">
        <WebsiteFavicon url={faviconUrl} name={item.title} size={ICON_SIZE} />
      </span>
    );
  }

  if (targetId) {
    // 网址目标在 URL 未就绪（或清单读取失败）时保持字母头像，不闪空位。
    return (
      <span className="gs-item-icon is-real" data-gs-icon="app" aria-hidden="true">
        <AppIcon
          targetId={targetId}
          name={item.title}
          size={ICON_SIZE}
          // 可执行应用才请求真实 exe 图标；文件/目录/会话目标与「应用」页一致走字母头像。
          enabled={kind === "application"}
        />
      </span>
    );
  }

  const Icon = resolveKindIcon(kind, String(item.category ?? ""));
  // Agent 分类统一用产品自己的「智能体核心」图标：与侧栏导航、Agent 页、工作台入口
  // 同一枚，而不是每行一枚线性机器人——那看着像「没图标」，也和产品其他地方不一致。
  const isAgent = String(item.category ?? "") === "agents";
  return (
    <span
      className={`gs-item-icon gs-kind-${kind}`}
      data-gs-icon="kind"
      aria-hidden="true"
    >
      {isAgent ? (
        <AgentIcon size={GLYPH_SIZE} strokeWidth={GLYPH_STROKE} />
      ) : (
        <Icon size={GLYPH_SIZE} strokeWidth={GLYPH_STROKE} />
      )}
    </span>
  );
}
