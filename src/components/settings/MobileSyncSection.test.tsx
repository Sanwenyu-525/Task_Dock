/**
 * @vitest-environment jsdom
 */
//! 手机与同步：设备在线状态只由 `last_seen_at` + 固定窗口推导，
//! 不引入可配置的连接时长；最近 2 分钟内有请求显示「在线」。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setWindowHostRole, WorkbenchPageActiveContext } from "../../lib/windowHost";
const openShelfItem = vi.hoisted(() => vi.fn());

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return {
    ...actual,
    mobileFileDelete: vi.fn(async () => true),
    mobileFileImportShelf: vi.fn(),
    mobileFileList: vi.fn(async () => []),
    mobileFileOffer: vi.fn(async () => []),
    mobileFileOpenInbox: vi.fn(async () => undefined),
    mobileFileReveal: vi.fn(async () => undefined),
    mobileFileThumbnail: vi.fn(async () => null),
    mobileSyncRevokeDevice: vi.fn(async () => true),
    mobileSyncStatus: vi.fn(),
    shelfGroups: vi.fn(async () => []),
  };
});

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

// 查看暂存项将定位意图交给工作台导航；测试不创建原生窗口。
vi.mock("../capsule/actions", () => ({
  openShelfItem,
}));

import MobileSyncSection from "./MobileSyncSection";
import {
  mobileFileImportShelf,
  mobileFileList,
  mobileFileThumbnail,
  mobileSyncStatus,
  shelfGroups,
  type MobileDevice,
  type MobileFile,
  type MobileSyncStatus,
} from "../../lib/bridge";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useGlobalSearchStore } from "../../store/useGlobalSearchStore";
import { resetMobileSyncSnapshotCache } from "../mobile/useMobileSyncCore";

const statusMock = vi.mocked(mobileSyncStatus);
const filesMock = vi.mocked(mobileFileList);
const groupsMock = vi.mocked(shelfGroups);
const thumbMock = vi.mocked(mobileFileThumbnail);
const importMock = vi.mocked(mobileFileImportShelf);

beforeEach(() => {
  setWindowHostRole("workbench");
  openShelfItem.mockClear();
  resetMobileSyncSnapshotCache();
});

afterEach(() => {
  cleanup();
});

function file(overrides: Partial<MobileFile> = {}): MobileFile {
  return {
    id: "mf-1",
    direction: "to_desktop",
    name: "照片.jpg",
    size: 204_800,
    sha256: "abc",
    status: "ready",
    chunk_size: 65_536,
    chunks: 4,
    received_chunks: 4,
    created_at: "2026-11-15T10:00:00Z",
    updated_at: "2026-11-15T10:01:00Z",
    completed_at: "2026-11-15T10:01:00Z",
    shelf_item_id: null,
    shelf_imported_at: null,
    shelf_group_id: null,
    ...overrides,
  };
}

function status(overrides: Partial<MobileSyncStatus> = {}): MobileSyncStatus {
  return {
    enabled: true,
    running: true,
    port: 47822,
    lan_ip: "192.168.1.20",
    base_url: "http://192.168.1.20:47822",
    server_name: "STUDIO-PC",
    instance_id: "instance-1",
    fingerprint: "1A2B3C4D",
    error: null,
    pairing: null,
    paired_device: null,
    devices: [],
    ...overrides,
  };
}

function device(overrides: Partial<MobileDevice> = {}): MobileDevice {
  return {
    id: "device-1",
    name: "Pixel 9",
    platform: "android",
    created_at: "2026-11-09T10:00:00Z",
    last_seen_at: null,
    last_ip: "192.168.1.5",
    revoked_at: null,
    ...overrides,
  };
}

