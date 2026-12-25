// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { FsStat, WorkspaceResourceLink } from "../lib/bridge";
import type { PreviewRequest } from "../components/files/QuickPreviewDialog";
import { ProjectResourceRows } from "./ProjectResourceRows";

const api = vi.hoisted(() => ({ getNote: vi.fn(), files: vi.fn(), openDir: vi.fn(), reveal: vi.fn() }));
vi.mock("../lib/errors", async (original) => ({
  ...(await original<typeof import("../lib/errors")>()),
  invokeCommand: api.getNote,
}));
vi.mock("../lib/bridge", () => ({ fsStat: api.files }));
vi.mock("../services/filesWorkspace/reveal", () => ({
  openDirInFilesWorkspace: api.openDir, revealFileInFilesWorkspace: api.reveal,
}));
vi.mock("../components/files/QuickPreviewDialog", () => ({
  default: ({ request }: { request: PreviewRequest }) => (
    <div role="dialog" aria-label="文件预览"><output>{request.path}</output><span>{request.entries[0].name}</span></div>
  ),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function link(overrides: Partial<WorkspaceResourceLink> = {}): WorkspaceResourceLink {
  return {
    id: "r1", projectId: "p1", kind: "note", target: "n1", label: "读者观察", note: "",
    targetExists: true, createdAt: "2026-12-01T08:00:00Z", updatedAt: "2026-12-02T08:00:00Z",
    ...overrides,
  };
}

function stat(path: string, kind: FsStat["kind"]): FsStat {
  return { path, kind, exists: kind !== "missing", size: 20, createdMs: 1, modifiedMs: 2,
    accessedMs: null, attributes: [], readonly: false, hidden: false, childCount: null, childTruncated: false };
}

function open(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

const onRemove = vi.fn();
function show(links: WorkspaceResourceLink[], archived = false, projectId = "p1") {
  return <ProjectResourceRows key={projectId} projectId={projectId} links={links} archived={archived} onRemove={onRemove} />;
}

it("归档可以查看同名笔记中的指定原文，解除关联仍只读", async () => {
  api.getNote.mockResolvedValue({ id: "n2", title: "相同原始标题", content: "第一段\n\n第二段" });
  render(show([link(), link({ id: "r2", target: "n2", label: "另一条读者观察" })], true));
  open("查看原笔记 另一条读者观察");
  const dialog = await screen.findByRole("dialog", { name: "原笔记 另一条读者观察" });
  const text = await within(dialog).findByRole("textbox", { name: "笔记原文" }) as HTMLTextAreaElement;
  expect(text.value).toBe("第一段\n\n第二段");
  expect(text.readOnly).toBe(true);
  expect(api.getNote).toHaveBeenCalledExactlyOnceWith("notes_get", { id: "n2" });
  open("返回资料列表");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect((screen.getByRole("button", { name: "解除与 另一条读者观察 的关联" }) as HTMLButtonElement).disabled).toBe(true);
});

it("项目切换使旧资料的在途读取失效，查询也不接收其他项目的行", async () => {
  let respond!: (value: { id: string; title: string; content: string }) => void;
  api.getNote.mockReturnValue(new Promise((resolve) => { respond = resolve; }));
  const view = render(show([link(), link({ id: "forged", projectId: "p2", label: "不该显示" })]));
  expect(screen.queryByText("不该显示")).toBeNull();
  open("查看原笔记 读者观察");
  view.rerender(show([link({ id: "r2", projectId: "p2", label: "新项目", target: "n2" })], false, "p2"));
  await act(async () => respond({ id: "n1", title: "旧项目", content: "旧笔记全文" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("旧笔记全文")).toBeNull();
  expect(screen.getByText("新项目")).toBeTruthy();
});

it("失效关联保留，读到不匹配的原笔记时允许重试", async () => {
  api.getNote.mockResolvedValueOnce({ id: "wrong", title: "错误结果", content: "不要显示" })
    .mockResolvedValueOnce({ id: "n1", title: "读者观察", content: "原始文字" });
  render(show([link(), link({ id: "missing", label: "已移除的笔记", targetExists: false })]));
  expect(screen.queryByRole("button", { name: "查看原笔记 已移除的笔记" })).toBeNull();
  expect(screen.getByText("当前不可用")).toBeTruthy();
  open("查看原笔记 读者观察");
  expect((await screen.findByRole("alert")).textContent).toContain("身份");
  expect(screen.queryByText("不要显示")).toBeNull();
  open("重试读取");
  expect((await screen.findByRole("textbox", { name: "笔记原文" }) as HTMLTextAreaElement).value).toBe("原始文字");
});

it("文件先验证登记路径，再将真实单文件交给公共预览", async () => {
  const file = "D:\\写作资料\\背景.txt";
  api.files.mockResolvedValue([stat(file, "file")]);
  render(show([link({ kind: "artifact", target: file, label: "背景资料" })]));
  open("打开资料 背景资料");
  const preview = await screen.findByRole("dialog", { name: "文件预览" });
  expect(within(preview).getByText(file)).toBeTruthy();
  expect(within(preview).getByText("背景.txt")).toBeTruthy();
  expect(api.files).toHaveBeenCalledExactlyOnceWith([file]);
});

it("目录由文件工作区查看，路径已失效时保留清晰错误", async () => {
  const dir = "D:\\写作资料";
  const unavailable = dir + "\\已被移动";
  api.files.mockResolvedValueOnce([stat(dir, "dir")]).mockResolvedValueOnce([stat(unavailable, "missing")]);
  api.openDir.mockReturnValue({ ok: true });
  render(show([link({ kind: "artifact", target: dir, label: "资料目录" }),
    link({ id: "r2", kind: "artifact", target: unavailable, label: "旧目录" })]));
  open("打开资料 资料目录");
  fireEvent.click(await screen.findByRole("button", { name: "在文件工作区查看" }));
  expect(api.openDir).toHaveBeenCalledExactlyOnceWith(dir);
  open("打开资料 旧目录");
  expect((await screen.findByRole("alert")).textContent).toContain("路径当前不可用");
});

it("正文的只读资料列表不显示管理动作，切到文件工作区时闭合外层资料", async () => {
  const dir = "D:\\写作资料";
  const onNavigate = vi.fn();
  api.files.mockResolvedValue([stat(dir, "dir")]);
  api.openDir.mockReturnValue({ ok: false, reason: "tab-pending" });
  render(<ProjectResourceRows projectId="p1" archived={false} onNavigateAway={onNavigate}
    links={[link({ kind: "artifact", target: dir, label: "资料目录" })]} />);
  expect(screen.queryByRole("button", { name: /解除/ })).toBeNull();
  open("打开资料 资料目录");
  fireEvent.click(await screen.findByRole("button", { name: "在文件工作区查看" }));
  expect(onNavigate).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
});
