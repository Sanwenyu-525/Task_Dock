/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { t } from "../../../i18n";
import type { CapabilityContextProfile } from "../../../lib/bridge";
import ResourcePicker from "./ResourcePicker";
import ProfileList from "./ProfileList";

afterEach(cleanup);

it("当前候选中缺失的已选资源仍可识别并单独移除", () => {
  const onChange = vi.fn();
  render(<ResourcePicker t={t} options={[{ value: "available", label: "项目手册" }]}
    selected={["missing", "available"]} onChange={onChange} ariaLabel="选择知识库" />);
  expect(screen.getByText(/missing/)).toBeTruthy();
  expect(screen.getByText(/当前范围不可选/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /删除.*missing/ }));
  expect(onChange).toHaveBeenCalledWith(["available"]);
});

it("加载候选时保留已选资源引用且不提前判定不可用", () => {
  render(<ResourcePicker t={t} options={[]} selected={["selected"]} loading
    onChange={vi.fn()} ariaLabel="选择知识库" />);
  expect(screen.getByText(/selected/)).toBeTruthy();
  expect(screen.queryByText(/当前范围不可选/)).toBeNull();
  expect((screen.getByRole("combobox") as HTMLInputElement).disabled).toBe(true);
});

const profile = (id: string, projectId: string): CapabilityContextProfile => ({
  id, name: "写作配置", description: "", projectId, scopeKind: "project", isDefault: false,
  config: { kbIds: [], skillIds: [], mcpTools: [], taskIds: [], rules: "" },
  createdAt: "", updatedAt: "",
});

it("同名 Profile 显示实际项目名，键盘操作设为默认时不触发切换", () => {
  const onSelect = vi.fn();
  render(<ProfileList t={t} profiles={[profile("a", "project-a"), profile("b", "project-b")]}
    projects={[{ id: "project-a", name: "小说项目" }, { id: "project-b", name: "产品项目" }]}
    selectedId="a" busy={false} onSelect={onSelect} onNew={vi.fn()} onSetDefault={vi.fn()} />);
  const row = screen.getByText("项目：产品项目").closest(".cap-list-item") as HTMLElement;
  expect(screen.getByText("项目：小说项目")).toBeTruthy();
  fireEvent.keyDown(within(row).getByRole("button", { name: /设为默认/ }), { key: "Enter" });
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.keyDown(row, { key: "Enter" });
  expect(onSelect).toHaveBeenCalledWith("b");
});
