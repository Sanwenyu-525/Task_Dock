/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { t } from "../../../i18n";
import type { CapabilityAssemblyPreview, CapabilityContextProfile, CapabilityPickerOptions } from "../../../lib/bridge";

const api = vi.hoisted(() => ({ capabilityPickerOptions: vi.fn(), capabilityContextPreview: vi.fn(),
  capabilityContextTaskBindingGet: vi.fn(), capabilityContextTaskBindingSet: vi.fn() }));
vi.mock("../../../lib/bridge", () => api);
import TaskContextPanel from "./TaskContextPanel";

const projects = [{ id: "project-a", name: "项目 A" }, { id: "project-b", name: "项目 B" }];
const config = { kbIds: [], skillIds: [], mcpTools: [], taskIds: [], rules: "" };
const profiles: CapabilityContextProfile[] = [
  { id: "pa", name: "A 配置", description: "", projectId: "project-a", config, createdAt: "", updatedAt: "" },
  { id: "pb", name: "B 配置", description: "", projectId: "project-b", config, createdAt: "", updatedAt: "" },
  { id: "pg", name: "全局配置", description: "", projectId: null, config, createdAt: "", updatedAt: "" },
];
const options = (id: string): CapabilityPickerOptions => ({ knowledgeBases: [], skills: [], mcpTools: [],
  tasks: [{ id, title: `任务 ${id}`, status: "pending" }] });
const preview = (source: CapabilityAssemblyPreview["profileSource"] = "safe_default"): CapabilityAssemblyPreview => ({
  profileId: null, profileName: "", projectId: null, profileSource: source, generatedAt: "",
  sections: [{ kind: "tasks", title: "任务资料", chars: 8,
    items: [{ id: "task", title: "任务记录", source: "任务备注", excerpt: "后端实际任务正文", chars: 8 }] }],
  sources: [{ kind: "task", id: "task", label: "当前任务", path: null }], excluded: [],
  budget: { maxChars: 8000, usedChars: 8, truncated: false, sections: [{ kind: "tasks", chars: 8 }] },
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}
async function scope(name: string) {
  fireEvent.click(screen.getByRole("combobox", { name: "任务项目范围" }));
  fireEvent.click(await screen.findByRole("option", { name }));
}
async function selectTask() {
  const picker = screen.getByRole("combobox", { name: "选择任务" });
  await waitFor(() => expect((picker as HTMLInputElement).disabled).toBe(false));
  fireEvent.keyDown(picker, { key: "ArrowDown" }); fireEvent.keyDown(picker, { key: "Enter" });
  await waitFor(() => expect((screen.getByRole("combobox", { name: "绑定 Profile" }) as HTMLButtonElement).disabled).toBe(false));
}

beforeEach(() => {
  vi.resetAllMocks();
  api.capabilityPickerOptions.mockImplementation(async (projectId: string | null) => options(projectId ?? "global"));
  api.capabilityContextTaskBindingGet.mockResolvedValue(null);
  api.capabilityContextPreview.mockResolvedValue(preview());
  api.capabilityContextTaskBindingSet.mockImplementation(async (taskId: string, profileId: string, projectId: string | null) =>
    ({ taskId, profileId, projectId, updatedAt: "" }));
});
afterEach(cleanup);

it("没有任何 Profile 仍可从任务绑定入口查看安全默认资料与正文", async () => {
  render(<TaskContextPanel t={t} active projects={projects} profiles={[]} />);
  await selectTask();
  fireEvent.click(screen.getByRole("button", { name: "查看任务资料" }));
  const dialog = await screen.findByRole("dialog", { name: "任务实际上下文" });
  expect(await within(dialog).findByText("配置来源：安全默认配置")).toBeTruthy();
  expect(within(dialog).getByText("后端实际任务正文")).toBeTruthy();
  expect(api.capabilityContextPreview).toHaveBeenCalledWith({ taskId: "global", projectId: null, maxChars: 8000 });
  expect(within(dialog).queryByLabelText("字符预算")).not.toBeNull(); // meter 仍展示实际预算。
});

it("任务项目范围独立选取，只允许当前范围的 Profile，调用携带明确项目", async () => {
  api.capabilityContextPreview.mockResolvedValue({ ...preview("project_default"), projectId: "project-a", profileName: "A 配置" });
  render(<TaskContextPanel t={t} active projects={projects} profiles={profiles} />);
  await scope("项目 A"); await selectTask();
  fireEvent.click(screen.getByRole("combobox", { name: "绑定 Profile" }));
  expect(screen.queryByRole("option", { name: "B 配置" })).toBeNull();
  expect(screen.queryByRole("option", { name: "全局配置" })).toBeNull();
  fireEvent.click(await screen.findByRole("option", { name: "A 配置" }));
  fireEvent.click(screen.getByRole("button", { name: "保存绑定" }));
  await waitFor(() => expect(api.capabilityContextTaskBindingSet).toHaveBeenCalledWith("project-a", "pa", "project-a"));
  fireEvent.click(screen.getByRole("button", { name: "查看任务资料" }));
  expect(await screen.findByText("配置来源：项目默认 Profile")).toBeTruthy();
  expect(api.capabilityContextPreview).toHaveBeenLastCalledWith({ taskId: "project-a", projectId: "project-a", maxChars: 8000 });
  expect(screen.getByText("项目：项目 A")).toBeTruthy();
});

it("切换项目清空任务与旧候选，迟到的旧候选不会跨项目显示", async () => {
  const first = deferred<CapabilityPickerOptions>();
  api.capabilityPickerOptions.mockImplementation((id: string | null) => id === "project-a" ? first.promise : Promise.resolve(options(id ?? "global")));
  render(<TaskContextPanel t={t} active projects={projects} profiles={profiles} />);
  await scope("项目 A"); await scope("项目 B"); await selectTask();
  await act(async () => first.resolve(options("project-a")));
  expect((screen.getByRole("combobox", { name: "选择任务" }) as HTMLInputElement).value).toBe("任务 project-b");
  fireEvent.click(screen.getByRole("button", { name: "查看任务资料" }));
  await waitFor(() => expect(api.capabilityContextPreview).toHaveBeenCalledWith({ taskId: "project-b", projectId: "project-b", maxChars: 8000 }));
});

it("同一任务在其他项目的绑定不会显示为此处生效，也不能从此处解除", async () => {
  api.capabilityContextTaskBindingGet.mockResolvedValue({
    taskId: "project-b", profileId: "pa", projectId: "project-a", updatedAt: "",
  });
  render(<TaskContextPanel t={t} active projects={projects} profiles={profiles} />);
  await scope("项目 B"); await selectTask();
  expect(await screen.findByText(t("cap.ctx.bindingOtherProject"))).toBeTruthy();
  expect((screen.getByRole("button", { name: t("cap.ctx.bindingUnbind") }) as HTMLButtonElement).disabled).toBe(true);
});

it("关闭旧任务预览再切换任务，迟到结果不能污染新任务", async () => {
  const first = deferred<CapabilityAssemblyPreview>();
  api.capabilityContextPreview.mockReturnValueOnce(first.promise);
  render(<TaskContextPanel t={t} active projects={projects} profiles={profiles} />);
  await selectTask(); fireEvent.click(screen.getByRole("button", { name: "查看任务资料" }));
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "关闭" }));
  await scope("项目 B"); await selectTask();
  fireEvent.click(screen.getByRole("button", { name: "查看任务资料" }));
  await screen.findByText("后端实际任务正文");
  const stale = preview("task_binding"); stale.sections[0].items[0].excerpt = "旧任务资料";
  await act(async () => first.resolve(stale));
  expect(screen.queryByText("旧任务资料")).toBeNull();
  expect(screen.getByText("当前任务：任务 project-b")).toBeTruthy();
});

