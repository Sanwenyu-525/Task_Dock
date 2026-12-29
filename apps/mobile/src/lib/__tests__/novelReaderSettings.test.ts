import { describe, expect, it } from "vitest";

import {
  DEFAULT_NOVEL_READER_SETTINGS,
  isDefaultNovelReaderSettings,
  normalizeNovelReaderSettings,
  NOVEL_READER_FONT_OPTIONS,
  novelReaderFontFamily,
  novelReaderLineHeight,
  novelReaderLineIdForValue,
  novelReaderTitleFontSize,
} from "../novelReaderSettings";

describe("normalizeNovelReaderSettings", () => {
  it("默认 17px / 1.95 / 宋体", () => {
    expect(normalizeNovelReaderSettings(null)).toEqual(DEFAULT_NOVEL_READER_SETTINGS);
    expect(isDefaultNovelReaderSettings(DEFAULT_NOVEL_READER_SETTINGS)).toBe(true);
  });

  it("字号取整并夹在 14–24；数字字符串也接受", () => {
    expect(normalizeNovelReaderSettings({ fontSize: 12 }).fontSize).toBe(14);
    expect(normalizeNovelReaderSettings({ fontSize: 99 }).fontSize).toBe(24);
    expect(normalizeNovelReaderSettings({ fontSize: 19.6 }).fontSize).toBe(20);
    expect(normalizeNovelReaderSettings({ fontSize: "22" }).fontSize).toBe(22);
    expect(normalizeNovelReaderSettings({ fontSize: "abc" }).fontSize).toBe(17);
    expect(normalizeNovelReaderSettings({ fontSize: Number.NaN }).fontSize).toBe(17);
  });

  it("行距只接受三档，非法值回落 1.95", () => {
    expect(normalizeNovelReaderSettings({ lineHeight: 1.7 }).lineHeight).toBe(1.7);
    expect(normalizeNovelReaderSettings({ lineHeight: "2.2" }).lineHeight).toBe(2.2);
    expect(normalizeNovelReaderSettings({ lineHeight: 2 }).lineHeight).toBe(1.95);
    expect(normalizeNovelReaderSettings({ lineHeight: null }).lineHeight).toBe(1.95);
  });

  it("字体只接受四款开源字体 id，非法值回落 serif", () => {
    for (const option of NOVEL_READER_FONT_OPTIONS) {
      expect(normalizeNovelReaderSettings({ fontFamily: option.id }).fontFamily).toBe(option.id);
    }
    expect(normalizeNovelReaderSettings({ fontFamily: "comic" }).fontFamily).toBe("serif");
    expect(normalizeNovelReaderSettings({ fontFamily: 42 }).fontFamily).toBe("serif");
    expect(normalizeNovelReaderSettings([]).fontFamily).toBe("serif");
  });

  it("字体映射到随包内置的 Android 字体族名", () => {
    expect(novelReaderFontFamily("serif")).toBe("NotoSerifSC");
    expect(novelReaderFontFamily("sans")).toBe("NotoSansSC");
    expect(novelReaderFontFamily("kai")).toBe("LXGWWenKaiGB");
    expect(novelReaderFontFamily("fangsong")).toBe("ZhuqueFangsong");
  });

  it("行距 id 与像素行高换算稳定", () => {
    expect(novelReaderLineIdForValue(1.7)).toBe("compact");
    expect(novelReaderLineIdForValue(1.95)).toBe("normal");
    expect(novelReaderLineIdForValue(2.2)).toBe("relaxed");
    expect(novelReaderLineIdForValue(9)).toBe("normal");
    expect(novelReaderLineHeight(17, 1.95)).toBe(33);
    expect(novelReaderLineHeight(20, 2.2)).toBe(44);
    expect(novelReaderLineHeight(14, 1.7)).toBe(24);
  });

  it("标题字号随正文缓幅变化并夹在 14–24 的对应区间", () => {
    expect(novelReaderTitleFontSize(17)).toBe(23);
    expect(novelReaderTitleFontSize(14)).toBe(22);
    expect(novelReaderTitleFontSize(24)).toBe(26);
    expect(novelReaderTitleFontSize(99)).toBe(26);
    expect(novelReaderTitleFontSize(1)).toBe(22);
  });

  it("isDefault 仅在三项都等于默认时为 true", () => {
    expect(isDefaultNovelReaderSettings(normalizeNovelReaderSettings({ fontSize: 18 }))).toBe(false);
    expect(isDefaultNovelReaderSettings(normalizeNovelReaderSettings({ lineHeight: 1.7 }))).toBe(false);
    expect(isDefaultNovelReaderSettings(normalizeNovelReaderSettings({ fontFamily: "kai" }))).toBe(false);
  });
});
it("翻页方式持久化规范化，旧设置/未知值默认连续滚动，选择翻页方式后不是默认设置",()=>{
  expect(normalizeNovelReaderSettings({fontSize:20}).pageMode).toBe("scroll");
  expect(normalizeNovelReaderSettings({pageMode:"unknown"}).pageMode).toBe("scroll");
  for(const pageMode of ["slide","instant","curl"]){
    const normalized=normalizeNovelReaderSettings({pageMode});
    expect(normalized.pageMode).toBe(pageMode);
    expect(isDefaultNovelReaderSettings(normalized)).toBe(false);
  }
});