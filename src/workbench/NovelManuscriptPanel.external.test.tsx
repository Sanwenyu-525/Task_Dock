// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetWindowHostForTests, setWindowHostRole } from "../lib/windowHost";
const api = vi.hoisted(() => ({
  novelVolumeList: vi.fn(),
  novelVolumeSave: vi.fn(),
  novelVolumeDelete: vi.fn(),
  novelVolumeDeleteImpact: vi.fn(),
  novelChapterList: vi.fn(),
  novelChapterGet: vi.fn(),
  novelChapterSave: vi.fn(),
  novelChapterSaveContent: vi.fn(),
  novelChapterDelete: vi.fn(),
  novelChapterDeleteImpact: vi.fn(),
}));

const novelContextApi = vi.hoisted(() => ({
  novelCharacterList: vi.fn(), novelWorldviewList: vi.fn(), novelEntityRefList: vi.fn(),
}));
vi.mock("../lib/bridge", () => {
  Object.assign(api, {
    novelDraftInboxList: vi.fn(async () => ({ items: [] })),
    novelMobileCompanionGet: vi.fn(async () => null),
    novelMobileCompanionPush: vi.fn(async () => ({
      generatedAt: 0,
      pushedAt: 0,
      counts: { characters: 0, locations: 0, worldview: 0, timeline: 0, reviewIssues: 0 },
      changes: [],
    })),
    novelMobileReviewResolve: vi.fn(async () => ({ issueId: "", status: "fixed", pushedAt: 0, changes: [] })),
    novelReviewIssueMobileDrafts: vi.fn(async () => []),
  });
  return api;
});
vi.mock("./creative/novel/ipc", () => novelContextApi);
vi.mock("./creative/novel/manuscriptRecoveryIpc", async () => (await import("./creative/novel/manuscriptRecovery.testFixtures")).emptyManuscriptRecoveryApi);
import NovelManuscriptPanel from "./NovelManuscriptPanel";
import { useAgentOperationsStore } from "../store/useAgentOperationsStore";
import type { AgentOperation } from "../lib/bridge";
const volume = {
  id: "v1",
  projectId: "p1",
  title: "第一卷",
  sortOrder: 0,
  createdAt: "2026-11-16T09:00:00+00:00",
  updatedAt: "2026-11-16T09:00:00+00:00",
};

const chapter = {
  contentSha256: "sha-initial",
  id: "c1",
  projectId: "p1",
  volumeId: "v1",
  title: "第一章",
  wordCount: 4,
  sortOrder: 0,
  createdAt: "2026-11-16T09:00:00+00:00",
  updatedAt: "2026-11-16T09:00:00+00:00",
};

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function saveResult(id: string, content: string) {
  return {
    chapter: {
      ...chapter,
      id,
      content,
      wordCount: content.replace(/\s/g, "").length,
      // 后端保存成功后必定回传新哈希；用内容派生一个稳定值，供基线更新断言。
      contentSha256: `sha-${content}`,
    },
  };
}

beforeEach(() => {
  setWindowHostRole("workbench");
  vi.clearAllMocks();
  api.novelVolumeList.mockResolvedValue({ volumes: [volume] });
  api.novelChapterList.mockResolvedValue({ chapters: [chapter] });
  api.novelChapterGet.mockResolvedValue({ chapter: { ...chapter, content: "初稿内容" } });
  api.novelChapterSaveContent.mockImplementation(async (id: string, content: string) => saveResult(id, content));
  novelContextApi.novelCharacterList.mockResolvedValue({ characters: [] });
  novelContextApi.novelWorldviewList.mockResolvedValue({ entries: [], total: 0 });
  novelContextApi.novelEntityRefList.mockResolvedValue({ refs: [] });
});
afterEach(() => { cleanup(); __resetWindowHostForTests(); });
function renderPanel(options?: {
  archived?: boolean;
  projectId?: string;
  onNotice?: ReturnType<typeof vi.fn>;
  initialChapterId?: string | null;
  onInitialChapterApplied?: () => void;
}) {
  const onNotice = options?.onNotice ?? vi.fn();
  const flushRef: { current: (() => Promise<boolean>) | null } = { current: null };
  const view = render(
    <NovelManuscriptPanel
      projectId={options?.projectId ?? "p1"}
      archived={options?.archived ?? false}
      onNotice={onNotice}
      registerFlush={(flush) => {
        flushRef.current = flush;
      }}
      initialChapterId={options?.initialChapterId}
      onInitialChapterApplied={options?.onInitialChapterApplied}
    />,
  );
  return { onNotice, flushRef, view };
}

async function getPanel(flushRef: { current: (() => Promise<boolean>) | null }) {
  await screen.findAllByText("第一卷");
  const textarea = (await screen.findByLabelText("第一章正文")) as HTMLTextAreaElement;
  await waitFor(() => expect(flushRef.current).not.toBeNull());
  return textarea;
}

describe("正文外部提交刷新", () => {
  it("外部卷章提交刷新树和干净正文，不额外保存", async () => {
    useAgentOperationsStore.setState({ recent: [] });
    const { flushRef } = renderPanel();
    await getPanel(flushRef);
    api.novelVolumeList.mockResolvedValue({ volumes: [{ ...volume, title: "CLI 卷名" }] });
    api.novelChapterList.mockResolvedValue({ chapters: [{ ...chapter, title: "CLI 章名" }] });
    api.novelChapterGet.mockResolvedValue({ chapter: { ...chapter, title: "CLI 章名", content: "CLI 最新正文", contentSha256: "sha-cli" } });
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "manuscript-clean", projectId: "p1",
      resourceKind: "novel.chapter", status: "committed" } as AgentOperation] }));
    await screen.findAllByText("CLI 卷名");
    await waitFor(() => expect((screen.getByLabelText("CLI 章名正文") as HTMLTextAreaElement).value).toBe("CLI 最新正文"));
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });

  it("外部回读在途时开始输入，晚到正文不能覆盖本地草稿", async () => {
    useAgentOperationsStore.setState({ recent: [] });
    const { flushRef } = renderPanel();
    const textarea = await getPanel(flushRef);
    const remote = deferred<{ chapter: typeof chapter & { content: string } }>();
    api.novelChapterGet.mockReturnValue(remote.promise);
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "manuscript-race", projectId: "p1",
      resourceKind: "novel.chapter", status: "committed" } as AgentOperation] }));
    await waitFor(() => expect(api.novelChapterGet).toHaveBeenCalledTimes(2));
    fireEvent.change(textarea, { target: { value: "尚未保存的正文" } });
    await act(async () => { remote.resolve({ chapter: { ...chapter, content: "远端正文" } }); });
    expect(textarea.value).toBe("尚未保存的正文");
  });
});
