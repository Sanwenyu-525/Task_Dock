// 组件库 V3 覆盖率审计：只读 builtinManifest.generated.ts，不加载任何组件运行时。
// 输出 evidence-v3/coverage.json 与 coverage.md，供验收报告引用。

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = process.cwd();
const GENERATED = resolve(ROOT, "src/lib/componentLibrary/builtinManifest.generated.ts");
const OUT_DIR = resolve(ROOT, "docs/component-library/evidence-v3");
const text = readFileSync(GENERATED, "utf8");
const json = text
  .replace(/^.*?export const BUILTIN_MANIFEST: BuiltinManifest = /s, "")
  .replace(/\s*as const;\s*$/s, "");
const manifest = JSON.parse(json);

const samples = [
  "AppIcon",
  "CalendarGrid",
  "PointerMenu",
  "TooltipLayer",
  "Toast",
  "ClipboardItemCard",
  "ClipboardGroupCard",
  "FileList",
  "ShelfPanel",
  "WorkspaceNavigation",
  "WorkbenchThemeMenu",
  "TimelinePanel",
];

function groupCount(items, key) {
  return items.reduce((acc, item) => {
    const value = typeof key === "function" ? key(item) : item[key];
    acc[value] = (acc[value] ?? 0) + 1;
    return acc;
  }, {});
}

