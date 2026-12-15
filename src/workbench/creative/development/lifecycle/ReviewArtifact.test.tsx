// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LifecycleQuality, ReviewRun } from "../../../../lib/developmentLifecycleDelivery";
import { lifecycleQuality } from "./lifecycleFixtures.testHelpers";
import LifecycleQualityPanel from "./LifecycleQualityPanel";

const api = vi.hoisted(() => ({ queryLifecycleQuality: vi.fn(), acceptLifecycleFeature: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycleDelivery", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleDelivery")>(), ...api,
}));
beforeEach(() => { vi.resetAllMocks(); });
afterEach(cleanup);

const run: ReviewRun = {
  buildLinkId: "link-a", runId: "run-a", digest: "d".repeat(64), repoName: "desktop", devProjectId: "dev-a",
  buildId: "build-12", artifactName: "desktop.zip", artifactSha256: "a".repeat(64), bytes: 1024,
  commit: "c".repeat(40), reportSha256: "b".repeat(64), sourceName: "回归测试", reportFile: "report.xml",
  observedAt: "2026-12-10T12:00:00Z", verdict: "pass", assertions: [{ name: "保留当前选择", status: "passed" }],
};
const execution = "构建制品测试执行";
const assertion = "第 1 项测试断言";
const verdict = "第 1 项人工结论";
const combo = (name: string) => screen.getByRole("combobox", { name });
const save = () => screen.getByRole("button", { name: "确认登记人工验收" });
function choose(name: string, option: string | RegExp) {
  fireEvent.click(combo(name));
  fireEvent.click(screen.getByRole("option", { name: option }));
}
function confirmPass() {
  choose(execution, /run-a/);
  choose(assertion, /保留当前选择/);
  choose(verdict, "通过");
}
function expectPassBlocked() {
  fireEvent.click(combo(verdict));
  expect(screen.getByRole("option", { name: "通过" }).getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(combo(verdict));
  expect(save()).toHaveProperty("disabled", true);
}
function show(overrides: Partial<LifecycleQuality> = {}) {
  api.queryLifecycleQuality.mockResolvedValue({ ...lifecycleQuality(), requiresArtifact: true, artifactRuns: [run], ...overrides });
  const onChanged = vi.fn();
  render(<LifecycleQualityPanel workspaceProjectId="root-a" featureId="feature-a" readOnly={false}
    onClose={vi.fn()} onFeature={vi.fn()} onEvidence={vi.fn()} onChanged={onChanged} />);
  return onChanged;
}
async function register(artifactRuns = [run]) {
  const onChanged = show({ artifactRuns });
  fireEvent.click(await screen.findByRole("button", { name: "登记人工验收" }));
  return onChanged;
}

describe("功能验收绑定制品测试执行", () => {
  it("没有可用执行时只可如实登记非通过，不能用手填提交绕过", async () => {
    api.acceptLifecycleFeature.mockResolvedValue("blocked");
    await register([]);
    expect(combo(execution)).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByRole("textbox", { name: "适用代码或构建快照" }), { target: { value: run.commit } });
    expectPassBlocked();
    choose(verdict, "阻塞");
    expect(save()).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByRole("textbox", { name: "说明或豁免理由" }), { target: { value: "缺失制品" } });
    fireEvent.click(save());
    await screen.findByRole("button", { name: "登记人工验收" });
    const body = api.acceptLifecycleFeature.mock.calls[0][2];
    expect(body).not.toHaveProperty("artifact");
    expect(body.results[0]).toMatchObject({ verdict: "blocked", evidenceId: "", note: "缺失制品" });
  });

  it("上限外执行明确标注待核验，切回仅人工操作后撤销通过", async () => {
    await register([{ ...run, verificationPending: true }]);
    confirmPass();
    expect(screen.getByText(/确认时将核对制品和报告/)).toBeTruthy();
    choose(execution, /不绑定制品/);
    expect(combo(execution).textContent).toContain("仅登记非通过");
    expectPassBlocked();
  });

  it("已有普通证据仍须逐项选择执行、断言和人工结论，双击只写一次", async () => {
    const user = userEvent.setup();
    let finish!: (id: string) => void;
    api.acceptLifecycleFeature.mockReturnValue(new Promise<string>((resolve) => { finish = resolve; }));
    const onChanged = await register();
    expectPassBlocked();
    choose(execution, /run-a/);
    expectPassBlocked();
    choose(assertion, /保留当前选择/);
    expect(save()).toHaveProperty("disabled", true);
    choose(verdict, "通过");
    await user.dblClick(save());
    expect(api.acceptLifecycleFeature).toHaveBeenCalledExactlyOnceWith("root-a", "feature-a", {
      operationId: expect.any(String), expectedRevision: 4, criteriaVersion: "criteria-1", scopeVersion: "scope-1",
      codeSnapshot: run.commit, artifact: { buildLinkId: run.buildLinkId, runId: run.runId, digest: run.digest },
      results: [{ criterion: "切换后保留选择", verdict: "pass", assertionName: "保留当前选择",
        evidenceKind: "artifact_test", evidenceId: run.runId, note: "" }],
    });
    expect(onChanged).not.toHaveBeenCalled();
    await act(async () => { finish("review-a"); });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["fail", "failed"], ["incomplete", "skipped"], ["fail", "passed"], ["incomplete", "passed"],
  ] as const)("执行 %s、所选断言 %s 时不能通过", async (result, status) => {
    await register([{ ...run, verdict: result, assertions: [
      { name: "待核对", status }, { name: "另一项", status: result === "fail" ? "failed" : "skipped" },
    ] }]);
    choose(execution, /run-a/);
    choose(assertion, /待核对/);
    expectPassBlocked();
    expect(api.acceptLifecycleFeature).not.toHaveBeenCalled();
  });

  it("不可核验的执行不可选", async () => {
    await register([{ ...run, unavailableReason: "报告摘要不一致" }, { ...run, runId: "run-b" }]);
    expect(screen.getByText(/报告摘要不一致/)).toBeTruthy();
    fireEvent.click(combo(execution));
    expect(screen.getByRole("option", { name: /run-a/ }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(combo(execution));
    expectPassBlocked();
  });

  it("更换执行后即使断言同名也要重新确认", async () => {
    await register([run, { ...run, runId: "run-b", digest: "e".repeat(64) }]);
    confirmPass();
    expect(save()).toHaveProperty("disabled", false);
    choose(execution, /run-b/);
    expectPassBlocked();
    choose(assertion, /保留当前选择/);
    expect(save()).toHaveProperty("disabled", true);
  });

  it("版本冲突后重读，同名标准不能沿用旧执行和结论，重新核对后提交最新修订", async () => {
    api.acceptLifecycleFeature.mockRejectedValueOnce(new Error("功能版本冲突")).mockResolvedValue("review-b");
    const onChanged = await register();
    confirmPass();
    fireEvent.click(save());
    const reload = await screen.findByRole("button", { name: "读取最新范围后重新核对" });
    expect(onChanged).not.toHaveBeenCalled();
    api.queryLifecycleQuality.mockResolvedValue({ ...lifecycleQuality(), revision: 5, scopeVersion: "scope-2",
      requiresArtifact: true, artifactRuns: [run] });
    fireEvent.click(reload);
    await screen.findByText("选择一次测试执行");
    expect(api.queryLifecycleQuality).toHaveBeenCalledTimes(2);
    expectPassBlocked();
    choose(execution, /run-a/);
    choose(assertion, /保留当前选择/);
    expect(save()).toHaveProperty("disabled", true);
    choose(verdict, "通过");
    fireEvent.click(save());
    await screen.findByRole("button", { name: "登记人工验收" });
    const [first, second] = api.acceptLifecycleFeature.mock.calls;
    expect(second[2]).toMatchObject({ expectedRevision: 5, scopeVersion: "scope-2" });
    expect(second[2].operationId).not.toBe(first[2].operationId);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("只读仍可按修订反查保存时的制品、摘要、断言和失效原因，当前版本匹配 %s", async (current) => {
    const revision = current ? 4 : 3;
    show({ readOnly: true, artifactRuns: [], history: [{
      id: "review-a", featureRevision: revision, criteriaVersion: "criteria-1", codeSnapshot: run.commit,
      actor: "人工", at: run.observedAt, current, artifact: run, staleReason: current ? null : "功能修订已改变",
      results: [{ criterion: "切换后保留选择", verdict: "pass", evidenceKind: "artifact_test", evidenceId: run.runId,
        assertionName: "保留当前选择", assertionStatus: "passed", note: "" }],
    }] });
    const history = within(await screen.findByRole("region", { name: "人工验收历史" }));
    expect(screen.queryByRole("button", { name: "登记人工验收" })).toBeNull();
    expect(screen.queryByRole("button", { name: "更新代码快照" })).toBeNull();
    const entry = history.getByRole("button", { name: new RegExp(`修订 ${revision}`) });
    expect(entry.textContent).toContain(run.artifactName);
    expect(entry.textContent).toContain(current ? "对应当前读取快照" : "历史快照，当前范围需重新核对");
    fireEvent.click(entry);
    if (!current) expect(history.getByText(/功能修订已改变/)).toBeTruthy();
    expect(history.getByText(/保留当前选择 · 通过/)).toBeTruthy();
    fireEvent.click(history.getByRole("button", { name: "查看完整提交与摘要" }));
    for (const value of [run.commit, run.artifactSha256, run.reportSha256, run.digest]) {
      expect(history.getByText(value)).toBeTruthy();
    }
  });

  it("旧人工记录可反查原始证据，不从当前执行补造制品", async () => {
    show({ history: [{ id: "legacy", featureRevision: 2, criteriaVersion: "old", codeSnapshot: "legacy-build",
      actor: "人工", at: run.observedAt, current: false, results: [{ criterion: "旧标准", verdict: "pass",
        evidenceKind: "acceptance", evidenceId: "record-a", evidenceTitle: "保存时的证据", note: "" }] }] });
    const history = within(await screen.findByRole("region", { name: "人工验收历史" }));
    fireEvent.click(history.getByRole("button", { name: /仅人工记录/ }));
    expect(history.getByText(/legacy-build/)).toBeTruthy();
    expect(history.getByRole("button", { name: "保存时的证据" })).toBeTruthy();
    expect(history.queryByText(run.artifactName)).toBeNull();
  });
});
