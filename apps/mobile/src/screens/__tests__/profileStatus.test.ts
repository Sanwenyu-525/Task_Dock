// 「我的」页连接状态文案回归：页头与数据同步卡片的状态词只出现一次。
import { describe, expect, it } from "vitest";

import { buildProfileStatusCopy } from "../profileStatus";

describe("buildProfileStatusCopy", () => {
  it("未配对：状态词只出现一次，标题与说明描述数据边界", () => {
    const copy = buildProfileStatusCopy({ loading: false, paired: false, invalid: false });
    expect(copy.statusLabel).toBe("本机模式");
    expect(copy.statusTone).toBe("neutral");
    expect(copy.deviceName).toBe("尚未连接桌面端");
    expect(copy.deviceNote).toBe("数据只在本机");
    expect(copy.headerLine).toBe("本机模式 · 尚未连接桌面端");
    expect(copy.headerLine).not.toContain("本机模式 · 本机模式");
    // 数据同步卡片：胶囊 + 标题不得是同一个词
    expect(copy.deviceName).not.toBe(copy.statusLabel);
  });

  it("配对失效：标题不复读「需重新配对」", () => {
    const copy = buildProfileStatusCopy({ loading: false, paired: false, invalid: true });
    expect(copy.statusLabel).toBe("需重新配对");
    expect(copy.statusTone).toBe("danger");
    expect(copy.deviceName).toBe("桌面端连接已失效");
    expect(copy.deviceName).not.toBe(copy.statusLabel);
    expect(copy.deviceNote).toBe("桌面端已升级加密传输，请重新配对");
    expect(copy.headerLine).toBe("需重新配对 · 桌面端连接已失效");
  });

  it("已配对：标题显示桌面端名称，缺失时回退为「桌面端」", () => {
    const named = buildProfileStatusCopy({
      loading: false,
      paired: true,
      invalid: false,
      serverName: "沈文源的台式机",
    });
    expect(named.statusLabel).toBe("已配对");
    expect(named.statusTone).toBe("ok");
    expect(named.deviceName).toBe("沈文源的台式机");
    expect(named.headerLine).toBe("已配对 · 沈文源的台式机");

    const fallback = buildProfileStatusCopy({ loading: false, paired: true, invalid: false });
    expect(fallback.deviceName).toBe("桌面端");
    expect(fallback.headerLine).toBe("已配对 · 桌面端");
  });

  it("读取中：不提前给出未配对结论", () => {
    const copy = buildProfileStatusCopy({ loading: true, paired: false, invalid: false });
    expect(copy.statusLabel).toBe("读取中…");
    expect(copy.statusTone).toBe("neutral");
    expect(copy.deviceName).toBe("正在读取连接状态");
    expect(copy.headerLine).toBe("读取中… · 正在读取连接状态");
  });
});