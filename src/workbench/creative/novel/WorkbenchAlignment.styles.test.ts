import { parse, type Root } from "postcss";
import { describe, expect, it } from "vitest";
import arcCss from "./arcThreads.css?raw";
import timelineCss from "./css/timeline.css?raw";
import storyPlanningCss from "./css/story-planning.css?raw";
import charactersProfileCss from "./charactersProfile.css?raw";
import continuityDetailCss from "./continuityDetail.css?raw";
import projectProgressCss from "./projectProgress.css?raw";
import publishOverviewCss from "./publishOverview.css?raw";
import sceneBoardCss from "./sceneBoard.css?raw";
import settingsGraphCss from "./settingsGraph.css?raw";
import storyPlanningOutlineCss from "./storyPlanningOutline.css?raw";
import timelineAxisCss from "./timelineAxis.css?raw";
import timelinePageCss from "./timeline.css?raw";

const sheets: Record<string, Root> = {
  arc: parse(arcCss),
  scene: parse(sceneBoardCss),
  timelineAxis: parse(timelineAxisCss),
  timelinePage: parse(timelinePageCss),
  timeline: parse(timelineCss),
  storyPlanning: parse(storyPlanningCss),
  outline: parse(storyPlanningOutlineCss),
  continuity: parse(continuityDetailCss),
  progress: parse(projectProgressCss),
  publish: parse(publishOverviewCss),
  graph: parse(settingsGraphCss),
  profile: parse(charactersProfileCss),
};

function declaredValue(sheet: Root, selector: string, prop: string, condition?: string) {
  let value: string | undefined;
  sheet.walkRules((rule) => {
    if (!rule.selectors.includes(selector)) return;
    const parent = rule.parent;
    const isRoot = parent?.type === "root";
    const isContainer = parent?.type === "atrule" && parent.name === "container" && parent.params === condition;
    if (condition === undefined ? !isRoot : !isContainer) return;
    rule.walkDecls(prop, (decl) => { value = decl.value; });
  });
  return value;
}

// 源样式合同：锁定各行/列对齐声明本身，不等同于浏览器实测。
describe("小说工作空间 · 同行等高 / 同列宽对齐约定", () => {
  it("多栏工作区的卡片行拉伸等高", () => {
    const rows: Array<[string, string]> = [
      ["scene", ".novel-scb-layout"],
      ["timelineAxis", ".novel-tlx-layout"],
      ["timeline", ".novel-timeline-layout"],
      ["storyPlanning", ".novel-planning-grid"],
      ["outline", ".novel-planning-grid"],
      ["continuity", ".novel-cnt-grid"],
      ["progress", ".novel-prog-metrics"],
      ["progress", ".novel-prog-detail"],
      ["progress", ".novel-prog-pending-grid"],
      ["publish", ".novel-pub-secondary"],
      ["graph", ".novel-graph-shell"],
      ["profile", ".characters-profile .cp-profile-grid"],
    ];
    for (const [sheet, selector] of rows) {
      expect(declaredValue(sheets[sheet], selector, "align-items"), `${sheet} ${selector}`).toBe("stretch");
    }
    expect(declaredValue(sheets.scene, ".novel-scb-aside", "align-self")).toBe("stretch");
    expect(declaredValue(sheets.scene, ".novel-scb-aside-groups", "align-items", "ui-page (max-width: 900px)")).toBe("stretch");
  });

  it("大纲与剧情线的树窗格、编辑卡片共用 720px 上限，避免封顶后错底", () => {
    for (const selector of [".novel-outline-pane", ".novel-outline-editor"]) {
      expect(declaredValue(sheets.outline, selector, "max-height")).toBe("720px");
      expect(declaredValue(sheets.outline, selector, "overflow-y")).toBe("auto");
    }
  });

  it("窄容器单列堆叠后解除同高封顶：弧光两卡不封顶，大纲编辑区交回页面滚动、树窗格保留 520px", () => {
    const narrow = "ui-page (max-width: 900px)";
    for (const selector of [".novel-arc-list-panel", ".novel-arc-journey-panel"]) {
      expect(declaredValue(sheets.arc, selector, "max-height", narrow), selector).toBe("none");
    }
    expect(declaredValue(sheets.outline, ".novel-outline-pane", "max-height", narrow)).toBe("520px");
    expect(declaredValue(sheets.outline, ".novel-outline-editor", "max-height", narrow)).toBe("none");
    expect(declaredValue(sheets.outline, ".novel-outline-editor", "overflow-y", narrow)).toBe("visible");
  });

  it("单张卡片不预留空列：项目推进固定两列铺满，时间线只剩看板时独占整行", () => {
    expect(declaredValue(sheets.progress, ".novel-prog-pending-grid", "grid-template-columns")).toBe(
      "repeat(2, minmax(0, 1fr))",
    );
    expect(
      declaredValue(
        sheets.timelinePage,
        ".novel-tlx-root .novel-tlx-layout:has(> :only-child)",
        "grid-template-columns",
        "ui-page (min-width: 1101px)",
      ),
    ).toBe("minmax(0, 1fr)");
  });
});