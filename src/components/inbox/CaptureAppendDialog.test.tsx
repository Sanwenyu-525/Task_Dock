/**
 * @vitest-environment jsdom
 */
//! CaptureAppendDialog：当前编辑笔记复用 store CAS；其他笔记按摘要 revision 追加。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import CaptureAppendDialog from "./CaptureAppendDialog";

const store = vi.hoisted(() => ({
  activeId: "n1" as string | null,
  load: vi.fn(async () => undefined),
  appendCaptures: vi.fn(),
}));

const api = vi.hoisted(() => ({
  notesList: vi.fn(),
  quickCaptureGet: vi.fn(),
  invokeCommand: vi.fn(),
}));

vi.mock("../../store/useNotesStore", () => {
  const useNotesStore = (selector: (state: typeof store) => unknown) => selector(store);
  return {
    useNotesStore: Object.assign(useNotesStore, {
      getState: () => store,
    }),
  };
});

vi.mock("../../lib/errors", () => ({
  invokeCommand: api.invokeCommand,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

vi.mock("../../lib/bridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/bridge")>()),
  notesList: api.notesList,
  quickCaptureGet: api.quickCaptureGet,
}));

const rows = [
  {
    id: "n1",
    title: "当前活动笔记",
    excerpt: "正文",
    content_chars: 2,
    revision: 3,
  },
  {
    id: "n2",
    title: "另一条笔记",
    excerpt: "其他",
    content_chars: 2,
    revision: 5,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  api.notesList.mockResolvedValue(rows);
  api.quickCaptureGet.mockImplementation(async (id: string) => ({
    id,
    client_id: id,
    kind: "text",
    content: `捕获正文 ${id}`,
    url: null,
    note: null,
    status: "inbox",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  }));
  api.invokeCommand.mockResolvedValue({
    note: { id: "n2", title: "另一条笔记", revision: 6 },
    appended: 1,
    skipped: 0,
  });
  store.appendCaptures.mockResolvedValue({
    note: { id: "n1", title: "当前活动笔记", revision: 4 },
    appended: 2,
    skipped: 0,
  });
});

afterEach(cleanup);

describe("CaptureAppendDialog", () => {
  it("目标为当前编辑笔记时复用 store appendCaptures，并同步正文 revision", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    const onClose = vi.fn();
    render(
      <CaptureAppendDialog
        open
        captureIds={["cap-1", "cap-2"]}
        onClose={onClose}
        onDone={onDone}
      />,
    );

    await user.click(await screen.findByRole("option", { name: /当前活动笔记/ }));
    await user.click(screen.getByRole("button", { name: "追加 2 条" }));
    await waitFor(() =>
      expect(store.appendCaptures).toHaveBeenCalledWith(["cap-1", "cap-2"]),
    );
    expect(api.invokeCommand).not.toHaveBeenCalled();
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ appended: 2, skipped: 0 }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("目标为其他笔记时直接调用 notes_append_captures 并带摘要 revision", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    const onClose = vi.fn();
    render(
      <CaptureAppendDialog open captureIds={["cap-1"]} onClose={onClose} onDone={onDone} />,
    );

    await user.click(await screen.findByRole("option", { name: /另一条笔记/ }));
    await user.click(screen.getByRole("button", { name: "追加 1 条" }));
    await waitFor(() =>
      expect(api.invokeCommand).toHaveBeenCalledWith("notes_append_captures", {
        id: "n2",
        captureIds: ["cap-1"],
        expectedRevision: 5,
      }),
    );
    expect(store.appendCaptures).not.toHaveBeenCalled();
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ appended: 1, skipped: 0 }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("预览展示真实捕获内容与预计长度，不使用占位文案", async () => {
    const user = userEvent.setup();
    render(
      <CaptureAppendDialog
        open
        captureIds={["cap-1"]}
        onClose={() => undefined}
        onDone={() => undefined}
      />,
    );

    await user.click(await screen.findByRole("option", { name: /当前活动笔记/ }));
    expect(await screen.findByText(/捕获正文 cap-1/)).toBeTruthy();
    expect(screen.getByText(/追加后预计约/)).toBeTruthy();
    expect(screen.getByText(/图片等附件不随追加迁移/)).toBeTruthy();
  });
});
