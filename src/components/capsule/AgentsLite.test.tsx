// @vitest-environment jsdom
//! 停靠面板直接查看/复制运行待处理事项：保留真实快照与外部会话入口。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const { copyText, openAgentSession, openFullApp } = vi.hoisted(() => ({
  copyText: vi.fn(),
  openAgentSession: vi.fn(),
  openFullApp: vi.fn(),
}));

vi.mock("../../lib/clipboard", () => ({ copyText }));
vi.mock("../../lib/bridge", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../lib/bridge")>(),
  openAgentSession,
}));
vi.mock("./actions", () => ({ openFullApp }));

import AgentsLite from "./AgentsLite";
import { useAgentsStore } from "../../store/useAgentsStore";
import { useLocaleStore } from "../../i18n";
import type { AgentRun, AgentSnapshot } from "../../lib/bridge";

const FIRST_ITEMS = ["确认 API 参数", "  保留原始换行\n与首尾空白  ", "核对数据库迁移"];
const secondItem = "确认另一会话的发布计划";

function run(id: string, title: string, pending: string[]): AgentRun {
  return {
    id,
    session_id: `internal-${id}`,
    source_id: "codex",
    external_run_id: `external-run-${id}`,
    task_title: title,
    status: "waiting",
    started_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ended_at: null,
    pending_items: pending,
  };
}

function snapshot(runs = [run("one", "运行甲", FIRST_ITEMS), run("two", "运行乙", [secondItem])]): AgentSnapshot {
  return {
    sources: [],
    instances: [],
    sessions: runs.map((item) => ({
      id: item.session_id,
      source_id: item.source_id,
      external_id: `external-${item.id}`,
      title: item.task_title,
      status: item.status,
      first_seen_at: item.started_at,
      last_seen_at: item.updated_at,
      last_run_id: item.id,
    })),
    runs,
  };
}

function toggle(title = "运行甲") {
  return screen.getByRole("button", { name: `展开或收起「${title}」的待处理事项` });
}

function copyButton(index: number, title = "运行甲") {
  return screen.getByRole("button", { name: `复制「${title}」的第 ${index} 条待处理事项` }) as HTMLButtonElement;
}

beforeEach(() => {
  copyText.mockReset().mockResolvedValue(true);
  openAgentSession.mockReset().mockResolvedValue(undefined);
  openFullApp.mockReset();
  useLocaleStore.setState({ locale: "zh-CN", preference: "zh-CN" });
  useAgentsStore.setState({ snapshot: snapshot(), snapshotError: null });
});

afterEach(cleanup);

describe("Agent 待处理事项就地操作", () => {
  it("展开该次运行的全部事项，切换运行不会混入其他会话内容，可再次收起", () => {
    render(<AgentsLite />);
    expect(screen.queryByRole("list")).toBeNull();
    fireEvent.click(toggle());
    const list = screen.getByRole("list", { name: "「运行甲」的待处理事项" });
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(toggle().getAttribute("aria-controls")).toBe(list.id);
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(Array.from(list.querySelectorAll("p"), (p) => p.textContent)).toEqual(FIRST_ITEMS);

    fireEvent.click(toggle("运行乙"));
    expect(screen.queryByRole("list", { name: "「运行甲」的待处理事项" })).toBeNull();
    expect(screen.getByRole("list", { name: "「运行乙」的待处理事项" }).textContent).toContain(secondItem);
    fireEvent.click(toggle("运行乙"));
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("逐条复制原始文本并在面板内反馈，不导航或写入其他业务记录", async () => {
    render(<AgentsLite />);
    fireEvent.click(toggle());
    fireEvent.click(copyButton(2));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("已复制待处理事项"));
    expect(copyText).toHaveBeenCalledExactlyOnceWith(FIRST_ITEMS[1]);
    expect(openFullApp).not.toHaveBeenCalled();
    expect(openAgentSession).not.toHaveBeenCalled();
  });

  it.each(["false", "rejected"])("复制返回 %s 时显示失败并允许重试，错误不回显正文", async (failure) => {
    if (failure === "false") copyText.mockResolvedValueOnce(false);
    else copyText.mockRejectedValueOnce(new Error("敏感原文不可写入反馈"));
    render(<AgentsLite />);
    fireEvent.click(toggle());
    fireEvent.click(copyButton(1));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("复制失败，请重试"));
    expect(copyButton(1).disabled).toBe(false);
    expect(screen.queryByText("敏感原文不可写入反馈")).toBeNull();
    fireEvent.click(copyButton(1));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("已复制待处理事项"));
    expect(copyText).toHaveBeenCalledTimes(2);
  });

  it("复制在途时禁止重复请求，完成后恢复按钮", async () => {
    let finish!: (ok: boolean) => void;
    copyText.mockImplementationOnce(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    render(<AgentsLite />);
    fireEvent.click(toggle());
    fireEvent.click(copyButton(1));
    fireEvent.click(copyButton(1));
    fireEvent.click(copyButton(2));
    expect(copyText).toHaveBeenCalledTimes(1);
    expect(copyButton(1).getAttribute("aria-busy")).toBe("true");
    expect(copyButton(2).disabled).toBe(true);
    await act(async () => { finish(true); });
    expect(copyButton(1).disabled).toBe(false);
    expect(copyButton(1).getAttribute("aria-busy")).toBe("false");
  });

  it("事项继续读取当前快照：刷新后更新内容，空列表不留展开或复制按钮", () => {
    render(<AgentsLite />);
    fireEvent.click(toggle());
    act(() => useAgentsStore.setState({ snapshot: snapshot([run("one", "运行甲", ["已更新事项"])]) }));
    const list = screen.getByRole("list", { name: "「运行甲」的待处理事项" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(list.textContent).toContain("已更新事项");
    act(() => useAgentsStore.setState({ snapshot: snapshot([run("one", "运行甲", [])]) }));
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByRole("button", { name: /待处理事项/ })).toBeNull();
  });

  it("保留已有外部会话跳转，传外部会话 ID", async () => {
    render(<AgentsLite />);
    fireEvent.click(screen.getByRole("button", { name: "打开 运行甲 的会话" }));
    await waitFor(() => expect(openAgentSession).toHaveBeenCalled());
    expect(openAgentSession.mock.calls[0].slice(0, 2)).toEqual(["codex", "external-one"]);
  });

  it("面板卸载后复制回调不写入后续挂载的反馈", async () => {
    let finish!: (ok: boolean) => void;
    copyText.mockImplementationOnce(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    const first = render(<AgentsLite />);
    fireEvent.click(toggle());
    fireEvent.click(copyButton(1));
    first.unmount();
    render(<AgentsLite />);
    await act(async () => { finish(true); });
    expect(screen.queryByText("已复制待处理事项")).toBeNull();
  });
});
