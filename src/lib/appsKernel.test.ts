/**
 * @vitest-environment node
 */
//! 应用内核纯函数测试：同名网址展示消歧（逐级：路径 → host+path → 完整地址）
//! 与共享搜索字段映射。胶囊应用面板与完整面板共用同一份逻辑。

import { describe, expect, it } from "vitest";
import type { NavTarget } from "./navigation";
import { searchTargetList, targetDisplayLabels, urlPathHint } from "./appsKernel";

function target(
  id: string,
  display_name: string,
  opts?: { type?: NavTarget["target_type"]; url?: string; path?: string; exe_path?: string; app_key?: string },
): NavTarget {
  return {
    id,
    display_name,
    target_type: opts?.type ?? "url",
    app_key: opts?.app_key ?? id,
    exe_path: opts?.exe_path ?? "",
    launch_args: "",
    working_dir: "",
    app_user_model_id: "",
    url: opts?.url ?? "",
    path: opts?.path ?? "",
    agent_source_id: "",
    agent_session_id: "",
    window_title_hint: "",
    icon: "",
    category: "",
    favorite: false,
    hidden: false,
    last_used_at: null,
    use_count: 0,
    created_at: "",
    updated_at: "",
  };
}

describe("urlPathHint", () => {
  it("首页 → 首页；浅路径完整保留；深层路径截断为可辨识前缀", () => {
    expect(urlPathHint("https://chatgpt.com/")).toBe("首页");
    expect(urlPathHint("https://x.com/home")).toBe("/home");
    expect(
      urlPathHint(
        "https://chatgpt.com/g/g-p-6af47479ec088191907a7b4729409e80-task-dock/c/6b0e9d44-9fb4-83ee-97fa-7b28250b2457",
      ),
    ).toBe("/g/g-p-6af4…");
    expect(urlPathHint("not a url")).toBe("not a url");
  });
});

describe("targetDisplayLabels", () => {
  it("未同名冲突（或非网址）时原样返回 display_name", () => {
    const labels = targetDisplayLabels([
      target("app", "Chatgpt", { type: "application", exe_path: "C:/Chat.exe" }),
      target("one", "deepseek", { url: "https://chat.deepseek.com/" }),
    ]);
    expect(labels.get("app")).toBe("Chatgpt");
    expect(labels.get("one")).toBe("deepseek");
  });

  it("同名网址：首页与深层链接用路径尾巴区分（Chatgpt 的真实数据）", () => {
    const labels = targetDisplayLabels([
      target("deep", "Chatgpt", {
        url: "https://chatgpt.com/g/g-p-6af47479ec088191907a7b4729409e80-task-dock/c/6b0e9d44-9fb4-83ee-97fa-7b28250b2457",
      }),
      target("home", "Chatgpt", { url: "https://chatgpt.com/" }),
    ]);
    expect(labels.get("deep")).toBe("Chatgpt · /g/g-p-6af4…");
    expect(labels.get("home")).toBe("Chatgpt · 首页");
  });

  it("忽略大小写与首尾空白分组：x 与 X 同样消歧", () => {
    const labels = targetDisplayLabels([
      target("x-home", "x", { url: "https://x.com/home" }),
      target("x-root", "X", { url: "https://x.com/" }),
    ]);
    expect(labels.get("x-home")).toBe("x · /home");
    expect(labels.get("x-root")).toBe("X · 首页");
  });

  it("路径相同但站点不同：降级为 host+path", () => {
    const labels = targetDisplayLabels([
      target("a", "Docs", { url: "https://a.example.com/docs" }),
      target("b", "Docs", { url: "https://b.example.com/docs" }),
    ]);
    expect(labels.get("a")).toBe("Docs · a.example.com/docs");
    expect(labels.get("b")).toBe("Docs · b.example.com/docs");
  });

  it("地址完全相同的同名目标：再降级为完整地址，不丢条目", () => {
    const labels = targetDisplayLabels([
      target("a", "Docs", { url: "https://a.example.com/docs" }),
      target("b", "Docs", { url: "https://a.example.com/docs" }),
    ]);
    expect(labels.get("a")).toBe("Docs · https://a.example.com/docs");
    expect(labels.get("b")).toBe("Docs · https://a.example.com/docs");
  });

  it("只有网址参与消歧：同名应用不追加后缀", () => {
    const labels = targetDisplayLabels([
      target("app", "Chatgpt", { type: "application", exe_path: "C:/Chat.exe" }),
      target("home", "Chatgpt", { url: "https://chatgpt.com/" }),
      target("deep", "Chatgpt", { url: "https://chatgpt.com/g/g-p-6af47479ec088191907a7b4729409e80/c/1" }),
    ]);
    expect(labels.get("app")).toBe("Chatgpt");
    expect(labels.get("home")).toBe("Chatgpt · 首页");
    expect(labels.get("deep")).toBe("Chatgpt · /g/g-p-6af4…");
  });
});

describe("searchTargetList", () => {
  const list = [
    target("app", "Obsidian", { type: "application", exe_path: "C:/Apps/Obsidian.exe" }),
    target("docs", "团队文档", { url: "https://example.com/docs" }),
  ];

  it("与选择器同一份搜索口径：显示名命中，网址只认路径末段文件名，域名不参与", () => {
    expect(searchTargetList(list, "obs").map((t) => t.id)).toEqual(["app"]);
    expect(searchTargetList(list, "团队").map((t) => t.id)).toEqual(["docs"]);
    expect(searchTargetList(list, "docs").map((t) => t.id)).toEqual(["docs"]);
    expect(searchTargetList(list, "example.com/docs")).toEqual([]);
  });

  it("空查询原样返回副本，不修改入参", () => {
    const out = searchTargetList(list, "   ");
    expect(out.map((t) => t.id)).toEqual(["app", "docs"]);
    expect(out).not.toBe(list);
  });
});