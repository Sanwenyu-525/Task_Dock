//! 仅在已授权的虚拟文件集中建立语义图；不访问文件系统、不加载用户模块。
import type { ScanFilePayload } from "./ipc";
export type TsModule = typeof import("typescript");
export type TsNode = import("typescript").Node;

export function isExcludedPath(path: string): boolean {
  return /\.(test|spec|stories)\.(tsx?|jsx?)$/.test(path)
    || /(^|\/)(__tests__|__mocks__|mocks?|fixtures?)(\/|$)/.test(path)
    || /component-library\/preview\//.test(path)
    || /\/(previewFixtures|previewHarness|previewRegistry)\.[^/]+$/.test(path);
}
export function isSource(path: string): boolean {
  return /\.(tsx?|jsx?)$/.test(path) && !path.endsWith(".d.ts") && !isExcludedPath(path);
}
export function virtualPath(path: string): string {
  return `/project/${path.replace(/\\/g, "/").replace(/^\/+/, "")}`;
}

export function buildScanProgram(ts: TsModule, files: ScanFilePayload[], cache: Map<string, import("typescript").SourceFile>) {
  const contents = new Map(files.map((file) => [virtualPath(file.relativePath), file]));
  const directories = new Set<string>(["/", "/project"]);
  for (const path of contents.keys()) {
    const segments = path.split("/");
    while (segments.length > 1) { segments.pop(); directories.add(segments.join("/") || "/"); }
  }
  const readFile = (path: string) => contents.get(path.replace(/\\/g, "/"))?.content;
  const fileExists = (path: string) => contents.has(path.replace(/\\/g, "/"));
  const diagnostics: string[] = [];
  let configured: import("typescript").CompilerOptions = {};
  const configPath = contents.has("/project/tsconfig.json") ? "/project/tsconfig.json" : "/project/jsconfig.json";
  if (contents.has(configPath)) {
    const parsed = ts.readConfigFile(configPath, readFile);
    if (parsed.error) diagnostics.push(ts.flattenDiagnosticMessageText(parsed.error.messageText, " "));
    else {
      if (Array.isArray(parsed.config.references) && parsed.config.references.length) {
        diagnostics.push("项目使用 tsconfig references；当前扫描仅按所选根配置建立语义图，子项目独立配置仍需核对");
      }
      const config = ts.parseJsonConfigFileContent(parsed.config, {
        useCaseSensitiveFileNames: true, fileExists, readFile,
        readDirectory: () => [...contents.keys()].filter((path) => /\.(tsx?|jsx?)$/.test(path)),
      }, "/project", undefined, configPath);
      configured = config.options;
      diagnostics.push(...config.errors.filter((item) => item.code !== 18002 && item.code !== 18003)
        .map((item) => ts.flattenDiagnosticMessageText(item.messageText, " ")));
    }
  }
  const options: import("typescript").CompilerOptions = {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.ReactJSX,
    allowJs: true, strict: false, ...configured, noEmit: true, skipLibCheck: true, noLib: true,
  };
  let reused = 0;
  const keys = new Set([...contents].map(([path, file]) => `${path}@${file.contentHash}`));
  for (const key of cache.keys()) if (!keys.has(key)) cache.delete(key);
  const host: import("typescript").CompilerHost = {
    fileExists, readFile, directoryExists: (path) => directories.has(path),
    getDirectories: () => [],
    getSourceFile: (path) => {
      const file = contents.get(path);
      if (!file) return undefined;
      const key = `${path}@${file.contentHash}`;
      const cached = cache.get(key);
      if (cached) { reused++; return cached; }
      const kind = /\.[jt]sx$/.test(path) ? ts.ScriptKind.TSX : path.endsWith(".js") ? ts.ScriptKind.JS : ts.ScriptKind.TS;
      const source = ts.createSourceFile(path, file.content, ts.ScriptTarget.Latest, true, kind);
      cache.set(key, source);
      return source;
    },
    writeFile: () => undefined, getDefaultLibFileName: () => "lib.d.ts",
    getCurrentDirectory: () => "/project", getCanonicalFileName: (path) => path,
    useCaseSensitiveFileNames: () => true, getNewLine: () => "\n",
  };
  const program = ts.createProgram({ rootNames: files.filter((file) => isSource(file.relativePath)).map((file) => virtualPath(file.relativePath)), options, host });
  return { program, checker: program.getTypeChecker(), reused, diagnostics, host };
}
