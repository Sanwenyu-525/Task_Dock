import type { FsVolumeSnapshot } from "../../lib/contracts/models/file-workspace";

/** Only filesystem paths that the picker can navigate. Do not treat drive-relative
 *  strings, device paths or Volume GUID handles as an openable mount. */
function windowsPathKey(raw: string): string | null {
  let path = raw.replace(/\//g, "\\");
  if (/^\\\\\?\\unc\\/i.test(path)) path = "\\\\" + path.slice(8);
  else if (/^\\\\\?\\[a-z]:\\/i.test(path)) path = path.slice(4);

  const drive = /^[a-z]:\\/i.test(path);
  if (!drive) {
    if (!path.startsWith("\\\\")) return null;
    const [server, share] = path.slice(2).split("\\");
    if (!server || !share || server === "?" || server === ".") return null;
  }
  const parts = path.split("\\");
  if (parts.some((part) => part === "." || part === "..")) return null;
  return path.replace(/\\+$/, "").toLowerCase();
}

function driveRoot(letter: string): string | null {
  return /^[a-z]:$/i.test(letter) ? letter.toUpperCase() + "\\" : null;
}

/** Preserve backend mount order and include reported drive aliases as fallbacks. */
export function browseableMounts(volume: FsVolumeSnapshot): string[] {
  const paths = [...volume.mountPaths];
  for (const letter of volume.driveLetters) {
    const root = driveRoot(letter);
    if (root) paths.push(root);
  }
  const seen = new Set<string>();
  return paths.filter((path) => {
    const key = windowsPathKey(path);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function mountDisplayName(mount: string): string {
  const key = windowsPathKey(mount);
  return key && /^[a-z]:$/i.test(key) ? key.toUpperCase() : mount;
}

/** A mounted folder is not a drive root: its Shell properties describe the folder. */
export function nativeDriveRoot(volume: FsVolumeSnapshot): string | null {
  for (const mount of browseableMounts(volume)) {
    const key = windowsPathKey(mount);
    if (key && /^[a-z]:$/i.test(key)) return key.toUpperCase() + "\\";
  }
  return null;
}

/** Stable remote identity shown for explicit disconnect confirmation. */
export function remoteVolumeUnc(volume: FsVolumeSnapshot): string | null {
  if (volume.driveType !== "remote" || volume.identityKind !== "remote_unc") return null;
  const prefix = "remote:unc:";
  const unc = volume.id.startsWith(prefix) ? volume.id.slice(prefix.length) : "";
  return unc.startsWith("\\\\") && windowsPathKey(unc) ? unc : null;
}

/** Data comes from the already loaded catalog; no extra IPC or guessed mount. */
export function knownFolderVolume(
  folderPath: string,
  volumes: readonly FsVolumeSnapshot[],
): { volume: FsVolumeSnapshot; mount: string } | null {
  const folder = windowsPathKey(folderPath);
  if (!folder) return null;
  let match: { volume: FsVolumeSnapshot; mount: string } | null = null;
  let matchedLength = -1;
  let ambiguous = false;
  for (const volume of volumes) {
    for (const mount of browseableMounts(volume)) {
      const key = windowsPathKey(mount)!;
      if (folder !== key && !folder.startsWith(key + "\\")) continue;
      if (key.length > matchedLength) {
        match = { volume, mount };
        matchedLength = key.length;
        ambiguous = false;
      } else if (key.length === matchedLength && match?.volume.id !== volume.id) {
        ambiguous = true;
      }
    }
  }
  return ambiguous ? null : match;
}
