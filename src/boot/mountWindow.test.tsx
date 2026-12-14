// @vitest-environment jsdom
//! 独立窗口 bootstrap 契约：六个窗口入口的样板差异（语言对账、错误兜底、
//! 提示层、原生拖拽桥）必须只由 `mountWindow` 的开关表达，不能再各写一遍。
//! 这里逐条钉住开关语义，任一窗口漏配都会被这组断言或它的调用点暴露。

import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  initLocale: vi.fn(),
  installGlobalErrorHandlers: vi.fn(),
  installNativeDragBridge: vi.fn(),
}));

vi.mock("../i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../i18n")>()),
  initLocale: mocks.initLocale,
}));
vi.mock("../lib/globalErrors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/globalErrors")>()),
  installGlobalErrorHandlers: mocks.installGlobalErrorHandlers,
}));
vi.mock("../lib/dragCursorSession", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/dragCursorSession")>()),
  installNativeDragBridge: mocks.installNativeDragBridge,
}));
vi.mock("../components/ui/TooltipLayer", () => ({
  default: () => <div data-testid="tooltip-layer" />,
}));

import { mountWindow } from "./mountWindow";

const App = () => <div data-testid="app" />;
const mounted: Array<{ unmount: () => void }> = [];

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  mocks.initLocale.mockClear();
  mocks.installGlobalErrorHandlers.mockClear();
  mocks.installNativeDragBridge.mockClear();
});

afterEach(() => {
  for (const root of mounted.splice(0)) root.unmount();
  document.body.innerHTML = "";
});

describe("mountWindow：窗口样板开关", () => {
  it("默认：完整语言初始化、装错误兜底（小窗不发 Toast）、不装拖拽桥、不挂提示层", async () => {
    mounted.push(mountWindow(App, { scope: "测试窗口" }));

    await waitFor(() => expect(document.querySelector('[data-testid="app"]')).toBeTruthy());
    expect(mocks.initLocale).toHaveBeenCalledWith({});
    expect(mocks.installGlobalErrorHandlers).toHaveBeenCalledWith({ toast: false });
    expect(mocks.installNativeDragBridge).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="tooltip-layer"]')).toBeNull();
  });

  it("tooltip=true 时挂提示层：独立窗口的 data-tip 才不会变成死声明", async () => {
    mounted.push(mountWindow(App, { scope: "测试窗口", tooltip: true }));

    await waitFor(() =>
      expect(document.querySelector('[data-testid="tooltip-layer"]')).toBeTruthy(),
    );
  });

  it('locale="light" 跳过偏好镜像对账：按需创建/销毁的窗口不重复发存储 IPC', async () => {
    mounted.push(mountWindow(App, { scope: "测试窗口", locale: "light" }));

    expect(mocks.initLocale).toHaveBeenCalledWith({ preferences: false });
  });

  it("nativeDrag=true 才装原生拖拽相位桥", async () => {
    mounted.push(mountWindow(App, { scope: "测试窗口", nativeDrag: true }));

    expect(mocks.installNativeDragBridge).toHaveBeenCalledTimes(1);
  });

  it("errors=false 不装全局错误处理器（个别窗口自担兜底时使用）", async () => {
    mounted.push(mountWindow(App, { scope: "测试窗口", errors: false }));

    expect(mocks.installGlobalErrorHandlers).not.toHaveBeenCalled();
  });

  it("宿主缺失时抛出带窗口身份的装配错误，不静默白屏", () => {
    document.body.innerHTML = "";

    expect(() => mountWindow(App, { scope: "测试窗口" })).toThrow(/缺少 #root 宿主：测试窗口/);
  });
});
