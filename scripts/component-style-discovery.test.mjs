import { test } from "node:test";
import assert from "node:assert/strict";
import { attachAnimationDependencies, parseCssAssets } from "./component-style-discovery.mjs";
import { normalizeGeneratedDate, renderManifestOutputs } from "./component-manifest-output.mjs";

test("规则保留 theme/media/局部选择器和真实声明范围", () => {
  const text = '@layer ui {\n[data-theme="dark"] .card { --tone: #fff; color: var(--tone); }\n@media (max-width: 40rem) { .card:hover { color: red; } }\n}';
  const result = parseCssAssets("src/components/files/card.css", text);
  assert.equal(result.rules.length, 2);
  assert.equal(result.rules[0].scope, "module");
  assert.deepEqual(result.rules[1].context, ["@layer ui", "@media (max-width: 40rem)"]);
  assert.match(result.rules[1].declarations, /color: red/);
  assert.equal(result.rules[1].lineStart, 3);
  assert.equal(result.tokens[0].selector, '@layer ui → [data-theme="dark"] .card');
  assert.equal(result.tokens[0].value, "#fff");
  assert.equal(parseCssAssets("src/styles-tokens.css", ":root { --tone: blue; }").tokens[0].scope, "global");
});

test("紧凑清单保留独立规则且只忽略生成日期", () => {
  const css = parseCssAssets("src/styles.css", ".row { display: flex; }");
  const manifest = { meta: { generatedAt: "2026-12-05", sourceHash: "abc" }, components: [], assets: [], hooks: [], tokens: [], styleAssets: css.rules };
  const first = renderManifestOutputs(manifest);
  const second = renderManifestOutputs({ ...manifest, meta: { ...manifest.meta, generatedAt: "2026-12-06" } });
  assert.equal(normalizeGeneratedDate(first.manifest), normalizeGeneratedDate(second.manifest));
  assert.notEqual(normalizeGeneratedDate(first.manifest), normalizeGeneratedDate(renderManifestOutputs({ ...manifest, meta: { ...manifest.meta, sourceHash: "changed" } }).manifest));
  assert.equal(first.shards.length, 64);
  assert.ok(first.shards.some((shard) => shard.text.includes("display: flex")));
  assert.ok(!first.catalog.includes("display: flex"));
});

test("静态动画名携带完整步进和原始条件，详情编码无损但初始目录不含依赖正文", async () => {
  const css = parseCssAssets("src/styles.css", '@layer ui { @media (prefers-reduced-motion: no-preference) { @keyframes ui-pop-in { from { opacity: 0; transform: translateY(var(--offset)); } to { opacity: 1; } } .ui-overlay { animation: ui-pop-in var(--duration) ease; } } }');
  const rule = css.rules.find(rule => rule.selector === ".ui-overlay");
  assert.equal(rule.keyframes.length, 1);
  assert.match(rule.keyframes[0].css, /^@layer ui \{\n@media \(prefers-reduced-motion: no-preference\) \{\n@keyframes ui-pop-in/);
  assert.match(rule.keyframes[0].css, /translateY\(var\(--offset\)\)/);
  assert.equal(rule.unresolvedAnimations, undefined);
  const manifest = { meta: {}, assets: [], hooks: [], tokens: [], styleAssets: [rule] };
  const output = renderManifestOutputs(manifest);
  assert(!output.catalog.includes("translateY"));
  assert(!output.catalog.includes("keyframes"));
  const shard = output.shards.find(shard => shard.text.includes("translateY"));
  assert(shard);
  const payload = shard.text.match(/JSON\.parse\(("(?:[^"\\]|\\.)*")\)/)[1];
  const packed = JSON.parse(JSON.parse(payload));
  const { readFileSync } = await import("node:fs");
  const { default: ts } = await import("typescript");
  const codec = readFileSync(new URL("../src/lib/componentLibrary/manifestCodec.ts", import.meta.url), "utf8");
  const javascript = ts.transpileModule(codec, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const { decodeBuiltinDetails } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);
  assert.deepEqual(decodeBuiltinDetails(packed).styleAssets[0].keyframes, rule.keyframes);
});

test("跨文件唯一动画可以关联，同名多来源、同名不同条件和动态动画保留缺口", () => {
  const consumer = parseCssAssets("src/components/card.css", ".card { animation: pop 100ms, spin 1s linear; } .dynamic { animation: var(--motion); }");
  const frames = parseCssAssets("src/styles.css", "@keyframes pop { to { opacity: 1; } } @keyframes spin { to { rotate: 1turn; } }");
  let resolved = attachAnimationDependencies(consumer.rules, frames.keyframes, consumer.animations);
  assert.deepEqual(resolved[0].keyframes.map(frame => frame.name), ["pop", "spin"]);
  assert.match(resolved[1].unresolvedAnimations[0], /动态/);
  const duplicate = parseCssAssets("src/other.css", "@media (min-width: 30rem) { @keyframes pop { to { opacity: .5; } } }");
  resolved = attachAnimationDependencies(consumer.rules, [...frames.keyframes, ...duplicate.keyframes], consumer.animations);
  assert.deepEqual(resolved[0].keyframes.map(frame => frame.name), ["spin"]);
  assert.match(resolved[0].unresolvedAnimations[0], /pop.*多个定义或条件/);
  assert.match(consumer.rules[0].unresolvedAnimations.join(" "), /未登记 @keyframes/);
  const none = parseCssAssets("src/still.css", ".still { animation: none; }");
  assert.deepEqual(none.rules[0].keyframes, []);
  assert.equal(none.rules[0].unresolvedAnimations, undefined);
});
