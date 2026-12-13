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

  it("接受正斜杠和混合斜杠的 UNC，并输出 Windows 路径", () => {
    for (const raw of ["//server/share/folder", "\\/server\\share/folder"]) {
      expect(classifyAddressInput(raw, CUR)).toEqual({
        kind: "navigate",
        path: "\\\\server\\share\\folder",
      });
    }
  });

  it("不把正斜杠拼写的设备路径当成 UNC", () => {
    for (const raw of ["//?/UNC/server/share", "//./PhysicalDrive0", "//??/C:/folder"]) {
      expect(classifyAddressInput(raw, CUR)).toEqual({
        kind: "invalid",
        reason: "device-namespace",
      });
    }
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

describe("ADR-R2：白名单不受对象原型链影响", () => {
  it.each(["constructor", "toString", "__proto__", "valueOf", "hasOwnProperty", "prototype"])(
    "%s 不是终端命令",
    (raw) => {
      const intent = classifyAddressInput(raw, CUR);
      expect(intent.kind).not.toBe("open-terminal");
      expect(intent).toEqual({ kind: "invalid", reason: "invalid-path" });
      expect(terminalSuggestions(raw).length).toBe(0);
    },
  );

  it("精确匹配 cmd.exe / powershell.exe / pwsh.exe / wt.exe 的混合大小写", () => {
    expect(classifyAddressInput("CMD.EXE", CUR)).toEqual({ kind: "open-terminal", terminal: "cmd" });
    expect(classifyAddressInput("PowerShell.exe", CUR)).toEqual({
      kind: "open-terminal",
      terminal: "powershell",
    });
    expect(classifyAddressInput("Pwsh.Exe", CUR)).toEqual({ kind: "open-terminal", terminal: "pwsh" });
    expect(classifyAddressInput("WT.EXE", CUR)).toEqual({ kind: "open-terminal", terminal: "wt" });
  });

  it("别名带任何参数都拒绝，包括无空格拼接", () => {
    for (const raw of ["cmd/c", "cmd /c dir", "powershell -NoProfile", "pwsh\t-Command x", "wt new-tab"]) {
      expect(classifyAddressInput(raw, CUR)).toEqual({
        kind: "invalid",
        reason: "unsupported-command",
      });
    }
  });
});

describe("ADR-R2：合法路径不被 Shell 元字符规则误伤", () => {
  it.each([
    "D:\\a&b",
    "D:\\a;b",
    "D:\\a`b",
    "D:\\$(x)",
    "D:\\100% (copy)",
    "D:\\a'b",
    "D:\\a!b",
  ])("%s 是导航意图且原样保留", (raw) => {
    expect(classifyAddressInput(raw, CUR)).toEqual({ kind: "navigate", path: raw });
  });

  it("UNC 路径中的合法特殊字符同样可导航", () => {
    const raw = "\\\\server\\share&dir\\a;b";
    expect(classifyAddressInput(raw, CUR)).toEqual({ kind: "navigate", path: raw });
  });

  it("Windows 文件名非法字符仍是路径格式错误，不升级为命令", () => {
    for (const raw of ["D:\\a<b", "D:\\a>b", "D:\\a|b", "D:\\a*b", "D:\\a?b", 'D:\\a"b']) {
      expect(classifyAddressInput(raw, CUR)).toEqual({
        kind: "invalid",
        reason: "invalid-path",
      });
    }
  });

  it("盘符后额外的冒号（数据流语法）拒绝", () => {
    expect(classifyAddressInput("D:\\a:b", CUR)).toEqual({
      kind: "invalid",
      reason: "invalid-path",
    });
  });
});

describe("ADR-R2：盘符根 / 设备命名空间 / 长路径", () => {
  it("盘符根 C:\\ 与 C:/ 可导航", () => {
    expect(classifyAddressInput("C:\\", CUR)).toEqual({ kind: "navigate", path: "C:\\" });
    expect(classifyAddressInput("c:/", CUR)).toEqual({ kind: "navigate", path: "c:/" });
  });

  it("裸盘符 C: 与盘符相对 C:item 拒绝（不猜根目录）", () => {
    expect(classifyAddressInput("C:", CUR)).toEqual({ kind: "invalid", reason: "invalid-path" });
    expect(classifyAddressInput("c:", CUR)).toEqual({ kind: "invalid", reason: "invalid-path" });
    expect(classifyAddressInput("C:item", CUR)).toEqual({ kind: "invalid", reason: "invalid-path" });
    expect(classifyAddressInput("D:Windows", CUR)).toEqual({ kind: "invalid", reason: "invalid-path" });
  });

  it("设备与 verbatim 命名空间明确拒绝", () => {
    for (const raw of ["\\\\?\\C:\\x", "\\\\.\\PhysicalDrive0", "\\\\??\\C:\\x"]) {
      expect(classifyAddressInput(raw, CUR)).toEqual({
        kind: "invalid",
        reason: "device-namespace",
      });
    }
  });

  it("超过 4096 字符的绝对路径拒绝", () => {
    const raw = `D:\\${"a".repeat(4094)}`;
    expect(classifyAddressInput(raw, CUR)).toEqual({ kind: "invalid", reason: "too-long" });
    expect(classifyAddressInput(`D:\\${"a".repeat(4093)}`, CUR).kind).toBe("navigate");
  });

  it("260 字符以上的长路径仍是导航意图（不改写为 \\\\?\\ 前缀）", () => {
    const raw = `D:\\${"abcdefgh\\".repeat(40)}file.txt`;
    expect(raw.length).toBeGreaterThan(260);
    expect(classifyAddressInput(raw, CUR)).toEqual({ kind: "navigate", path: raw });
  });
});