it("切换项目后的旧绑定保存不会弹成功提示", async () => {
  const saving = deferred<unknown>();
  api.capabilityContextTaskBindingSet.mockReturnValue(saving.promise);
  render(<TaskContextPanel t={t} active projects={projects} profiles={profiles} />);
  await scope("项目 A"); await selectTask();
  fireEvent.click(screen.getByRole("combobox", { name: "绑定 Profile" }));
  fireEvent.click(await screen.findByRole("option", { name: "A 配置" }));
  fireEvent.click(screen.getByRole("button", { name: "保存绑定" }));
  await scope("项目 B");
  await act(async () => saving.resolve({ taskId: "project-a", profileId: "pa", projectId: "project-a", updatedAt: "" }));
  expect(screen.queryByText("任务绑定已保存")).toBeNull();
  expect((screen.getByRole("button", { name: "查看任务资料" }) as HTMLButtonElement).disabled).toBe(true);
});

it("两条同名任务可按各自 ID 区分并预览第二条", async () => {
  api.capabilityPickerOptions.mockResolvedValue({ ...options("one"), tasks: [
    { id: "task-1", title: "校对", status: "pending" },
    { id: "task-2", title: "校对", status: "pending" },
  ] });
  render(<TaskContextPanel t={t} active projects={projects} profiles={profiles} />);
  const picker = screen.getByRole("combobox", { name: "选择任务" });
  await waitFor(() => expect((picker as HTMLInputElement).disabled).toBe(false));
  fireEvent.click(picker);
  expect(await screen.findByRole("option", { name: /校对 · task-1/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("option", { name: /校对 · task-2/ }));
  fireEvent.click(screen.getByRole("button", { name: "查看任务资料" }));
  await waitFor(() => expect(api.capabilityContextPreview).toHaveBeenCalledWith({
    taskId: "task-2", projectId: null, maxChars: 8000,
  }));
});
