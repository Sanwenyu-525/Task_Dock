/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { FsVolumeSnapshot } from "../../lib/contracts/models/file-workspace";

const bridge = vi.hoisted(() => ({
  fsKnownFoldersList: vi.fn(), fsVolumeCatalogGet: vi.fn(), fsVolumeCatalogRefresh: vi.fn(),
  fsReveal: vi.fn(), fsShowProperties: vi.fn(),
  fsMapNetworkDrive: vi.fn(), fsDisconnectNetworkDrive: vi.fn(),
}));
vi.mock("../../lib/bridge", () => bridge);
vi.mock("../../hooks/useLocale", async () => {
  const { translate } = await import("../../i18n");
  return { useLocale: () => ({ locale: "en-US", t: (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) => translate("en-US", key, params) }) };
});
vi.mock("./FolderSizeSummary", () => ({ default: ({ path }: { path: string }) => <div data-testid="folder-size">{path}</div> }));
import OpenFolderLocations from "./OpenFolderLocations";
import { useLocaleStore } from "../../i18n";

const drive: FsVolumeSnapshot = {
  id: "volume-a", label: "DATA", fileSystem: "NTFS", driveType: "fixed", status: "ready",
  driveLetters: ["D:"], mountPaths: ["C:\\Mounts\\Data", "D:\\"],
  totalBytes: 2048, availableBytes: 512,
  capabilities: { canRead: true, canWrite: true, canEject: null, isRemovable: false, isRemote: false },
  capturedAt: 1000, stale: false,
};
const catalog = (items: FsVolumeSnapshot[]) => ({ items, partial: false, errorCode: null, capturedAt: 1000 });

