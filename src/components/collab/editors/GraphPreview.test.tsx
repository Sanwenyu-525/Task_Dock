// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import sourceContent from "../../../../src-tauri/tests/fixtures/visual_graph_preview.json?raw";
import { invokeCommand } from "../../../lib/errors";
import GraphPreview from "./GraphPreview";

vi.mock("../../../lib/errors", () => ({ invokeCommand: vi.fn() }));

const invoke = vi.mocked(invokeCommand);
const svg = '<svg width="980" height="430" viewBox="0 0 980 430"><g transform="translate(42.5,89)"><circle fill="#ac109f"/><text>A &amp; B</text></g></svg>';
const image = () => screen.getByRole("img", { name: "结构化图表" });
const decodedSource = () => decodeURIComponent(image().getAttribute("src")?.split(",")[1] ?? "");

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("GraphPreview shared SVG transport", () => {
  it("sends the canonical DSL unmodified and displays exactly the desktop SVG", async () => {
    invoke.mockResolvedValue(svg);
    render(<GraphPreview sourceContent={sourceContent} fitContent />);
    await screen.findByRole("img", { name: "结构化图表" });
    expect(invoke).toHaveBeenCalledWith("collab_graph_render_preview", { sourceContent });
    expect(decodedSource()).toBe(svg);
    expect(image().querySelector("svg")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "放大" }));
    expect(decodedSource()).toBe(svg);
    expect(image().style.width).toBe("110%");
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("Ctrl + 滚轮与放大按钮共用 10% 档位，普通滚轮不接管", async () => {
    invoke.mockResolvedValue(svg);
    render(<GraphPreview sourceContent={sourceContent} fitContent />);
    await screen.findByRole("img", { name: "结构化图表" });
    const surface = document.querySelector(".collab-graph-wrap") as HTMLElement;
    const label = () => document.querySelector(".collab-zoom-label")?.textContent;

    expect(fireEvent.wheel(surface, { deltaY: -100 })).toBe(true);
    expect(label()).toBe("100%");

    expect(fireEvent.wheel(surface, { deltaY: -100, ctrlKey: true })).toBe(false);
    expect(label()).toBe("110%");
    expect(image().style.width).toBe("110%");

    expect(fireEvent.wheel(surface, { deltaY: 100, ctrlKey: true })).toBe(false);
    expect(label()).toBe("100%");
  });

  it("only displays the newest graph result even when an older request finishes last", async () => {
    let finishPrevious!: (svg: string) => void;
    invoke.mockImplementationOnce(() => new Promise((resolve) => {
      finishPrevious = resolve as (value: string) => void;
    }));
    invoke.mockResolvedValueOnce(svg);
    const { rerender } = render(<GraphPreview sourceContent="old" showToolbar={false} />);
    rerender(<GraphPreview sourceContent={sourceContent} showToolbar={false} />);
    await screen.findByRole("img", { name: "结构化图表" });
    await act(async () => finishPrevious(svg.replace("980", "720")));
    expect(decodedSource()).toBe(svg);
  });

  it("shows a retry when desktop rendering fails", async () => {
    invoke.mockRejectedValueOnce(new Error("render failure")).mockResolvedValueOnce(svg);
    render(<GraphPreview sourceContent={sourceContent} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(decodedSource()).toBe(svg));
  });
});
