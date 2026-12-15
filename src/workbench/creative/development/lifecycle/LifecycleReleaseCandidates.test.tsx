// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DevelopmentReleaseCandidate, DevelopmentReleaseCandidateRequest } from "../../../../lib/developmentReleaseCandidates";
import { lifecycleItem, lifecyclePage, lifecycleRelease, releaseCandidateFixture } from "./lifecycleFixtures.testHelpers";

const api = vi.hoisted(() => ({ queryDevelopmentReleaseCandidates: vi.fn(), queryLifecycleItems: vi.fn(),
  queryLifecycleReleases: vi.fn(), writeLifecycleRelease: vi.fn() }));
vi.mock("../../../../lib/developmentReleaseCandidates", () => ({ queryDevelopmentReleaseCandidates: api.queryDevelopmentReleaseCandidates }));
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(), queryLifecycleItems: api.queryLifecycleItems,
}));
vi.mock("../../../../lib/developmentLifecycleDelivery", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleDelivery")>(),
  queryLifecycleReleases: api.queryLifecycleReleases, writeLifecycleRelease: api.writeLifecycleRelease,
}));
import { LifecycleReleaseEditor } from "./LifecycleReleaseForms";

const row = (kind: DevelopmentReleaseCandidate["kind"], id: string, title: string): DevelopmentReleaseCandidate =>
  ({ kind, id, title, detail: "真实旧记录摘要" });
const page = (items: DevelopmentReleaseCandidate[], nextCursor: string | null = null, total = items.length) =>
  ({ items, nextCursor, total, readOnly: false });
const snapshot = { releases: [], deliverables: [{ id: "recent", title: "最近快照产物", detail: "accepted" }],
  builds: [], truncated: true, nextBeforeId: null, readOnly: false };

beforeEach(() => { vi.resetAllMocks(); api.queryLifecycleItems.mockResolvedValue(lifecyclePage()); api.writeLifecycleRelease.mockResolvedValue("saved"); });
afterEach(cleanup);

