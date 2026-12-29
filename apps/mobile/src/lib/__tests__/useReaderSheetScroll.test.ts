/* @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readerSheetScrollTarget, useReaderSheetScroll, type ReaderSheetTab } from "../useReaderSheetScroll";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: Array<{ root: ReturnType<typeof createRoot>; host: HTMLDivElement }> = [];
afterEach(() => { while (mounted.length) {const {root, host}=mounted.pop()!; act(()=>root.unmount());host.remove();} });
type Props = Parameters<typeof useReaderSheetScroll>[0];
const scrollEvent = (y: number) => ({ nativeEvent: { contentOffset: { y } } });
function mount(overrides: Partial<Props> = {}) {
  const scrollTo = vi.fn();
  let latest!: ReturnType<typeof useReaderSheetScroll>;
  const Harness = (props: Props) => {
    latest = useReaderSheetScroll(props);
    latest.scrollRef.current = { scrollTo } as unknown as NonNullable<typeof latest.scrollRef.current>;
    return null;
  };
  const host = document.createElement("div"); document.body.appendChild(host); const root = createRoot(host);
  let props: Props = { open: true, tab: "toc", projectId: "p1", sourceSignal: new AbortController().signal, chapterId: "c130", ...overrides };
  const render = (patch: Partial<Props> = {}) => { props={...props,...patch}; act(()=>root.render(React.createElement(Harness,props))); return latest; };
  render(); mounted.push({root,host});
  const geometry = (viewport = 300, content = 1000) => { latest.onContentSizeChange(300,content); latest.onLayout({nativeEvent:{layout:{height:viewport}}}); };
  return { render, geometry, scrollTo, get api() { return latest; } };
}
describe("Reader sheet scroll continuity", () => {
  it("uses the actual current row geometry in a deep volume; waits for both scroll measurements", () => {
    const view = mount();
    view.api.onCurrentChapterLayout(650, 46);
    expect(view.scrollTo).not.toHaveBeenCalled();
    view.geometry();
    expect(view.scrollTo).toHaveBeenCalledWith({ y: 523, animated: false });
    view.api.onCurrentChapterLayout(680, 46);
    expect(view.scrollTo).toHaveBeenCalledTimes(1);
  });
  it("each tab restores its own last user offset, and late old-tab events do not pollute another", () => {
    const view = mount();
    view.api.onCurrentChapterLayout(650,46); view.geometry();
    view.api.onScrollBeginDrag(scrollEvent(523)); view.api.onScroll(scrollEvent(460));
    const oldToc = view.api;
    view.render({tab:"notes"}); view.geometry();
    expect(view.scrollTo).toHaveBeenLastCalledWith({y:0,animated:false});
    view.api.onScrollBeginDrag(scrollEvent(0)); view.api.onScroll(scrollEvent(174));
    oldToc.onScroll(scrollEvent(999));
    view.render({tab:"bookmarks"}); view.geometry();
    expect(view.scrollTo).toHaveBeenLastCalledWith({y:0,animated:false});
    view.render({tab:"toc"}); view.geometry();
    expect(view.scrollTo).toHaveBeenLastCalledWith({y:460,animated:false});
    view.render({tab:"notes"}); view.geometry();
    expect(view.scrollTo).toHaveBeenLastCalledWith({y:174,animated:false});
  });
  it("user scroll beats a delayed initial chapter location; closing/reopening restores the resulting location", () => {
    const view = mount(); view.geometry();
    view.api.onScrollBeginDrag(scrollEvent(21)); view.api.onScroll(scrollEvent(89));
    view.api.onCurrentChapterLayout(650,46);
    expect(view.scrollTo).not.toHaveBeenCalled();
    view.render({open:false}); view.render({open:true}); view.geometry();
    expect(view.scrollTo).toHaveBeenLastCalledWith({y:89,animated:false});
  });
  it.each(["notes", "bookmarks"] as ReaderSheetTab[])("reset %s for another book or pairing source; clamp restored offsets to actual content height", tab => {
    const view = mount({tab}); view.geometry();
    view.api.onScrollBeginDrag(scrollEvent(0)); view.api.onScroll(scrollEvent(400));
    view.render({open:false}); view.render({open:true}); view.geometry(300,350);
    expect(view.scrollTo).toHaveBeenLastCalledWith({y:50,animated:false});
    const previous = view.api;
    view.render({sourceSignal:new AbortController().signal}); view.geometry();
    previous.onContentSizeChange(500,5000); previous.onScroll(scrollEvent(812));
    expect(view.scrollTo).toHaveBeenLastCalledWith({y:0,animated:false});
    view.api.onScrollBeginDrag(scrollEvent(0)); view.api.onScroll(scrollEvent(200));
    view.render({projectId:"p2"}); view.geometry();
    expect(view.scrollTo).toHaveBeenLastCalledWith({y:0,animated:false});
  });
  it("a loading placeholder never consumes the remembered bookmark scroll offset", () => {
    const view=mount({tab:"bookmarks"}); view.geometry();
    view.api.onScrollBeginDrag(scrollEvent(0));view.api.onScroll(scrollEvent(190));
    const calls=view.scrollTo.mock.calls.length;
    view.render({contentReady:false});view.geometry(50,50);
    expect(view.scrollTo).toHaveBeenCalledTimes(calls);
    view.api.onScroll(scrollEvent(0));
    view.render({contentReady:true});view.geometry();
    expect(view.scrollTo).toHaveBeenLastCalledWith({y:190,animated:false});
  });
  it("switching actual reading chapters requests the new measured row rather than restoring the old chapter's TOC location", () => {
    const view=mount();view.api.onCurrentChapterLayout(650,46);view.geometry();
    const previous=view.api;
    view.render({open:false,chapterId:"c2"});view.render({open:true});view.geometry();
    const calls=view.scrollTo.mock.calls.length;
    previous.onCurrentChapterLayout(990,46);expect(view.scrollTo).toHaveBeenCalledTimes(calls);
    view.api.onCurrentChapterLayout(60,46);
    expect(view.scrollTo).toHaveBeenLastCalledWith({y:0,animated:false});
  });
  it("clamps against the real viewport without producing negative or nonfinite offsets", () => {
    expect(readerSheetScrollTarget(450,500,480)).toBe(20);
    expect(readerSheetScrollTarget(40,100,300)).toBe(0);
    expect(readerSheetScrollTarget(Number.NaN,900,300)).toBe(0);
  });
});
