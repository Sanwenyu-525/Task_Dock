/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ScenePlanningTree } from "./ScenePlanningTree";
import { emptySceneDraft, type NovelScenePlan } from "./timelineScene";

const volumes = [{ id: "v1", projectId: "p1", title: "第一卷", sortOrder: 0 },
  { id: "v2", projectId: "p1", title: "第二卷", sortOrder: 1 }];
const chapters = Array.from({ length: 5002 }, (_, index) => ({
  id: `c${index}`, projectId: "p1", volumeId: index < 2501 ? "v1" : "v2",
  title: index === 0 || index === 5001 ? "第十二章 渡口" : `第${index + 1}章 行程`,
  wordCount: 1, sortOrder: index, createdAt: "t", updatedAt: "t",
}));
const first: NovelScenePlan = { ...emptySceneDraft("c0"), id: "s1", projectId: "p1", title: "同名场景", createdAt: "t", updatedAt: "t" };
const last: NovelScenePlan = { ...first, id: "s2", chapterId: "c5001" };
const scenesByChapter = new Map([[first.chapterId, [first]], [last.chapterId, [last]]]);
type Props = ComponentProps<typeof ScenePlanningTree>;
function props(overrides: Partial<Props> = {}): Props {
  return { chapters, volumes, characters: [], scenesByChapter, chapterId: first.chapterId, selectedId: first.id,
    query: "", archived: false, busy: false, onSelectChapter: vi.fn(), onSelectScene: vi.fn(), onClearQuery: vi.fn(),
    onMove: vi.fn(), onDelete: vi.fn(), ...overrides };
}
const chapterRow = (id: string) => document.querySelector<HTMLElement>(`[data-chapter-tree-id="${id}"]`);
const sceneRow = (id: string) => document.querySelector<HTMLElement>(`[data-scene-tree-id="${id}"]`);
const bounded = () => expect(document.querySelectorAll(".novel-scb-tree-row").length).toBeLessThanOrEqual(102);
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("复用正文目录的卷徽标、章序号和字数，搜索时保留真实卷内顺序和卷字数", () => {
  const rows = [chapters[0], { ...chapters[1], wordCount: 90 }];
  render(<ScenePlanningTree {...props({ chapters: rows, volumes: [volumes[0]], query: rows[1].title })} />);
  const volume = screen.getByRole("button", { name: "第一卷，匹配 1 章" });
  expect(volume.querySelector(".manuscript-node-kind")?.textContent).toBe("卷");
  expect(volume.querySelector(".manuscript-count")?.textContent).toBe("91 字");
  expect(chapterRow(rows[1].id)?.querySelector(".manuscript-chapter-index")?.textContent).toBe("2");
  expect(chapterRow(rows[1].id)?.querySelector(".manuscript-count")?.textContent).toBe("90 字");
  expect(chapterRow(rows[0].id)).toBeNull();
});

it("卷目录的箭头随展开和折叠改变方向", () => {
  render(<ScenePlanningTree {...props({ chapters: [chapters[0]], volumes: [volumes[0]] })} />);
  const volume = screen.getByRole("button", { name: "第一卷，1 章" });
  expect(volume.getAttribute("aria-expanded")).toBe("true");
  expect(volume.querySelector(".lucide-chevron-down")).toBeTruthy();
  fireEvent.click(volume);
  expect(volume.getAttribute("aria-expanded")).toBe("false");
  expect(volume.querySelector(".lucide-chevron-right")).toBeTruthy();
  expect(chapterRow(first.chapterId)).toBeNull();
  fireEvent.click(volume);
  expect(volume.querySelector(".lucide-chevron-down")).toBeTruthy();
  expect(chapterRow(first.chapterId)).toBeTruthy();
});

it("搜索时不能暗中折叠正常目录，清除后原选中场景仍可定位", () => {
  const selected = props({ chapterId: last.chapterId, selectedId: last.id });
  const view = render(<ScenePlanningTree {...selected} />);
  expect(sceneRow(last.id)?.getAttribute("aria-current")).toBe("true");

  view.rerender(<ScenePlanningTree {...selected} query={last.title} />);
  const searchVolume = screen.getByRole<HTMLButtonElement>("button", { name: "第二卷，匹配 1 章" });
  fireEvent.click(searchVolume);
  expect(searchVolume.disabled).toBe(true);
  expect(searchVolume.getAttribute("aria-expanded")).toBe("true");

  view.rerender(<ScenePlanningTree {...selected} />);
  expect(sceneRow(last.id)?.getAttribute("aria-current")).toBe("true");
  expect(screen.getByText("第 51 / 51 页")).toBeTruthy();
  const normalVolume = screen.getByRole<HTMLButtonElement>("button", { name: "第二卷，2501 章" });
  expect(normalVolume.disabled).toBe(false);
  fireEvent.click(normalVolume);
  expect(sceneRow(last.id)).toBeNull();
  expect(selected.onSelectScene).not.toHaveBeenCalled();
  expect(selected.onSelectChapter).not.toHaveBeenCalled();
});

