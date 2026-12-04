// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import draft from "../../../../src-tauri/tests/fixtures/visual_graph_preview.json";
import theme from "../../../../src-tauri/tests/fixtures/visual_graph_editor_theme.json";
import hashes from "../../../../src-tauri/tests/fixtures/visual_resource_sha256.json";
import type { VisualDocument } from "../../../lib/collab";
import { invokeCommand } from "../../../lib/errors";
import GraphEditor from "./GraphEditor";
import { parseGraph } from "./graph-types";

vi.mock("../../../lib/errors", async (load) => ({
  ...await load<typeof import("../../../lib/errors")>(),
  invokeCommand: vi.fn(),
}));

const stylePreset = { ...draft.stylePreset, sha256: hashes["taskdock-blueprint@1.0.0"] };
const doc: VisualDocument = {
  id: "visual-fixture",
  projectId: "planning-1",
  workspaceProjectId: "workspace-1",
  planId: null,
  title: "渲染一致性",
  description: "",
  kind: "flowchart",
  authoringMode: "manual",
  schemaVersion: 1,
  sourceFormat: "json",
  sourceContent: JSON.stringify({ ...draft, stylePreset }),
  renderer: "graph-svg",
  previewAsset: null,
  status: "draft",
  version: 1,
  revision: 1,
  createdBy: "user",
  updatedBy: "user",
  createdAt: "",
  updatedAt: "",
};

afterEach(cleanup);

it("shares the export fixture's dimensions, shapes, paint, edge anchors and label without IPC on drag", async () => {
  vi.mocked(invokeCommand).mockResolvedValue(theme);
  render(<GraphEditor doc={doc} onSaved={() => undefined} />);

  const canvas = screen.getByTestId("graph-canvas");
  await waitFor(() => expect(canvas.classList.contains("has-renderer-theme")).toBe(true));
  expect(invokeCommand).toHaveBeenCalledExactlyOnceWith("collab_graph_editor_theme", { stylePreset });
  expect(canvas.style.backgroundColor).toBe("rgb(15, 39, 66)");
  expect(canvas.querySelector(".graph-edges")?.getAttribute("width")).toBe("980");
  expect(canvas.querySelector(".graph-edges")?.getAttribute("height")).toBe("430");
  expect(canvas.querySelector("pattern circle")?.getAttribute("fill")).toBe("#1c4a73");

  const [start, decision] = screen.getAllByTestId("graph-node");
  expect(start.style.left).toBe("42.5px");
  expect(start.style.top).toBe("89px");
  expect(start.querySelector("svg")?.getAttribute("width")).toBe("160");
  expect(start.querySelector("svg")?.getAttribute("height")).toBe("56");
  expect(start.querySelector("rect")?.getAttribute("rx")).toBe("28");
  expect(start.querySelector("rect")?.getAttribute("fill")).toBe("#6fc3ff");
  expect(decision.querySelector("polygon")?.getAttribute("points")).toBe("80,0 160,28 80,56 0,28");
  expect(decision.querySelector("polygon")?.getAttribute("fill")).toBe("#ac109f");

  const edge = canvas.querySelector(".graph-edge");
  expect(["x1", "y1", "x2", "y2"].map((name) => edge?.getAttribute(name))).toEqual(["202.5", "117", "412", "205.5"]);
  const label = canvas.querySelector(".graph-edge-label");
  expect(label?.textContent).toBe("A & B");
  expect([label?.getAttribute("x"), label?.getAttribute("y")]).toEqual(["313.25", "157.25"]);
  expect(parseGraph(doc.sourceContent).stylePreset).toEqual(stylePreset);

  fireEvent.pointerDown(start, { clientX: 42, clientY: 89, pointerId: 1 });
  fireEvent.pointerMove(start, { clientX: 70, clientY: 100, pointerId: 1 });
  fireEvent.pointerMove(start, { clientX: 90, clientY: 120, pointerId: 1 });
  fireEvent.pointerUp(start, { pointerId: 1 });
  expect(start.style.left).toBe("91px");
  expect(start.style.top).toBe("120px");
  expect(edge?.getAttribute("x1")).toBe("251");
  expect(invokeCommand).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "撤销" }));
  expect(start.style.left).toBe("42.5px");
  expect(edge?.getAttribute("x1")).toBe("202.5");
});

