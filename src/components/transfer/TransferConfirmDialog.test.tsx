// @vitest-environment jsdom
//! 发送预览一致性：参数变了必须失效，执行必须用快照参数。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const validateTarget = vi.fn();
const previewTransfer = vi.fn();
const executeTransfer = vi.fn();
const getBatch = vi.fn();

vi.mock("../../lib/crossTab/transferClient", () => ({
  DEFAULT_OPTIONS: {
    conflict: "rename",
    textFormat: "txt",
    textMode: "separate",
    fileOperation: "copy",
    urlMode: "url",
  },
  validateTarget: (...args: unknown[]) => validateTarget(...args),
  previewTransfer: (...args: unknown[]) => previewTransfer(...args),
  executeTransfer: (...args: unknown[]) => executeTransfer(...args),
  getBatch: (...args: unknown[]) => getBatch(...args),
  addItems: vi.fn(),
  removeItems: vi.fn(),
  getItem: vi.fn(),
  reorderItems: vi.fn(),
  pinItem: vi.fn(),
  clearTemporary: vi.fn(),
  listItems: vi.fn().mockResolvedValue({ items: [], total: 0 }),
  getCounts: vi.fn().mockResolvedValue({ total: 0, ready: 0, failed: 0, pinned: 0 }),
  updateContext: vi.fn(),
}));

import TransferConfirmDialog, { type TransferConfirmDialogProps } from "./TransferConfirmDialog";
import { useTransferStore } from "../../store/useTransferStore";
import { t } from "../../i18n";

const options = {
  conflict: "rename" as const,
  textFormat: "txt" as const,
  textMode: "separate" as const,
  fileOperation: "copy" as const,
  urlMode: "url" as const,
};

const preview = {
  targetModule: "files",
  targetRef: "D:\\out",
  targetValid: true,
  targetMessage: "",
  counts: { text: 1, richtext: 0, image: 0, file: 0, directory: 0, url: 0, clipboard: 0, entity: 0, unsupported: 0 },
  plannedFiles: 1,
  conflicts: [],
  unsupported: [],
  warnings: [],
  moveRemovesSources: 0,
  estimatedBytes: 12,
};

const reviewPreview = {
  ...preview,
  previewKey: "review-v1",
  reviewItems: [
    { itemId: "a", title: "合同.pdf", reason: "上次移动结果不明", target: "D:\\previous" },
    { itemId: "b", title: "发票.pdf", reason: "上次写入未确认", target: null },
  ],
};

afterEach(() => cleanup());

async function openDialog(overrides: Partial<TransferConfirmDialogProps> = {}) {
  const props = {
    open: true,
    ids: ["a"],
    target: { module: "files", ref: preview.targetRef },
    options,
    onOptionsChange: vi.fn(),
    onClose: vi.fn(),
    onNotify: vi.fn(),
    onExecuted: vi.fn(),
    ...overrides,
  };
  const view = render(<TransferConfirmDialog {...props} />);
  await screen.findByText(preview.targetRef);
  return {
    ...view,
    props,
    confirm: screen.getByRole("button", { name: "确认发送" }) as HTMLButtonElement,
    update: screen.getByRole("button", { name: "更新预览" }) as HTMLButtonElement,
  };
}

function delayNextValidation() {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  validateTarget.mockReturnValueOnce(pending.then(() => ({ valid: true })));
  return () => act(async () => finish());
}

beforeEach(() => {
  validateTarget.mockReset().mockResolvedValue({ valid: true, message: "", displayName: "D:\\out" });
  previewTransfer.mockReset().mockResolvedValue(preview);
  executeTransfer.mockReset().mockResolvedValue({
    id: "b1",
    targetModule: "files",
    targetRef: "D:\\out",
    operation: "copy",
    status: "running",
    total: 1,
    ok: 0,
    failed: 0,
    skipped: 0,
    jobIds: [],
    entries: [],
    undoState: "available",
    undoReason: "",
    message: "",
    createdAt: "",
    updatedAt: "",
  });
  getBatch.mockReset().mockResolvedValue({
    ...preview,
    id: "b1",
    status: "completed",
    ok: 1,
    total: 1,
    targetModule: "files",
    targetRef: "D:\\out",
    operation: "copy",
    jobIds: [],
    entries: [],
    undoState: "available",
    undoReason: "",
    message: "",
    createdAt: "",
    updatedAt: "",
  });
  useTransferStore.setState({ busy: false, activeBatch: null, pending: null });
});