it("数字章号在目录与选章控件一致，缺卷资料的旧章与未分卷章分别呈现", () => {
  const initial = props();
  const missing = { ...initial.chapters[0], id: "missing", volumeId: "not-loaded", title: "第十二章 回声" };
  const unfiled = { ...missing, id: "unfiled", volumeId: null };
  const next = { ...missing, id: "later", title: "第一百二十章 回声" };
  render(<ScenePlanningTree {...initial} chapters={[missing, unfiled, next]} query="12" />);
  expect(screen.getByText("所属卷暂不可用")).toBeTruthy();
  expect(screen.getByText("未分卷")).toBeTruthy();
  expect(chapterRow(missing.id)).toBeTruthy();
  expect(chapterRow(unfiled.id)).toBeTruthy();
  expect(chapterRow(next.id)).toBeNull();
});

it("5002 章仅挂当前批，普通选择第二卷同名末章会翻页并保留真实章/场景 ID", async () => {
  const initial = props();
  const view = render(<ScenePlanningTree {...initial} />);
  expect(chapterRow(first.chapterId)?.classList.contains("is-selected")).toBe(true);
  expect(chapterRow(first.chapterId)?.getAttribute("aria-current")).toBeNull();
  expect(sceneRow(first.id)?.getAttribute("aria-current")).toBe("true");
  expect(chapterRow(last.chapterId)).toBeNull();
  bounded();
  view.rerender(<ScenePlanningTree {...initial} chapterId={last.chapterId} selectedId={last.id} />);
  await waitFor(() => expect(sceneRow(last.id)?.getAttribute("aria-current")).toBe("true"));
  expect(screen.getByText("第 51 / 51 页")).toBeTruthy();
  expect(chapterRow(last.chapterId)?.classList.contains("is-selected")).toBe(true);
  expect(chapterRow(last.chapterId)?.getAttribute("aria-current")).toBeNull();
  expect(sceneRow(first.id)).toBeNull();
  expect(chapterRow(first.chapterId)).toBeNull();
  bounded();
  fireEvent.click(sceneRow(last.id)!);
  expect(initial.onSelectScene).toHaveBeenCalledExactlyOnceWith(last);
  expect(initial.onSelectChapter).not.toHaveBeenCalled();
});

it("手动翻页不抢回选章，可用公共分页定位当前章", () => {
  const selected = props({ chapterId: last.chapterId, selectedId: last.id });
  const view = render(<ScenePlanningTree {...selected} />);
  fireEvent.click(screen.getByRole("button", { name: "目录第一页" }));
  expect(screen.getByText("第 1 / 51 页")).toBeTruthy();
  view.rerender(<ScenePlanningTree {...selected} />);
  expect(sceneRow(last.id)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "定位当前章节" }));
  expect(sceneRow(last.id)?.getAttribute("aria-current")).toBe("true");
  expect(selected.onSelectScene).not.toHaveBeenCalled();
  expect(selected.onSelectChapter).not.toHaveBeenCalled();
});

it("场景名先筛后分页，移动仍按本章实际顺序", () => {
  const before = Array.from({ length: 110 }, (_, index) => ({ ...first, id: `other-${index}`, title: "其他场景" }));
  const hit = { ...first, id: "target", title: "唯一匹配" };
  const after = { ...first, id: "after", title: "尾部场景" };
  const initial = props({ chapters: [chapters[0]], volumes: [volumes[0]], query: hit.title,
    scenesByChapter: new Map([[first.chapterId, [...before, hit, after]]]), selectedId: before[0].id });
  const view = render(<ScenePlanningTree {...initial} />);
  expect(sceneRow(hit.id)).toBeTruthy();
  expect(sceneRow(before[0].id)).toBeNull();
  expect(chapterRow(first.chapterId)?.getAttribute("aria-current")).toBe("true");
  expect(chapterRow(first.chapterId)?.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("list", { name: "章节与场景目录" }).querySelectorAll('[aria-current="true"]')).toHaveLength(1);
  expect(sceneRow(after.id)).toBeNull();
  expect(screen.queryByRole("button", { name: "目录下一页" })).toBeNull();
  const up = screen.getByRole<HTMLButtonElement>("button", { name: `上移场景 ${hit.title}` });
  const down = screen.getByRole<HTMLButtonElement>("button", { name: `下移场景 ${hit.title}` });
  expect(up.disabled).toBe(false);
  expect(down.disabled).toBe(false);
  fireEvent.click(up);
  fireEvent.click(down);
  expect(initial.onMove).toHaveBeenNthCalledWith(1, hit, -1);
  expect(initial.onMove).toHaveBeenNthCalledWith(2, hit, 1);
  view.rerender(<ScenePlanningTree {...initial} query={chapters[0].title} />);
  expect(sceneRow(before[0].id)).toBeTruthy();
  expect(screen.getByRole("button", { name: "目录下一页" })).toBeTruthy();
});

