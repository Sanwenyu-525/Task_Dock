import assert from "node:assert/strict";
import path from "node:path";

export async function seedOverviewLayout(mainPage) {
  return mainPage.evaluate(async () => {
    const invoke = (name, args) => window.__TAURI_INTERNALS__.invoke(name, args);
    const { project } = await invoke("workspace_project_save", { name: "潮汐档案", kind: "novel" });
    const projectId = project.id;
    const volume = async (title) => (await invoke("novel_volume_save", { projectId, title })).volume.id;
    const first = await volume("第一卷 灵潮初起");
    const second = await volume("第二卷 雾港迷局");
    for (const [volumeId, title] of [[first, "第一章 潮痕"], [first, "第二章 灯塔守夜人"],
      [second, "第三章 雾中来客"], [null, "番外 旧港来信与失踪测绘员留下的最后一张海图"]]) {
      const { chapter } = await invoke("novel_chapter_save", { projectId, volumeId, title });
      await invoke("novel_chapter_save_content", { id: chapter.id, content: "潮水没过码头，灯塔上的光又亮起来。".repeat(18) });
    }
    for (const [title, stage] of [["卷一定稿校对", "第一卷"], ["核对守夜人的出场顺序和跨章引用", "验收"],
      ["补齐人物小传", "人物"]]) await invoke("workspace_item_save", { projectId, title, stage });
    return projectId;
  });
}

