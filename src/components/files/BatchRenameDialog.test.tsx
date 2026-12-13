// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import BatchRenameDialog from "./BatchRenameDialog";

const ipc = vi.hoisted(() => ({ stat: vi.fn(), start: vi.fn(), cancel: vi.fn(), finish: vi.fn() }));
vi.mock("../../lib/filesWorkspace/fileJobs", () => ({
  cancelFileJob: ipc.cancel, finishFileJob: ipc.finish, registerFileJob: vi.fn(),
}));
vi.mock("../../lib/bridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/bridge")>()),
  fsStat: ipc.stat,
  fsBatchRenameJobStart: ipc.start,
}));
vi.mock("../../hooks/useLocale", () => ({ useLocale: () => ({ t: (key: string) => key }) }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

it.each([false, true])("旧任务取消回执不会修改新任务的取消状态（新任务请求中=%s）", async (cancelNewFirst) => {
  vi.useFakeTimers();
  ipc.stat.mockResolvedValue([]);
  const running = (id: string) => ({ id, kind: "rename", status: "running", phase: "executing",
    total: 1, done: 0, ok: 0, failed: 0, partial: 0, skipped: 0, cancelable: true, cancelRequested: false });
  ipc.start.mockResolvedValueOnce(running("old")).mockResolvedValueOnce(running("new"));
  let finishOld!: (value: unknown) => void;
  let acceptOldCancel!: (value: boolean) => void;
  ipc.finish.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }))
    .mockImplementationOnce(() => new Promise(() => {}));
  let acceptNewCancel!: (value: boolean) => void;
  ipc.cancel.mockImplementationOnce(() => new Promise((resolve) => { acceptOldCancel = resolve; }))
    .mockImplementationOnce(() => new Promise((resolve) => { acceptNewCancel = resolve; }));
  render(<BatchRenameDialog request={{ paneId: "p", paths: ["D:\\copy\\note.txt"] }} onClose={vi.fn()} />);
  const run = () => screen.getByRole("button", { name: "fw.batch.execute" });
  const cancel = () => screen.getByRole("button", { name: "fw.batch.cancelJob" });

  await act(() => vi.advanceTimersByTimeAsync(220));
  await act(async () => { fireEvent.click(run()); });
  fireEvent.click(cancel());
  expect(ipc.cancel).toHaveBeenNthCalledWith(1, "old");
  await act(async () => { finishOld({ job: { ...running("old"), status: "cancelled" }, report: null }); });

  await act(() => vi.advanceTimersByTimeAsync(220));
  await act(async () => { fireEvent.click(run()); });
  expect(ipc.start).toHaveBeenCalledTimes(2);
  if (cancelNewFirst) fireEvent.click(cancel());
  await act(async () => { acceptOldCancel(true); });
  expect((cancel() as HTMLButtonElement).disabled).toBe(cancelNewFirst);
  if (!cancelNewFirst) fireEvent.click(cancel());
  expect(ipc.cancel).toHaveBeenNthCalledWith(2, "new");
  await act(async () => { acceptNewCancel(true); });
  expect(screen.queryByRole("button", { name: "fw.batch.cancelJob" })).toBeNull();
});

describe("批量改名的完成核对", () => {
  it.each(["成功", "失败", "缺少单条回执", "缺少整份报告", "取消"])(
    "只核对实际提交的改名，处理结果：%s", async (outcome) => {
      vi.useFakeTimers();
      ipc.stat.mockResolvedValue([]);
      const unchanged = "D:\\copy\\abc.txt";
      const source = "D:\\copy\\DEF.txt";
      const target = "D:\\copy\\def.txt";
      const job = { id: "rename-1", kind: "rename", status: "running", phase: "executing",
        total: 1, done: 0, ok: 0, failed: 0, partial: 0, skipped: 0, cancelable: true, cancelRequested: false };
      ipc.start.mockResolvedValue(job);
      const failed = outcome === "失败";
      const reported = outcome !== "缺少单条回执";
      ipc.finish.mockResolvedValue({
        job: { ...job, status: outcome === "取消" ? "cancelled" : "completed", done: 1, ok: failed ? 0 : 1, failed: failed ? 1 : 0 },
        report: outcome === "缺少整份报告" || outcome === "取消" ? null : {
          ok: failed ? 0 : 1, failed: failed ? 1 : 0, partial: 0, skipped: 0,
          entries: reported ? [{ source, target, status: failed ? "failed" : "ok" }] : [],
        },
      });
      const onClose = vi.fn();
      render(<BatchRenameDialog request={{ paneId: "p", paths: [unchanged, source] }} onClose={onClose} />);
      fireEvent.click(screen.getByRole("button", { name: "fw.batch.mode.lower" }));
      await act(() => vi.advanceTimersByTimeAsync(220));
      expect(screen.getByText("fw.batch.statusUnchanged")).toBeTruthy();
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "fw.batch.execute" })); });
      expect(ipc.start).toHaveBeenCalledExactlyOnceWith([{ path: source, newName: "def.txt" }], expect.any(String));

      if (outcome === "成功") {
        expect(onClose).toHaveBeenCalledOnce();
      } else {
        expect(onClose).not.toHaveBeenCalled();
        const preview = screen.getByRole("table", { name: "fw.batch.previewAria" });
        expect(within(preview).getByRole("cell", { name: "DEF.txt" })).toBeTruthy();
        expect(within(preview).getByRole("cell", { name: "fw.batch.statusUnchanged" })).toBeTruthy();
        if (outcome === "缺少单条回执") expect(screen.getByText("fw.batch.unprocessed")).toBeTruthy();
      }
    },
  );
});

describe("批量改名前的目标检查", () => {
  it("每次修改方案后必须等当前目标检查完成，且发现同名不调用写入", async () => {
    vi.useFakeTimers();
    ipc.start.mockImplementation(() => new Promise(() => {}));
    let finishCheck!: (results: unknown[]) => void;
    ipc.stat.mockResolvedValueOnce([]).mockImplementationOnce(
      () => new Promise((resolve) => { finishCheck = resolve; }),
    );
    render(<BatchRenameDialog request={{ paneId: "p", paths: ["D:\\copy\\note.txt"] }} onClose={vi.fn()} />);
    const execute = () => screen.getByRole("button", { name: "fw.batch.execute" }) as HTMLButtonElement;

    expect(execute().disabled).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(220));
    expect(execute().disabled).toBe(false);
    fireEvent.change(screen.getByRole("textbox", { name: "fw.batch.prefix" }), { target: { value: "final_" } });
    expect(execute().disabled).toBe(true);
    fireEvent.click(execute());
    expect(ipc.start).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(220));
    expect(ipc.stat).toHaveBeenLastCalledWith(["D:\\copy\\final_note.txt"]);
    await act(async () => finishCheck([{ exists: true, path: "D:\\copy\\final_note.txt" }]));
    expect(execute().disabled).toBe(true);
    expect(screen.getByText("fw.batch.blocked")).toBeTruthy();
    expect(ipc.start).not.toHaveBeenCalled();
  });
});
