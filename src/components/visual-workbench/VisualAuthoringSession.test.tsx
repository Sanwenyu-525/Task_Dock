// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCallback, useRef, useState } from "react";
import type { VisualDocument } from "../../lib/collab";
import VisualWorkbenchPanel from "./VisualWorkbenchPanel";
import VisualViewer from "../collab/VisualViewer";
import { graphTemplate } from "../collab/editors/graph-types";
import { prototypeTemplate } from "../collab/editors/prototype-types";

const api = vi.hoisted(() => ({
  collabVisualScope: vi.fn(), collabVisualWorkspaceList: vi.fn(), collabVisualWorkspaceGet: vi.fn(),
  collabVisualLinks: vi.fn(), collabVisualLinkTargets: vi.fn(), collabVisualUpdate: vi.fn(),
  collabPrototypePatch: vi.fn(), collabPrototypeState: vi.fn(), collabAssetRead: vi.fn(),
  collabVisualAssetList: vi.fn(), collabVisualVersions: vi.fn(), collabVisualRestore: vi.fn(),
  collabVisualExport: vi.fn(), collabVisualPreviewImage: vi.fn(), collabVisualReplaceImage: vi.fn(),
  collabVisualAssetImport: vi.fn(), collabVisualWorkspaceCreate: vi.fn(),
}));
vi.mock("../../lib/collab", async (original) => ({ ...await original<typeof import("../../lib/collab")>(), ...api }));
const catalog = vi.hoisted(() => ({
  collabVisualResourcesList: vi.fn(), collabVisualResourceGet: vi.fn(), collabVisualApplyStyle: vi.fn(),
}));
vi.mock("../../lib/collabResources", async (original) => ({ ...await original<typeof import("../../lib/collabResources")>(), ...catalog }));
const graphRender = vi.hoisted(() => vi.fn());
vi.mock("../../lib/collabGraphRender", async (original) => ({
  ...await original<typeof import("../../lib/collabGraphRender")>(),
  collabGraphRenderPreview: graphRender,
}));
const openFile = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: openFile }));

type Kind = "flowchart" | "prototype" | "bug_annotation";
const largeTitle = "第一个画布";
const secondTitle = "另一个画布";

const savedImage = { id: "va_original", width: 800, height: 600, sha256: "a".repeat(64),
  mime: "image/png", sizeBytes: 8, base64: "aW1hZ2U=" };
const nextImage = { ...savedImage, id: "b".repeat(64), sha256: "b".repeat(64), width: 500, height: 900 };
let docs: Map<string, VisualDocument>;

function makeDoc(kind: Kind, id: string, title: string, workspaceProjectId = "workspace"): VisualDocument {
  const src = kind === "flowchart" ? graphTemplate(kind, "blank")
    : kind === "prototype" ? prototypeTemplate()
    : { assetId: savedImage.id, width: savedImage.width, height: savedImage.height, annotations: [] };
  return { id, title, kind, workspaceProjectId, projectId: "plan", planId: null, description: "",
    sourceFormat: "json", sourceContent: JSON.stringify(src), schemaVersion: 1,
    authoringMode: "manual", renderer: kind, previewAsset: null, status: "draft", revision: 2, version: 1,
    createdBy: "ui", updatedBy: "ui", createdAt: "2026-12-04", updatedAt: "2026-12-04",
  };
}

function commit(id: string, revision: number, content: string) {
  const before = docs.get(id)!;
  if (before.revision !== revision) throw new Error("revision 冲突");
  const doc = { ...before, revision: revision + 1, version: before.version + 1, sourceContent: content };
  docs.set(id, doc);
  return doc;
}
function persistCount() { return api.collabVisualUpdate.mock.calls.length + api.collabPrototypePatch.mock.calls.length; }
function choose(button: string) {
  const selector = button === "预览" ? ".collab-visual-head" : button === "导入图片" ? ".image-annotator" : null;
  const scope = selector ? within(document.querySelector(selector) as HTMLElement) : screen;
  fireEvent.click(scope.getByRole("button", { name: button }));
}

