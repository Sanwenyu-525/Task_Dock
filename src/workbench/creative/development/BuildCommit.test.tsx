// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuildCommitVerification } from "../../../lib/developmentEvidence";
import type { BuildCommitRequest } from "./ipc";
import type { DwsLedgerBuild } from "./types";
import { BuildCommit, BuildCommitEvidence } from "./BuildCommit";
import BuildTracePanel from "./BuildTracePanel";
import LifecycleEvidenceDetail from "./lifecycle/LifecycleEvidenceDetail";

const api = vi.hoisted(() => ({
  dwsBuildCommit: vi.fn(), dwsBuildTrace: vi.fn(), dwsDevelopmentSummary: vi.fn(), read: vi.fn(),
}));
vi.mock("./ipc", () => api);
vi.mock("../../../lib/developmentEvidence", () => ({ readDevelopmentEvidence: api.read }));
afterEach(cleanup);
const sha = "abc01234".repeat(5);
const secondSha = "abc01234" + "a".repeat(32);
const build: DwsLedgerBuild = {
  id: "b02-desktop-r1", repoRoot: "D:/client", repoName: "客户端", snapshot: "snap-02",
  ledgerDigest: "1".repeat(64), commit: sha, shortCommit: sha.slice(0, 7), dirty: false,
  status: "failed", exitCode: 1, host: "test", tasks: ["task-1"], platform: "desktop", config: "debug",
  startedAt: "2026-12-12T00:00:00Z", finishedAt: null, durationMs: 100, artifacts: [], logPath: null,
};
const second = { ...build, repoRoot: "E:/core", repoName: "公共库", ledgerDigest: "2".repeat(64),
  status: "succeeded", exitCode: 0, commit: secondSha };
const props = { projectId: "p", devProjectId: "client", build };
const request = { projectId: "p", devProjectId: "client", buildId: build.id, ledgerDigest: build.ledgerDigest! };
function proof(commit = sha, subject = "调整文档筛选"): BuildCommitVerification {
  const time = "2026-12-12T10:00:00Z";
  return { state: "verified", reason: "三个来源一致", declaredCommit: commit, snapshotId: "snap-02",
    snapshotCommit: commit, gitCommit: { sha: commit, committedAt: time, subject }, observedAt: time };
}
const result = { ...request, verification: proof() };
const panel = { projectId: "p", projectName: "应用", kind: "development" as const, archived: false,
  rootPath: null, rootExists: false, devProjectId: null, onNotice: vi.fn(), switchModule: vi.fn() };
const rows = [build, second, { ...build, id: "b02-desktop-r2", status: "succeeded", exitCode: 0 }];
const trace = {
  ledgerAvailable: true, sources: [build, second].map((item, index) => ({
    repoRoot: item.repoRoot, available: true, devProjectId: index ? "other" : "client",
  })), tasks: [], snapshots: [], links: [], builds: rows, acceptanceRecords: [],
  acceptanceTasksTotal: 0, acceptanceTasksCovered: 0,
};
beforeEach(() => {
  vi.resetAllMocks();
  api.dwsDevelopmentSummary.mockResolvedValue({ summary: { projectId: "p", tasks: [] } });
  api.dwsBuildTrace.mockResolvedValue({ trace });
  api.dwsBuildCommit.mockImplementation(async (selection: BuildCommitRequest) => ({
    ...selection, verification: selection.devProjectId === "other" ? proof(secondSha, "公共库变更") : proof(),
  }));
});

