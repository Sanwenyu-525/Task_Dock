// @vitest-environment jsdom
import { createHash, webcrypto } from "node:crypto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LifecycleQuality, LifecycleRelease, ReleaseReview } from "../../../../lib/developmentLifecycleDelivery";
import { lifecycleQuality, lifecycleRelease, releaseCandidateFixture } from "./lifecycleFixtures.testHelpers";
import { LifecyclePublishDialog } from "./LifecycleReleaseForms";
import LifecycleReleasesView from "./LifecycleReleasesView";

const api = vi.hoisted(() => ({ queryLifecycleQuality: vi.fn(), queryLifecycleReleases: vi.fn(), writeLifecycleRelease: vi.fn(),
  queryLocalChannel: vi.fn(), executeLocalDelivery: vi.fn(), queryRemoteChannel: vi.fn(), executeRemoteDelivery: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycleDelivery", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleDelivery")>(), ...api,
}));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

const artifact: ReleaseReview["artifact"] = {
  buildLinkId: "link-a", runId: "run-a", digest: "d".repeat(64), repoName: "desktop", devProjectId: "dev-a",
  buildId: "build-12", artifactName: "desktop.zip", artifactSha256: createHash("sha256").update("abc").digest("hex"), bytes: 3,
  commit: "c".repeat(40), reportSha256: "b".repeat(64), sourceName: "回归测试", reportFile: "report.xml",
  observedAt: "2026-12-10T12:00:00Z", verdict: "pass",
};
const criterion = { criterion: "切换后保留选择", assertionName: "保留当前选择", note: "已人工复核" };
const review: ReleaseReview = { reviewId: "review-a", featureRevision: 4, reviewedAt: "2026-12-11T12:00:00Z",
  reviewer: "验收员", criteriaVersion: "criteria-1", artifact, criteria: [criterion] };
const latest: LifecycleQuality["history"][number] = {
  id: review.reviewId, featureRevision: 4, criteriaVersion: review.criteriaVersion, codeSnapshot: artifact.commit,
  actor: review.reviewer, at: review.reviewedAt, current: true, artifact, results: [{ ...criterion, verdict: "pass",
    evidenceKind: "artifact_test", evidenceId: artifact.runId, assertionStatus: "passed" }],
};
const button = (name: string) => screen.getByRole("button", { name });
function openRelease(release: LifecycleRelease) {
  api.queryLifecycleReleases.mockResolvedValue({ releases: [release], builds: [], deliverables: [],
    readOnly: false, truncated: false, nextBeforeId: null });
  api.writeLifecycleRelease.mockResolvedValue(release.id);
  render(<LifecycleReleasesView root="root-a" targetReleaseId={release.id} candidateBaseline={releaseCandidateFixture()}
    plans={[]} active revision={0} readOnly={false} onSelect={vi.fn()} onChanged={vi.fn()} />);
}
function publish(release: LifecycleRelease) {
  render(<LifecyclePublishDialog root="root-a" release={release} kind="publish" onClose={vi.fn()} onChanged={vi.fn()} />);
  for (const label of ["实际目标", "实际方式", "发布或撤回证据"]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value: "已记录" } });
  }
  return button("确认登记发布");
}

function selectFile(content: string, read = async () => new TextEncoder().encode(content).buffer) {
  const file = new File([content], artifact.artifactName);
  Object.defineProperty(file, "arrayBuffer", { value: read });
  fireEvent.change(screen.getByLabelText("选择实际交付文件"), { target: { files: [file] } });
}

const confirmation = () => screen.getByRole("checkbox", { name: "我已核对交付文件并确认登记发布" });

