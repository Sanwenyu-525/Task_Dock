// 选区几何纯函数单测：坐标→字符偏移、段首缩进换算、拖选夹紧与菜单定位。
import { describe, expect, it } from "vitest";

import {
  clampDragRange,
  displayOffsetToRaw,
  offsetAtPointInLayout,
  rawOffsetToDisplay,
  rawRangeToDisplay,
  selectionMenuBox,
  selectionMenuReserveHeight,
  paragraphGraphemeBoundaries,snapParagraphOffset,moveChapterSelectionPoint,chapterSelectionRange,selectionRangeForParagraph,exactChapterSelectionText,selectionEdgeScrollStep,
  type TextLineBox,
} from "../novelSelection";

const lines: TextLineBox[] = [
  { text: "　　第一行文字", x: 0, y: 0, width: 140, height: 24 },
  { text: "第二行文字", x: 0, y: 24, width: 100, height: 24 },
];

describe("offsetAtPointInLayout", () => {
  it("按行与行内比例换算字符偏移；上下越界夹到段首 / 段尾", () => {
    expect(offsetAtPointInLayout(lines, 0, -10, 15)).toBe(0);
    expect(offsetAtPointInLayout(lines, 0, 10, 15)).toBe(0);
    expect(offsetAtPointInLayout(lines, 70, 10, 15)).toBe(4);
    expect(offsetAtPointInLayout(lines, 999, 10, 15)).toBe(7);
    expect(offsetAtPointInLayout(lines, 50, 30, 15)).toBe(10);
    expect(offsetAtPointInLayout(lines, 999, 30, 15)).toBe(12);
    expect(offsetAtPointInLayout(lines, 0, 99, 15)).toBe(15);
    expect(offsetAtPointInLayout([], 10, 10, 15)).toBe(0);
    expect(offsetAtPointInLayout(lines, 10, 10, 0)).toBe(0);
  });

  it("宽度为 0 的行按行首处理", () => {
    const zero: TextLineBox[] = [{ text: "甲", x: 5, y: 0, width: 0, height: 20 }];
    expect(offsetAtPointInLayout(zero, 99, 10, 1)).toBe(0);
  });
});

describe("缩进与原文范围换算", () => {
  it("显示偏移扣缩进 / 加缩进并夹紧", () => {
    expect(displayOffsetToRaw(2, 5)).toBe(0);
    expect(displayOffsetToRaw(5, 5)).toBe(3);
    expect(displayOffsetToRaw(99, 5)).toBe(5);
    expect(displayOffsetToRaw(0, 5)).toBe(0);
    expect(rawOffsetToDisplay(3, 5)).toBe(5);
    expect(rawOffsetToDisplay(99, 5)).toBe(7);
    expect(rawRangeToDisplay({ start: 1, end: 4 }, 5)).toEqual({ start: 3, end: 6 });
    expect(rawRangeToDisplay({ start: 2, end: 2 }, 5)).toBeNull();
    expect(rawRangeToDisplay(null, 5)).toBeNull();
  });

  it("clampDragRange 排序、夹紧，空选区自动扩 1 字", () => {
    expect(clampDragRange(6, 2, 5)).toEqual({ start: 2, end: 5 });
    expect(clampDragRange(3, 3, 5)).toEqual({ start: 3, end: 4 });
    expect(clampDragRange(5, 5, 5)).toEqual({ start: 4, end: 5 });
    expect(clampDragRange(2, 2, 0)).toEqual({ start: 0, end: 0 });
  });
});

