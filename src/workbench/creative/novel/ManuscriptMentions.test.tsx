// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { EMPTY_CHAPTER_REF_COUNTS } from "./types";
import { ManuscriptMentionBackdrop, ManuscriptMentionControls } from "./ManuscriptMentions";
import { buildManuscriptMentionMatcher, readManuscriptMentionCatalog, useManuscriptMentions } from "./useManuscriptMentions";

const ipc = vi.hoisted(() => ({ novelCharacterList: vi.fn(), novelWorldviewList: vi.fn() }));
vi.mock("./ipc", () => ipc);
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({ useProjectOperationRefresh: () => {} }));
const persisted = vi.fn();

function Fixture({ chapter, draft }: { chapter: string; draft: string }) {
  const mentions = useManuscriptMentions("fixture", chapter, draft);
  const editor = useRef<HTMLTextAreaElement>(null);
  const ranges = mentions.activeCategory ? mentions.matches[mentions.activeCategory].ranges : [];
  return <div>
    <div>{ranges.length ? <ManuscriptMentionBackdrop text={draft} ranges={ranges} editor={editor} /> : null}
      <textarea aria-label="章节正文" ref={editor} value={draft} onChange={persisted} onBlur={persisted} /></div>
    <ManuscriptMentionControls editor={editor} mentions={mentions} inert={false} related={{...EMPTY_CHAPTER_REF_COUNTS, characters:2, onStage:1, mentioned:1}} />
  </div>;
}

beforeEach(() => {
  vi.clearAllMocks();
  ipc.novelCharacterList.mockResolvedValue({ characters: [
    {id:"hero",projectId:"fixture",name:"沈临",aliases:"阿临"},
    {id:"absent",projectId:"fixture",name:"不在正文的人"},
    {id:"other",projectId:"different",name:"外部角色"},
  ], total:3, truncated:false });
  ipc.novelWorldviewList.mockImplementation(async (_project, kind) => ({
    entries: [{id:kind,projectId:"fixture",kind,name:kind === "item" ? "银钥匙" : "旧灯塔"}],
    filteredTotal:1,truncated:false,
  }));
});

it("literal longest matches win, aliases share one id, and ASCII names do not match within words", () => {
  const text = "旧灯塔 灯塔 旧灯塔（林队） Al Alton A+B";
  const result = buildManuscriptMentionMatcher([
    {id:"A",name:"旧灯塔"}, {id:"B",name:"灯塔",aliases:"林队"},
    {id:"C",name:"Al"}, {id:"D",name:"A+B"},
  ])(text);
  expect(result.entities).toBe(4);
  expect(result.ranges.map(({start,end}) => text.slice(start,end))).toEqual(["旧灯塔","灯塔","旧灯塔","林队","Al","A+B"]);
});

it("does not count or highlight aliases shared by multiple entities", () => {
  const matcher = buildManuscriptMentionMatcher([
    { id: "first", name: "沈临", aliases: "林队、队长" },
    { id: "second", name: "宋林", aliases: "林队、队长" },
    { id: "third", name: "林" },
  ]);
  const text = "沈临见到了林队，队长来了。";
  const result = matcher(text);
  expect(result.entities).toBe(1);
  expect(result.ranges.map(({ start, end }) => text.slice(start, end))).toEqual(["沈临"]);
  expect(matcher("林队与队长")).toEqual({ entities: 0, ranges: [] });
});

it("switches highlights among actual live-text mentions without replacing or editing the textarea", async () => {
  const draft = "沈临在旧灯塔拿起银钥匙。阿临再次举起银钥匙。外部角色";
  const { container, rerender } = render(<Fixture chapter="1" draft={draft} />);
  const people = await screen.findByRole("button", {name:/高亮正文中的人物：正文出现 1 项人物/});
  const place = await screen.findByRole("button", {name:/高亮正文中的地点：正文出现 1 项地点/});
  const item = await screen.findByRole("button", {name:/高亮正文中的道具：正文出现 1 项道具/});
  expect((place as HTMLButtonElement).disabled).toBe(false);
  expect(people.getAttribute("data-tip")).toContain("资料关联 2 位");
  const editor = screen.getByRole("textbox", {name:"章节正文"}) as HTMLTextAreaElement;
  editor.focus();
  editor.setSelectionRange(3,7);
  expect(fireEvent.mouseDown(people)).toBe(false);
  fireEvent.click(people);
  expect(Array.from(container.querySelectorAll("mark"), mark => mark.textContent)).toEqual(["沈临","阿临"]);
  fireEvent.click(place);
  expect(Array.from(container.querySelectorAll("mark"), mark => mark.textContent)).toEqual(["旧灯塔"]);
  fireEvent.click(item);
  expect(Array.from(container.querySelectorAll("mark"), mark => mark.textContent)).toEqual(["银钥匙","银钥匙"]);
  expect(editor.value).toBe(draft);
  expect(editor.selectionStart).toBe(3);
  expect(editor.selectionEnd).toBe(7);
  expect(persisted).not.toHaveBeenCalled();
  rerender(<Fixture chapter="2" draft="银钥匙" />);
  expect(container.querySelector("mark")).toBeNull();
  expect((screen.getByRole("button",{name:/高亮正文中的地点：正文出现 0 项地点/}) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole("textbox", {name:"章节正文"})).toBe(editor);
  expect(ipc.novelCharacterList).toHaveBeenCalledTimes(1);
  expect(ipc.novelWorldviewList).toHaveBeenCalledTimes(2);
});

it("shows a failed catalog separately from an empty category and offers retry", async () => {
  ipc.novelCharacterList.mockRejectedValueOnce(new Error("fixture unavailable"));
  render(<Fixture chapter="1" draft="沈临" />);
  expect((await screen.findByRole("button", {name:/未能读取人物资料/}) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button",{name:"重试读取提及资料"}));
  await waitFor(() => expect((screen.getByRole("button",{name:/正文出现 1 项人物/}) as HTMLButtonElement).disabled).toBe(false));
});

it("bounds pagination and reports partial results instead of claiming complete counts", async () => {
  ipc.novelCharacterList.mockResolvedValue({ characters: [
    {id:"fixture-person",projectId:"fixture",name:"沈临"},
  ], total:999, truncated:true });
  const result = await readManuscriptMentionCatalog("fixture","character",()=>true);
  expect(ipc.novelCharacterList.mock.calls.map(call => call[2].offset)).toEqual([0,1,2,3]);
  expect(result.partial).toBe(true);
});
