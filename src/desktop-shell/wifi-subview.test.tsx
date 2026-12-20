/**
 * @vitest-environment jsdom
 */
//! Wi‑Fi 详情子页：可用网络列表、已保存/已连接状态、密码表单与连接调用。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const wifiMocks = vi.hoisted(() => ({
  networks: vi.fn(async () => ({
    available: true,
    current_ssid: "Home",
    message: null as string | null,
    networks: [
      {
        ssid: "Home",
        signal: 88,
        security: "WPA2‑Personal",
        secured: true,
        connected: true,
        has_profile: true,
        connectable: true,
      },
      {
        ssid: "Saved",
        signal: 64,
        security: "WPA2‑Personal",
        secured: true,
        connected: false,
        has_profile: true,
        connectable: true,
      },
      {
        ssid: "Guest",
        signal: 51,
        security: "开放",
        secured: false,
        connected: false,
        has_profile: false,
        connectable: true,
      },
      {
        ssid: "NewSecured",
        signal: 42,
        security: "WPA2‑Personal",
        secured: true,
        connected: false,
        has_profile: false,
        connectable: true,
      },
    ],
  })),
  connect: vi.fn(async () => "Saved"),
}));

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return {
    ...actual,
    desktopShellWifiNetworks: wifiMocks.networks,
    desktopShellWifiConnect: wifiMocks.connect,
  };
});

import WifiSubView from "./panels/WifiSubView";

function renderView(overrides: Partial<Parameters<typeof WifiSubView>[0]> = {}) {
  const props = {
    onBack: vi.fn(),
    subtitle: "Home",
    wifiOn: true,
    wifiSupported: true,
    radioReady: true,
    airplaneOn: false,
    busy: false,
    network: { connected: true, wifi_ssid: "Home" },
    onToggle: vi.fn(),
    onSettings: vi.fn(),
    onRefresh: vi.fn(),
    onChanged: vi.fn(),
    errorText: null,
    ...overrides,
  };
  return { props, ...render(<WifiSubView {...props} />) };
}

describe("WifiSubView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    wifiMocks.connect.mockResolvedValue("Saved");
  });

  afterEach(() => {
    cleanup();
  });

  it("loads networks, shows saved/connected states and connects saved network", async () => {
    const user = userEvent.setup();
    const { props } = renderView();
    await waitFor(() => expect(wifiMocks.networks).toHaveBeenCalledWith(true));
    expect(await screen.findByText("已连接 · 当前网络")).toBeTruthy();
    expect(screen.getByText("Saved")).toBeTruthy();
    expect(screen.getAllByText(/已保存/).length).toBeGreaterThanOrEqual(2);

    const savedRow = screen.getByText("Saved").closest(".ds-wifi-item") as HTMLElement;
    const connectButton = savedRow.querySelector("button.ds-wifi-action") as HTMLButtonElement;
    await user.click(connectButton);
    await waitFor(() => expect(wifiMocks.connect).toHaveBeenCalledWith("Saved", null));
    await waitFor(() => expect(props.onChanged).toHaveBeenCalled());
    expect(wifiMocks.networks).toHaveBeenCalledWith(false);
  });

  it("connects open network without password and prompts secured new network", async () => {
    const user = userEvent.setup();
    renderView();
    await screen.findByText("Guest");

    const guestRow = screen.getByText("Guest").closest(".ds-wifi-item") as HTMLElement;
    await user.click(guestRow.querySelector("button.ds-wifi-action") as HTMLButtonElement);
    await waitFor(() => expect(wifiMocks.connect).toHaveBeenCalledWith("Guest", null));

    wifiMocks.connect.mockClear();
    const securedRow = screen.getByText("NewSecured").closest(".ds-wifi-item") as HTMLElement;
    await user.click(securedRow.querySelector("button.ds-wifi-action") as HTMLButtonElement);
    const input = await screen.findByLabelText("NewSecured 密码");
    await user.type(input, "short");
    await user.click(securedRow.querySelector("button.ds-wifi-submit") as HTMLButtonElement);
    expect(screen.getByRole("alert").textContent).toContain("8–63");
    expect(wifiMocks.connect).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, "password123");
    await user.click(securedRow.querySelector("button.ds-wifi-submit") as HTMLButtonElement);
    await waitFor(() => expect(wifiMocks.connect).toHaveBeenCalledWith("NewSecured", "password123"));
  });

  it("shows scan failure message and does not query when wifi is off", async () => {
    wifiMocks.networks.mockResolvedValueOnce({
      available: false,
      current_ssid: null,
      networks: [],
      message: "WLAN AutoConfig 服务未运行",
    } as never);
    renderView();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("WLAN AutoConfig"));
    cleanup();

    wifiMocks.networks.mockClear();
    renderView({ wifiOn: false, network: { connected: false, wifi_ssid: null } });
    expect(screen.getByText("Wi‑Fi 已关闭")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(wifiMocks.networks).not.toHaveBeenCalled();
  });
});