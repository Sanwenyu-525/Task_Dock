/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ManuscriptDirectoryHeader } from "./ManuscriptDirectoryHeader";

const searchProps = vi.hoisted(() => ({ latest: null as Record<string, unknown> | null }));
vi.mock("./NovelSourcesDialog", () => ({ NovelSourcesDialog: () => null }));
vi.mock("./NovelTextSearchDialog", () => ({ NovelTextSearchDialog: (props: Record<string, unknown>) => {
  searchProps.latest = props;
  return props.open ? <div role="dialog" aria-label="小说全文搜索" /> : null;
} }));
afterEach(cleanup);

it("小说正文正常目录入口显示全文搜索，并传递保存和定位回调", () => {
  const flushBeforeSearch = vi.fn();
  const onOpenTextSearchHit = vi.fn();
  render(<ManuscriptDirectoryHeader projectId="book" archived totalWords={123} chapterCount={2} volumes={[]}
    directoryId="directory" treeCollapsed={false} collapseButtonRef={{ current: null }} onToggleCollapsed={vi.fn()}
    onNotice={vi.fn()} onImported={vi.fn()} flushBeforeSearch={flushBeforeSearch} onOpenTextSearchHit={onOpenTextSearchHit} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "全文搜索" }));
  expect(screen.getByRole("dialog", { name: "小说全文搜索" })).toBeTruthy();
  expect(searchProps.latest).toMatchObject({ projectId: "book", flushBeforeSearch, onOpenTextSearchHit });
});
