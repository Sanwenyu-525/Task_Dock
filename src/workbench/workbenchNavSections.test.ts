import { describe, expect, it } from "vitest";
import { navEntry } from "../lib/navigationRegistry";
import { buildWorkbenchNavSections, navGroupDragStyle } from "./workbenchNavSections";

const entries = ["workbench", "workspace", "actions", "history", "help"].map((id) => navEntry(id)!);
const sections = buildWorkbenchNavSections(entries, undefined, (key) => key);

describe("工作台分组标题让位", () => {
  it("向上跨组时，标题跟随上方被挤下的上一组末行", () => {
    const drag = {
      relation: { kind: "before", anchorId: "workspace" } as const,
      shifts: new Map([["workspace", 41]]),
    };
    expect(sections.map((_, index) => navGroupDragStyle(sections, index, drag))).toEqual([
      undefined,
      { transform: "translateY(41px)" },
      undefined,
    ]);
  });

  it("向下跨组时，标题跟随下方被挤上的下一组首行", () => {
    const drag = {
      relation: { kind: "after", anchorId: "actions" } as const,
      shifts: new Map([["actions", -41]]),
    };
    expect(sections.map((_, index) => navGroupDragStyle(sections, index, drag))).toEqual([
      undefined,
      { transform: "translateY(-41px)" },
      undefined,
    ]);
  });
});
