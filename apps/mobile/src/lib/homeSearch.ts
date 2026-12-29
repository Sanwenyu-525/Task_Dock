// 首页全局搜索的纯查询：任务复用 domain/taskQuery.matchesQuery，
// 笔记与速记按同一口径（不区分大小写、空查询不返回结果）。
// 结果结构与首页「最近动态」完全一致，列表行复用同一份渲染。
import { matchesQuery } from "../domain/taskQuery";
import type { Capture, Note, Task } from "../domain/types";
import { decodeRecentTitle } from "./recentTitle";

export type HomeSearchKind = "task" | "note" | "capture";

export interface HomeSearchHit {
  id: string;
  kind: HomeSearchKind;
  title: string;
  snippet: string;
  at: number;
}

/** 单次最多展示的结果数：超过说明关键词太宽，按更新时间取最近的这些条 */
export const HOME_SEARCH_LIMIT = 30;

function includesKeyword(text: string, keyword: string): boolean {
  return text.toLowerCase().includes(keyword);
}

function compact(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * 首页内搜索：任务（标题/描述/分类/标签）+ 笔记（标题/正文）+ 速记（正文）。
 * 空查询返回空数组，由页面展示引导文案而不是把全部数据当搜索结果。
 */
export function searchHomeContent(
  tasks: readonly Task[],
  notes: readonly Note[] | null,
  captures: readonly Capture[] | null,
  query: string,
): HomeSearchHit[] {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return [];

  const taskHits: HomeSearchHit[] = tasks
    .filter((task) => matchesQuery(task, keyword))
    .map((task) => ({
      id: task.id,
      kind: "task",
      title: decodeRecentTitle(task.title.trim() || "未命名任务"),
      snippet: decodeRecentTitle(compact(task.description).slice(0, 60)),
      at: task.updatedAt,
    }));

  const noteHits: HomeSearchHit[] = (notes ?? [])
    .filter(
      (note) =>
        includesKeyword(note.title, keyword) || includesKeyword(note.body, keyword),
    )
    .map((note) => {
      const body = note.body.trim();
      return {
        id: note.id,
        kind: "note",
        title: decodeRecentTitle(
          note.title.trim() || body.split("\n")[0]?.slice(0, 24) || "无标题笔记",
        ),
        snippet: decodeRecentTitle(compact(body).slice(0, 60)),
        at: note.updatedAt,
      };
    });

  const captureHits: HomeSearchHit[] = (captures ?? [])
    .filter((capture) => includesKeyword(capture.content, keyword))
    .map((capture) => ({
      id: capture.id,
      kind: "capture",
      title: decodeRecentTitle(capture.content.split("\n")[0]?.slice(0, 24) || "速记"),
      snippet: decodeRecentTitle(compact(capture.content).slice(0, 60)),
      at: capture.createdAt,
    }));

  return [...taskHits, ...noteHits, ...captureHits]
    .sort((a, b) => b.at - a.at)
    .slice(0, HOME_SEARCH_LIMIT);
}