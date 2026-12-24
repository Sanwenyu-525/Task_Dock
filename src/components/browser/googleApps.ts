//! 新标签页「Google 应用」九宫格的应用清单（数据与图标自动收集，v22）。
//!
//! 新增 / 删除应用只需两步：
//! 1. 在本文件 `GOOGLE_FAVORITE_APPS`（您的收藏）或 `GOOGLE_MORE_APPS`（分隔线以下）增删一条
//!    `{ id, url, labelKey }`，并在中英文 `browser.ts` 补对应 `browser.googleApp*` 文案键；
//! 2. 往 `assets/google-apps/` 放一个与 `id` 同名的 `.svg` 或 `.png` 图标文件。
//!
//! 不写 import 列表：图标通过 `import.meta.glob` 按文件名约定自动收集；缺图标时 `icon` 为
//! `undefined`，界面回退首字头像，不会因为漏放文件而崩。

import type { MessageKey } from "../../i18n";

export const GOOGLE_GMAIL_URL = "https://mail.google.com/";
export const GOOGLE_IMAGES_URL = "https://images.google.com/";
export const GOOGLE_PRODUCTS_URL = "https://www.google.com/intl/zh-CN/about/products";

export interface GoogleAppEntry {
  /** 应用标识；同时约定 `assets/google-apps/<id>.(svg|png)` 的图标文件名。 */
  id: string;
  url: string;
  labelKey: MessageKey;
  /** 按 id 自动收集到的本地彩色图标 URL；缺图标时为 `undefined`（界面回退首字头像）。 */
  icon: string | undefined;
}

type GoogleAppSeed = Pick<GoogleAppEntry, "id" | "url" | "labelKey">;

// 图标随前端打包：按文件名自动收集 assets/google-apps/ 下的 SVG / PNG，新增图标无需改 import。
const iconModules = import.meta.glob("../../../assets/google-apps/*.{svg,png}", {
  eager: true,
  query: "?url",
  import: "default",
}) as Record<string, string>;

function iconIdFromPath(path: string): string {
  const file = path.slice(path.lastIndexOf("/") + 1);
  return file.replace(/\.(svg|png)$/i, "");
}

const GOOGLE_APP_ICONS: Record<string, string> = Object.fromEntries(
  Object.entries(iconModules).map(([path, url]) => [iconIdFromPath(path), url]),
);

function withIcons(apps: readonly GoogleAppSeed[]): GoogleAppEntry[] {
  return apps.map((app) => ({ ...app, icon: GOOGLE_APP_ICONS[app.id] }));
}

/** 「您的收藏」默认 9 项（顺序对齐 Chrome 应用启动器首屏）。 */
const GOOGLE_FAVORITE_SEEDS: readonly GoogleAppSeed[] = [
  { id: "account", url: "https://myaccount.google.com/", labelKey: "browser.googleAppAccount" },
  { id: "drive", url: "https://drive.google.com/", labelKey: "browser.googleAppDrive" },
  { id: "gmail", url: GOOGLE_GMAIL_URL, labelKey: "browser.googleAppGmail" },
  { id: "youtube", url: "https://www.youtube.com/", labelKey: "browser.googleAppYouTube" },
  { id: "gemini", url: "https://gemini.google.com/", labelKey: "browser.googleAppGemini" },
  { id: "maps", url: "https://maps.google.com/", labelKey: "browser.googleAppMaps" },
  { id: "search", url: "https://www.google.com/", labelKey: "browser.googleAppSearch" },
  { id: "calendar", url: "https://calendar.google.com/", labelKey: "browser.googleAppCalendar" },
  { id: "chrome", url: "https://www.google.com/chrome/", labelKey: "browser.googleAppChrome" },
];

/** 分隔线下的其余 Google 应用（17 项）。 */
const GOOGLE_MORE_SEEDS: readonly GoogleAppSeed[] = [
  { id: "images", url: GOOGLE_IMAGES_URL, labelKey: "browser.googleAppImages" },
  { id: "translate", url: "https://translate.google.com/", labelKey: "browser.googleAppTranslate" },
  { id: "docs", url: "https://docs.google.com/document/u/0/", labelKey: "browser.googleAppDocs" },
  { id: "sheets", url: "https://docs.google.com/spreadsheets/u/0/", labelKey: "browser.googleAppSheets" },
  {
    id: "slides",
    url: "https://docs.google.com/presentation/u/0/",
    labelKey: "browser.googleAppSlides",
  },
  { id: "contacts", url: "https://contacts.google.com/", labelKey: "browser.googleAppContacts" },
  { id: "meet", url: "https://meet.google.com/", labelKey: "browser.googleAppMeet" },
  { id: "chat", url: "https://chat.google.com/", labelKey: "browser.googleAppChat" },
  { id: "keep", url: "https://keep.google.com/", labelKey: "browser.googleAppKeep" },
  { id: "tasks", url: "https://tasks.google.com/", labelKey: "browser.googleAppTasks" },
  { id: "news", url: "https://news.google.com/", labelKey: "browser.googleAppNews" },
  { id: "photos", url: "https://photos.google.com/", labelKey: "browser.googleAppPhotos" },
  { id: "books", url: "https://books.google.com/", labelKey: "browser.googleAppBooks" },
  { id: "scholar", url: "https://scholar.google.com/", labelKey: "browser.googleAppScholar" },
  { id: "shopping", url: "https://shopping.google.com/", labelKey: "browser.googleAppShopping" },
  {
    id: "flights",
    url: "https://www.google.com/travel/flights",
    labelKey: "browser.googleAppFlights",
  },
  { id: "play", url: "https://play.google.com/", labelKey: "browser.googleAppPlay" },
];

export const GOOGLE_FAVORITE_APPS: readonly GoogleAppEntry[] = withIcons(GOOGLE_FAVORITE_SEEDS);
export const GOOGLE_MORE_APPS: readonly GoogleAppEntry[] = withIcons(GOOGLE_MORE_SEEDS);

/** 九宫格完整应用列表（收藏 9 + 其余 17 = 26 项）。 */
export const GOOGLE_APPS: readonly GoogleAppEntry[] = [
  ...GOOGLE_FAVORITE_APPS,
  ...GOOGLE_MORE_APPS,
];