function WorkspaceFlow() {
  const [project, setProject] = useState("workspace");
  const guard = useRef<(() => Promise<boolean>) | null>(null);
  const register = useCallback((read: (() => Promise<boolean>) | null) => { guard.current = read; }, []);
  return <>
    <button type="button" onClick={async () => {
      if (!guard.current || await guard.current()) setProject("other");
    }}>切换项目</button>
    <VisualWorkbenchPanel workspaceProjectId={project} registerLeaveGuard={register} />
  </>;
}

async function openEditor(kind: Kind) {
  docs.set("first", makeDoc(kind, "first", largeTitle));
  docs.set("second", makeDoc("flowchart", "second", secondTitle));
  docs.set("third", makeDoc("flowchart", "third", "新项目画布", "other"));
  render(<WorkspaceFlow />);
  fireEvent.click(await screen.findByText(largeTitle, { selector: ".vwb-doc-title" }));
  fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
}

const shape = () => screen.getByTestId("annotation-overlay").querySelector("text.annotation-shape");
function editCanvas(kind: Kind) {
  if (kind === "flowchart") return choose("添加判断节点");
  if (kind === "prototype") return choose("添加 Button");
  choose("文字");
  const overlay = screen.getByTestId("annotation-overlay");
  Object.defineProperty(overlay, "getBoundingClientRect", { value: () => ({ left: 0, top: 0, width: 400, height: 300 }) });
  fireEvent(overlay, new MouseEvent("pointerdown", { bubbles: true, clientX: 100, clientY: 80 }));
  fireEvent.change(screen.getByRole("textbox", { name: "说明" }), { target: { value: "待保存标注" } });
}

async function changeCanvas() {
  fireEvent.click(await screen.findByText(secondTitle, { selector: ".vwb-doc-title" }));
  return screen.findByRole("dialog", { name: "当前画布有未保存修改" });
}

beforeEach(() => {
  vi.resetAllMocks();
  docs = new Map();
  graphRender.mockResolvedValue('<svg width="720" height="420" xmlns="http://www.w3.org/2000/svg"/>');
  api.collabVisualScope.mockImplementation(async (workspaceProjectId) => ({ workspaceProjectId, planningProjectId: "plan", archived: false }));
  api.collabVisualWorkspaceList.mockImplementation(async (workspace) => {
    const items = [...docs.values()].filter((doc) => doc.workspaceProjectId === workspace);
    return { items, total: items.length };
  });
  api.collabVisualWorkspaceGet.mockImplementation(async (_project, id) => docs.get(id));
  api.collabVisualLinks.mockResolvedValue([]);
  api.collabVisualLinkTargets.mockResolvedValue([]);
  api.collabVisualAssetList.mockResolvedValue([]);
  api.collabAssetRead.mockResolvedValue(savedImage);
  api.collabVisualUpdate.mockImplementation(async (id, revision, patch) => commit(id, revision, patch.sourceContent));
  api.collabPrototypePatch.mockImplementation(async (id, revision, ops) => {
    const source = JSON.parse(docs.get(id)!.sourceContent);
    for (const op of ops) {
      if (op.op === "add") source.pages[0].components.push(op.component);
    }
    return commit(id, revision, JSON.stringify(source));
  });
  api.collabPrototypeState.mockResolvedValue({ currentPage: "page-1", modal: null, values: {} });
  api.collabVisualVersions.mockResolvedValue({ items: [] });
  catalog.collabVisualResourcesList.mockResolvedValue([]);
});

afterEach(cleanup);

