/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChapterBriefReferences } from "./ChapterBriefReferences";
import type { OutlineBriefRefsSnapshot } from "./outlineBriefIpc";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));

const snapshot: OutlineBriefRefsSnapshot = {
  projectId: "p", briefRevision: 4,
  nodes: [{ nodeId: "n", nodeTitle: "渡口承诺", chapterId: "c", refsVersion: 1,
    fields: [{ field: "theme", capturedValue: "守约", currentValue: "承担代价", capturedBriefRevision: 2, stale: true }] }],
};

beforeEach(() => { invoke.mockReset(); useAgentOperationsStore.setState({recent:[]}); });
afterEach(()=>{cleanup();useAgentOperationsStore.setState({recent:[]});});

function openDetails() {
  const details = screen.getByText("本章企划依据").closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle", { bubbles: true }));
}

it("读本章已采用的原企划及当前版本，审校中明确区分历史证据", async () => {
  invoke.mockResolvedValue(snapshot);
  render(<ChapterBriefReferences projectId="p" chapterId="c" mode="review" />);
  expect(invoke).not.toHaveBeenCalled();
  openDetails();
  expect(await screen.findByText("故事主题 · 采用于企划 v2")).toBeTruthy();
  expect(screen.getByText("守约")).toBeTruthy();
  expect(screen.getByText("承担代价")).toBeTruthy();
  expect(screen.getByText(/问题证据及版本见审校记录/)).toBeTruthy();
  expect(invoke).toHaveBeenCalledExactlyOnceWith("novel_outline_brief_refs_list", { projectId: "p", chapterId: "c" });
});

it("审校里的当前企划依据随同项目CLI提交自动刷新，保留采用时原文",async()=>{
  const updated={...snapshot,briefRevision:5,nodes:[{...snapshot.nodes[0],fields:[{...snapshot.nodes[0].fields[0],currentValue:"承担新的后果"}]}]};
  invoke.mockResolvedValueOnce(snapshot).mockResolvedValueOnce(updated);
  render(<ChapterBriefReferences projectId="p" chapterId="c" mode="review"/>);openDetails();
  await screen.findByText("当前企划 v4 · 下方保留各节点采用时的原始内容。");
  act(()=>useAgentOperationsStore.setState({recent:[{id:"foreign",projectId:"other",status:"committed",resourceKind:"novel.story_brief"} as AgentOperation]}));
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,300));});expect(invoke).toHaveBeenCalledTimes(1);
  act(()=>useAgentOperationsStore.setState({recent:[{id:"changed",projectId:"p",status:"committed",resourceKind:"novel.story_brief"} as AgentOperation]}));
  await screen.findByText("当前企划 v5 · 下方保留各节点采用时的原始内容。");
  expect(screen.getByText("故事主题 · 采用于企划 v2")).toBeTruthy();expect(screen.getByText("守约")).toBeTruthy();
  expect(screen.getByText("承担新的后果")).toBeTruthy();expect(invoke).toHaveBeenCalledTimes(2);
});
it("切章后忽略迟到的企划依据，失败与确无关联分别显示", async () => {
  let finish!: (value: OutlineBriefRefsSnapshot) => void;
  invoke.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
    .mockRejectedValueOnce(new Error("暂时无法读取"))
    .mockResolvedValueOnce({ projectId: "p", briefRevision: 4, nodes: [] });
  const view = render(<ChapterBriefReferences projectId="p" chapterId="c" mode="writing" />);
  openDetails();
  view.rerender(<ChapterBriefReferences projectId="p" chapterId="d" mode="writing" />);
  openDetails();
  await act(async () => { finish(snapshot); });
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByText("守约")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新读取企划依据" }));
  expect(await screen.findByText("本章关联的大纲节点还未采用企划内容。")).toBeTruthy();
});
