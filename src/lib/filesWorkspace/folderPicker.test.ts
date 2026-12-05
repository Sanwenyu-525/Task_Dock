/**
 * @vitest-environment jsdom
 */
//! 原生文件夹选择器测试（第三轮 P0：必须走 Windows 系统对话框，且取消/失败不改变现状）。
//!
//! `@tauri-apps/plugin-dialog` 与目录探测 IPC 都是外部边界，这里 mock 掉；
//! R2 覆盖：ok / cancelled / notFound / notDir / denied / unreachable / unreadable /
//! invalid / 插件抛错 / IPC 抛错。

import { beforeEach, describe, expect, it, vi } from "vitest";

const dialogMock = vi.hoisted(() => ({ open: vi.fn() }));
const bridgeMock = vi.hoisted(() => ({ fsProbeDirectory: vi.fn() }));

vi.mock("@tauri-apps/plugin-dialog", () => dialogMock);
vi.mock("../bridge", () => bridgeMock);

import { pickFolder, validateFolderPath } from "./folderPicker";

const probe = (path: string, status: string, message?: string) =>
  bridgeMock.fsProbeDirectory.mockResolvedValue({ path, status, ...(message ? { message } : {}) });

beforeEach(() => {
  dialogMock.open.mockReset();
  bridgeMock.fsProbeDirectory.mockReset();
});

describe("pickFolder（系统文件夹选择器）", () => {
  it("选中目录且可读 → ok，路径规范化", async () => {
    dialogMock.open.mockResolvedValue("D:\\Projects\\MyGame");
    probe("D:\\Projects\\MyGame", "ok");
    await expect(pickFolder()).resolves.toEqual({ status: "ok", path: "D:\\Projects\\MyGame" });
    expect(dialogMock.open).toHaveBeenCalledWith(
      expect.objectContaining({ directory: true, multiple: false }),
    );
    expect(bridgeMock.fsProbeDirectory).toHaveBeenCalledExactlyOnceWith("D:\\Projects\\MyGame");
  });

  it("用户取消（返回 null）→ cancelled（调用方不得修改标签/布局）", async () => {
    dialogMock.open.mockResolvedValue(null);
    await expect(pickFolder()).resolves.toEqual({ status: "cancelled" });
    expect(bridgeMock.fsProbeDirectory).not.toHaveBeenCalled();
  });

  it("目录在选择后被删除 → invalid/notFound，附带路径", async () => {
    dialogMock.open.mockResolvedValue("D:\\gone");
    probe("D:\\gone", "notFound");
    await expect(pickFolder()).resolves.toEqual({ status: "invalid", reason: "notFound", path: "D:\\gone" });
  });

  it("选中的是文件 → invalid/notDir", async () => {
    dialogMock.open.mockResolvedValue("D:\\file.txt");
    probe("D:\\file.txt", "notDir");
    await expect(pickFolder()).resolves.toEqual({ status: "invalid", reason: "notDir", path: "D:\\file.txt" });
  });

  it("权限拒绝 → invalid/denied", async () => {
    dialogMock.open.mockResolvedValue("D:\\System Volume Information");
    probe("D:\\System Volume Information", "denied");
    await expect(pickFolder()).resolves.toEqual({
      status: "invalid",
      reason: "denied",
      path: "D:\\System Volume Information",
    });
  });

  it("网络不可达 → invalid/unreachable", async () => {
    dialogMock.open.mockResolvedValue("\\\\nas\\share");
    probe("\\\\nas\\share", "unreachable");
    await expect(pickFolder()).resolves.toEqual({
      status: "invalid",
      reason: "unreachable",
      path: "\\\\nas\\share",
    });
  });

  it("其他不可读 IO → invalid/unreadable，带原因（不留空白页面）", async () => {
    dialogMock.open.mockResolvedValue("Z:\\remote");
    probe("Z:\\remote", "unreadable", "The device is not ready.");
    const result = await pickFolder();
    expect(result).toEqual({
      status: "invalid",
      reason: "unreadable",
      path: "Z:\\remote",
      message: "The device is not ready.",
    });
  });

  it("路径格式不合法 → invalid/invalid", async () => {
    dialogMock.open.mockResolvedValue("D:\\a|b");
    probe("D:\\a|b", "invalid");
    await expect(pickFolder()).resolves.toEqual({
      status: "invalid",
      reason: "invalid",
      path: "D:\\a|b",
    });
  });

  it("插件自身抛错（非 Tauri 环境）→ invalid/error，调用方保持现状", async () => {
    dialogMock.open.mockRejectedValue(new Error("dialog unavailable"));
    const result = await pickFolder();
    expect(result.status).toBe("invalid");
    if (result.status === "invalid") expect(result.reason).toBe("error");
  });
});

describe("validateFolderPath（手输路径同样的校验语义）", () => {
  it("空路径 → invalid/invalid，不发 IPC", async () => {
    await expect(validateFolderPath("   ")).resolves.toEqual({
      status: "invalid",
      reason: "invalid",
      path: "",
    });
    expect(bridgeMock.fsProbeDirectory).not.toHaveBeenCalled();
  });

  it("可读目录 → ok", async () => {
    probe("D:\\ok", "ok");
    await expect(validateFolderPath("D:\\ok")).resolves.toEqual({ status: "ok", path: "D:\\ok" });
  });

  it("末尾分隔符被规范化后再探测", async () => {
    probe("D:\\ok", "ok");
    await expect(validateFolderPath("D:\\ok\\")).resolves.toEqual({ status: "ok", path: "D:\\ok" });
    expect(bridgeMock.fsProbeDirectory).toHaveBeenCalledExactlyOnceWith("D:\\ok");
  });

  it("探测 IPC 抛错 → invalid/error，不伪装成功", async () => {
    bridgeMock.fsProbeDirectory.mockRejectedValue(new Error("ipc failed"));
    const result = await validateFolderPath("D:\\x");
    expect(result).toEqual({
      status: "invalid",
      reason: "error",
      path: "D:\\x",
      message: "ipc failed",
    });
  });

  it("未知状态 → invalid/error", async () => {
    probe("D:\\x", "something-new");
    const result = await validateFolderPath("D:\\x");
    expect(result.status).toBe("invalid");
    if (result.status === "invalid") expect(result.reason).toBe("error");
  });
});