describe.each(["flowchart", "prototype", "bug_annotation"] as const)("真实编辑器 %s", (kind) => {
  it("预览草稿、回到原编辑器保留控件状态，取消切换、放弃时不写数据库", async () => {
    await openEditor(kind);
    editCanvas(kind);
    choose("预览");
    expect(await screen.findByText("正在预览未保存草稿")).toBeTruthy();
    if (kind === "flowchart") {
      await waitFor(() => expect(JSON.stringify(graphRender.mock.lastCall)).toContain("判断节点"));
    } else if (kind === "prototype") {
      expect(await screen.findByRole("button", { name: "Button" })).toBeTruthy();
    } else {
      expect(screen.getByRole("list", { name: "标注说明列表" }).textContent).toContain("待保存标注");
    }
    choose("编辑");
    if (kind === "bug_annotation") {
      expect(shape()?.textContent).toBe("待保存标注");
      expect((screen.getByRole("textbox", { name: "说明" }) as HTMLInputElement).value).toBe("待保存标注");
    } else {
      expect((screen.getByRole("button", { name: "撤销" }) as HTMLButtonElement).disabled).toBe(false);
    }
    await changeCanvas();
    choose("取消");
    expect(api.collabVisualWorkspaceGet).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /^保存 \*$/ })).toBeTruthy();
    await changeCanvas();
    choose("放弃修改并继续");
    await waitFor(() => expect(api.collabVisualWorkspaceGet).toHaveBeenLastCalledWith("workspace", "second"));
    expect(persistCount()).toBe(0);
    expect(docs.get("first")?.revision).toBe(2);
  });

  it("保存再切换写入一个版本，revision 冲突阻止导航并保留草稿", async () => {
    await openEditor(kind);
    editCanvas(kind);
    await changeCanvas();
    const write = kind === "prototype" ? api.collabPrototypePatch : api.collabVisualUpdate;
    write.mockRejectedValueOnce(new Error("revision 冲突，请重试"));
    choose("保存并继续");
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "revision 冲突，请重试");
    expect(api.collabVisualWorkspaceGet).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /^保存 \*$/ })).toBeTruthy();
    await changeCanvas();
    choose("保存并继续");
    await waitFor(() => expect(api.collabVisualWorkspaceGet).toHaveBeenLastCalledWith("workspace", "second"));
    expect(write.mock.calls.map((call) => call.slice(0, 2))).toEqual([["first", 2], ["first", 2]]);
    expect(docs.get("first")?.revision).toBe(3);
  });
});

it("工作区守卫单次保存，在等待期间拒绝竞争的项目切换", async () => {
  await openEditor("flowchart");
  editCanvas("flowchart");
  let finish!: () => void;
  api.collabVisualUpdate.mockImplementationOnce((id: string, revision: number, patch: { sourceContent: string }) =>
    new Promise((resolve) => { finish = () => resolve(commit(id, revision, patch.sourceContent)); }));
  choose("切换项目");
  await screen.findByRole("dialog", { name: "当前画布有未保存修改" });
  choose("保存并继续");
  await waitFor(() => expect(api.collabVisualUpdate).toHaveBeenCalledTimes(1));
  choose("切换项目");
  expect(screen.queryByText("新项目画布")).toBeNull();
  expect(api.collabVisualUpdate).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  expect(await screen.findByText("新项目画布")).toBeTruthy();
});

it("先保存草稿，再用返回的新 revision 应用固定样式", async () => {
  await openEditor("flowchart");
  editCanvas("flowchart");
  const style = { id: "blueprint", version: "1.0.0", name: "蓝图样式", kind: "style_preset",
    status: "active", description: "", tags: [], compatibleKinds: ["flowchart"], content: {} };
  catalog.collabVisualResourcesList.mockImplementation(async ({ kind }) => kind === "style_preset" ? [style] : []);
  catalog.collabVisualResourceGet.mockResolvedValue(style);
  catalog.collabVisualApplyStyle.mockImplementation(async (id: string, { expectedRevision }: { expectedRevision: number }) =>
    ({ document: commit(id, expectedRevision, docs.get(id)!.sourceContent) }));
  choose("资源库");
  choose("样式库");
  fireEvent.click(await screen.findByRole("button", { name: /蓝图样式/ }));
  fireEvent.click(await screen.findByRole("button", { name: "应用此版本样式" }));
  await screen.findByRole("dialog", { name: "当前画布有未保存修改" });
  expect(catalog.collabVisualApplyStyle).not.toHaveBeenCalled();
  choose("保存并继续");
  await waitFor(() => expect(catalog.collabVisualApplyStyle).toHaveBeenCalledWith("first", {
    styleId: "blueprint", version: "1.0.0", expectedRevision: 3,
  }));
  expect(docs.get("first")?.sourceContent).toContain("判断节点");
});