it("直接打开其他章节的场景搜索结果，不先选中该章首个场景", () => {
  const unrelated = { ...last, id: "unrelated", title: "无关开篇" };
  const match = { ...last, title: "北门夜战", sortOrder: 1 };
  const base = props({ chapters: [chapters[0], chapters[5001]],
    scenesByChapter: new Map([[first.chapterId, [first]], [last.chapterId, [unrelated, match]]]) });
  const view = render(<ScenePlanningTree {...base} />);
  expect(sceneRow(match.id)).toBeNull();

  view.rerender(<ScenePlanningTree {...base} query="北门夜战" />);
  expect(sceneRow(unrelated.id)).toBeNull();
  expect(screen.queryByRole("button", { name: "删除场景 北门夜战" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "场景 北门夜战" }));
  expect(base.onSelectScene).toHaveBeenCalledExactlyOnceWith(match);
  expect(base.onSelectChapter).not.toHaveBeenCalled();

  view.rerender(<ScenePlanningTree {...base} chapterId={match.chapterId} selectedId={match.id} />);
  expect(sceneRow(match.id)?.getAttribute("aria-current")).toBe("true");
  expect(sceneRow(unrelated.id)).toBeTruthy();
  expect(sceneRow(first.id)).toBeNull();
});

it("空结果不清除真实选择，场景名搜索区分两卷同名章，清除后回到选中页", () => {
  const selected = props({ chapterId: last.chapterId, selectedId: last.id });
  const view = render(<ScenePlanningTree {...selected} />);
  view.rerender(<ScenePlanningTree {...selected} query="不存在的场景" />);
  expect(screen.getByText("没有匹配「不存在的场景」的章节或场景")).toBeTruthy();
  expect(chapterRow(last.chapterId)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "清除搜索" }));
  expect(selected.onClearQuery).toHaveBeenCalledOnce();
  view.rerender(<ScenePlanningTree {...selected} query="同名场景" />);
  expect(document.querySelectorAll("[data-chapter-tree-id]")).toHaveLength(2);
  expect(chapterRow(last.chapterId)?.getAttribute("aria-current")).toBeNull();
  expect(chapterRow(first.chapterId)?.getAttribute("aria-current")).toBeNull();
  expect(sceneRow(last.id)?.getAttribute("aria-current")).toBe("true");
  view.rerender(<ScenePlanningTree {...selected} />);
  expect(screen.getByText("第 51 / 51 页")).toBeTruthy();
  expect(sceneRow(last.id)?.getAttribute("aria-current")).toBe("true");
  expect(selected.onSelectScene).not.toHaveBeenCalled();
  expect(selected.onSelectChapter).not.toHaveBeenCalled();
});

it("只有可见选中场景是当前项，翻到只有所属章的页时回退到章且不报告展开", () => {
  const target = chapters[98];
  const scene = { ...first, chapterId: target.id };
  render(<ScenePlanningTree {...props({ chapters: chapters.slice(0, 99), volumes: [volumes[0]],
    chapterId: target.id, selectedId: scene.id, scenesByChapter: new Map([[target.id, [scene]]]) })} />);
  const currentRows = () => [...screen.getByRole("list", { name: "章节与场景目录" }).querySelectorAll('[aria-current="true"]')];
  expect(currentRows()).toEqual([sceneRow(scene.id)]);
  expect(chapterRow(target.id)?.getAttribute("aria-expanded")).toBe("true");

  fireEvent.click(screen.getByRole("button", { name: "目录第一页" }));
  expect(sceneRow(scene.id)).toBeNull();
  expect(currentRows()).toEqual([chapterRow(target.id)]);
  expect(chapterRow(target.id)?.getAttribute("aria-expanded")).toBe("false");
  expect(chapterRow(target.id)?.classList.contains("is-selected")).toBe(true);
  expect(chapterRow(chapters[0].id)?.getAttribute("aria-expanded")).toBeNull();
});

