import { describe, expect, it } from "vitest";

import {
  buildVoiceInspirationBody,
  buildVoiceInspirationTitle,
  calculateVoiceWordDelta,
  classifyVoiceError,
  clampSelection,
  createInitialVoiceDraftState,
  formatVoiceDuration,
  insertVoiceTranscript,
  isVoiceCancellationError,
  normalizeVoiceTranscript,
  voiceDraftReducer,
} from "../voiceDrafting";

describe("voiceDrafting 文本插入", () => {
  it("在折叠选区（光标）处插入，并把光标放到插入文本之后", () => {
    const result = insertVoiceTranscript("开头。结尾。", "新句子。", { start: 3, end: 3 }, "cursor");
    expect(result.content).toBe("开头。新句子。结尾。");
    expect(result.selection).toEqual({ start: 7, end: 7 });
    expect(result.insertedText).toBe("新句子。");
    expect(result.replacedText).toBe("");
  });

  it("替换非折叠选区并记录被替换文本", () => {
    const result = insertVoiceTranscript(
      "老周坐在缆桩旁补网。潮水退得远。",
      "老周把缆绳一圈圈收好。",
      { start: 0, end: 10 },
      "replace",
    );
    expect(result.content).toBe("老周把缆绳一圈圈收好。潮水退得远。");
    expect(result.selection.start).toBe(11);
    expect(result.replacedText).toBe("老周坐在缆桩旁补网。");
  });

  it("插入到文末时为非空正文补段落分隔", () => {
    const result = insertVoiceTranscript("第一段", "第二段", { start: 3, end: 3 }, "end");
    expect(result.content).toBe("第一段\n\n第二段");
    expect(result.selection.start).toBe(result.content.length);
  });

  it("文末追加遇到已有换行时不重复制造过多空行", () => {
    const result = insertVoiceTranscript("第一段\n\n", "第二段", undefined, "end");
    expect(result.content).toBe("第一段\n\n第二段");
  });

  it("空转写不修改正文、不移动光标", () => {
    const result = insertVoiceTranscript("原文", "   \n ", { start: 2, end: 2 }, "cursor");
    expect(result.content).toBe("原文");
    expect(result.selection).toEqual({ start: 2, end: 2 });
    expect(result.netWords).toBe(0);
  });

  it("非法选区被夹紧到正文范围内", () => {
    expect(clampSelection({ start: -4, end: 999 }, 5)).toEqual({ start: 0, end: 5 });
  });

  it("按去空白字数计算净增", () => {
    expect(calculateVoiceWordDelta("a b", "a b c d")).toBe(2);
    expect(calculateVoiceWordDelta("abc", "ab")).toBe(-1);
  });
});

describe("voiceDrafting 灵感标题与时间", () => {
  it("标题包含章节名和 HH:mm，正文包含章节、时间与转写", () => {
    const now = new Date(2026, 11, 24, 9, 5).getTime();
    const title = buildVoiceInspirationTitle("退潮后的航线", now);
    expect(title).toBe("口述片段·退潮后的航线 09:05");
    const body = buildVoiceInspirationBody("码头尽头的灯塔还亮着。", "退潮后的航线", now);
    expect(body).toContain("章节：退潮后的航线");
    expect(body).toContain("时间：2026-12-24 09:05");
    expect(body).toContain("码头尽头的灯塔还亮着。");
  });

  it("章节名为空时使用未命名章节", () => {
    expect(buildVoiceInspirationTitle("  ", new Date(2026, 11, 24, 14, 20).getTime())).toBe(
      "口述片段·未命名章节 14:20",
    );
  });

  it("格式化计时", () => {
    expect(formatVoiceDuration(0)).toBe("00:00");
    expect(formatVoiceDuration(65_000)).toBe("01:05");
  });

  it("归一化 Windows 换行与首尾空白", () => {
    expect(normalizeVoiceTranscript("\r\n  你好\r\n")).toBe("你好");
  });
});

describe("voiceDrafting 错误分类", () => {
  it("识别权限、不可用、无匹配、超时和取消", () => {
    expect(classifyVoiceError({ code: "E_PERMISSION", message: "denied" })).toMatchObject({
      code: "permission",
      message: "需要麦克风权限才能口述",
    });
    expect(classifyVoiceError({ code: "E_UNAVAILABLE", message: "no service" })).toMatchObject({
      code: "unavailable",
    });
    expect(classifyVoiceError({ code: "ERROR_NO_MATCH" })).toMatchObject({ code: "no_match" });
    expect(classifyVoiceError({ code: "speech-timeout" })).toMatchObject({ code: "timeout" });
    expect(classifyVoiceError(new Error("canceled"))).toMatchObject({ code: "cancelled" });
    expect(isVoiceCancellationError({ message: "已取消语音识别" })).toBe(true);
  });

  it("权限能力缺失也归类为权限问题", () => {
    const result = classifyVoiceError(new Error("boom"), {
      available: true,
      permission: false,
    });
    expect(result.code).toBe("permission");
  });
});

describe("voiceDrafting reducer", () => {
  it("空结果进入错误态，取消返回初始态且不保存文本", () => {
    let state = voiceDraftReducer(createInitialVoiceDraftState({ start: 0, end: 0 }), { type: "OPEN", selection: { start: 1, end: 1 } });
    state = voiceDraftReducer(state, { type: "START" });
    state = voiceDraftReducer(state, { type: "PARTIAL", text: "正在说" });
    state = voiceDraftReducer(state, { type: "FINISH", text: "  ", onDevice: true });
    expect(state.phase).toBe("error");
    expect(state.errorCode).toBe("no_match");

    state = voiceDraftReducer(state, { type: "FAIL", code: "cancelled", message: "cancel" });
    expect(state.phase).toBe("idle");
    expect(state.transcript).toBe("");
    expect(state.partial).toBe("");
  });

  it("有结果进入预览并保留离线标记", () => {
    let state = voiceDraftReducer(createInitialVoiceDraftState(), { type: "START" });
    state = voiceDraftReducer(state, { type: "FINISH", text: "结尾的航线", onDevice: true });
    expect(state.phase).toBe("preview");
    expect(state.transcript).toBe("结尾的航线");
    expect(state.onDevice).toBe(true);
  });

  it("权限拒绝与不可用进入独立错误态，重试会重置识别结果", () => {
    let state = voiceDraftReducer(createInitialVoiceDraftState(), {
      type: "FAIL",
      code: "permission",
      message: "需要麦克风权限才能口述",
    });
    expect(state.phase).toBe("permission");
    state = voiceDraftReducer(state, { type: "RETRY" });
    expect(state.phase).toBe("checking");
    expect(state.errorCode).toBeNull();

    state = voiceDraftReducer(state, {
      type: "FAIL",
      code: "unavailable",
      message: "当前设备没有可用的语音识别服务",
    });
    expect(state.phase).toBe("unavailable");
  });
});