describe("TransferConfirmDialog", () => {
  it("打开时先校验目标再出预览", async () => {
    render(
      <TransferConfirmDialog
        open
        onClose={() => undefined}
        ids={["a"]}
        target={{ module: "files", ref: "D:\\out" }}
        options={options}
        onOptionsChange={() => undefined}
        onNotify={() => undefined}
      />,
    );
    await waitFor(() => expect(previewTransfer).toHaveBeenCalledTimes(1));
    expect(validateTarget).toHaveBeenCalled();
    expect(await screen.findByText("发送预览")).toBeTruthy();
  });

  it("目标失效时不产生预览，确认按钮不可用", async () => {
    validateTarget.mockResolvedValue({ valid: false, message: "目标目录不存在", displayName: "" });
    render(
      <TransferConfirmDialog
        open
        onClose={() => undefined}
        ids={["a"]}
        target={{ module: "files", ref: "D:\\missing" }}
        options={options}
        onOptionsChange={() => undefined}
        onNotify={() => undefined}
      />,
    );
    await waitFor(() => expect(screen.getByText("目标目录不存在")).toBeTruthy());
    expect(previewTransfer).not.toHaveBeenCalled();
  });

  it("确认执行时使用快照参数，而不是当前表单", async () => {
    render(
      <TransferConfirmDialog
        open
        onClose={() => undefined}
        ids={["a"]}
        target={{ module: "files", ref: "D:\\out" }}
        options={options}
        onOptionsChange={() => undefined}
        onNotify={() => undefined}
      />,
    );
    await waitFor(() => expect(previewTransfer).toHaveBeenCalledTimes(1));
    const confirm = screen.getByRole("button", { name: /确认发送/ }) as HTMLButtonElement;
    await waitFor(() => expect(confirm.disabled).toBe(false));
    await userEvent.click(confirm);
    await waitFor(() => expect(executeTransfer).toHaveBeenCalledTimes(1));
    expect(executeTransfer.mock.calls[0][0]).toEqual(["a"]);
    expect(executeTransfer.mock.calls[0][1]).toEqual({ module: "files", ref: "D:\\out" });
    expect(executeTransfer.mock.calls[0][2]).toEqual(options);
  });

  it("异步校验开始就锁定发送和更新预览，重复点击只发一次", async () => {
    const { confirm, update, props } = await openDialog();
    const finish = delayNextValidation();
    await userEvent.dblClick(confirm);
    expect(validateTarget).toHaveBeenCalledTimes(2);
    expect(confirm.disabled).toBe(true);
    expect(update.disabled).toBe(true);
    expect(executeTransfer).not.toHaveBeenCalled();
    await finish();
    expect(executeTransfer).toHaveBeenCalledTimes(1);
    expect(props.onExecuted).toHaveBeenCalledTimes(1);
  });

  it("确认校验抛错时给出反馈，更新预览失败也能继续重试", async () => {
    const { confirm, update, props } = await openDialog();
    validateTarget.mockRejectedValueOnce(new Error("目录校验超时"));
    await userEvent.click(confirm);
    expect(await screen.findByText("目录校验超时")).toBeTruthy();
    expect(props.onNotify).toHaveBeenCalledWith("目录校验超时", "error");
    expect(confirm.disabled).toBe(true);
    expect(update.disabled).toBe(false);
    previewTransfer.mockRejectedValueOnce(new Error("预览暂不可用"));
    await userEvent.click(update);
    expect(await screen.findByText("预览暂不可用")).toBeTruthy();
    expect(confirm.disabled).toBe(true);
    expect(update.disabled).toBe(false);
    expect(executeTransfer).not.toHaveBeenCalled();
    await userEvent.click(update);
    await screen.findByText(preview.targetRef);
    await userEvent.click(confirm);
    expect(executeTransfer).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["关闭", { open: false }],
    ["更换条目", { ids: ["b"] }],
    ["更换目录", { target: { module: "files", ref: "D:\\other" } }],
    ["修改选项", { options: { ...options, fileOperation: "move" as const } }],
  ] satisfies [string, Partial<TransferConfirmDialogProps>][])("%s后忽略迟到的确认校验，即使参数已恢复", async (_, change) => {
    const { confirm, props, rerender } = await openDialog();
    const finish = delayNextValidation();
    await userEvent.click(confirm);
    rerender(<TransferConfirmDialog {...props} {...change} />);
    rerender(<TransferConfirmDialog {...props} />);
    await finish();
    expect(executeTransfer).not.toHaveBeenCalled();
    expect(props.onNotify).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("卸载后迟到的校验不能提交发送", async () => {
    const { confirm, unmount } = await openDialog();
    const finish = delayNextValidation();
    await userEvent.click(confirm);
    unmount();
    await finish();
    expect(executeTransfer).not.toHaveBeenCalled();
  });

  it("点击取消立即终止确认，不依赖父组件何时关闭弹框", async () => {
    const { confirm, props } = await openDialog();
    const finish = delayNextValidation();
    await userEvent.click(confirm);
    await userEvent.click(screen.getByRole("button", { name: "取消" }));
    await finish();
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(executeTransfer).not.toHaveBeenCalled();
  });

  it("校验通过后目录在预览期间失效也能看到原因并更新预览", async () => {
    previewTransfer.mockResolvedValueOnce({ ...preview, targetValid: false, targetMessage: "目标目录已移动" });
    const { confirm, update } = await openDialog();
    expect(screen.getByRole("alert").textContent).toContain("目标目录已移动");
    expect(confirm.disabled).toBe(true);
    await userEvent.click(update);
    expect(confirm.disabled).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("普通条目预览与执行使用相同的规范化参数，并传回预览凭据", async () => {
    previewTransfer.mockResolvedValueOnce({ ...preview, previewKey: "batch-v1", reviewItems: [] });
    const target = { module: "files", ref: preview.targetRef };
    const { confirm, rerender, props } = await openDialog({
      ids: ["b", "a", "b"],
      target: { ...target, ref: " D:\\out " },
    });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(previewTransfer).toHaveBeenCalledWith(["a", "b"], target, options);
    const finish = delayNextValidation();
    await userEvent.click(confirm);
    rerender(<TransferConfirmDialog {...props} ids={["a", "b"]} target={target} options={{ ...options }} />);
    await finish();
    expect(executeTransfer).toHaveBeenCalledWith(["a", "b"], target, options, undefined, "batch-v1");
  });

  it("列出每项核对信息，勾选仅对当前预览生效，更新后传最新凭据", async () => {
    previewTransfer.mockResolvedValueOnce(reviewPreview)
      .mockResolvedValueOnce({ ...reviewPreview, previewKey: "review-v2" });
    const { confirm, update, rerender, props } = await openDialog({ ids: ["a", "b"] });
    expect(screen.getByText(t("transfer.reviewNotice"))).toBeTruthy();
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    reviewPreview.reviewItems.forEach((item, index) => {
      const destination = item.target ? [t("transfer.reviewTarget"), item.target] : [t("transfer.reviewUnknown")];
      for (const text of [item.title, item.reason, ...destination]) {
        expect(rows[index].textContent).toContain(text);
      }
    });
    const checkbox = () => screen.getByRole("checkbox", { name: t("transfer.reviewConfirm") }) as HTMLInputElement;
    expect(confirm.disabled).toBe(true);
    await userEvent.click(checkbox());
    expect(confirm.disabled).toBe(false);
    rerender(<TransferConfirmDialog {...props} options={{ ...options, textFormat: "md" }} />);
    expect(confirm.disabled).toBe(true);
    expect(checkbox().disabled).toBe(true);
    await userEvent.click(update);
    expect(checkbox().checked).toBe(false);
    expect(confirm.disabled).toBe(true);
    expect(executeTransfer).not.toHaveBeenCalled();
    await userEvent.click(checkbox());
    await userEvent.click(confirm);
    expect(executeTransfer).toHaveBeenCalledWith(
      ["a", "b"], props.target, { ...options, textFormat: "md" }, undefined, "review-v2",
    );
  });

  it("同参数重新预览和重新打开均需再次勾选", async () => {
    previewTransfer.mockResolvedValue(reviewPreview);
    const { props, rerender, update } = await openDialog({ ids: ["a", "b"] });
    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(update);
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    await userEvent.click(screen.getByRole("checkbox"));
    rerender(<TransferConfirmDialog {...props} open={false} />);
    rerender(<TransferConfirmDialog {...props} />);
    expect((await screen.findByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole("button", { name: "确认发送" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