describe("selectionMenuBox", () => {
  it("首行选区上方空间不足时放下方；后续行优先放上方；水平夹在段内", () => {
    const firstLine = selectionMenuBox(lines, 2, 4, 320, 140, 34);
    expect(firstLine.placement).toBe("below");
    expect(firstLine.top).toBe(30);
    expect(firstLine.left).toBeGreaterThanOrEqual(4);
    expect(firstLine.left).toBeLessThanOrEqual(320 - 140 - 4);

    const secondLine = selectionMenuBox(
      [
        { text: "　　第一行文字", x: 0, y: 40, width: 140, height: 24 },
        { text: "第二行文字", x: 0, y: 64, width: 100, height: 24 },
      ],
      2,
      5,
      320,
      140,
      34,
    );
    expect(secondLine.placement).toBe("above");
    expect(secondLine.top).toBe(0);

    const rightEdge = selectionMenuBox(lines, 7, 7, 200, 140, 34);
    expect(rightEdge.left).toBe(56);
    expect(selectionMenuBox([], 0, 1, 320)).toEqual({ left: 4, top: 0, placement: "below" });
  });

  it("菜单超出段落底边时为容器预留占位高度，包住触摸区域；未超出不占位", () => {
    // 两行正文高 48，首行选区菜单落在下方：top = 24 + 6 = 30，菜单高 44，底边 74。
    const box = selectionMenuBox(lines, 2, 4, 320, 216, 44);
    expect(box).toMatchObject({ placement: "below", top: 30 });
    expect(selectionMenuReserveHeight(box, 48, 44)).toBe(30);
    expect(selectionMenuReserveHeight({ top: 30 }, 48, 44, 22)).toBe(52);
    // 菜单底边仍位于内容高度内（如后方还有摘录条）时不额外占位。
    expect(selectionMenuReserveHeight(box, 120, 44)).toBe(0);
    // 尚未测量的空高度不贸然撑开，避免首帧跳动。
    expect(selectionMenuReserveHeight(box, 0, 44)).toBe(0);
    expect(selectionMenuReserveHeight(null, 48, 44)).toBe(0);
  });
});

describe("真实正文选区边界",()=>{
  it("保留中文标点、组合字符、UTF16代理对和ZWJ，不拆字",()=>{
    const text="甲，😀e\u0301👩‍💻乙。";
    const boundaries=paragraphGraphemeBoundaries(text);
    expect(boundaries.map((offset,i)=>text.slice(boundaries[i-1]??0,offset)).slice(1)).toEqual(["甲","，","😀","e\u0301","👩‍💻","乙","。"]);
    const emoji=text.indexOf("😀");
    expect(snapParagraphOffset(text,emoji+1)).toBe(emoji);
    expect(moveChapterSelectionPoint([text],{paraIndex:0,offset:emoji},1)).toEqual({paraIndex:0,offset:emoji+2});
  });
  it("两个手柄反向跨段保持排序与原始换行、空行、缩进；不拼造文本",()=>{
    const original="  甲乙，丙。\r\n\r\n  第二段😀！\n第三段\n";
    const paragraphs=["甲乙，丙。","第二段😀！","第三段"];
    const range=chapterSelectionRange(paragraphs,{paraIndex:1,offset:5},{paraIndex:0,offset:1})!;
    expect(range).toEqual({start:{paraIndex:0,offset:1},end:{paraIndex:1,offset:5}});
    expect(selectionRangeForParagraph(range,0,paragraphs[0])).toEqual({start:1,end:5});
    expect(selectionRangeForParagraph(range,1,paragraphs[1])).toEqual({start:0,end:5});
    expect(selectionRangeForParagraph(range,2,paragraphs[2])).toBeNull();
    expect(exactChapterSelectionText(original,paragraphs,range)).toBe("乙，丙。\r\n\r\n  第二段😀");
    expect(exactChapterSelectionText(original.replace("第二段","新内容"),paragraphs,range)).toBeNull();
    expect(moveChapterSelectionPoint(paragraphs,{paraIndex:0,offset:5},1)).toEqual({paraIndex:1,offset:0});
  });
  it("边缘自动滚动仅在热区启动、夹到真实内容边界，短视口不重叠",()=>{
    const viewport={top:100,height:300};
    expect(selectionEdgeScrollStep(250,viewport,80,900)).toBe(80);
    expect(selectionEdgeScrollStep(90,viewport,5,900)).toBe(0);
    expect(selectionEdgeScrollStep(390,viewport,100,900)).toBeGreaterThan(100);
    expect(selectionEdgeScrollStep(500,viewport,599,900)).toBe(600);
    expect(selectionEdgeScrollStep(120,{top:100,height:60},20,200)).toBe(20);
  });
});
