/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { charA, charB, relation } from "./characterRelationFixtures";
import type { NovelEntityRef } from "./types";
import { emptyEventDraft } from "./timelineScene";

const api = vi.hoisted(() => ({
  novelCharacterList: vi.fn(), novelCharacterGet: vi.fn(), novelCharacterRelationList: vi.fn(),
  novelEntityRefList: vi.fn(), novelVolumeList: vi.fn(), novelChapterList: vi.fn(),
}));

vi.mock("./ipc", async (original) => ({ ...await original<typeof import("./ipc")>(), ...api }));
const eventPage = vi.hoisted(() => vi.fn());
vi.mock("./characterTimelineIpc", async (original) => ({ ...await original<typeof import("./characterTimelineIpc")>(), readCharacterTimelinePage: eventPage }));
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({ useProjectOperationRefresh: () => {} }));
import { CharactersPanel } from "./CharactersPanel";

const props = {
  projectId: "p1", projectName: "小说 A", kind: "novel" as const,
  rootPath: null, rootExists: false, devProjectId: null, archived: false,
  switchModule: vi.fn(), onNotice: vi.fn(), openManuscriptChapter: vi.fn(),
};

const referenced: NovelEntityRef = {
  id: "r2", projectId: "p1", entityType: "character", entityId: charB.id, entityName: charB.name, entityKind: "",
  chapterId: "different-chapter", chapterTitle: "回声", volumeTitle: "第二卷", appearanceType: "on_stage",
  sortOrder: 0, note: "在这里找到旧信", createdAt: "2026-12-07",
};

beforeEach(() => {
  vi.resetAllMocks();
  api.novelCharacterList.mockResolvedValue({ characters: [charA], total: 2, truncated: true });
  api.novelCharacterGet.mockResolvedValue({ character: charB });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [relation] });
  api.novelEntityRefList.mockImplementation(async (_project: string, _kind: string, id: string) => ({
    refs: id === charB.id ? [referenced] : [], refsRevision: 1,
  }));
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
});

afterEach(cleanup);

const openCharacter = (name: string) => screen.findByRole("button", { name: `打开「${name}」的人物档案` });

it("已保存且归档的人物可阅读参与事件，返回时按原人物 ID 重读改名的档案", async () => {
  const navigateTo = vi.fn();
  eventPage.mockResolvedValue({ characterId: charA.id, total: 1, events: [{
    event: { ...emptyEventDraft(), id: "original-event", projectId: "p1", title: "归来" }, linkId: "link", role: "证人", note: "", anchorTitle: null,
  }] });
  const view = render(<CharactersPanel {...props} archived navigateTo={navigateTo} />);
  fireEvent.click(await screen.findByText(charA.name));
  expect(eventPage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "参与的事件" }));
  fireEvent.click(await screen.findByRole("button", { name: "打开事件：归来" }));
  const origin = { moduleId: "characters" as const, characterId: charA.id };
  expect(navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "timeline", eventId: "original-event", characterLinkId: "link", returnTo: origin });
  view.unmount();
  api.novelCharacterGet.mockResolvedValue({ character: { ...charA, name: "改名后的证人", revision: 2 } });
  render(<CharactersPanel {...props} archived navigationRequest={{ id: "return", createdAt: Date.now(), target: origin }} />);
  expect(await screen.findByDisplayValue("改名后的证人")).toBeTruthy();
  expect(api.novelCharacterGet).toHaveBeenCalledWith(charA.id);
  expect(document.querySelector("[data-character-id]")?.getAttribute("data-character-id")).toBe(charA.id);
});

it("从事件查看另一位同名参与者，保留来源事件与起始人物；人物草稿阻止返回", async () => {
  api.novelCharacterGet.mockResolvedValue({ character: { ...charB, name: charA.name } });
  const navigateTo = vi.fn();
  const returnTo = { moduleId: "timeline" as const, eventId: "exact-event", returnTo: { moduleId: "characters" as const, characterId: charA.id } };
  render(<CharactersPanel {...props} navigateTo={navigateTo} navigationRequest={{ id: "participant", createdAt: Date.now(),
    target: { moduleId: "characters", characterId: charB.id, returnTo } }} />);
  const back = await screen.findByRole<HTMLButtonElement>("button", { name: "返回来源事件" });
  expect(document.querySelector("[data-character-id]")?.getAttribute("data-character-id")).toBe(charB.id);
  fireEvent.click(back);
  expect(navigateTo).toHaveBeenCalledExactlyOnceWith(returnTo);
  fireEvent.change(screen.getByLabelText("关系描述"), { target: { value: "未提交的关系" } });
  expect(back.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "取消关系输入" }));
  expect(back.disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("引用备注"), { target: { value: "未提交的出场" } });
  expect(back.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "取消引用输入" }));
  expect(back.disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("姓名"), { target: { value: "待保存的人物" } });
  expect(back.disabled).toBe(true);
});