describe("版本验收制品", () => {
  it("本机发布明确确认后提交文件摘要与交付区版本", async () => {
    const release = lifecycleRelease();
    release.items[0].review = review;
    api.queryLocalChannel.mockResolvedValue({ active: null, previous: null, directory: null, sequence: 3 });
    api.executeLocalDelivery.mockResolvedValue({});
    openRelease(release);
    fireEvent.click(await screen.findByRole("button", { name: "发布到本机" }));
    const consent = await screen.findByRole("checkbox", { name: /确认发布到本机/ });
    expect((button("确认发布到本机") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(consent);
    fireEvent.click(button("确认发布到本机"));
    await waitFor(() => expect(api.executeLocalDelivery).toHaveBeenCalledWith("root-a", expect.objectContaining({
      releaseId: release.id, expectedSequence: 3, rollback: false, confirmed: true,
      approval: { confirmed: true, files: [{ name: artifact.artifactName, bytes: 3, sha256: artifact.artifactSha256 }] },
    })));
    expect(api.writeLifecycleRelease).not.toHaveBeenCalled();
  });

  it("远端部署先确认，成功回读后可回滚，失败必须重新核对", async () => {
    const release = lifecycleRelease();
    release.locallyManaged = true;
    release.status = "published";
    const candidate = { releaseId: release.id, version: release.version, files: [] };
    const current = { active: candidate, previous: { version: "old", files: [] }, sequence: 1 };
    api.queryRemoteChannel.mockResolvedValueOnce({ token: "v0", current: null, candidate })
      .mockResolvedValue({ token: "v1", current, candidate });
    api.executeRemoteDelivery.mockResolvedValueOnce(current).mockRejectedValueOnce(new Error("远端副本损坏"));
    openRelease(release);
    fireEvent.click(await screen.findByRole("button", { name: "远端部署" }));
    const consent = await screen.findByRole("checkbox", { name: /确认部署到共享目录/ });
    expect((button("确认部署到共享目录") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(consent);
    fireEvent.click(button("确认部署到共享目录"));
    fireEvent.click(await screen.findByRole("checkbox", { name: /确认回滚远端版本/ }));
    expect(api.executeRemoteDelivery).toHaveBeenCalledWith("root-a", expect.objectContaining({
      releaseId: release.id, expectedToken: "v0", rollback: false, confirmed: true,
    }));
    fireEvent.click(button("确认回滚远端版本"));
    expect(await screen.findByText(/远端副本损坏/)).toBeTruthy();
    expect(api.executeRemoteDelivery).toHaveBeenLastCalledWith("root-a", expect.objectContaining({
      releaseId: release.id, expectedToken: "v1", rollback: true, confirmed: true,
    }));
    expect((screen.getByRole("checkbox", { name: /确认回滚远端版本/ }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(button("重新核对远端状态"));
    await waitFor(() => expect(api.queryRemoteChannel).toHaveBeenCalledTimes(3));
    expect(api.executeLocalDelivery).not.toHaveBeenCalled();
  });

  it("本机回滚只针对当前版本，失败后保留核验提示", async () => {
    const release = lifecycleRelease();
    release.locallyManaged = true;
    release.status = "published";
    api.queryLocalChannel.mockResolvedValue({ active: { releaseId: release.id, version: release.version },
      previous: { version: "0.9", files: [] }, sequence: 2 });
    api.executeLocalDelivery.mockRejectedValue(new Error("历史文件校验失败"));
    openRelease(release);
    fireEvent.click(await screen.findByRole("button", { name: "本机交付区" }));
    expect(screen.queryByRole("button", { name: "登记撤回" })).toBeNull();
    fireEvent.click(await screen.findByRole("checkbox", { name: /确认回滚到上一版/ }));
    fireEvent.click(button("确认回滚到上一版"));
    expect(await screen.findByText(/历史文件校验失败/)).toBeTruthy();
    expect(api.executeLocalDelivery).toHaveBeenCalledWith("root-a", expect.objectContaining({
      expectedSequence: 2, rollback: true, approval: null,
    }));
  });

  it.each([true, false])("草稿显式保存绑定结果，移除后不再传验收 ID（保留绑定=%s）", async keep => {
    const release = lifecycleRelease();
    if (!keep) release.items[0].review = review;
    api.queryLifecycleQuality.mockResolvedValue({ ...lifecycleQuality(), revision: keep ? 5 : 4, requiresArtifact: true, history: [latest] });
    openRelease(release);
    fireEvent.click(await screen.findByRole("button", { name: "维护版本草稿" }));
    fireEvent.click(button("核对验收制品：预览功能"));
    await screen.findByText(/通过断言 · 保留当前选择/);
    expect(api.queryLifecycleQuality).toHaveBeenCalledWith("root-a", "feature-a");
    fireEvent.click(button(keep ? "绑定验收制品" : "移除绑定"));
    expect(screen.getByText(keep ? /已绑定 · desktop.zip · 构建 build-12/ : /未绑定制品，可先保存草稿/)).toBeTruthy();
    expect(api.writeLifecycleRelease).not.toHaveBeenCalled();
    fireEvent.click(button("保存版本清单"));
    await waitFor(() => expect(api.writeLifecycleRelease).toHaveBeenCalledExactlyOnceWith("root-a", expect.objectContaining({
      kind: "edit", items: [{ kind: "feature", id: "feature-a", ...(keep ? { reviewId: review.reviewId } : {}) }],
    })));
  });

  it("最新验收已过期时不回退绑定更早的通过结论", async () => {
    api.queryLifecycleQuality.mockResolvedValue({ ...lifecycleQuality(), history: [
      { ...latest, current: false, staleReason: "构建已变化" }, { ...latest, id: "older" },
    ] });
    openRelease(lifecycleRelease());
    fireEvent.click(await screen.findByRole("button", { name: "维护版本草稿" }));
    fireEvent.click(button("核对验收制品：预览功能"));
    await screen.findByText(/最新人工验收已过期。构建已变化/);
    expect(screen.queryByRole("button", { name: /绑定验收制品|更换验收制品/ })).toBeNull();
    expect(api.writeLifecycleRelease).not.toHaveBeenCalled();
  });

  it("发布历史可追溯保存的断言与摘要，不查询当前功能验收", async () => {
    const release = lifecycleRelease();
    release.status = "published";
    release.items[0].review = review;
    release.events = [{ kind: "publish", actor: "发布员", at: "2026-12-12", target: "内测", method: "手动", evidence: "回执" }];
    openRelease(release);
    const history = within(await screen.findByRole("region", { name: "发布事件历史" }));
    fireEvent.click(history.getByRole("button", { name: "查看发布与撤回时的验收制品" }));
    fireEvent.click(history.getByRole("button", { name: "预览功能 · desktop.zip" }));
    expect(history.getByText(/通过断言 · 保留当前选择/)).toBeTruthy();
    fireEvent.click(history.getByRole("button", { name: "查看完整提交与摘要" }));
    expect(history.getByText(artifact.artifactSha256)).toBeTruthy();
    expect(history.getByText(artifact.reportSha256)).toBeTruthy();
    expect(api.queryLifecycleQuality).not.toHaveBeenCalled();
  });

  it.each(["功能", "构建"])("%s缺少对应制品时填写完整发布信息也无法登记", kind => {
    const release = lifecycleRelease();
    release.items[0].requiresArtifact = true;
    if (kind === "构建") {
      release.items[0].review = review;
      release.items.push({ kind: "build", id: "other-link", title: "另一次构建", detail: "", trace: [] });
    }
    const submit = publish(release);
    expect(screen.getByText(/缺少对应的验收制品/).textContent).toContain(kind === "功能" ? "功能「预览功能」" : "构建「另一次构建」");
    expect(screen.queryByLabelText("选择实际交付文件")).toBeNull();
    expect(submit).toHaveProperty("disabled", true);
    expect(api.writeLifecycleRelease).not.toHaveBeenCalled();
  });

  it("同名同大小文件仍核对摘要，重新选文件撤销授权，勾选后需显式登记", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const release = lifecycleRelease();
    release.items[0].review = review;
    const submit = publish(release);
    expect(submit).toHaveProperty("disabled", true);
    selectFile("abd");
    await screen.findByText(/不匹配|不一致/);
    expect(submit).toHaveProperty("disabled", true);
    for (let attempt = 0; attempt < 2; attempt++) {
      selectFile("abc");
      expect(submit).toHaveProperty("disabled", true);
      await waitFor(() => expect(confirmation()).toHaveProperty("disabled", false));
      expect(confirmation()).toHaveProperty("checked", false);
      expect(submit).toHaveProperty("disabled", true);
      fireEvent.click(confirmation());
      expect(submit).toHaveProperty("disabled", false);
      expect(api.writeLifecycleRelease).not.toHaveBeenCalled();
    }
    fireEvent.click(submit);
    await waitFor(() => expect(api.writeLifecycleRelease).toHaveBeenCalledExactlyOnceWith("root-a", expect.objectContaining({
      kind: "publish", releaseId: release.id, expectedRevision: release.revision,
      approval: { confirmed: true, files: [{ name: artifact.artifactName, bytes: 3, sha256: artifact.artifactSha256 }] },
    })));
  });

  it("多功能共享制品只核对一次，同名不同摘要的制品必须分别匹配，提交前再读交付副本", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const release = lifecycleRelease();
    const first = release.items[0];
    first.review = review;
    release.items.push({ ...first, id: "second", review: { ...review, reviewId: "second-review" } },
      { ...first, id: "third", review: { ...review, reviewId: "third-review",
        artifact: { ...artifact, artifactSha256: createHash("sha256").update("def").digest("hex") } } });
    const submit = publish(release);
    let contents = "abc";
    selectFile(contents, async () => new TextEncoder().encode(contents).buffer);
    await screen.findByText(/核对交付文件 · 1 \/ 2/);
    expect(confirmation()).toHaveProperty("disabled", true);
    selectFile("abc");
    await screen.findByText(/请勿重复选择/);
    selectFile("def");
    await waitFor(() => expect(confirmation()).toHaveProperty("disabled", false));
    fireEvent.click(confirmation());
    contents = "xyz";
    fireEvent.click(submit);
    await screen.findByText(/SHA-256 与验收制品不一致/);
    expect(api.writeLifecycleRelease).not.toHaveBeenCalled();
    expect(submit).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("实际目标")).toHaveProperty("value", "已记录");
  });
});
