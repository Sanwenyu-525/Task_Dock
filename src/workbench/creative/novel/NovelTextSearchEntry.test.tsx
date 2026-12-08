/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ManuscriptDirectoryHeader } from "./ManuscriptDirectoryHeader";
import type { NovelChapterSummary, NovelVolume } from "../../../lib/bridge";

const searchProps = vi.hoisted(() => ({ latest: null as Record<string, unknown> | null }));
vi.mock("./NovelSourcesDialog", () => ({ NovelSourcesDialog: ({ open, onSearchExternal }: {
  open: boolean; onSearchExternal?: () => void;
}) => open ? <div role="dialog" aria-label="外部资料">
  <button type="button" onClick={onSearchExternal}>搜索原件</button>
</div> : null }));
vi.mock("./NovelTextSearchDialog", () => ({ NovelTextSearchDialog: (props: Record<string, unknown>) => {
  searchProps.latest = props;
  return props.open ? <div role="dialog" aria-label="小说全文搜索">
    <button type="button" onClick={props.onOpenExternalSources as (() => void) | undefined}>管理外部资料</button>
  </div> : null;
} }));
afterEach(cleanup);

it("正文目录入口将现行卷章、保存和定位回调传给全文搜索", () => {
  const flushBeforeSearch = vi.fn();
  const onOpenTextSearchHit = vi.fn();
  const volumes: NovelVolume[] = [{ id: "volume", projectId: "book", title: "第一卷", sortOrder: 0, createdAt: "", updatedAt: "" }];
  const chapters: NovelChapterSummary[] = [
    { id: "chapter", projectId: "book", volumeId: "volume", title: "第1章 雨夜", sortOrder: 0, wordCount: 123, createdAt: "", updatedAt: "" },
  ];
  render(<ManuscriptDirectoryHeader projectId="book" archived totalWords={123} chapters={chapters} volumes={volumes}
    directoryId="directory" treeCollapsed={false} collapseButtonRef={{ current: null }} onToggleCollapsed={vi.fn()}
    onNotice={vi.fn()} onImported={vi.fn()} flushBeforeSearch={flushBeforeSearch} onOpenTextSearchHit={onOpenTextSearchHit} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "全文搜索" }));
  expect(screen.getByRole("dialog", { name: "小说全文搜索" })).toBeTruthy();
  expect(searchProps.latest).toMatchObject({ projectId: "book", manuscriptDirectory: { volumes, chapters }, flushBeforeSearch, onOpenTextSearchHit, initialScope: "all" });
});

it("资料管理与外部原文搜索之间只打开当前对话框", () => {
  render(<ManuscriptDirectoryHeader projectId="book" archived={false} totalWords={0} chapters={[]} volumes={[]}
    directoryId="directory" treeCollapsed={false} collapseButtonRef={{ current: null }} onToggleCollapsed={vi.fn()}
    onNotice={vi.fn()} onImported={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "外部资料" }));
  fireEvent.click(screen.getByRole("button", { name: "搜索原件" }));
  expect(screen.getByRole("dialog", { name: "小说全文搜索" })).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "外部资料" })).toBeNull();
  expect(searchProps.latest).toMatchObject({ initialScope: "external" });
  fireEvent.click(screen.getByRole("button", { name: "管理外部资料" }));
  expect(screen.getByRole("dialog", { name: "外部资料" })).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "小说全文搜索" })).toBeNull();
});