it("从正文按 ID 打开分页外的同名人物，键盘定位后可返回来源章", async () => {
  api.novelCharacterGet.mockResolvedValue({ character: { ...charB, name: charA.name } });
  const onNavigationConsumed = vi.fn();
  const navigateTo = vi.fn();
  render(<CharactersPanel {...props} navigateTo={navigateTo} onNavigationConsumed={onNavigationConsumed} navigationRequest={{
    id: "source-request", createdAt: Date.now(), target: { moduleId: "characters", characterId: charB.id, fromChapterId: "source-chapter" },
  }} />);
  const back = await screen.findByRole("button", { name: "返回来源章节" });
  expect(document.querySelector("[data-character-id]")?.getAttribute("data-character-id")).toBe(charB.id);
  expect(document.activeElement).toBe(screen.getByRole("group", { name: "关联档案定位" }));
  fireEvent.click(back);
  expect(navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "manuscript", chapterId: "source-chapter",
    returnTo: { moduleId: "characters", characterId: charB.id, fromChapterId: "source-chapter" } });
  expect(props.openManuscriptChapter).not.toHaveBeenCalled();
  expect(onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("source-request");
});

it("换作品后迟到的图谱档案请求不能选中旧人物", async () => {
  let finish!: (value: { character: typeof charB }) => void;
  api.novelCharacterGet.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const view = render(<CharactersPanel {...props} navigationRequest={{ id: "open", createdAt: Date.now(),
    target: { moduleId: "characters", characterId: charB.id } }} />);
  view.rerender(<CharactersPanel {...props} projectId="p2" />);
  await act(async () => { finish({ character: charB }); });
  expect(screen.queryByDisplayValue(charB.name)).toBeNull();
});

async function openFirstListed() {
  fireEvent.click(await screen.findByText(charA.name));
  return openCharacter(charB.name);
}

it("关系可以打开分页外的准确人物，再通过该人物的引用定位正文", async () => {
  render(<CharactersPanel {...props} />);
  fireEvent.click(await openFirstListed());
  expect(await screen.findByDisplayValue(charB.name)).toBeTruthy();
  expect(api.novelCharacterGet).toHaveBeenCalledExactlyOnceWith(charB.id);
  const chapters = await screen.findByRole("button", { name: /打开.*回声.*正文/ });
  fireEvent.click(chapters);
  expect(props.openManuscriptChapter).toHaveBeenCalledExactlyOnceWith(referenced.chapterId);
  expect(props.switchModule).not.toHaveBeenCalled();
  expect(await openCharacter(charA.name)).toBeTruthy();
});

it("旧草稿存在时保留当前人物和输入，不提前读取关系另一端", async () => {
  render(<CharactersPanel {...props} />);
  const jump = await openFirstListed();
  fireEvent.change(screen.getByLabelText("姓名"), { target: { value: "仍待保存的人物名称" } });
  fireEvent.click(jump);
  expect(screen.getByDisplayValue("仍待保存的人物名称")).toBeTruthy();
  expect(api.novelCharacterGet).not.toHaveBeenCalled();
  expect(props.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("请先保存或放弃当前草稿"));
});

it("读取到另一作品的同 ID 人物时保留当前档案，回报读取错误", async () => {
  api.novelCharacterGet.mockResolvedValue({ character: { ...charB, projectId: "p2" } });
  render(<CharactersPanel {...props} />);
  fireEvent.click(await openFirstListed());
  await screen.findByDisplayValue(charA.name);
  await act(async () => {});
  expect(props.onNotice).toHaveBeenCalledWith("error", expect.stringContaining("不属于当前项目"));
  expect(screen.queryByDisplayValue(charB.name)).toBeNull();
});

it("换作品后读完的旧关系另一端不能打开在新作品里", async () => {
  let finish!: (value: { character: typeof charB }) => void;
  api.novelCharacterGet.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const view = render(<CharactersPanel {...props} />);
  fireEvent.click(await openFirstListed());
  api.novelCharacterList.mockResolvedValue({ characters: [{ ...charA, id: "pc", projectId: "p2", name: "另一部书的人物" }] });
  view.rerender(<CharactersPanel {...props} projectId="p2" />);
  await act(async () => { finish({ character: charB }); });
  expect(await screen.findByText("另一部书的人物")).toBeTruthy();
  expect(screen.queryByDisplayValue(charB.name)).toBeNull();
  expect(props.onNotice).not.toHaveBeenCalled();
});
