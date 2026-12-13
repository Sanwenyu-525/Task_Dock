//! 扩展名与代码块语言标识 → 高亮语言。未知一律归 `plain`（不猜、不乱染色）。

import type { HighlightLanguage } from "./codeHighlightTypes";

const LANG_BY_EXT: Record<string, HighlightLanguage> = {
  ts: "ts",
  tsx: "ts",
  mts: "ts",
  cts: "ts",
  js: "js",
  mjs: "js",
  cjs: "js",
  jsx: "js",
  py: "python",
  pyw: "python",
  rs: "rust",
  json: "json",
  jsonc: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  ini: "ini",
  cfg: "ini",
  conf: "ini",
  css: "css",
  scss: "css",
  less: "css",
  html: "html",
  htm: "html",
  vue: "html",
  svelte: "html",
  xml: "xml",
  svg: "xml",
  sql: "sql",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  bat: "shell",
  cmd: "shell",
  ps1: "powershell",
  psm1: "powershell",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  java: "java",
  kt: "java",
  go: "go",
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
};

function lookupLanguage(table: Record<string, HighlightLanguage>, key: string): HighlightLanguage | undefined {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

/** 扩展名 → 高亮语言。未知扩展名归 `plain`（不猜、不乱染色）。 */
export function highlightLanguageOf(ext: string): HighlightLanguage {
  return lookupLanguage(LANG_BY_EXT, ext.toLowerCase()) ?? "plain";
}

const LANG_BY_NAME: Record<string, HighlightLanguage> = {
  ts: "ts",
  typescript: "ts",
  tsx: "ts",
  js: "js",
  javascript: "js",
  jsx: "js",
  node: "js",
  py: "python",
  python: "python",
  python3: "python",
  rs: "rust",
  rust: "rust",
  json: "json",
  jsonc: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  ini: "ini",
  css: "css",
  scss: "css",
  less: "css",
  html: "html",
  htm: "html",
  xml: "xml",
  svg: "xml",
  sql: "sql",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  shell: "shell",
  console: "shell",
  bat: "shell",
  cmd: "shell",
  ps1: "powershell",
  powershell: "powershell",
  pwsh: "powershell",
  c: "c",
  h: "c",
  cpp: "cpp",
  "c++": "cpp",
  java: "java",
  kotlin: "java",
  go: "go",
  golang: "go",
  md: "markdown",
  markdown: "markdown",
};

/** 代码块语言标识（```ts）→ 高亮语言；未知语言返回 `plain`。 */
export function highlightLanguageOfName(name: string): HighlightLanguage {
  const key = name.trim().toLowerCase();
  if (!key) return "plain";
  return lookupLanguage(LANG_BY_NAME, key) ?? lookupLanguage(LANG_BY_EXT, key) ?? "plain";
}
