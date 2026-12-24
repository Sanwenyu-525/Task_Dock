import { describe, expect, it } from "vitest";
import { appStylesCss as appCss } from "./test/stylesCssSource";
import themesCss from "./styles-themes.css?raw";
import tokensCss from "./styles-tokens.css?raw";
import flatCss from "./styles-flat.css?raw";

const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");

function ruleBodies(css: string, selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`${escaped}\\s*\\{([^{}]*)\\}`, "g");
  return [...stripComments(css).matchAll(re)].map((m) => m[1]);
}

function selectionRules(css: string): Array<{ selector: string; body: string }> {
  return [...stripComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1].trim().replace(/\s+/g, " "),
    body: m[2],
  }));
}

describe("胶囊分类选中态（2026-12-17：去紫色）", () => {
  it("base 与 theme 两层都用中性主文字混色，不含强调色/紫色指示条与描边", () => {
    for (const [name, css] of [
      ["styles.css", appCss],
      ["styles-themes.css", themesCss],
    ] as const) {
      const bodies = ruleBodies(css, ".cap-btn.is-active");
      expect(bodies.length, `${name} 缺少 .cap-btn.is-active`).toBeGreaterThan(0);
      for (const body of bodies) {
        expect(body, `${name} 选中态仍引用紫色令牌`).not.toMatch(
          /--accent|--wing-active|--rail-active/,
        );
        expect(body, `${name} 选中态仍画紫色描边`).not.toMatch(/\boutline\b/);
        expect(body, `${name} 选中态仍有内阴影`).not.toMatch(/\binset\b/);
        expect(body).toMatch(
          /background:\s*color-mix\(in srgb,\s*var\(--text-primary\)\s*\d+%,\s*transparent\)/,
        );
        expect(body).toMatch(/color:\s*var\(--text-primary\)/);
      }
    }
  });

  it("选中态不再放大/染色的 .cap-edge-tab 规则（横竖镜像都已移除），悬停白色翼片保留", () => {
    const activeEdgeRules = selectionRules(appCss).filter(
      (rule) => /\.cap-btn\.is-active/.test(rule.selector) && /\.cap-edge-tab/.test(rule.selector),
    );
    expect(activeEdgeRules, "选中态不应再绑定 .cap-edge-tab").toEqual([]);
    expect(appCss).not.toMatch(/\.cap-edge-tab[^{}]*\{[^{}]*var\(--accent\)/);
    expect(appCss).not.toMatch(/\.cap-edge-tab[^{}]*\{[^{}]*(width:\s*8px|height:\s*8px|width:\s*30px|height:\s*30px)/);
    const hoverEdge = ruleBodies(appCss, ".cap-btn:hover .cap-edge-tab");
    expect(hoverEdge.join("\n")).toMatch(/opacity:\s*1/);
  });

  it("键盘 focus-visible 仍保留可见主题色焦点环，不因去掉选中描边而丢失", () => {
    const focus = ruleBodies(appCss, ".cap-btn:focus-visible");
    expect(focus.length, "缺少 .cap-btn:focus-visible").toBeGreaterThan(0);
    expect(focus.join("\n")).toMatch(/outline:\s*2px solid var\(--accent\)/);
    expect(focus.join("\n")).toMatch(/outline-offset:\s*-2px/);
  });
});

describe("胶囊图标悬停（2026-12-19 用户反馈：悬停几乎看不出来）", () => {
  it("指示条不再被主题层写成 transparent；选中态不再因同一底色吃掉悬停", () => {
    for (const [name, css] of [
      ["styles.css", appCss],
      ["styles-tokens.css", tokensCss],
      ["styles-flat.css", flatCss],
    ] as const) {
      expect(css, `${name} 仍有 transparent 的 --wing-active-inner`).not.toMatch(
        /--wing-active-inner:\s*transparent/,
      );
    }
  });

  it("轨道悬停用胶囊专用 Token（不落在会被 tokens 层覆盖的 --wing-hover 上）", () => {
    // 企业 Token 层的 --wing-hover 与翼片底色相同，悬停必须走胶囊自己的 Token
    const faceDefs = ruleBodies(appCss, ".capsule-dock").join("\n");
    expect(faceDefs).toMatch(/--cap-rail-hover-face:\s*color-mix\(in srgb,\s*var\(--c-accent\)\s*\d+%/);
    expect(faceDefs).toMatch(/--cap-rail-hover-glow:/);
    expect(tokensCss, "tokens 层不得定义胶囊悬停 Token（会整层覆盖）").not.toContain("--cap-rail-hover-face");

    const hover = ruleBodies(appCss, ".cap-btn:hover").join("\n");
    expect(hover).toMatch(/background:\s*var\(--cap-rail-hover-face/);
    expect(hover).toMatch(/transform:\s*scale\(1\.0\d\)/);
    expect(hover).toMatch(/box-shadow:\s*var\(--cap-rail-hover-glow/);
    expect(hover, ".cap-btn:hover 不得用 inset 内高光").not.toMatch(/\binset\b/);
  });

  it("选中项悬停只加深中性底，不引用强调色（base 与 theme 两层都要有）", () => {
    for (const [name, css] of [
      ["styles.css", appCss],
      ["styles-themes.css", themesCss],
    ] as const) {
      const activeHover = ruleBodies(css, ".cap-btn.is-active:hover").join("\n");
      expect(activeHover, `${name} 缺少 .cap-btn.is-active:hover`).not.toBe("");
      expect(activeHover).toMatch(/var\(--cap-rail-hover-active-face/);
      expect(activeHover).not.toMatch(/--accent|--wing-active|--rail-active/);
    }
    const activeDefs = ruleBodies(appCss, ".capsule-dock").join("\n");
    expect(activeDefs).toMatch(
      /--cap-rail-hover-active-face:\s*color-mix\(in srgb,\s*var\(--text-primary\)\s*\d+%/,
    );
  });

  it("悬停指示条以缩放滑入，Agent 状态球与快捷区按钮也有放大/提亮反馈", () => {
    const edge = ruleBodies(appCss, ".cap-edge-tab").join("\n");
    expect(edge).toMatch(/scale:\s*0\.4/);
    expect(edge).toMatch(/transition:[^;]*scale/);
    const edgeHover = ruleBodies(appCss, ".cap-btn:hover .cap-edge-tab").join("\n");
    expect(edgeHover).toMatch(/scale:\s*1\b/);

    const orbHover = ruleBodies(appCss, ".cap-orb:hover").join("\n");
    expect(orbHover).toMatch(/transform:\s*scale\(1\.0\d\)/);
    expect(orbHover).toMatch(/filter:\s*brightness\(/);
    for (const selector of [".cap-collapse:hover", ".cap-quick-btn:hover"]) {
      const body = ruleBodies(appCss, selector).join("\n");
      expect(body, `${selector} 缺少胶囊悬停染底`).toMatch(/var\(--cap-rail-hover-face/);
      expect(body, `${selector} 缺少微放大反馈`).toMatch(/transform:\s*scale\(1\.1\)/);
    }
  });
});

describe("胶囊横向可滚行：隐藏滚动条契约", () => {
  const rows = [".cap-fs-quick", ".cap-filters", ".cap-inbox-kinds", ".cap-seg--scroll"];

  it("顶部快捷访问 chips 行不出现横向滚动条", () => {
    for (const selector of rows) {
      const bodies = ruleBodies(appCss, selector);
      expect(bodies.length, `${selector} 缺少规则`).toBeGreaterThan(0);
      expect(bodies.join("\n"), `${selector} 缺少 overflow-x:auto`).toMatch(/overflow-x:\s*auto/);
      expect(bodies.join("\n"), `${selector} 缺少 scrollbar-width:none`).toMatch(
        /scrollbar-width:\s*none/,
      );
      const webkit = ruleBodies(appCss, `${selector}::-webkit-scrollbar`);
      expect(webkit.join("\n"), `${selector} 缺少 ::-webkit-scrollbar 隐藏`).toMatch(
        /display:\s*none/,
      );
    }
  });
});

describe("胶囊首页精修（2026-12-17）：操作面板对齐 / 分区标题层级 / 内部拖拽态", () => {
  it("快捷操作面板按锚点变量偏移、按内容宽度收敛并允许按钮文字换行", () => {
    const panel = ruleBodies(appCss, ".cap-fs-quick-actions").join("\n");
    expect(panel).toMatch(/width:\s*max-content/);
    expect(panel).toMatch(/max-width:\s*100%/);
    expect(panel).toMatch(/margin-left:\s*var\(--cap-fs-quick-actions-left,\s*0px\)/);
    const minis = ruleBodies(appCss, ".cap-fs-quick-actions .cap-mini").join("\n");
    expect(minis).toMatch(/white-space:\s*normal/);
    expect(minis).toMatch(/overflow-wrap:\s*anywhere/);
    expect(minis).toMatch(/min-height:\s*var\(--cap-control-h-sm\)/);
  });

  it(".cap-fs-actions 上下 padding 对称，按钮图标 + 文字水平/垂直居中", () => {
    const actions = ruleBodies(appCss, ".cap-fs-actions").join("\n");
    const padding = actions.match(/padding:\s*([^;]+);/)?.[1]?.trim();
    expect(padding, ".cap-fs-actions 缺少 padding").toBeTruthy();
    const parts = padding!.split(/\s+/);
    expect(parts, ".cap-fs-actions padding 应为两值对称写法").toHaveLength(2);
    expect(actions).toMatch(/padding:\s*var\(--space-2\)\s+var\(--space-3\)/);
    const mini = ruleBodies(appCss, ".cap-fs-actions .cap-mini").join("\n");
    expect(mini).toMatch(/align-items:\s*center/);
    expect(mini).toMatch(/justify-content:\s*center/);
    expect(mini).toMatch(/text-align:\s*center/);
  });

  it("首页分组标题：分区 15px/700、普通分组（最近等）14px/600，左内衬归零与卡片左缘同线", () => {
    const tokens = stripComments(tokensCss);
    expect(tokens).toMatch(/--font-size-card-title:\s*15px/);
    expect(tokens).toMatch(/--font-size-body:\s*14px/);
    const group = ruleBodies(appCss, ".cap-fs-list .cap-file-section").join("\n");
    expect(group).toMatch(/padding:\s*0\s+var\(--space-3\)\s+0\s+0/);
    expect(group).toMatch(/font-size:\s*var\(--font-size-body\)/);
    expect(group).toMatch(/font-weight:\s*var\(--font-weight-semibold\)/);
    expect(group).toMatch(/color:\s*var\(--cap-text-1\)/);
    const head = ruleBodies(appCss, ".cap-fs-list .cap-file-section.cap-fs-section-head").join("\n");
    expect(head).toMatch(/padding:\s*0\s+var\(--space-3\)\s+0\s+0/);
    expect(head).toMatch(/font-size:\s*var\(--font-size-card-title\)/);
    expect(head).toMatch(/font-weight:\s*var\(--font-weight-group-title\)/);
    expect(head).toMatch(/color:\s*var\(--cap-text-1\)/);
    const chevron = ruleBodies(appCss, ".cap-fs-section-chevron").join("\n");
    expect(chevron).toMatch(/color:\s*var\(--cap-text-2\)/);
  });

  it("拖拽高亮复用 accent 5% / 58% 描边语言；拖动源有弱化态", () => {
    const sectionDrop = ruleBodies(appCss, ".cap-fs-section-drop.is-drop-over").join("\n");
    expect(sectionDrop).toMatch(/color-mix\(in srgb,\s*var\(--accent\)\s*5%,\s*transparent\)/);
    expect(sectionDrop).toMatch(/inset 0 0 0 1px/);
    const chipsDrop = ruleBodies(appCss, ".cap-fs-quick.is-drop-over").join("\n");
    expect(chipsDrop).toMatch(/color-mix\(in srgb,\s*var\(--accent\)\s*5%,\s*transparent\)/);
    expect(chipsDrop).toMatch(/color-mix\(in srgb,\s*var\(--accent\)\s*58%,\s*transparent\)/);
    const dragging = ruleBodies(appCss, ".cap-fs-item.is-dragging").join("\n");
    expect(dragging).toMatch(/opacity:\s*0?\.55/);
  });
});