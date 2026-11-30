//! 用户已有 Storybook 接入的前端契约。
//!
//! 网络读取由 Rust 后端完成（loopback + 超时 + 响应大小限制）；前端只负责
//! 连接配置、组件关联和调用隔离窗口。连接配置仅存本机 localStorage。

import { invokeCommand } from "../errors";

export interface StorybookStory {
  id: string;
  title: string;
  name: string;
  importPath: string;
}

export interface StorybookIndex {
  baseUrl: string;
  storyCount: number;
  stories: StorybookStory[];
}

export interface StorybookConnection extends StorybookIndex {
  connectedAt: string;
}

export interface StorybookMatch extends StorybookStory {
  reason: string;
}

const STORAGE_PREFIX = "taskdock.componentLibrary.storybook.";

function storageKey(sourceId: string): string {
  return `${STORAGE_PREFIX}${sourceId}`;
}

export function loadStorybookConnection(sourceId: string): StorybookConnection | null {
  if (!sourceId) return null;
  try {
    const raw = localStorage.getItem(storageKey(sourceId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StorybookConnection;
    if (!parsed?.baseUrl || !Array.isArray(parsed.stories)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveStorybookConnection(sourceId: string, index: StorybookIndex): StorybookConnection {
  const connection: StorybookConnection = { ...index, connectedAt: new Date().toISOString() };
  try {
    localStorage.setItem(storageKey(sourceId), JSON.stringify(connection));
  } catch {
    // 配置存不进本机存储时仍允许本次会话使用；断开/刷新后自然失效。
  }
  return connection;
}

export function clearStorybookConnection(sourceId: string): void {
  try {
    localStorage.removeItem(storageKey(sourceId));
  } catch {
    // 忽略存储失败；UI 仍会清除内存状态。
  }
}

export function probeStorybook(baseUrl: string): Promise<StorybookIndex> {
  return invokeCommand<StorybookIndex>("component_library_storybook_probe", { baseUrl });
}

export function openStorybookStory(input: {
  baseUrl: string;
  storyId: string;
  title?: string;
}): Promise<void> {
  return invokeCommand<void>("component_library_storybook_open", {
    baseUrl: input.baseUrl,
    storyId: input.storyId,
    title: input.title ?? null,
  });
}

export function closeStorybookPreview(): Promise<void> {
  return invokeCommand<void>("component_library_storybook_close");
}

function moduleBase(modulePath: string): string {
  const file = modulePath.split("/").pop() ?? modulePath;
  return file.replace(/\.(tsx|ts|jsx|js|vue|svelte)$/i, "").toLowerCase();
}

/**
 * 按 title / name / importPath 建立 Story 与扫描组件的关联。
 *
 * 只做字符串匹配，不解析 Storybook 源码，也不执行用户代码。
 */
export function matchStoriesForComponent(
  connection: StorybookConnection,
  componentName: string,
  modulePath: string,
): StorybookMatch[] {
  const component = componentName.toLowerCase();
  const base = moduleBase(modulePath);
  const matches: StorybookMatch[] = [];
  for (const story of connection.stories) {
    const title = story.title.toLowerCase();
    const name = story.name.toLowerCase();
    const path = story.importPath.toLowerCase();
    let score = 0;
    let reason = "";
    if (title.includes(component) || name.includes(component)) {
      score += 3;
      reason = "标题/名称匹配组件名";
    }
    if (base && (path.includes(base) || title.includes(base))) {
      score += 2;
      reason = reason || "importPath 匹配组件文件";
    }
    if (score > 0) matches.push({ ...story, reason });
  }
  return matches.sort((a, b) => {
    if (a.reason !== b.reason) return a.reason === "标题/名称匹配组件名" ? -1 : 1;
    return `${a.title}/${a.name}`.localeCompare(`${b.title}/${b.name}`);
  });
}
