// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ManuscriptCrossModuleActions } from "./ManuscriptChapterNavigation";

vi.mock("../../ProjectContext", () => ({
  useOptionalProjectContext: () => ({ projectId: "test-book", selectedProject: { id: "test-book", name: "合成书", kind: "novel" } }),
}));
vi.mock("./BookResearchResources", () => ({
  BookResearchResources: ({ open }: { open: boolean }) => open ? <div role="region" aria-label="合成资料" /> : null,
}));
afterEach(cleanup);

it("图标模式隐藏文字时，三个章节工具依然可以按名称找到并进入正确目的地", () => {
  const revisions = vi.fn(), outline = vi.fn();
  render(<>
    <style>{".novel-msx-tool-label { display: none; }"}</style>
    <ManuscriptCrossModuleActions chapterId="current" archived={false} disabled={false}
      onOpenRevisions={revisions} onOpenOutline={outline} />
  </>);
  expect(getComputedStyle(screen.getByText("版本与差异")).display).toBe("none");
  fireEvent.click(screen.getByRole("button", { name: /^版本与差异$/ }));
  expect(revisions).toHaveBeenCalledExactlyOnceWith("current");
  fireEvent.click(screen.getByRole("button", { name: /^按大纲写下一章$/ }));
  expect(outline).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("region", { name: "合成资料" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^本书资料$/ }));
  expect(screen.getByRole("region", { name: "合成资料" })).toBeTruthy();
});
