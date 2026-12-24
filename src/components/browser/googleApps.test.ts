//! Google 应用清单数据模块（v22）：约定校验——新增应用只改数据表 + 放同名图标即可生效。
import { describe, expect, it } from "vitest";
import { GOOGLE_APPS, GOOGLE_FAVORITE_APPS, GOOGLE_MORE_APPS } from "./googleApps";

describe("googleApps 清单与图标收集约定", () => {
  it("收藏 9 项 + 其余 17 项 = 26 项，id / url 均不重复", () => {
    expect(GOOGLE_FAVORITE_APPS).toHaveLength(9);
    expect(GOOGLE_MORE_APPS).toHaveLength(17);
    expect(GOOGLE_APPS).toHaveLength(26);
    const ids = GOOGLE_APPS.map((app) => app.id);
    const urls = GOOGLE_APPS.map((app) => app.url);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(urls).size).toBe(urls.length);
    for (const url of urls) expect(new URL(url).protocol).toBe("https:");
    // 收藏与其余两组不交叉
    const favoriteIds = new Set(GOOGLE_FAVORITE_APPS.map((app) => app.id));
    expect(GOOGLE_MORE_APPS.every((app) => !favoriteIds.has(app.id))).toBe(true);
  });

  it("每个应用都按 id 约定自动收集到本地图标（无需逐行 import）", () => {
    const icons = GOOGLE_APPS.map((app) => app.icon);
    for (const app of GOOGLE_APPS) {
      expect(app.icon, `缺少 assets/google-apps/${app.id}.svg|png`).toBeTruthy();
    }
    // 26 个图标互不相同（不会因为漏放文件而错拿到别人的图）
    expect(new Set(icons).size).toBe(GOOGLE_APPS.length);
  });
});