beforeEach(() => {
  useLocaleStore.setState({ locale: "en-US" });
  bridge.fsKnownFoldersList.mockResolvedValue([]);
  bridge.fsVolumeCatalogGet.mockResolvedValue(catalog([drive]));
  bridge.fsVolumeCatalogRefresh.mockResolvedValue(catalog([drive]));
  bridge.fsReveal.mockResolvedValue(undefined);
  bridge.fsShowProperties.mockResolvedValue(undefined);
  bridge.fsMapNetworkDrive.mockResolvedValue("cancelled");
  bridge.fsDisconnectNetworkDrive.mockResolvedValue("cancelled");
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

async function setup() {
  const onOpen = vi.fn();
  const onPin = vi.fn();
  const result = render(<OpenFolderLocations pinnedDirs={[]} onOpen={onOpen} onPin={onPin} />);
  const toggle = await screen.findByRole("button", { name: "Details and actions for DATA" });
  return { ...result, onOpen, onPin, toggle };
}

function expandedDetails(toggle: HTMLElement) {
  return document.getElementById(toggle.getAttribute("aria-controls")!)!;
}

describe("磁盘选择入口的卷详情与便捷操作", () => {
  it("展开与打开/固定分别操作，不嵌套按钮；容量和全部挂载点可见且不自动扫描", async () => {
    const { onOpen, onPin, toggle, container } = await setup();
    expect(screen.queryByTestId("folder-size")).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const details = within(expandedDetails(toggle));
    expect(details.getByText("Volume capacity").nextElementSibling?.textContent).toBe("2.0 KB");
    expect(details.getByText("Volume available space").nextElementSibling?.textContent).toBe("512 B");
    expect(details.getByText("NTFS")).toBeTruthy();
    expect(details.getByText("D:\\", { selector: ".fw-volume-path" })).toBeTruthy();
    expect(details.getByTestId("folder-size").textContent).toBe("D:\\");
    expect(details.getByText(/not the volume’s used space/)).toBeTruthy();
    expect(container.querySelector("button button")).toBeNull();
    expect(onOpen).not.toHaveBeenCalled();
    expect(onPin).not.toHaveBeenCalled();
    expect(bridge.fsReveal).not.toHaveBeenCalled();
    fireEvent.click(details.getByRole("button", { name: "Open D:\\" }));
    expect(onOpen).toHaveBeenCalledWith("D:\\");
    fireEvent.click(toggle);
    expect(screen.queryByTestId("folder-size")).toBeNull();
  });

  it("资源管理器使用挂载路径，原生驱动器属性使用真实盘符根；结果直接可见", async () => {
    const { toggle } = await setup();
    fireEvent.click(toggle);
    const details = within(expandedDetails(toggle));
    fireEvent.click(details.getByRole("button", { name: "Open in Explorer" }));
    await waitFor(() => expect(bridge.fsReveal).toHaveBeenCalledWith("C:\\Mounts\\Data"));
    expect(await details.findByText("Sent to Windows: Open in Explorer")).toBeTruthy();
    fireEvent.click(details.getByRole("button", { name: "Native drive properties…" }));
    await waitFor(() => expect(bridge.fsShowProperties).toHaveBeenCalledWith("D:\\"));
    expect(await details.findByText("Sent to Windows: Native drive properties…")).toBeTruthy();
  });

  it("Shell 请求失败有本地反馈，待完成时防重复请求，卸载后迟到响应被忽略", async () => {
    let reject!: (reason: Error) => void;
    bridge.fsReveal.mockReturnValueOnce(new Promise<void>((_resolve, fail) => { reject = fail; }));
    const { toggle, unmount } = await setup();
    fireEvent.click(toggle);
    const details = within(expandedDetails(toggle));
    const open = details.getByRole("button", { name: "Open in Explorer" }) as HTMLButtonElement;
    fireEvent.click(open);
    fireEvent.click(open);
    expect(open.disabled).toBe(true);
    expect(bridge.fsReveal).toHaveBeenCalledTimes(1);
    await act(async () => reject({ code: "PERMISSION_DENIED", message: "private native error" } as never));
    expect((await details.findByRole("alert")).textContent).toContain("Could not complete");
    expect(screen.queryByText("private native error")).toBeNull();
    bridge.fsReveal.mockImplementationOnce(() => new Promise<void>((resolve) => { queueMicrotask(resolve); }));
    fireEvent.click(open);
    unmount();
    await act(async () => {});
  });

  it("刷新后保留展开的卷身份并显示新容量，读不到容量时不伪装为 0", async () => {
    bridge.fsVolumeCatalogRefresh.mockResolvedValue(catalog([{ ...drive, availableBytes: null, totalBytes: null, stale: true }]));
    const { toggle } = await setup();
    fireEvent.click(toggle);
    fireEvent.click(within(expandedDetails(toggle)).getByRole("button", { name: "Refresh volumes" }));
    const refreshed = await screen.findByRole("button", { name: "Details and actions for DATA" });
    await waitFor(() => expect(refreshed.getAttribute("aria-expanded")).toBe("true"));
    const details = within(expandedDetails(refreshed));
    expect(details.getByText("Volume capacity").nextElementSibling?.textContent).toBe("Capacity unavailable");
    expect(details.getByText("Cached details; refresh failed")).toBeTruthy();
    expect(bridge.fsVolumeCatalogRefresh).toHaveBeenCalledTimes(1);
  });

  it("无盘符的挂载卷仍可打开详情，不能把目录属性冒充驱动器属性", async () => {
    bridge.fsVolumeCatalogGet.mockResolvedValue(catalog([{ ...drive, mountPaths: ["C:\\Mounts\\Data"], driveLetters: [] }]));
    const { toggle } = await setup();
    fireEvent.click(toggle);
    const details = within(expandedDetails(toggle));
    const properties = details.getByRole("button", { name: "Native drive properties…" }) as HTMLButtonElement;
    expect(properties.disabled).toBe(true);
    fireEvent.click(properties);
    expect(bridge.fsShowProperties).not.toHaveBeenCalled();
    expect(details.getByText(/no drive letter/)).toBeTruthy();
  });

  it("离线和无挂载卷仍允许查看详情与刷新，禁用系统动作且不启动扫描", async () => {
    bridge.fsVolumeCatalogGet.mockResolvedValue(catalog([{ ...drive, status: "offline", mountPaths: [], driveLetters: [] }]));
    const { toggle, onOpen } = await setup();
    fireEvent.click(toggle);
    const details = within(expandedDetails(toggle));
    expect(details.getByText("No mounted path or drive letter")).toBeTruthy();
    const explorer = details.getByRole("button", { name: "Open in Explorer" }) as HTMLButtonElement;
    expect(explorer.disabled).toBe(true);
    fireEvent.click(explorer);
    expect(bridge.fsReveal).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.queryByTestId("folder-size")).toBeNull();
    expect((details.getByRole("button", { name: "Refresh volumes" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it.each(["completed", "cancelled", "failed"] as const)("映射网络驱动器显示 %s 结果，仅完成后刷新", async (result) => {
    if (result === "failed") bridge.fsMapNetworkDrive.mockRejectedValueOnce({ code: "SERVICE_UNAVAILABLE", message: "private network error" });
    else bridge.fsMapNetworkDrive.mockResolvedValueOnce(result);
    await setup();
    fireEvent.click(screen.getByRole("button", { name: "Map network drive…" }));
    const text = result === "completed" ? /^Completed: Map/ : result === "cancelled" ? /^Cancelled: Map/ : /Could not complete “Map/;
    expect(await screen.findByText(text)).toBeTruthy();
    await waitFor(() => expect(bridge.fsVolumeCatalogRefresh).toHaveBeenCalledTimes(result === "completed" ? 1 : 0));
    if (result === "completed") expect(bridge.fsVolumeCatalogRefresh).toHaveBeenCalledWith(true);
    expect(screen.queryByText("private network error")).toBeNull();
  });

  it("仅网络盘符卷提供断开；离线网络盘也能断开映射，完成后刷新", async () => {
    const volumeId = "remote:unc:\\\\server\\share";
    bridge.fsVolumeCatalogGet.mockResolvedValue(catalog([{ ...drive, id: volumeId, identityKind: "remote_unc", driveType: "remote", status: "offline" }]));
    bridge.fsDisconnectNetworkDrive.mockResolvedValueOnce("completed");
    const { toggle } = await setup();
    fireEvent.click(toggle);
    fireEvent.click(within(expandedDetails(toggle)).getByRole("button", { name: "Disconnect network drive D:…" }));
    expect(bridge.fsDisconnectNetworkDrive).not.toHaveBeenCalled();
    expect(within(expandedDetails(toggle)).getByText(/Disconnect D: → \\\\server\\share\?/)).toBeTruthy();
    fireEvent.click(within(expandedDetails(toggle)).getByRole("button", { name: "Cancel" }));
    expect(bridge.fsDisconnectNetworkDrive).not.toHaveBeenCalled();
    const disconnect = within(expandedDetails(toggle)).getByRole("button", { name: "Disconnect network drive D:…" });
    expect(document.activeElement).toBe(disconnect);
    fireEvent.click(disconnect);
    fireEvent.click(within(expandedDetails(toggle)).getByRole("button", { name: "Confirm disconnect" }));
    await waitFor(() => expect(bridge.fsDisconnectNetworkDrive).toHaveBeenCalledWith("D:\\", volumeId));
    expect(await screen.findByText(/^Completed: Disconnect/)).toBeTruthy();
    expect(bridge.fsVolumeCatalogRefresh).toHaveBeenCalledTimes(1);
    expect(bridge.fsVolumeCatalogRefresh).toHaveBeenCalledWith(true);
  });

  it.each([
    { ...drive, driveType: "fixed" as const },
    { ...drive, driveType: "remote" as const, driveLetters: [], mountPaths: ["\\\\server\\share\\"] },
    { ...drive, driveType: "remote" as const, identityKind: "temporary" as const },
  ])("固定盘或仅 UNC 的网络卷没有断开入口", async (volume) => {
    bridge.fsVolumeCatalogGet.mockResolvedValue(catalog([{ ...volume, label: "DATA" }]));
    const { toggle } = await setup();
    fireEvent.click(toggle);
    expect(within(expandedDetails(toggle)).queryByRole("button", { name: /^Disconnect network drive/ })).toBeNull();
    expect(bridge.fsDisconnectNetworkDrive).not.toHaveBeenCalled();
  });

  it.each([
    ["FS_NETWORK_DRIVE_BUSY", /Files on this drive are still in use/, "alert"],
    ["FS_NETWORK_IDENTITY_CHANGED", /The mapping changed/, "alert"],
    ["FS_NETWORK_OPERATION_PENDING", /outcome is not yet confirmed/, "status"],
    ["FS_NETWORK_OPERATION_BUSY", /Another network drive operation is running/, "status"],
  ])("稳定网络错误码 %s 保留可执行原因，在途不误报失败", async (code, reason, role) => {
    bridge.fsMapNetworkDrive.mockRejectedValueOnce({ code: "CONFLICT", detail: code, message: "private provider detail" });
    await setup();
    fireEvent.click(screen.getByRole("button", { name: "Map network drive…" }));
    const message = await screen.findByRole(role as string);
    expect(message.textContent).toMatch(reason);
    if (role === "status") expect(message.textContent).not.toContain("Could not complete");
    expect(bridge.fsVolumeCatalogRefresh).not.toHaveBeenCalled();
    expect(screen.queryByText("private provider detail")).toBeNull();
  });

  it("映射成功后的强刷新不被旧的在途目录请求覆盖", async () => {
    let resolveOld!: (value: ReturnType<typeof catalog>) => void;
    bridge.fsVolumeCatalogGet.mockReturnValueOnce(new Promise<ReturnType<typeof catalog>>((resolve) => { resolveOld = resolve; }));
    bridge.fsMapNetworkDrive.mockResolvedValueOnce("completed");
    render(<OpenFolderLocations pinnedDirs={[]} onOpen={vi.fn()} onPin={vi.fn()} />);
    await waitFor(() => expect(bridge.fsVolumeCatalogGet).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Map network drive…" }));
    await screen.findByRole("button", { name: "Details and actions for DATA" });
    expect(bridge.fsVolumeCatalogRefresh).toHaveBeenCalledWith(true);
    await act(async () => resolveOld(catalog([{ ...drive, label: "OLD MAPPING" }])));
    expect(screen.queryByRole("button", { name: "Details and actions for OLD MAPPING" })).toBeNull();
    expect(screen.getByRole("button", { name: "Details and actions for DATA" })).toBeTruthy();
  });

  it("已就绪的映射网络盘也不提供大小扫描，只说明网络扫描限制", async () => {
    bridge.fsVolumeCatalogGet.mockResolvedValue(catalog([{ ...drive, driveType: "remote", identityKind: "remote_unc", id: "remote:unc:\\\\server\\share" }]));
    const { toggle } = await setup();
    fireEvent.click(toggle);
    expect(screen.queryByTestId("folder-size")).toBeNull();
    expect(within(expandedDetails(toggle)).getByText(/Scanning network shares or mapped network drives is not supported/)).toBeTruthy();
  });
});
