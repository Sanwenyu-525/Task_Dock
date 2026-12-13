//! 预览类型判定的唯一入口（纯函数）。
//!
//! 容器与各类型预览组件都从这里取「是什么 / 能不能内嵌 / 上限多少 / 语言标签」，
//! 禁止在组件内再维护第二份扩展名白名单：加一种格式只改这一个文件。

import type { FsEntry } from "../../../lib/bridge";
import { isOfficePreviewExt, OFFICE_PREVIEW_MAX_BYTES } from "../../../lib/filesWorkspace/officePreview";

export type PreviewKind = "image" | "pdf" | "text" | "video" | "audio" | "office" | "unsupported";

/** 快速预览面板的尺寸策略：阅读 / 工作 / 媒体 / 紧凑信息。 */
export type PreviewPanelLayout = "reading" | "work" | "media" | "compact";

/**
 * 面板尺寸按**内容用途**分，不按文件大小分：
 * - 阅读型：Markdown 与普通文本，收窄到舒适行长；
 * - 工作型：源码 / JSON / CSV / 配置，宽面板才能同时看足够列与行；
 * - 媒体型：图片 / PDF / 音视频，尽量用满视口；
 * - 紧凑型：不支持格式，只展示“为什么不能预览”和打开入口。
 */
export function previewPanelLayout(kind: PreviewKind, ext: string): PreviewPanelLayout {
  if (kind === "unsupported") return "compact";
  if (kind === "image" || kind === "pdf" || kind === "video" || kind === "audio" || kind === "office") return "media";
  if (kind === "text") {
    const normalized = ext.toLowerCase();
    if (isMarkdownExt(normalized) || normalized === "txt" || normalized === "text" || normalized === "log") {
      return "reading";
    }
    return "work";
  }
  return "compact";
}

/**
 * **预览会话**的外壳策略（纯函数，2026-12-05）：
 * - 多文件连续浏览 → 通用浏览外壳 `media`：PDF/图片/文本/不支持共用同一宽高，
 *   切换文件不改变弹窗尺寸，也不会因为首个文件是 compact 类型把后续 PDF 关进小窗；
 * - 单文件独立预览 → 继续沿用 `previewPanelLayout()` 的类型尺寸策略。
 *
 * 只用请求快照里的文件数 + 目标条目派生，不读 `current`：同一 `requestId` 生命周期内
 * 外壳恒定，新请求首次渲染就得到正确策略（不靠 effect 修正、不产生尺寸闪动）。
 */
export function previewSessionLayout(
  fileCount: number,
  target: Pick<FsEntry, "name" | "category"> & { kind?: string } | null,
): PreviewPanelLayout {
  if (fileCount > 1) return "media";
  if (!target) return "media";
  return previewPanelLayout(getPreviewKind(target), extOf(target.name));
}

/** 文本预览单次读取上限（也是「已截断」提示的口径）。 */
export const TEXT_PREVIEW_BYTES = 512 * 1024;
/** 超过该大小的图片改用 Windows Shell 解码（保留动图时优先走原始字节）。 */
export const IMAGE_ORIGINAL_BYTES = 24 * 1024 * 1024;
/** 图片原始字节读取硬上限（后端默认值，超限按截断处理 → 放弃内嵌预览）。 */
export const IMAGE_MAX_BYTES = 32 * 1024 * 1024;
/** SVG 是文本型矢量图，单独收紧上限。 */
export const SVG_MAX_BYTES = 8 * 1024 * 1024;
/** PDF 原始字节上限（与后端 fs_read_binary 的钳制上限一致）。 */
export const PDF_MAX_BYTES = 64 * 1024 * 1024;
/** 超过该长度的文本关闭逐行语法高亮，避免一次生成过多 DOM 节点。 */
export const HIGHLIGHT_MAX_CHARS = 160_000;
/** 单次最多渲染的行数：超出只渲染前缀并提示，避免万行文件生成巨量节点。 */
export const TEXT_RENDER_MAX_LINES = 5000;

const IMAGE_EXT = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "bmp",
  "svg",
  "avif",
  "ico",
  "tif",
  "tiff",
]);

const PDF_EXT = new Set(["pdf"]);

const VIDEO_EXT = new Set(["mp4", "m4v", "webm", "mov", "mkv", "avi"]);

const AUDIO_EXT = new Set(["mp3", "wav", "flac", "m4a", "aac", "ogg", "oga"]);

/** 无后缀只认明确的文本基本名，其他未知文件继续走不支持/后端类别。 */
const TEXT_BASENAMES = new Set(["readme", "license", "makefile"]);

const TEXT_EXT = new Set([
  "txt",
  "text",
  "md",
  "markdown",
  "json",
  "jsonc",
  "json5",
  "csv",
  "tsv",
  "log",
  "nfo",
  "yaml",
  "yml",
  "toml",
  "xml",
  "html",
  "htm",
  "css",
  "js",
  "mjs",
  "cjs",
  "ts",
  "jsx",
  "tsx",
  "py",
  "rs",
  "sql",
  "ini",
  "cfg",
  "conf",
  "properties",
  "dart",
  "kts",
  "sh",
  "zsh",
  "bat",
  "cmd",
  "ps1",
  "c",
  "h",
  "cpp",
  "hpp",
  "java",
  "go",
  "env",
  "gitignore",
]);