describe("版本清单完整候选查询与稳定选择", () => {
  it("跨服务端分页、不同搜索和类型保留已选对象，按 kind 与稳定 ID 反选和提交", async () => {
    const user = userEvent.setup();
    api.queryDevelopmentReleaseCandidates.mockImplementation(async (request: DevelopmentReleaseCandidateRequest) => {
      if (request.kind === "build") return page([row("build", "same-id", "build-001")]);
      if (request.query === "另一个") return page([row("deliverable", "another-id", "另一个旧产物")]);
      return request.cursor ? page([row("deliverable", "page-two-id", "第二页旧产物")], null, 205)
        : page([row("deliverable", "same-id", "最旧交付物001")], "server-page-2", 205);
    });
    render(<LifecycleReleaseEditor root="root-a" release={null} snapshot={snapshot}
      candidateBaseline={releaseCandidateFixture([lifecycleItem("feature", "feature-a", "本页功能")])} onClose={vi.fn()} onChanged={vi.fn()} />);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "版本号" }));
    expect(screen.getByRole("textbox", { name: "版本号" })).toHaveProperty("required", true);
    expect(screen.getByText(/填写版本号并至少勾选一项/)).toBeTruthy();
    expect(screen.getByText(/按功能标题或描述查找/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "保存版本清单" })).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("checkbox", { name: "功能 · 本页功能" }));
    const pickKind = async (label: string) => {
      await user.click(screen.getByRole("combobox", { name: "查找版本对象类型" }));
      await user.click(screen.getByRole("option", { name: label }));
    };
    const search = async (query: string) => {
      fireEvent.change(screen.getByRole("textbox", { name: "查找版本范围" }), { target: { value: query } });
      await user.click(screen.getByRole("button", { name: "查找本项目对象" }));
    };
    await pickKind("交付物"); await search("历史");
    await user.click(await screen.findByRole("checkbox", { name: "交付物 · 最旧交付物001" }));
    expect(screen.queryByRole("checkbox", { name: "交付物 · 最近快照产物" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "下一页候选" }));
    await user.click(await screen.findByRole("checkbox", { name: "交付物 · 第二页旧产物" }));
    expect(api.queryDevelopmentReleaseCandidates).toHaveBeenLastCalledWith({
      workspaceProjectId: "root-a", kind: "deliverable", query: "历史", limit: 50, cursor: "server-page-2",
    });
    await user.click(screen.getByRole("button", { name: "上一页候选" }));
    expect(await screen.findByRole("checkbox", { name: "交付物 · 最旧交付物001" })).toHaveProperty("checked", true);
    await search("另一个");
    await user.click(await screen.findByRole("checkbox", { name: "交付物 · 另一个旧产物" }));
    await pickKind("构建"); await search("build-001");
    expect(screen.getByText(/按构建号、仓库或备注查找/)).toBeTruthy();
    await user.click(await screen.findByRole("checkbox", { name: "构建 · build-001" }));
    expect(within(screen.getByRole("region", { name: "已选择的版本范围" })).getAllByRole("listitem")).toHaveLength(5);
    await pickKind("交付物"); await search("历史");
    await user.click(await screen.findByRole("checkbox", { name: "交付物 · 最旧交付物001" }));
    expect(screen.queryByRole("button", { name: "移除交付物：最旧交付物001" })).toBeNull();
    expect(screen.getByRole("button", { name: "移除构建：build-001" })).toBeTruthy();
    await user.type(screen.getByRole("textbox", { name: "版本号" }), "1.0.0");
    await user.type(screen.getByRole("textbox", { name: "变更说明" }), "包含历史记录");
    await user.click(screen.getByRole("button", { name: "保存版本清单" }));
    await waitFor(() => expect(api.writeLifecycleRelease).toHaveBeenCalledWith("root-a", expect.objectContaining({
      items: [{ kind: "feature", id: "feature-a" }, { kind: "deliverable", id: "page-two-id" },
        { kind: "deliverable", id: "another-id" }, { kind: "build", id: "same-id" }],
    })));
    expect(api.queryLifecycleItems).not.toHaveBeenCalled();
  });

  it("第二页候选失败不伪装成空结果，允许返回，而真正部分结果明示范围", async () => {
    const user = userEvent.setup();
    const failed = new Error("页读取失败");
    api.queryDevelopmentReleaseCandidates.mockImplementation(async (request: DevelopmentReleaseCandidateRequest) => {
      if (request.cursor) throw failed;
      return page([row("deliverable", "one", "第一页交付物")], "page-2", 101);
    });
    render(<LifecycleReleaseEditor root="root-a" release={lifecycleRelease()} snapshot={snapshot}
      candidateBaseline={{ state: "ready", items: [], total: 101, partial: true, hasNextPage: true, incompleteSources: false, readOnly: false }}
      onClose={vi.fn()} onChanged={vi.fn()} />);
    expect(screen.getByText(/不是完整的可选范围/)).toBeTruthy();
    await user.click(screen.getByRole("combobox", { name: "查找版本对象类型" }));
    await user.click(screen.getByRole("option", { name: "交付物" }));
    await screen.findByText(/当前仅显示可核实的本页候选/);
    await user.click(screen.getByRole("button", { name: "下一页候选" }));
    await screen.findByText(/页读取失败/);
    expect(screen.queryByText(/没有符合条件的本项目候选/)).toBeNull();
    expect(screen.getByRole("button", { name: "保存版本清单" })).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("button", { name: "上一页候选" }));
    await screen.findByRole("checkbox", { name: "交付物 · 第一页交付物" });
    expect(screen.getByRole("button", { name: "保存版本清单" })).toHaveProperty("disabled", false);
  });

  it("空结果和查询失败保留原草稿范围，并可从已选区移除当前页之外的对象", async () => {
    const user = userEvent.setup(); const release = lifecycleRelease();
    api.queryDevelopmentReleaseCandidates.mockResolvedValueOnce(page([])).mockRejectedValueOnce(new Error("搜索暂不可用"));
    render(<LifecycleReleaseEditor root="root-a" release={release} snapshot={snapshot} candidateBaseline={releaseCandidateFixture()}
      onClose={vi.fn()} onChanged={vi.fn()} />);
    await user.click(screen.getByRole("combobox", { name: "查找版本对象类型" }));
    await user.click(screen.getByRole("option", { name: "交付物" }));
    await screen.findByText("没有符合条件的本项目候选，请调整查找条件。");
    expect(screen.getByRole("button", { name: "保存版本清单" })).toHaveProperty("disabled", false);
    await user.click(screen.getByRole("button", { name: "查找本项目对象" }));
    await screen.findByRole("alert");
    expect(screen.queryByText("没有符合条件的本项目候选，请调整查找条件。")).toBeNull();
    expect(screen.getByRole("button", { name: "保存版本清单" })).toHaveProperty("disabled", true);
    expect(within(screen.getByRole("region", { name: "已选择的版本范围" })).getAllByRole("listitem")).toHaveLength(release.items.length);
    const first = release.items[0];
    await user.click(screen.getByRole("button", { name: `移除功能：${first.title}` }));
    expect(screen.queryByRole("button", { name: `移除功能：${first.title}` })).toBeNull();
  });
});