describe("MobileSyncSection 设备在线状态", () => {
  beforeEach(() => {
    useSettingsStore.setState({
      settings: {
        mode: "full",
        theme: "light",
        visual_preset: "dream-gradient",
        mobile_sync_enabled: true,
        mobile_sync_port: 47822,
      } as never,
    });
    statusMock.mockReset();
    filesMock.mockReset();
    filesMock.mockResolvedValue([]);
    groupsMock.mockReset();
    groupsMock.mockResolvedValue([]);
    thumbMock.mockReset();
    thumbMock.mockResolvedValue(null);
    importMock.mockReset();
    useGlobalSearchStore.setState({ pendingLocate: null });
  });

  it("2 分钟内活跃显示在线，超窗设备回落到最近连接时间", async () => {
    const now = Date.now();
    statusMock.mockResolvedValue(
      status({
        devices: [
          device({
            id: "online",
            name: "Pixel 9",
            last_seen_at: new Date(now - 30_000).toISOString(),
          }),
          device({
            id: "offline",
            name: "Old Phone",
            last_seen_at: new Date(now - 10 * 60_000).toISOString(),
          }),
        ],
      }),
    );

    render(<MobileSyncSection />);

    const onlineName = await screen.findByText("Pixel 9");
    const onlineRow = onlineName.closest(".mobile-sync-device");
    expect(onlineRow).toBeTruthy();
    expect(within(onlineRow as HTMLElement).getByText("在线")).toBeTruthy();

    const offlineRow = screen.getByText("Old Phone").closest(".mobile-sync-device");
    expect(offlineRow).toBeTruthy();
    expect(within(offlineRow as HTMLElement).queryByText("在线")).toBeNull();
    expect(within(offlineRow as HTMLElement).getByText(/最近连接/)).toBeTruthy();
  });

  it("从未连接的设备不显示在线", async () => {
    statusMock.mockResolvedValue(
      status({ devices: [device({ name: "New Phone" })] }),
    );

    render(<MobileSyncSection />);

    const row = (await screen.findByText("New Phone")).closest(".mobile-sync-device");
    expect(row).toBeTruthy();
    expect(within(row as HTMLElement).queryByText("在线")).toBeNull();
    expect(within(row as HTMLElement).getByText(/尚未连接/)).toBeTruthy();
  });
});

describe("MobileSyncSection 暂存架导入与来源标记", () => {
  it("已导入记录显示暂存架徽标，查看按钮写入定位意图", async () => {
    statusMock.mockResolvedValue(
      status({ devices: [device({ id: "device-1", name: "Pixel 9" })] }),
    );
    filesMock.mockResolvedValue([
      file({ device_id: "device-1", shelf_item_id: "mf-mf-1", shelf_group_id: null }),
    ]);

    render(<MobileSyncSection />);

    expect(await screen.findByText("已加入暂存架：默认分组")).toBeTruthy();
    const viewBtn = screen.getByRole("button", { name: /查看暂存项/ });
    await userEvent.click(viewBtn);
    expect(openShelfItem).toHaveBeenCalledWith("mf-mf-1", "file");
    expect(useGlobalSearchStore.getState().pendingLocate).toBeNull();
  });

  it("待导入图片懒加载缩略图，默认分组导入后局部更新为已导入", async () => {
    statusMock.mockResolvedValue(status());
    thumbMock.mockResolvedValue("data:image/png;base64,xxx");
    importMock.mockResolvedValue(file({ shelf_item_id: "mf-mf-1", shelf_group_id: null }));
    filesMock.mockResolvedValue([file({ name: "shot.png" })]);

    const { container } = render(<MobileSyncSection />);

    // 装饰性缩略图 alt 为空，不参与 role="img" 匹配；按既有缩略图类名断言。
    await waitFor(() => expect(container.querySelector(".mobile-file-thumb")).toBeTruthy());
    const addBtn = screen.getByRole("button", { name: /加入暂存架/ });
    await userEvent.click(addBtn);
    const defaultItem = await screen.findByRole("menuitem", { name: "默认分组" });
    await userEvent.click(defaultItem);

    await waitFor(() => expect(importMock).toHaveBeenCalledWith("mf-1", null));
    await screen.findByText("已加入暂存架：默认分组");
  });

  it("导入失败显示失败徽标与重试入口", async () => {
    statusMock.mockResolvedValue(status());
    importMock.mockRejectedValue(new Error("配额不足"));
    filesMock.mockResolvedValue([file()]);

    render(<MobileSyncSection />);

    const addBtn = await screen.findByRole("button", { name: /加入暂存架/ });
    await userEvent.click(addBtn);
    const defaultItem = await screen.findByRole("menuitem", { name: "默认分组" });
    await userEvent.click(defaultItem);

    await screen.findByText("加入暂存架失败");
    expect(screen.getByRole("button", { name: /重试/ })).toBeTruthy();
  });

  it("删除确认文案区分传输副本，不与暂存条目删除混用", async () => {
    statusMock.mockResolvedValue(status());
    filesMock.mockResolvedValue([file()]);

    render(<MobileSyncSection />);

    const delBtn = await screen.findByRole("button", { name: /删除传输副本/ });
    await userEvent.click(delBtn);

    expect(await screen.findByText(/删除传输副本「/)).toBeTruthy();
    expect(screen.getByText(/不会改动暂存架/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "删除传输副本" })).toBeTruthy();
  });
});

