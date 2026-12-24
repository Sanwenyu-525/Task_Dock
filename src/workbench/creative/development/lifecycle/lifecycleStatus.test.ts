import { describe, expect, it } from "vitest";
import { formatIsoTimestampsInText, formatItemReleaseDetail, formatSnapshotRecordTitle } from "./lifecycleStatus";

describe("开发事项版本候选/快照详情格式化", () => {
  it("带阶段的事项详情：状态转中文、时间转本地格式", () => {
    const output = formatItemReleaseDetail("todo · 文档 · 更新 2026-12-19T15:57:29.571584500+00:00");
    expect(output.startsWith("待办 · 文档 · 更新 ")).toBe(true);
    expect(output).not.toContain("todo");
    expect(output).not.toContain("T15:57");
    expect(output).not.toContain("+00:00");
  });

  it("无阶段的事项详情保持两段结构", () => {
    const output = formatItemReleaseDetail("blocked · 更新 2026-12-19T15:57:00.140543600+00:00");
    expect(output.startsWith("受阻 · 更新 ")).toBe(true);
    expect(output).not.toContain("blocked");
    expect(output.split(" · ")).toHaveLength(2);
  });

  it("非事项详情或已本地化文本原样返回", () => {
    expect(formatItemReleaseDetail("进行中")).toBe("进行中");
    expect(formatItemReleaseDetail("联动 · 已完成")).toBe("联动 · 已完成");
    expect(formatItemReleaseDetail("待办 · 文档 · 更新 2026年12月19日 23:57")).toBe("待办 · 文档 · 更新 2026年12月19日 23:57");
  });

  it("人工验收追溯标题与明细中的 ISO 时间本地化并保留结论行", () => {
    const title = formatSnapshotRecordTitle("item_review", "事项验收 · 更新 2026-12-19T15:57:00.019692400+00:00");
    expect(title.startsWith("事项验收 · 更新 ")).toBe(true);
    expect(title).not.toContain("T15:57");
    expect(formatSnapshotRecordTitle("requirement", "需求标题")).toBe("需求标题");
    const detail = formatIsoTimestampsInText("accept-commit-1 · local-user · 2026-12-19T17:22:22.687640700+00:00\n接口联调完成：通过");
    expect(detail.startsWith("accept-commit-1 · local-user · ")).toBe(true);
    expect(detail).not.toContain("T17:22");
    expect(detail).toContain("接口联调完成：通过");
    expect(formatIsoTimestampsInText("无时间文本")).toBe("无时间文本");
  });
});