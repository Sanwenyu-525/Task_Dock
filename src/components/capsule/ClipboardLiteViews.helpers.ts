//! ClipboardLiteViews 纯计算 helper 与共享类型：从 ClipboardLiteViews.tsx 拆出。
//!
//! 职责：标题 / 元信息 / 文件名与目录等纯文本计算、缩略图按 id 去重合并、组摘要签名、
//! 二级视图类型定义与各视图共用的展示上限常量。
//! 不发起 IPC、不持有 React 状态与订阅。

import type { ClipboardGroup, ClipboardItem } from "../../lib/bridge";
import { fileBaseName } from "../../lib/clipboardUi";
import { sizeLabel } from "./PanelKit";

/** 截图组内图片序列：只携带缩略图元数据，原图由预览组件按当前项按需读取。 */
export interface LiteImageSequence {
  group: ClipboardGroup;
  /** 已加载的缩略图（首屏或分页追加），顺序与组内真实顺序一致 */
  items: ClipboardItem[];
  /** 点击的图片在已加载序列中的位置 */
  index: number;
  /** 组内图片真实总数（不是已加载数） */
  total: number;
  /** 读取时的组内容版本；分页追加时用于发现内容变化 */
  revision: string;
  /** 预览翻到下一页时把新条目同步给下层截图组视图 */
  onAppend: (items: ClipboardItem[]) => void;
  /** 组 revision 变化并重建前缀时，把新前缀/总数/版本同步给下层组视图 */
  onReplace?: (items: ClipboardItem[], total: number, revision: string) => void;
}

/** 二级视图栈元素：分组预览可以再把某一页压入原图预览。 */
export type ClipboardLiteView =
  | { kind: "image"; item: ClipboardItem; sequence?: LiteImageSequence }
  | { kind: "text"; item: ClipboardItem }
  | { kind: "files"; item: ClipboardItem }
  | { kind: "group"; group: ClipboardGroup }
  /** 复制并切换 / 粘贴到目标窗口：目标选择器内选择具体动作 */
  | { kind: "copy-switch"; item: ClipboardItem };

/** 文本一次性渲染上限：超出只显示前 N 字，避免超大文本撑爆面板渲染。 */
export const TEXT_RENDER_LIMIT = 20_000;
export const FILE_LIST_LIMIT = 30;
export const GROUP_THUMB_LIMIT = 9;
/**
 * 序列刷新时有界查找的页数上限（10 页 = 90 张缩略图元数据）。
 * 超出该范围的定位结果不再逐页重建，改为回到组首并给出明确提示。
 */
export const GROUP_LOAD_PAGE_LIMIT = 10;

/** 按 id 合并分页缩略图，防止组内容变化后 offset 位移造成重复条目。 */
export function mergeThumbs(
  base: readonly ClipboardItem[],
  extra: readonly ClipboardItem[],
): ClipboardItem[] {
  const seen = new Set<string>();
  const out: ClipboardItem[] = [];
  for (const item of [...base, ...extra]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

/**
 * 组摘要：列表快照里的计数/更新时间。后端 revision 只在响应里返回，
 * 前端用它做最终缓存键；摘要则用于在发请求前判断「列表已显示内容变化」，
 * 两者叠加才能既复用又不在删除/移动后返回旧图。
 */
export function groupSignature(group: ClipboardGroup): string {
  return `${group.updated_at}|${group.item_count}|${group.image_count}`;
}

/** 供各视图外壳复用的标题截断。 */
export function shortTitle(text: string, max = 40): string {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/** 与列表一致的标题：手动标题优先，其次正文预览，最后按类型兜底。 */
export function liteTitle(item: ClipboardItem): string {
  const t = (item.title || "").trim();
  if (t) return t;
  const raw = (item.preview || item.text || "").replace(/\s+/g, " ").trim();
  if (raw) return raw;
  if (item.has_image) return "图片";
  if (item.file_paths.length > 0) return `${item.file_paths.length} 个文件`;
  return "（空内容）";
}

/** 与列表一致的规格说明：只展示真实字段，不做推算。 */
export function liteMeta(item: ClipboardItem): string {
  if (item.has_image) {
    const dim =
      item.image_width && item.image_height ? `${item.image_width} × ${item.image_height}` : "图片";
    return `${dim} · ${sizeLabel(item.byte_size)}`;
  }
  if (item.file_paths.length > 0) return `文件 · ${sizeLabel(item.byte_size)}`;
  const chars = (item.text || item.preview || "").replace(/\s+/g, "").length;
  return chars > 0 ? `文本 · ${chars} 字` : `文本 · ${sizeLabel(item.byte_size)}`;
}

/** 取路径所在目录（去掉文件名与末尾分隔符）。 */
export function dirOf(path: string): string {
  const name = fileBaseName(path);
  return path.slice(0, Math.max(0, path.length - name.length)).replace(/[\\/]+$/, "");
}