function sortedEntries(object) {
  return Object.entries(object).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

const assets = manifest.assets;
const byLayer = groupCount(assets, "layer");
const byPreview = groupCount(assets, "previewCapability");
const byVisibility = groupCount(assets, "visibility");
const byParse = groupCount(assets, "parseStatus");
const byModule = groupCount(assets, "moduleGroup");
const byFile = groupCount(assets, "modulePath");

const moduleMatrix = sortedEntries(byModule).map(([moduleGroup, total]) => ({
  moduleGroup,
  total,
  layers: groupCount(assets.filter((item) => item.moduleGroup === moduleGroup), "layer"),
  preview: groupCount(assets.filter((item) => item.moduleGroup === moduleGroup), "previewCapability"),
  parse: groupCount(assets.filter((item) => item.moduleGroup === moduleGroup), "parseStatus"),
}));

const duplicateNames = Object.entries(groupCount(assets, "name"))
  .filter(([, count]) => count > 1)
  .sort((a, b) => b[1] - a[1])
  .map(([name, count]) => ({ name, count, ids: assets.filter((item) => item.name === name).map((item) => item.id) }));

const multiComponentFiles = sortedEntries(byFile)
  .filter(([, count]) => count > 1)
  .map(([modulePath, count]) => ({ modulePath, count }));

const unresolved = assets
  .filter((item) => item.parseStatus !== "complete" || item.unresolvedReason)
  .map((item) => ({ id: item.id, name: item.name, parseStatus: item.parseStatus, reason: item.unresolvedReason }));

const sampleRows = samples.map((name) => {
  const matches = assets.filter((item) => item.name === name);
  return {
    name,
    found: matches.length,
    entries: matches.map((item) => ({
      id: item.id,
      layer: item.layer,
      visibility: item.visibility,
      previewCapability: item.previewCapability,
      parseStatus: item.parseStatus,
      props: item.props?.length ?? 0,
      modulePath: item.modulePath,
    })),
  };
});

const publicAssets = assets.filter((item) => item.visibility === "public");
const publicPreview = groupCount(publicAssets, "previewCapability");
const result = {
  generatedAt: new Date().toISOString(),
  source: "src/lib/componentLibrary/builtinManifest.generated.ts",
  scan: manifest.meta.counts,
  coverage: {
    reactComponents: assets.length,
    publicComponents: publicAssets.length,
    publicWithInteractive: publicPreview.interactive ?? 0,
    publicWithDisplay: publicPreview.display ?? 0,
    publicWithPreview: (publicPreview.interactive ?? 0) + (publicPreview.display ?? 0),
    hostRequired: byPreview["host-required"] ?? 0,
    metadataOnly: byPreview["metadata-only"] ?? 0,
    unresolved: unresolved.length,
    styleAssets: manifest.styleAssets.length,
    hooks: manifest.hooks.length,
    tokens: manifest.tokens.length,
    declaredFiles: Object.keys(byFile).length,
    multiComponentFiles: multiComponentFiles.length,
    largestFiles: multiComponentFiles.slice(0, 10),
    duplicateNameGroups: duplicateNames.length,
    duplicateNames,
    parseComplete: byParse.complete ?? 0,
    parsePartial: byParse.partial ?? 0,
  },
  dimensions: {
    byLayer,
    byVisibility,
    byPreview,
    byParse,
    byModule,
    byAssetType: groupCount(manifest.assets, "assetType"),
  },
  moduleMatrix,
  samples: sampleRows,
  unresolvedDetail: unresolved,
  styleAssets: manifest.styleAssets.map((item) => ({
    id: item.id,
    name: item.name,
    selector: item.selector,
    variants: item.variants?.length ?? 0,
    sizes: item.sizes?.length ?? 0,
    states: item.states ?? null,
  })),
  publicNames: publicAssets.map((item) => item.name).sort(),
};

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(resolve(OUT_DIR, "coverage.json"), JSON.stringify(result, null, 2), "utf8");

const lines = [
  "# 组件库 V3 覆盖率审计",
  "",
  `> 生成时间：${result.generatedAt}`,
  "> 数据源：`src/lib/componentLibrary/builtinManifest.generated.ts`；不启动组件、不导入源码。",
  "",
  "## 扫描与资产总量",
  "",
  "| 指标 | 数值 |",
  "|---|---:|",
  `| 扫描文件 | ${manifest.meta.counts.scannedFiles} |`,
  `| React 资产 | ${assets.length} |`,
  `| 公开组件 | ${publicAssets.length} |`,
  `| 模块内部 | ${byVisibility.module ?? 0} |`,
  `| 私有实现 | ${byVisibility.private ?? 0} |`,
  `| Hook | ${manifest.hooks.length} |`,
  `| 样式资产 | ${manifest.styleAssets.length} |`,
  `| Design Token | ${manifest.tokens.length} |`,
  `| 可交互预览 | ${byPreview.interactive ?? 0} |`,
  `| 展示预览 | ${byPreview.display ?? 0} |`,
  `| 需要宿主 | ${byPreview["host-required"] ?? 0} |`,
  `| 仅元数据 | ${byPreview["metadata-only"] ?? 0} |`,
  `| complete | ${byParse.complete ?? 0} |`,
  `| partial | ${byParse.partial ?? 0} |`,
  "",
  "## 分类维度",
  "",
  "| 层级 | 数量 |",
  "|---|---:|",
  ...sortedEntries(byLayer).map(([key, value]) => `| ${key} | ${value} |`),
  "",
  "| 公开程度 | 数量 |",
  "|---|---:|",
  ...sortedEntries(byVisibility).map(([key, value]) => `| ${key} | ${value} |`),
  "",
  "## 模块覆盖矩阵",
  "",
  "| 模块 | 总数 | 公共基元 | 复合 | 业务 | 内部 | 页面 | 交互预览 | 仅元数据 |",
  "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
  ...moduleMatrix.map((row) =>
    `| ${row.moduleGroup} | ${row.total} | ${row.layers.primitive ?? 0} | ${row.layers.composite ?? 0} | ${row.layers.business ?? 0} | ${row.layers.internal ?? 0} | ${row.layers.page ?? 0} | ${row.preview.interactive ?? 0} | ${row.preview["metadata-only"] ?? 0} |`),
  "",
  "## 点名样本",
  "",
  "| 组件 | 匹配数 | 稳定 ID / 层级 / 公开度 / 预览 / 解析 |",
  "|---|---:|---|",
  ...sampleRows.map((row) =>
    `| ${row.name} | ${row.found} | ${row.entries.map((entry) => `\`${entry.id}\` · ${entry.layer} · ${entry.visibility} · ${entry.previewCapability} · ${entry.parseStatus} · ${entry.props} Props`).join("<br>") || "未找到"} |`),
  "",
  "## 未解析",
  "",
  unresolved.length === 0
    ? "无。"
    : unresolved.map((item) => `- \`${item.id}\`：${item.reason ?? item.parseStatus}`).join("\n"),
  "",
  "## 样式资产",
  "",
  "| 资产 | 选择器 | 变体 | 尺寸 |",
  "|---|---|---:|---:|",
  ...manifest.styleAssets.map((item) => `| ${item.name} | \`${item.selector}\` | ${item.variants?.length ?? 0} | ${item.sizes?.length ?? 0} |`),
  "",
];
writeFileSync(resolve(OUT_DIR, "coverage.md"), lines.join("\n"), "utf8");

console.log(JSON.stringify({
  counts: result.scan,
  coverage: result.coverage,
  byPreview,
  byLayer,
  byVisibility,
  byParse,
  sampleFound: sampleRows.map((row) => `${row.name}:${row.found}`),
}, null, 2));
