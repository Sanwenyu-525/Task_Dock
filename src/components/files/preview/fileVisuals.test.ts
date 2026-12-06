import { describe, expect, it } from "vitest";
import { FileArchive, FileSpreadsheet, FileType, Presentation } from "lucide-react";
import { fileVisual } from "./fileVisuals";

describe("Office 同族格式的视觉分类", () => {
  it.each([
    ["doc", "doc", FileType], ["dot", "doc", FileType], ["docx", "doc", FileType],
    ["docm", "doc", FileType], ["dotx", "doc", FileType], ["dotm", "doc", FileType],
    ["odt", "doc", FileType], ["ott", "doc", FileType], ["rtf", "doc", FileType],
    ["xls", "sheet", FileSpreadsheet], ["xlt", "sheet", FileSpreadsheet],
    ["xlsx", "sheet", FileSpreadsheet], ["xlsm", "sheet", FileSpreadsheet],
    ["xltx", "sheet", FileSpreadsheet], ["xltm", "sheet", FileSpreadsheet],
    ["ods", "sheet", FileSpreadsheet], ["ots", "sheet", FileSpreadsheet],
    ["ppt", "slide", Presentation], ["pot", "slide", Presentation], ["pps", "slide", Presentation],
    ["pptx", "slide", Presentation], ["pptm", "slide", Presentation], ["potx", "slide", Presentation],
    ["potm", "slide", Presentation], ["ppsx", "slide", Presentation], ["ppsm", "slide", Presentation],
    ["odp", "slide", Presentation], ["otp", "slide", Presentation],
  ] as const)("无后端分类时 %s 仍有正确图标和色调", (ext, tone, Icon) => {
    const visual = fileVisual({ name: `报告.${ext}`, category: "other" });
    expect(visual).toEqual({ tone, Icon, label: ext.toUpperCase() });
  });

  it("已有类别继续生效，大小写扩展名归一", () => {
    expect(fileVisual({ name: "报告.DOCM" }).tone).toBe("doc");
    expect(fileVisual({ name: "数据.csv", category: "sheet" }).tone).toBe("sheet");
    expect(fileVisual({ name: "演示.key", category: "slide" }).tone).toBe("slide");
    expect(fileVisual({ name: "旧表.xlsb", category: "sheet" }).tone).toBe("sheet");
    expect(fileVisual({ name: "资料.zip", category: "archive" }).Icon).toBe(FileArchive);
    expect(fileVisual({ name: "目录.docx", kind: "dir", category: "folder" }).tone).toBe("folder");
  });

  it.each(["wps", "wpt", "et", "ett", "dps", "dpt", "pages", "numbers", "key", "xlsb"])(
    "没有解析依据的 %s 不自行扩展为支持的 Office 分类", (ext) => {
      expect(fileVisual({ name: `file.${ext}`, category: "other" }).tone).toBe("other");
    },
  );
});
