// 量一下轨道与列表的溢出情况：定位「底部 chevron 被裁」「最后一行被切半」。
import { chromium } from "playwright";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const ctx = browser.contexts()[0];
const page = ctx.pages().find((p) => p.url().endsWith("1421/"));
if (!page) process.exit(0);

const data = await page.evaluate(() => {
  const rail = document.querySelector(".capsule-rail");
  const railKids = rail ? [...rail.children] : [];
  const list = document.querySelector(".cap-list");
  const panel = document.querySelector(".capsule-panel");
  const foot = document.querySelector(".cap-foot");
  const quick = document.querySelector(".cap-quick-add, .cap-input, .cap-task-add");
  const rect = (el) => (el ? { top: Math.round(el.getBoundingClientRect().top), bottom: Math.round(el.getBoundingClientRect().bottom), h: Math.round(el.getBoundingClientRect().height) } : null);
  return {
    viewportH: innerHeight,
    rail: rail ? { client: rail.clientHeight, scroll: rail.scrollHeight, rect: rect(rail), padding: getComputedStyle(rail).padding, gap: getComputedStyle(rail).gap, kids: railKids.map((k) => ({ cls: k.className, ...rect(k) })) } : null,
    panel: panel ? { rect: rect(panel), padding: getComputedStyle(panel).padding } : null,
    list: list ? { client: list.clientHeight, scroll: list.scrollHeight, rect: rect(list), pad: getComputedStyle(list).padding, mask: getComputedStyle(list).maskImage } : null,
    foot: foot ? { rect: rect(foot), bg: getComputedStyle(foot).backgroundColor, shadow: getComputedStyle(foot).boxShadow } : null,
    quick: quick ? { cls: quick.className, rect: rect(quick) } : null,
  };
});
console.log(JSON.stringify(data, null, 2));
await browser.close();