describe("按构建的精确提交追溯", () => {
  it("首行失败构建仍可核验来源，选同号跨仓构建不会串行或沿用上个仓库", async () => {
    render(<BuildTracePanel {...panel} />);
    await screen.findByText("调整文档筛选");
    expect(api.dwsBuildCommit.mock.calls).toEqual([[request]]);
    const detail = within(screen.getByRole("region", { name: "构建详情" }));
    expect(detail.getByText(sha)).toBeTruthy();
    expect(detail.getByText("1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "选择构建 b02-desktop-r1（公共库）" }));
    await detail.findByText("公共库变更");
    expect(detail.queryByText(sha)).toBeNull();
    expect(api.dwsBuildCommit).toHaveBeenLastCalledWith({ ...request, devProjectId: "other", ledgerDigest: second.ledgerDigest });
  });

  it("完整 SHA 能找回同一提交的多条构建，前缀保留碰撞并与状态筛选交叉", async () => {
    render(<BuildTracePanel {...panel} />);
    const query = await screen.findByLabelText("按提交号筛选构建");
    const search = (value: string) => fireEvent.change(query, { target: { value } });
    search("ABC01234");
    expect(screen.getAllByRole("button", { name: /^选择构建 / })).toHaveLength(3);
    search(sha.toUpperCase());
    expect(screen.getAllByRole("button", { name: /^选择构建 / })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "成功 1" }));
    expect(screen.getByText("构建详情 b02-desktop-r2")).toBeTruthy();
    search("123456789");
    expect(screen.queryByText("提交一致")).toBeNull();
    expect(screen.getByText(/没有匹配该提交号/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清除搜索" }));
    await screen.findByText("公共库变更");
  });

  it("键盘展开并重查后展示冲突双方，移除旧的成功结论", async () => {
    const user = userEvent.setup();
    render(<BuildCommit {...props} />);
    const expand = await screen.findByRole("button", { name: "提交详情" });
    expand.focus();
    await user.keyboard("{Enter}");
    expect(expand.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/提交时间/)).toBeTruthy();
    await user.keyboard(" ");
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    api.dwsBuildCommit.mockResolvedValueOnce({ ...result, verification: { ...proof(), gitCommit: null,
      snapshotCommit: secondSha, state: "conflict", reason: "快照不一致" } });
    await user.click(screen.getByRole("button", { name: "重新核验" }));
    await screen.findByText("提交冲突");
    expect(screen.getByText(secondSha)).toBeTruthy();
    expect(screen.queryByText("提交一致")).toBeNull();
  });

  it("读取失败可重试，等待时禁止重复核验", async () => {
    api.dwsBuildCommit.mockRejectedValueOnce(new Error("仓库离线"));
    render(<BuildCommit {...props} />);
    expect((screen.getByRole("button", { name: "重新核验" }) as HTMLButtonElement).disabled).toBe(true);
    await screen.findByText(/仓库离线/);
    fireEvent.click(screen.getByRole("button", { name: "重新核验" }));
    await screen.findByText("提交一致");
    expect(api.dwsBuildCommit).toHaveBeenCalledTimes(2);
  });

  it("切换后迟到的结果不能覆盖另一个项目中的同号构建", async () => {
    let finish!: (value: typeof result) => void;
    api.dwsBuildCommit.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const { rerender } = render(<BuildCommit {...props} />);
    rerender(<BuildCommit projectId="b" devProjectId="other" build={second} />);
    await screen.findByText("公共库变更");
    await act(async () => finish(result));
    expect(screen.queryByText(sha)).toBeNull();
    expect(screen.getByText(secondSha)).toBeTruthy();
  });

  it.each([{ commit: null }, { commit: "abcd123" }, { ledgerDigest: null }])("缺少提交证据不请求 Git %o", patch => {
    render(<BuildCommit {...props} build={{ ...build, ...patch }} />);
    expect(screen.getByText(/无法核验/)).toBeTruthy();
    expect(api.dwsBuildCommit).not.toHaveBeenCalled();
  });

  it("仓库身份不明确不查，返回台账错配不显示成功", async () => {
    const { rerender } = render(<BuildCommit {...props} devProjectId={null} />);
    expect(api.dwsBuildCommit).not.toHaveBeenCalled();
    api.dwsBuildCommit.mockResolvedValueOnce({ ...result, ledgerDigest: second.ledgerDigest });
    rerender(<BuildCommit {...props} />);
    await screen.findByText(/与当前构建不符/);
    expect(screen.queryByText("提交一致")).toBeNull();
  });

  it.each(["dirty", "incomplete", "unavailable"] as const)("独立显示 %s，不能显示已核实", state => {
    render(<BuildCommitEvidence verification={{ ...proof(), state, reason: "本次核验受限" }} />);
    expect(screen.getByText("本次核验受限")).toBeTruthy();
    expect(screen.queryByText("提交一致")).toBeNull();
  });

  it("在原记录里复用同一份核验结果，保留可展开的原台账", async () => {
    api.read.mockResolvedValueOnce({ workspaceProjectId: "p", kind: "build", id: "link-1", title: build.id,
      available: true, buildCommitVerification: proof(), record: { dev_project_id: "client", repo_name: "客户端", build: { id: build.id } } });
    render(<LifecycleEvidenceDetail workspaceProjectId="p" evidence={{ kind: "build", id: "link-1" }}
      sourceLabel="交付清单" onClose={vi.fn()} />);
    await screen.findByText("调整文档筛选");
    expect(screen.getByText(sha)).toBeTruthy();
    expect(screen.getByText(/只核对当前登记仓库/)).toBeTruthy();
    const raw = screen.getByRole("button", { name: "构建关联与当前台账" });
    fireEvent.click(raw);
    await waitFor(() => expect(raw.getAttribute("aria-expanded")).toBe("true"));
    expect(api.dwsBuildCommit).not.toHaveBeenCalled();
  });

  it("历史关联没有明确登记仓库时不把当前默认仓库的同号台账展示为原件", async () => {
    api.read.mockResolvedValueOnce({ workspaceProjectId: "p", kind: "build", id: "legacy", title: build.id,
      available: true, buildCommitVerification: proof(), text: sha, record: { dev_project_id: null, build: { commit: sha } } });
    const view = render(<LifecycleEvidenceDetail workspaceProjectId="p" evidence={{ kind: "build", id: "legacy" }}
      sourceLabel="交付清单" onClose={vi.fn()} />);
    await screen.findByText(/历史关联未指定仓库/);
    expect(view.baseElement.textContent).not.toContain(sha);
    expect(screen.queryByText("提交一致")).toBeNull();
  });
});