/** 语言标签（用于文本预览头部，不参与「是否支持」判定）。 */
const LANGUAGE_BY_EXT: Record<string, string> = {
  ts: "TypeScript",
  tsx: "TypeScript (TSX)",
  js: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  jsx: "JavaScript (JSX)",
  json: "JSON",
  jsonc: "JSON with Comments",
  json5: "JSON5",
  css: "CSS",
  html: "HTML",
  htm: "HTML",
  md: "Markdown",
  markdown: "Markdown",
  py: "Python",
  rs: "Rust",
  sql: "SQL",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  xml: "XML",
  csv: "CSV",
  tsv: "TSV",
  log: "Log",
  ini: "INI",
  cfg: "Config",
  conf: "Config",
  properties: "Properties",
  dart: "Dart",
  kts: "Kotlin Script",
  sh: "Shell",
  zsh: "Shell",
  bat: "Batch",
  cmd: "Batch",
  ps1: "PowerShell",
  c: "C",
  h: "C Header",
  cpp: "C++",
  hpp: "C++ Header",
  java: "Java",
  go: "Go",
  txt: "Plain Text",
  text: "Plain Text",
  nfo: "Plain Text",
};

export function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return "";
  if (dot === 0) return name.slice(1).toLowerCase(); // .env / .gitignore 按扩展名处理
  if (dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

export function isTextFileName(name: string): boolean {
  return TEXT_EXT.has(extOf(name)) || TEXT_BASENAMES.has(name.toLowerCase());
}

/**
 * 预览类型判定：**扩展名优先**（用户对文件名的直觉），未知扩展名再退回后端
 * `category`；Office 走本地文档解析，未知二进制格式绝不丢给文本读取。
 */
export function getPreviewKind(
  entry: Pick<FsEntry, "name" | "category"> & { kind?: string } | null | undefined,
): PreviewKind {
  if (!entry) return "unsupported";
  if (entry.kind === "dir") return "unsupported";
  const ext = extOf(entry.name);
  if (PDF_EXT.has(ext)) return "pdf";
  if (isOfficePreviewExt(ext)) return "office";
  if (IMAGE_EXT.has(ext)) return "image";
  if (VIDEO_EXT.has(ext)) return "video";
  if (AUDIO_EXT.has(ext)) return "audio";
  if (isTextFileName(entry.name)) return "text";
  switch (entry.category) {
    case "image":
      return "image";
    case "video":
      return "video";
    case "audio":
      return "audio";
    case "text":
    case "code":
      return "text";
    default:
      return "unsupported";
  }
}

export function isPreviewSupported(entry: Parameters<typeof getPreviewKind>[0]): boolean {
  return getPreviewKind(entry) !== "unsupported";
}

/**
 * 单次读取上限（字节）。`null` = 走流式协议，不做整文件读取。
 * 文本返回的是「最多读取的前缀长度」，超过即截断提示，不是拒绝预览。
 */
export function getPreviewSizeLimit(kind: PreviewKind, ext = ""): number | null {
  switch (kind) {
    case "image":
      return ext.toLowerCase() === "svg" ? SVG_MAX_BYTES : IMAGE_MAX_BYTES;
    case "pdf":
      return PDF_MAX_BYTES;
    case "text":
      return TEXT_PREVIEW_BYTES;
    case "office":
      return OFFICE_PREVIEW_MAX_BYTES;
    default:
      return null;
  }
}

export function previewLanguage(ext: string): string {
  return LANGUAGE_BY_EXT[ext.toLowerCase()] ?? (ext ? ext.toUpperCase() : "Plain Text");
}

/** 需要等宽字体 + 行号 + 轻量高亮的类型（纯文本也显示行号，但不做关键字染色）。 */
export function isCodeLike(ext: string): boolean {
  const normalized = ext.toLowerCase();
  if (!normalized) return false;
  return normalized !== "txt" && normalized !== "text" && normalized !== "log";
}

/** Markdown 专属预览（阅读 / 源码双模式）：唯一判定口径，组件内不再自查扩展名。 */
export function isMarkdownExt(ext: string): boolean {
  const normalized = ext.toLowerCase();
  return normalized === "md" || normalized === "markdown";
}

/** CSV / TSV（表格视图 + 分隔符嗅探）的唯一判定口径。 */
export function isDelimitedExt(ext: string): boolean {
  const normalized = ext.toLowerCase();
  return normalized === "csv" || normalized === "tsv";
}

/**
 * JSON 树形视图口径。`jsonc` / `json5` 故意不算：允许注释等非标准语法，`JSON.parse` 可能失败，
 * 与其显示一条「无法解析」的假错误，不如保持源码视图。
 */
export function isJsonExt(ext: string): boolean {
  return ext.toLowerCase() === "json";
}

/** 预览头部的类型徽标：优先扩展名，其次 kind。 */
export function previewTypeLabel(kind: PreviewKind, ext: string): string {
  if (kind === "unsupported") return ext ? ext.toUpperCase() : "?";
  if (kind === "text") return previewLanguage(ext);
  if (ext) return ext.toUpperCase();
  switch (kind) {
    case "image":
      return "IMAGE";
    case "pdf":
      return "PDF";
    case "video":
      return "VIDEO";
    case "audio":
      return "AUDIO";
    default:
      return "?";
  }
}
