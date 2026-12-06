const RESOURCE_DIR = /^(scripts|references|prompts|assets|templates|examples)\//i;

/** 只确认包内词法边界；文件存在性由安装目录索引核实。 */
export function skillPackagePath(raw: string, fromLink: boolean): string | null {
  let path = raw.trim();
  for (let count = 0; count < 3; count++) {
    try {
      const decoded = decodeURIComponent(path);
      if (decoded === path) break;
      path = decoded.trim();
    } catch { return null; }
  }
  if (/%[\da-f]{2}/i.test(path) || /[:\x00-\x1f\x7f]/.test(path) || /^[\\/]/.test(path)) return null;
  path = path.split(/[?#]/, 1)[0].replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  if (!path || /^[~$]/.test(path) || /[<>|*$"'`{}()[\],;]/.test(path) || (!fromLink && /\s/.test(path))) return null;
  if (path.split("/").some(part => !part || /^\.+$/.test(part) || part !== part.trim())) return null;
  if (!/\.[a-z\d]{1,12}$/i.test(path)) return null;
  if (!fromLink && !RESOURCE_DIR.test(path)) return null;
  return path;
}

export function resolveSkillResourcePath(rawHref: string): string | null {
  return skillPackagePath(rawHref, true);
}

export function resolveSkillDocumentLink(rawHref: string, sourcePath: string): string | null {
  const target = resolveSkillResourcePath(rawHref);
  const source = resolveSkillResourcePath(sourcePath);
  if (!target || !source) return null;
  const slash = source.lastIndexOf("/");
  return resolveSkillResourcePath(slash < 0 ? target : source.slice(0, slash + 1) + target);
}