it("版本历史按保存 version 刷新；恢复前保护草稿，保存失败的导出不会继续", async () => {
  await openEditor("flowchart");
  choose("版本");
  await waitFor(() => expect(api.collabVisualVersions).toHaveBeenCalledTimes(1));
  choose("编辑");
  editCanvas("flowchart");
  fireEvent.click(screen.getByRole("button", { name: /^保存 \*$/ }));
  await waitFor(() => expect(docs.get("first")?.version).toBe(2));
  api.collabVisualVersions.mockResolvedValueOnce({ items: [{ id: "one", version: 1, changeSummary: "最初版本",
    authoringMode: "manual", createdAt: "2026-12-04" }] });
  choose("版本");
  expect(await screen.findByText("最初版本")).toBeTruthy();
  expect(api.collabVisualVersions).toHaveBeenCalledTimes(2);
  choose("编辑");
  editCanvas("flowchart");
  choose("版本");
  choose("恢复");
  await screen.findByRole("dialog", { name: "当前画布有未保存修改" });
  choose("取消");
  expect(api.collabVisualRestore).not.toHaveBeenCalled();
  choose("编辑");
  choose("导出 SVG");
  const prompt = await screen.findByRole("dialog", { name: "当前画布有未保存修改" });
  expect(within(prompt).getByRole("button", { name: "导出已保存版本" })).toBeTruthy();
  api.collabVisualUpdate.mockRejectedValueOnce(new Error("保存失败"));
  choose("保存并导出");
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "保存失败");
  expect(api.collabVisualExport).not.toHaveBeenCalled();
});

it("替换标注图片先探测、不落库，保留标注按尺寸换算，写失败可安全放弃", async () => {
  await openEditor("bug_annotation");
  editCanvas("bug_annotation");
  openFile.mockResolvedValue("D:/local.png");
  api.collabVisualPreviewImage.mockResolvedValueOnce(savedImage).mockResolvedValue(nextImage);
  choose("导入图片");
  await waitFor(() => expect(api.collabVisualPreviewImage).toHaveBeenCalledTimes(1));
  await waitFor(() => expect((within(document.querySelector(".image-annotator") as HTMLElement).getByRole("button", { name: "导入图片" }) as HTMLButtonElement).disabled).toBe(false));
  expect(screen.queryByRole("dialog", { name: "不同图片：处理现有标注" })).toBeNull();
  expect(shape()?.textContent).toBe("待保存标注");
  choose("导入图片");
  const replacement = await screen.findByRole("dialog", { name: "不同图片：处理现有标注" });
  fireEvent.click(within(replacement).getByRole("button", { name: "保留标注" }));
  expect(shape()?.getAttribute("x")).toBe("125");
  expect(shape()?.getAttribute("y")).toBe("240");
  expect(api.collabVisualAssetImport).not.toHaveBeenCalled();
  expect(api.collabVisualReplaceImage).not.toHaveBeenCalled();
  choose("预览");
  expect(screen.getByRole("list", { name: "标注说明列表" }).textContent).toContain("待保存标注");
  expect(within(screen.getByTestId("image-renderer")).getByText(/500×900/)).toBeTruthy();
  choose("编辑");
  api.collabVisualReplaceImage.mockRejectedValueOnce(new Error("源图片读取失败"));
  fireEvent.click(screen.getByRole("button", { name: /^保存 \*$/ }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "源图片读取失败");
  expect(api.collabVisualReplaceImage).toHaveBeenCalledWith(expect.objectContaining({
    id: "first", path: "D:/local.png", expectedRevision: 2, annotationPolicy: "preserve", expectedImageSha256: nextImage.sha256,
  }));
  await changeCanvas();
  choose("放弃修改并继续");
  await waitFor(() => expect(api.collabVisualWorkspaceGet).toHaveBeenLastCalledWith("workspace", "second"));
  expect(docs.get("first")?.sourceContent).toContain("va_original");
});

it("导出已保存版本不修改草稿；保存并导出按正确顺序写入再导出", async () => {
  await openEditor("flowchart");
  editCanvas("flowchart");
  const downloaded: string[] = [];
  const oldCreate = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
  const oldRevoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => "blob:visual-test" });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: () => {} });
  try {
    api.collabVisualExport.mockImplementation(async (id) => {
      const source = docs.get(id)!.sourceContent;
      downloaded.push(source);
      return { content: source, filename: "画布.svg" };
    });
    choose("导出 SVG");
    choose("导出已保存版本");
    await waitFor(() => expect(downloaded).toHaveLength(1));
    expect(downloaded[0]).not.toContain("判断节点");
    expect(persistCount()).toBe(0);
    expect(screen.getByRole("button", { name: /^保存 \*$/ })).toBeTruthy();
    choose("导出 SVG");
    choose("保存并导出");
    await waitFor(() => expect(downloaded).toHaveLength(2));
    expect(persistCount()).toBe(1);
    expect(downloaded[1]).toContain("判断节点");
  } finally {
    click.mockRestore();
    if (oldCreate) Object.defineProperty(URL, "createObjectURL", oldCreate); else Reflect.deleteProperty(URL, "createObjectURL");
    if (oldRevoke) Object.defineProperty(URL, "revokeObjectURL", oldRevoke); else Reflect.deleteProperty(URL, "revokeObjectURL");
  }
});

