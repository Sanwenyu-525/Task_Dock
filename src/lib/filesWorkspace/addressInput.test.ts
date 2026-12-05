/**
 * 地址栏意图分类（ADR-01 ~ ADR-18）：纯函数，不触碰 IPC / 文件系统 / 进程。
 */

import { describe, expect, it } from "vitest";
import { classifyAddressInput, terminalSuggestions } from "./addressInput";

const CUR = "D:\\Projects\\Task Dock";

describe("命令别名：只接受完整匹配", () => {
  it("cmd / cmd.exe → CMD", () => {
    expect(classifyAddressInput("cmd", CUR)).toEqual({ kind: "open-terminal", terminal: "cmd" });
    expect(classifyAddressInput("cmd.exe", CUR)).toEqual({ kind: "open-terminal", terminal: "cmd" });
  });

  it("大小写不敏感", () => {
    expect(classifyAddressInput("PowerShell", CUR)).toEqual({
      kind: "open-terminal",
      terminal: "powershell",
    });
    expect(classifyAddressInput("PWSH.EXE", CUR)).toEqual({ kind: "open-terminal", terminal: "pwsh" });
  });

  it("pwsh / wt 分别映射到 PowerShell 7 与 Windows Terminal", () => {
    expect(classifyAddressInput("pwsh", CUR)).toEqual({ kind: "open-terminal", terminal: "pwsh" });
    expect(classifyAddressInput("wt", CUR)).toEqual({ kind: "open-terminal", terminal: "wt" });
  });
});

describe("点号语义", () => {
  it(". 是 noop（不产生导航历史）", () => {
    expect(classifyAddressInput(".", CUR)).toEqual({ kind: "noop" });
  });

  it(".. 是上一级", () => {
    expect(classifyAddressInput("..", CUR)).toEqual({ kind: "navigate-up" });
  });

  it("..\\ 之类的相对路径不被猜测", () => {
    expect(classifyAddressInput("..\\other", CUR)).toEqual({
      kind: "invalid",
      reason: "invalid-path",
    });
  });
});

describe("路径输入", () => {
  it("绝对路径保留空格与 Unicode", () => {
    expect(classifyAddressInput("D:\\Projects\\Task Dock", CUR)).toEqual({
      kind: "navigate",
      path: "D:\\Projects\\Task Dock",
    });
    expect(classifyAddressInput("D:\\项目\\文档", CUR)).toEqual({
      kind: "navigate",
      path: "D:\\项目\\文档",
    });
  });

  it("UNC 路径", () => {
    expect(classifyAddressInput("\\\\server\\share", CUR)).toEqual({
      kind: "navigate",
      path: "\\\\server\\share",
    });
  });

  it("外层成对引号被去掉", () => {
    expect(classifyAddressInput('"D:\\Project A"', CUR)).toEqual({
      kind: "navigate",
      path: "D:\\Project A",
    });
  });

  it("单侧引号视为非法路径，不吞掉输入", () => {
    expect(classifyAddressInput('"D:\\foo', CUR)).toEqual({
      kind: "invalid",
      reason: "invalid-path",
    });
  });

  it("盘符根可直接导航", () => {
    expect(classifyAddressInput("C:\\", CUR)).toEqual({ kind: "navigate", path: "C:\\" });
  });
});

describe("拒绝执行类输入", () => {
  it("空输入不导航", () => {
    expect(classifyAddressInput("   ", CUR)).toEqual({ kind: "invalid", reason: "empty" });
  });

  it("任意程序名不是命令", () => {
    expect(classifyAddressInput("notepad", CUR)).toEqual({ kind: "invalid", reason: "invalid-path" });
  });

  it("别名带参数一律拒绝", () => {
    expect(classifyAddressInput("cmd /c dir", CUR)).toEqual({
      kind: "invalid",
      reason: "unsupported-command",
    });
    expect(classifyAddressInput("pwsh -Command Get-Date", CUR)).toEqual({
      kind: "invalid",
      reason: "unsupported-command",
    });
    expect(classifyAddressInput("wt new-tab", CUR)).toEqual({
      kind: "invalid",
      reason: "unsupported-command",
    });
  });

  it("Shell 元字符一律拒绝", () => {
    for (const raw of ["cmd & whoami", "cmd | more", "cmd > out.txt", "cmd; calc", "cmd $(x)"]) {
      expect(classifyAddressInput(raw, CUR)).toEqual({
        kind: "invalid",
        reason: "unsupported-command",
      });
    }
  });

  it("未知环境变量不会被当成路径展开", () => {
    expect(classifyAddressInput("%NOT_EXISTS%", CUR)).toEqual({
      kind: "invalid",
      reason: "invalid-path",
    });
  });
});

describe("建议层候选项", () => {
  it("按前缀给出白名单候选，且按固定顺序", () => {
    expect(terminalSuggestions("p").map((item) => item.terminal)).toEqual(["powershell", "pwsh"]);
    expect(terminalSuggestions("c").map((item) => item.terminal)).toEqual(["cmd"]);
    expect(terminalSuggestions("wt.e").map((item) => item.terminal)).toEqual(["wt"]);
  });

  it("路径与非字母输入不给建议", () => {
    expect(terminalSuggestions("D:\\").length).toBe(0);
    expect(terminalSuggestions("").length).toBe(0);
    expect(terminalSuggestions("命令").length).toBe(0);
  });
});