describe("MobileSyncSection 布局结构", () => {
  beforeEach(() => {
    useSettingsStore.setState({
      settings: {
        mode: "full",
        theme: "light",
        visual_preset: "dream-gradient",
        mobile_sync_enabled: true,
        mobile_sync_port: 47822,
      } as never,
    });
    statusMock.mockReset();
    filesMock.mockReset();
    filesMock.mockResolvedValue([]);
    groupsMock.mockReset();
    groupsMock.mockResolvedValue([]);
    thumbMock.mockReset();
    thumbMock.mockResolvedValue(null);
    importMock.mockReset();
    useGlobalSearchStore.setState({ pendingLocate: null });
  });

  it("多设备各自成行，设备名带省略号类，撤销按钮可定位", async () => {
    statusMock.mockResolvedValue(
      status({
        devices: [
          device({ id: "device-1", name: "Pixel 9" }),
          device({ id: "device-2", name: "Old Phone" }),
        ],
      }),
    );

    const { container } = render(<MobileSyncSection />);
    await screen.findByText("Pixel 9");

    const rows = container.querySelectorAll(".mobile-sync-device");
    expect(rows).toHaveLength(2);
    const name = rows[0].querySelector(".mobile-sync-device-name");
    expect(name).toBeTruthy();
    expect(rows[0].querySelector(".btn.sm.danger-ghost")).toBeTruthy();
  });

  it("工作区三栏骨架与设置行类名就位", async () => {
    statusMock.mockResolvedValue(status());
    const { container } = render(<MobileSyncSection />);

    await waitFor(() =>
      expect(container.querySelector(".mobile-sync-workspace")).toBeTruthy(),
    );
    expect(container.querySelectorAll(".setting-row").length).toBeGreaterThan(0);
  });

  it("分区动作并入标题行：配对、发送文件、打开接收文件夹各只出现一次", async () => {
    statusMock.mockResolvedValue(status());
    const { container } = render(<MobileSyncSection />);
    const devicesCard = await waitFor(() => {
      const el = container.querySelector(".mobile-sync-workspace__devices");
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const filesCard = container.querySelector(".mobile-sync-workspace__files") as HTMLElement;

    expect(within(devicesCard).getAllByRole("button", { name: "配对新设备" })).toHaveLength(1);
    expect(container.querySelector(".mobile-file-toolbar")).toBeNull();
    expect(within(filesCard).queryByText("文件互传")).toBeNull();
    expect(within(filesCard).getByRole("button", { name: /发送文件/ })).toBeTruthy();
    expect(within(filesCard).getByRole("button", { name: /打开接收文件夹/ })).toBeTruthy();
  });

  it("局域网地址整条可点击复制并显示完整 URL；详情空态只留一句提示", async () => {
    statusMock.mockResolvedValue(status());
    const { container } = render(<MobileSyncSection />);
    const bar = await waitFor(() => {
      const el = container.querySelector(".mobile-sync-address-bar");
      expect(el).toBeTruthy();
      return el as HTMLButtonElement;
    });
    expect(bar.textContent).toContain("http://192.168.1.20:47822");
    expect(bar.getAttribute("aria-label")).toContain("http://192.168.1.20:47822");
    expect(container.querySelector(".mobile-sync-address-row")).toBeNull();
    expect(screen.getByText("选择一条传输记录查看详情")).toBeTruthy();
    expect(screen.queryByText(/这里不预填文件信息/)).toBeNull();
  });

  it("选中传输记录后工作区带 has-selection，收起后回到未选中态", async () => {
    const user = userEvent.setup();
    statusMock.mockResolvedValue(status());
    filesMock.mockResolvedValue([file({ shelf_item_id: null })]);
    const { container } = render(<MobileSyncSection />);
    const item = await screen.findByRole("button", { name: /查看 照片.jpg/ });

    await user.click(item);
    expect(
      container.querySelector(".mobile-sync-workspace")?.classList.contains("has-selection"),
    ).toBe(true);
    expect(container.querySelector(".mobile-inspector-card")?.textContent).toContain("照片.jpg");

    await user.click(screen.getByRole("button", { name: "收起" }));
    expect(
      container.querySelector(".mobile-sync-workspace")?.classList.contains("has-selection"),
    ).toBe(false);
  });
});

// 加载时不闪假空态、不整体跳动：首次进入用同尺寸骨架占位，重新挂载走快照缓存。
describe("MobileSyncSection 加载占位与快照缓存", () => {
  beforeEach(() => {
    useSettingsStore.setState({
      settings: {
        mode: "full",
        theme: "light",
        visual_preset: "dream-gradient",
        mobile_sync_enabled: true,
        mobile_sync_port: 47822,
      } as never,
    });
    statusMock.mockReset();
    filesMock.mockReset();
    filesMock.mockResolvedValue([]);
    groupsMock.mockReset();
    groupsMock.mockResolvedValue([]);
    thumbMock.mockReset();
    thumbMock.mockResolvedValue(null);
    importMock.mockReset();
    useGlobalSearchStore.setState({ pendingLocate: null });
  });

  it("首次加载渲染同尺寸骨架，不先画「地址未知 / 还没有已配对设备」再跳成真实内容", async () => {
    let resolveStatus: (value: MobileSyncStatus) => void = () => {};
    statusMock.mockReturnValue(new Promise<MobileSyncStatus>((resolve) => { resolveStatus = resolve; }));
    filesMock.mockReturnValue(new Promise<MobileFile[]>(() => {}));
    const { container } = render(<MobileSyncSection />);

    expect(container.querySelector(".mobile-sync-address-skeleton")).toBeTruthy();
    expect(container.querySelector(".mobile-sync-skeleton-row")).toBeTruthy();
    expect(container.querySelector(".mobile-sync-device-skeleton")).toBeTruthy();
    expect(screen.queryByText("未检测到局域网 IPv4 地址")).toBeNull();
    expect(screen.queryByText("还没有已配对设备")).toBeNull();
    expect(container.querySelector(".mobile-sync-devices-slot")).toBeTruthy();

    resolveStatus(status({ devices: [device({ name: "Pixel 9" })] }));
    expect(await screen.findByText("Pixel 9")).toBeTruthy();
    expect(container.querySelector(".mobile-sync-address-skeleton")).toBeNull();
    expect(container.querySelector(".mobile-sync-device-skeleton")).toBeNull();
  });

  it("卸载后重新挂载先用上次快照渲染，不再闪回加载骨架", async () => {
    statusMock.mockResolvedValue(status({ devices: [device({ name: "Pixel 9" })] }));
    filesMock.mockResolvedValue([file({ name: "合同.pdf" })]);
    const first = render(<MobileSyncSection />);
    expect(await screen.findByText("合同.pdf")).toBeTruthy();
    first.unmount();

    // 重新挂载时后端变慢（请求未返回），快照仍应同步渲染真实内容。
    statusMock.mockReset();
    filesMock.mockReset();
    statusMock.mockReturnValue(new Promise<MobileSyncStatus>(() => {}));
    filesMock.mockReturnValue(new Promise<MobileFile[]>(() => {}));
    const { container } = render(<MobileSyncSection />);

    expect(container.querySelector(".mobile-sync-address-skeleton")).toBeNull();
    expect(container.querySelector(".mobile-sync-device-skeleton")).toBeNull();
    expect(screen.getByText("Pixel 9")).toBeTruthy();
    expect(screen.getByText("合同.pdf")).toBeTruthy();
    expect(screen.queryByText(/正在读取传输记录/)).toBeNull();
  });
});

// 按需加载后的可见性门控：设置页在工作台里保活，切到别的页面时组件仍在 DOM。
// 仅判 document.hidden 会让设备/文件轮询在后台继续跑，这里锁定「不可见即不轮询」。
describe("MobileSyncSection 页面可见性门控", () => {
  it("页面不可见时不发起设备状态与文件列表轮询", async () => {
    statusMock.mockClear();
    filesMock.mockClear();

    try {
      render(
        <WorkbenchPageActiveContext.Provider value={false}>
          <MobileSyncSection />
        </WorkbenchPageActiveContext.Provider>,
      );
      // 等一个轮询周期级别的时间片：若 effect 建立了定时器，这里会看到请求。
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(statusMock).not.toHaveBeenCalled();
      expect(filesMock).not.toHaveBeenCalled();
    } finally {
      cleanup();
    }
  });
});
