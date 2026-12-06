// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentSourceSummary } from "../../lib/componentLibrary/manifestTypes";
import { useLocaleStore } from "../../i18n";

vi.mock("../../lib/componentLibrary/ipc", () => ({
  addComponentSource: vi.fn(),
  probeProjectFramework: vi.fn(),
}));
vi.mock("../../lib/filesWorkspace/folderPicker", () => ({ pickFolder: vi.fn() }));

import { addComponentSource, probeProjectFramework } from "../../lib/componentLibrary/ipc";
import { pickFolder } from "../../lib/filesWorkspace/folderPicker";
import RebindSourceButton from "./RebindSourceButton";

const source: ComponentSourceSummary = {
  id: "saved-source", name: "已归档来源", sourceKind: "local_project", scope: "project", projectId: "p-a",
  rootPath: null, framework: "react", scanStatus: "idle", componentCount: 3, lastScanAt: null, lastError: null,
};
const probe = { framework: "react", frameworks: ["react"], language: "typescript", confidence: "high",
  packageJsonStatus: "valid", evidence: ["react"], supported: true, reason: "React" };

beforeEach(() => {
  useLocaleStore.setState({ locale: "zh-CN", preference: "zh-CN" });
  vi.mocked(pickFolder).mockReset().mockResolvedValue({ status: "ok", path: "D:/restored-ui" });
  vi.mocked(probeProjectFramework).mockReset().mockResolvedValue(probe);
  const boundSource = {
    ...source,
    rootPath: "D:/restored-ui",
    publishedScanId: null,
    publishedScanAt: null,
    publishedStatus: null,
    lastScanReport: null,
  };
  vi.mocked(addComponentSource).mockReset().mockResolvedValue(boundSource);
});
afterEach(() => { cleanup(); useLocaleStore.setState({ locale: "zh-CN", preference: "zh-CN" }); });

describe("组件来源重绑", () => {
  it("确认后携带原source ID和原项目归属，成功才通知扫描入口", async () => {
    const rebound = vi.fn();
    render(<RebindSourceButton source={source} projectId="p-a" onRebound={rebound} />);
    fireEvent.click(screen.getByRole("button", { name: "重新绑定目录" }));
    await screen.findByRole("dialog", { name: "重新绑定组件来源" });
    expect(screen.getByText("D:/restored-ui")).toBeTruthy();
    expect(addComponentSource).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "绑定并重新扫描" }));
    await waitFor(() => expect(addComponentSource).toHaveBeenCalledWith({
      sourceId: "saved-source", rootPath: "D:/restored-ui", scope: "project", projectId: "p-a",
    }));
    await waitFor(() => expect(rebound).toHaveBeenCalledWith(expect.objectContaining({ id: "saved-source", projectId: "p-a" })));
  });

  it("取消目录选择或确认均不写入、不触发扫描", async () => {
    const rebound = vi.fn();
    vi.mocked(pickFolder).mockResolvedValueOnce({ status: "cancelled" });
    render(<RebindSourceButton source={source} projectId="p-a" onRebound={rebound} />);
    fireEvent.click(screen.getByRole("button", { name: "重新绑定目录" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "重新绑定目录" }) as HTMLButtonElement).disabled).toBe(false));
    expect(probeProjectFramework).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "重新绑定目录" }));
    await screen.findByRole("dialog", { name: "重新绑定组件来源" });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(addComponentSource).not.toHaveBeenCalled();
    expect(rebound).not.toHaveBeenCalled();
    expect(source.rootPath).toBeNull();
  });

  it("后端拒绝时保留确认与目录，显示错误且不通知扫描", async () => {
    const rebound = vi.fn();
    vi.mocked(addComponentSource).mockRejectedValueOnce(new Error("projectId 与来源不一致"));
    render(<RebindSourceButton source={source} projectId="p-a" onRebound={rebound} />);
    fireEvent.click(screen.getByRole("button", { name: "重新绑定目录" }));
    fireEvent.click(await screen.findByRole("button", { name: "绑定并重新扫描" }));
    expect((await screen.findByRole("alert")).textContent).toContain("projectId 与来源不一致");
    expect(screen.getByRole("dialog", { name: "重新绑定组件来源" })).toBeTruthy();
    expect(screen.getByText("D:/restored-ui")).toBeTruthy();
    expect(rebound).not.toHaveBeenCalled();
    expect(source.rootPath).toBeNull();
  });

  it("不支持的目录保留来源并禁用写入", async () => {
    vi.mocked(probeProjectFramework).mockResolvedValue({ ...probe, framework: "vue", supported: false, reason: "不支持 Vue" });
    render(<RebindSourceButton source={source} projectId="p-a" onRebound={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "重新绑定目录" }));
    expect((await screen.findByRole("alert")).textContent).toContain("不支持 Vue");
    expect((screen.getByRole("button", { name: "绑定并重新扫描" }) as HTMLButtonElement).disabled).toBe(true);
    expect(addComponentSource).not.toHaveBeenCalled();
  });

  it("切换项目卸载后忽略旧选择器结果", async () => {
    let resolve!: (value: { status: "ok"; path: string }) => void;
    vi.mocked(pickFolder).mockReturnValue(new Promise(done => { resolve = done; }));
    const rebound = vi.fn();
    const view = render(<RebindSourceButton source={source} projectId="p-a" onRebound={rebound} />);
    fireEvent.click(screen.getByRole("button", { name: "重新绑定目录" }));
    view.unmount();
    resolve({ status: "ok", path: "D:/late-old-project" });
    await Promise.resolve();
    expect(probeProjectFramework).not.toHaveBeenCalled();
    expect(addComponentSource).not.toHaveBeenCalled();
    expect(rebound).not.toHaveBeenCalled();
  });

  it("英文界面展示重绑入口、确认和作用域", async () => {
    useLocaleStore.setState({ locale: "en-US", preference: "en-US" });
    render(<RebindSourceButton source={source} projectId="p-a" onRebound={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Rebind folder" }));
    await screen.findByRole("dialog", { name: "Rebind component source" });
    expect(screen.getByRole("button", { name: "Bind and rescan" })).toBeTruthy();
    expect(screen.getByText("Local folder")).toBeTruthy();
    expect(screen.getByText("D:/restored-ui")).toBeTruthy();
    expect(addComponentSource).not.toHaveBeenCalled();
  });

  it("从项目工作台重绑全局来源仍使用全局归属", async () => {
    const global = { ...source, id: "global-source", scope: "global" as const, projectId: null };
    vi.mocked(addComponentSource).mockResolvedValue({ ...global, rootPath: "D:/restored-ui" } as never);
    render(<RebindSourceButton source={global} projectId="p-a" onRebound={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "重新绑定目录" }));
    fireEvent.click(await screen.findByRole("button", { name: "绑定并重新扫描" }));
    await waitFor(() => expect(addComponentSource).toHaveBeenCalledWith({
      sourceId: "global-source", rootPath: "D:/restored-ui", scope: "global", projectId: null,
    }));
  });
});