it("返回原场景时重新展开原卷并定位，普通重渲染尊重作者手动折叠", () => {
  const selected = props({ chapterId: last.chapterId, selectedId: last.id });
  const view = render(<ScenePlanningTree {...selected} />);
  const volume = () => screen.getByRole("button", { name: /^第二卷/ });
  fireEvent.click(volume());
  expect(volume().getAttribute("aria-expanded")).toBe("false");
  view.rerender(<ScenePlanningTree {...selected} />);
  expect(volume().getAttribute("aria-expanded")).toBe("false");
  view.rerender(<ScenePlanningTree {...selected} query="没有匹配" />);
  view.rerender(<ScenePlanningTree {...selected} revealRequestId="return-from-manuscript" revealSceneId={last.id} />);
  expect(volume().getAttribute("aria-expanded")).toBe("true");
  expect(sceneRow(last.id)?.getAttribute("aria-current")).toBe("true");
  expect(screen.getByText("第 51 / 51 页")).toBeTruthy();
  bounded();
});

it("普通选择折叠卷内的新章节时展开目标卷，无需外部定位请求", () => {
  const selected = props({ chapterId: last.chapterId, selectedId: last.id });
  const view = render(<ScenePlanningTree {...selected} />);
  fireEvent.click(screen.getByRole("button", { name: /^第二卷/ }));
  view.rerender(<ScenePlanningTree {...selected} chapterId="c5000" selectedId={null} />);
  expect(screen.getByRole("button", { name: /^第二卷/ }).getAttribute("aria-expanded")).toBe("true");
  expect(chapterRow("c5000")?.getAttribute("aria-current")).toBe("true");
});

it("同一章有 5002 个场景也按批挂载，移场景按钮沿用完整列表中的真实顺序", () => {
  const scenes = Array.from({ length: 5002 }, (_, index) => ({ ...first, id: `many-${index}`, title: "同名场景", sortOrder: index }));
  const selected = props({ chapters: [chapters[0]], volumes: [volumes[0]], selectedId: scenes.at(-1)!.id,
    scenesByChapter: new Map([[first.chapterId, scenes]]) });
  render(<ScenePlanningTree {...selected} />);
  bounded();
  expect(sceneRow(scenes.at(-1)!.id)?.getAttribute("aria-current")).toBe("true");
  expect(document.querySelectorAll("[data-scene-tree-id]").length).toBeLessThanOrEqual(100);
  const lastRow = sceneRow(scenes.at(-1)!.id)!.closest(".novel-scb-tree-row-wrap")!;
  const up = lastRow.querySelector<HTMLButtonElement>('button[aria-label="上移场景 同名场景"]')!;
  const down = lastRow.querySelector<HTMLButtonElement>('button[aria-label="下移场景 同名场景"]')!;
  expect(up.disabled).toBe(false);
  expect(down.disabled).toBe(true);
  fireEvent.click(up);
  expect(selected.onMove).toHaveBeenCalledExactlyOnceWith(scenes.at(-1), -1);
});

it("大量卷按章 ID 一次分桶，空卷保留且不绕过每批 DOM 额度", () => {
  const manyVolumes = Array.from({ length: 5002 }, (_, index) => ({ ...volumes[0], id: `v${index}`, title: `卷 ${index}`, sortOrder: index }));
  let volumeReads = 0;
  const manyChapters = chapters.map(chapter => Object.defineProperty({ ...chapter }, "volumeId", {
    get() { volumeReads += 1; return "v5001"; },
  }));
  render(<ScenePlanningTree {...props({ chapters: manyChapters, volumes: manyVolumes, scenesByChapter: new Map() })} />);
  expect(chapterRow(first.chapterId)?.getAttribute("aria-current")).toBe("true");
  expect(volumeReads).toBeLessThan(chapters.length * 5);
  bounded();
  fireEvent.click(screen.getByRole("button", { name: "目录第一页" }));
  expect(screen.getByRole("button", { name: "卷 0，0 章" })).toBeTruthy();
  bounded();
});

it("选章定位只滚树容器，不滚外层或抢走正在编辑的焦点", () => {
  const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const top = this.classList.contains("novel-scb-tree") ? 100 : this.dataset.sceneTreeId === last.id ? 400 : 120;
    const height = this.classList.contains("novel-scb-tree") ? 200 : 35;
    return { x: 0, y: top, top, bottom: top + height, left: 0, right: 200, width: 200, height, toJSON: () => ({}) };
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("novel-scb-tree") ? 200 : 0;
  });
  const selected = props();
  const body = (value: Props) => <div data-testid="outer"><textarea aria-label="正在编辑的正文" /><ScenePlanningTree {...value} /></div>;
  const view = render(body(selected));
  const input = screen.getByRole("textbox", { name: "正在编辑的正文" });
  input.focus();
  const outer = screen.getByTestId("outer");
  outer.scrollTop = 45;
  view.rerender(body({ ...selected, chapterId: last.chapterId, selectedId: last.id }));
  expect(screen.getByRole("list", { name: "章节与场景目录" }).scrollTop).toBe(135);
  expect(outer.scrollTop).toBe(45);
  expect(document.activeElement).toBe(input);
  expect(scrollIntoView).not.toHaveBeenCalled();
});
