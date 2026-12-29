// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SnapshotBuild } from "./SnapshotBuild";
const run = vi.hoisted(() => vi.fn());
vi.mock("./ipc", () => ({ runSnapshotBuild: run }));
vi.mock("../../../components/ui", async original => ({
  ...await original<typeof import("../../../components/ui")>(),
  Select: ({ ariaLabel, value, options, onChange }: {ariaLabel:string; value:string; options:{value:string;label:string}[]; onChange:(v:string)=>void}) =>
    <select aria-label={ariaLabel} value={value} onChange={e => onChange(e.target.value)}>
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>,
}));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const commit = "a".repeat(40);
const snapshot = { id:"snap-01", repoRoot:"repo", repoName:"主仓", commit, tasks:[], note:"", base:null, branch:null, createdAt:null };
it("快照构建绑定仓库和提交，防止重复点击，完成后刷新台账", async () => {
  const refresh = vi.fn();
  run.mockResolvedValue("b01-desktop-r1");
  render(<SnapshotBuild projectId="a" snapshots={[snapshot]} disabled={false} repositoryForBuild={() => "dev"} onRefresh={refresh}/>);
  fireEvent.click(screen.getByText("构建快照"));
  const select = screen.getByLabelText("集成快照") as HTMLSelectElement;
  fireEvent.change(select, {target:{value:select.options[1].value}});
  const start = screen.getByText("核对并启动构建");
  fireEvent.click(start);
  fireEvent.click(start);
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(run).toHaveBeenCalledOnce();
  expect(run).toHaveBeenCalledWith({projectId:"a",devProjectId:"dev",snapshot:"snap-01",commit,platform:"desktop"});
  expect(screen.getByText(/b01-desktop-r1/)).toBeTruthy();
});
it("缺失仓库来源的快照不可执行", () => {
  render(<SnapshotBuild projectId="a" snapshots={[snapshot]} disabled={false} repositoryForBuild={() => null} onRefresh={vi.fn()}/>);
  fireEvent.click(screen.getByText("构建快照"));
  expect((screen.getByText("核对并启动构建") as HTMLButtonElement).disabled).toBe(true);
});