it("不同图片的取消与探测失败保留当前原图和标注；明确清空才提交原子替换", async () => {
  await openEditor("bug_annotation");
  editCanvas("bug_annotation");
  openFile.mockResolvedValue("D:/new.png");
  api.collabVisualPreviewImage.mockRejectedValueOnce(new Error("真实编码不匹配")).mockResolvedValue(nextImage);
  choose("导入图片");
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "真实编码不匹配");
  expect(shape()?.textContent).toBe("待保存标注");
  choose("导入图片");
  await screen.findByRole("dialog", { name: "不同图片：处理现有标注" });
  choose("取消替换");
  expect(shape()?.textContent).toBe("待保存标注");
  expect(api.collabVisualReplaceImage).not.toHaveBeenCalled();
  choose("导入图片");
  await screen.findByRole("dialog", { name: "不同图片：处理现有标注" });
  choose("清空标注");
  expect(shape()).toBeNull();
  api.collabVisualReplaceImage.mockImplementationOnce(async (input) => {
    const content = JSON.parse(input.patch.sourceContent);
    return commit(input.id, input.expectedRevision, JSON.stringify({ ...content, assetId: "va_new" }));
  });
  fireEvent.click(screen.getByRole("button", { name: /^保存 \*$/ }));
  await waitFor(() => expect(api.collabVisualReplaceImage).toHaveBeenCalledTimes(1));
  expect(api.collabVisualReplaceImage.mock.calls[0][0]).toMatchObject({ annotationPolicy: "clear", expectedImageSha256: nextImage.sha256 });
  expect(JSON.parse(docs.get("first")!.sourceContent)).toMatchObject({ assetId: "va_new", width: 500, height: 900, annotations: [] });
});

it("外部更新文档 revision 不能隐式覆盖本地编辑，也不能替换保存的 expectedRevision", async () => {
  const base = makeDoc("flowchart", "first", largeTitle);
  docs.set(base.id, base);
  const { rerender } = render(<VisualViewer doc={base} />);
  choose("编辑");
  editCanvas("flowchart");
  const newer = { ...base, revision: 3, version: 2,
    sourceContent: JSON.stringify(graphTemplate("flowchart", "sample")) };
  docs.set(base.id, newer);
  rerender(<VisualViewer doc={newer} />);
  expect(screen.getByRole("button", { name: /^保存 \*$/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^保存 \*$/ }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "revision 冲突");
  expect(api.collabVisualUpdate.mock.calls[0].slice(0, 2)).toEqual(["first", 2]);
  expect(docs.get("first")).toEqual(newer);
  choose("预览");
  await waitFor(() => expect(JSON.stringify(graphRender.mock.lastCall)).toContain("判断节点"));
});
