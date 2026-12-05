/** Windows path-to-text intents. No filesystem access and no clipboard side effects. */
export type PathCopyIntent = "name" | "parent" | "relative";
export type PathCopyBlock = "empty" | "invalid-path" | "no-name" | "no-parent" | "different-root";
export type PathCopyResult = { text: string } | { reason: PathCopyBlock };

type WindowsPath = { root: string; parts: string[] };

/** Only conventional absolute paths: verbatim/device namespaces have different dot semantics. */
function splitWindowsAbsolute(raw: string): WindowsPath | null {
  if (/[\u0000-\u001f]/.test(raw)) return null;
  const path = raw.replace(/\//g, "\\");
  const drive = /^([a-z]:)\\(.*)$/i.exec(path);
  const unc = /^\\\\([^\\]+)\\([^\\]+)(?:\\(.*))?$/.exec(path);
  let root: string;
  let tail: string;
  if (drive) {
    root = drive[1] + "\\";
    tail = drive[2];
  } else if (unc && [unc[1], unc[2]].every((part) => part !== "." && part !== ".." && !/[:?*"<>|]/.test(part))) {
    root = "\\\\" + unc[1] + "\\" + unc[2];
    tail = unc[3] ?? "";
  } else {
    return null;
  }
  const parts: string[] = [];
  for (const part of tail.split(/\\+/)) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else {
      if (/[:?*"<>|]/.test(part)) return null;
      parts.push(part);
    }
  }
  return { root, parts };
}

/** Every selected entry produces exactly one line, or the entire action is unavailable. */
export function pathCopyText(intent: PathCopyIntent, paths: readonly string[], paneDirectory: string): PathCopyResult {
  if (!paths.length) return { reason: "empty" };
  const base = intent === "relative" ? splitWindowsAbsolute(paneDirectory) : null;
  if (intent === "relative" && !base) return { reason: "invalid-path" };

  const lines: string[] = [];
  for (const path of paths) {
    const target = splitWindowsAbsolute(path);
    if (!target) return { reason: "invalid-path" };
    if (intent === "name") {
      const name = target.parts.at(-1);
      if (name === undefined) return { reason: "no-name" };
      lines.push(name);
    } else if (intent === "parent") {
      if (!target.parts.length) return { reason: "no-parent" };
      const parent = target.parts.slice(0, -1).join("\\");
      const separator = parent && !target.root.endsWith("\\") ? "\\" : "";
      lines.push(target.root + separator + parent);
    } else if (base) {
      if (target.root.toLowerCase() !== base.root.toLowerCase()) return { reason: "different-root" };
      let common = 0;
      while (common < base.parts.length && common < target.parts.length &&
             base.parts[common].toLowerCase() === target.parts[common].toLowerCase()) {
        common++;
      }
      const up = Array<string>(base.parts.length - common).fill("..");
      lines.push([...up, ...target.parts.slice(common)].join("\\") || ".");
    }
  }
  return { text: lines.join("\r\n") };
}