export async function verifyOverviewLayout({ workspace, check, runDir }) {
  const names = ["卷章结构", "最近编辑", "快速操作", "下一步重点", "项目简介"];
  const region = (name) => workspace.getByRole("region", { name, exact: true });
  const quick = region("快速操作");
  const toggle = workspace.getByRole("button", { name: "显示或隐藏上下文栏", exact: true });
  await workspace.getByRole("navigation", { name: "工作空间模块" }).getByRole("button", { name: "概览", exact: true }).click();
  const skip = workspace.getByRole("button", { name: "跳过引导", exact: true });
  if (await skip.isVisible()) await skip.click();
  if (await toggle.getAttribute("aria-pressed") === "true") await toggle.click();
  await region("下一步重点").getByText("卷一定稿校对", { exact: true }).waitFor();
  await region("最近编辑").getByText("第一章 潮痕", { exact: true }).waitFor();

  async function geometry() {
    return workspace.evaluate((names) => {
      const overview = document.querySelector(".novel-ov");
      const rect = (node) => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return { x, y, width, height };
      };
      const cards = names.map(n => overview.querySelector(`section[aria-label="${n}"]`));
      const stats = overview.querySelector('.novel-ov-stats');
      const statCards = [...stats.children].map(rect);
      const statsRows = new Set([...stats.children].map(card => Math.round(rect(card).y))).size;
      return { frame: rect(overview), cards: cards.map(rect), statsCards: statCards,
        statsWidth: rect(stats).width, statsRows,
        overflow: [overview, stats, ...stats.children, ...cards].filter(el => el.scrollWidth > el.clientWidth + 2)
          .map(el => el.getAttribute("aria-label") || el.className) };
    }, names);
  }
  for (const width of [1554, 1920, 1440, 1280, 960]) {
    await check(`${width}px 概览的卷章、动态、快速操作、重点与简介`, async () => {
      await workspace.setViewportSize({ width, height: width === 1554 ? 1020 : 900 });
      await region("卷章结构").evaluate(async el => {
        el.scrollIntoView({ block: "start", behavior: "instant" });
        await new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok)));
      });
      const { frame, cards, statsCards, statsWidth, statsRows, overflow } = await geometry();
      const expectedStatsRows = statsWidth > 760 ? 1 : statsWidth > 560 ? 2 : statsWidth > 280 ? 3 : 5;
      assert.equal(statsRows, expectedStatsRows, "统计卡应随内容区宽度紧凑排列");
      const [structure, activity, actions, focus, about] = cards;
      const contentBottom = Math.max(focus.y + focus.height, about.y + about.height);
      assert(Math.abs(frame.y + frame.height - contentBottom) <= 2,
        "概览应在最后一张卡片结束，不得额外撑出空白滚动区");
      const aligned = (a, b) => Math.abs(a - b) < 3;
      const edgeAligned = (card, leftStat, rightStat) =>
        aligned(card.x, statsCards[leftStat].x) &&
        aligned(card.x + card.width, statsCards[rightStat].x + statsCards[rightStat].width);
      assert.deepEqual(overflow, [], "各区块不应出现横向溢出");
      for (const [i, a] of cards.entries()) {
        assert(a.width > 0 && a.x >= frame.x - 1 && a.x + a.width <= frame.x + frame.width + 1);
        for (const b of cards.slice(i + 1)) assert(a.x + a.width <= b.x + 1 || b.x + b.width <= a.x + 1 ||
          a.y + a.height <= b.y + 1 || b.y + b.height <= a.y + 1, "概览卡片不能重叠");
      }
      if (frame.width > 1400) {
        assert(aligned(structure.y, activity.y) && aligned(activity.y, actions.y), "第一排须为三列");
        assert(aligned(structure.height, activity.height), "同一排的卷章和动态卡片底边应对齐");
        assert(structure.x < activity.x && activity.x < actions.x && activity.width < structure.width && activity.width < actions.width);
        // 卷章结构 = 全书字数 + 卷数，最近编辑 = 总章节，快速操作 = 人物档案 + 世界观条目：列缝与指标卡同一套 5 轨栅格。
        assert(edgeAligned(structure, 0, 1), "卷章结构左右边缘应与全书字数开头、卷数结尾对齐");
        assert(edgeAligned(activity, 2, 2), "最近编辑左右边缘应与总章节卡对齐");
        assert(edgeAligned(actions, 3, 4), "快速操作左右边缘应与人物档案开头、世界观条目结尾对齐");
        assert(aligned(actions.height, structure.height), "快速操作卡底边应与同排卡片对齐");
        assert(focus.y >= structure.y + structure.height && aligned(focus.y, about.y) && focus.x < about.x && focus.width < about.width, "第二排重点窄、简介宽");
        if (width === 1920) {
          assert(Math.abs(structure.width / frame.width - .43) < .05);
          assert(Math.abs(activity.width / frame.width - .18) < .05);
          assert(Math.abs(actions.width / frame.width - .37) < .05);
        }
      } else if (frame.width > 760) {
        assert(aligned(structure.y, activity.y) && actions.y >= structure.y + structure.height &&
          aligned(actions.width, frame.width) && aligned(focus.y, about.y), "中等宽度下快速操作应单独占一行");
        assert(edgeAligned(structure, 0, 2) && edgeAligned(activity, 3, 4),
          "中等宽度下卷章结构应覆盖前 3 张指标卡、最近编辑覆盖后 2 张指标卡");
        if (width === 1554) {
          assert(Math.abs(structure.width / frame.width - .62) < .05);
          assert(Math.abs(activity.width / frame.width - .37) < .05);
          assert(Math.abs(focus.width / frame.width - .32) < .06);
        }
      } else {
        for (const [i, card] of cards.entries()) {
          assert(aligned(card.width, frame.width) && (!i || card.y >= cards[i - 1].y + cards[i - 1].height),
            "窄容器应按阅读顺序逐块排列");
        }
      }
      const screenshot = `overview-layout-${width}.png`;
      await workspace.screenshot({ path: path.join(runDir, screenshot) });
      return { width, frame, cards: Object.fromEntries(names.map((name, i) => [name, cards[i]])), screenshot };
    });
  }

  await workspace.setViewportSize({ width: 1554, height: 1020 });
  for (const [action, page, content] of [["前往正文创作", "正文", null], ["前往人物档案", "人物", "人物档案"],
    ["前往世界观设定", "世界观资料", "世界观资料"], ["前往时间线", "时间线", "时间线事件列表"]]) {
    await check(`概览「${action}」打开${page}并可返回`, async () => {
      await quick.getByRole("button", { name: action, exact: true }).click();
      await workspace.getByRole("navigation", { name: /子模块$/ }).getByRole("button", { name: page, exact: true, current: "page" }).waitFor();
      if (content) await region(content).waitFor();
      else await workspace.getByRole("textbox", { name: /正文$/ }).first().waitFor();
      await workspace.getByRole("navigation", { name: "工作空间模块", exact: true }).getByRole("button", { name: "概览", exact: true }).click();
      await quick.waitFor();
      return { action, page };
    });
  }
}
