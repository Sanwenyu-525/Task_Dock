import { describe, expect, it } from "vitest";
import type { FsVolumeSnapshot } from "../../lib/contracts/models/file-workspace";
import { browseableMounts, knownFolderVolume, mountDisplayName } from "./folderLocationVolumes";

function volume(id: string, mountPaths: string[], driveLetters: string[] = []): FsVolumeSnapshot {
  return {
    id, mountPaths, driveLetters, label: null, fileSystem: null, driveType: "fixed",
    status: "ready", totalBytes: null, availableBytes: null,
    capabilities: { canRead: true, canWrite: null, canEject: null, isRemovable: false, isRemote: false },
    capturedAt: 10, stale: false,
  };
}

describe("目录所属卷：安全挂载点匹配", () => {
  it("从任一挂载点或盘符别名匹配，最长挂载点胜出，按路径分量比较", () => {
    const boot = volume("root", ["D:\\"], ["D:"]);
    const nested = volume("nested", ["d:\\Novel\\Data\\", "E:\\Projects\\"], ["F:"]);
    const deeper = volume("deeper", ["d:\\Novel\\Data\\Archive\\"]);
    const catalog = [deeper, boot, nested];
    expect(knownFolderVolume("D:\\NOVEL\\DATA", catalog)?.volume).toBe(nested);
    expect(knownFolderVolume("D:/Novel/Data/Archive/New", catalog)?.volume).toBe(deeper);
    expect(knownFolderVolume("D:\\Novel\\Database", catalog)?.volume).toBe(boot);
    expect(knownFolderVolume("E:\\Projects\\Writing", catalog)?.volume).toBe(nested);
    expect(knownFolderVolume("F:\\Pictures", catalog)?.mount).toBe("F:\\");
  });

  it("识别 UNC 和扩展路径的等价根；不猜测未公布的网络映射", () => {
    const local = volume("local", ["C:\\"]);
    const remote = volume("remote", ["\\\\Server\\Share\\Books\\"]);
    const mapped = volume("remote:unc:\\\\mapped\\share", ["Z:\\"]);
    expect(knownFolderVolume("\\\\?\\C:\\Users\\Here", [local])?.volume).toBe(local);
    expect(knownFolderVolume("\\\\?\\UNC\\server\\share\\Books\\Article", [remote])?.volume).toBe(remote);
    expect(knownFolderVolume("\\\\server\\share\\Bookshelf", [remote])).toBeNull();
    expect(knownFolderVolume("\\\\mapped\\share\\Same", [mapped])).toBeNull();
    expect(mountDisplayName("\\\\?\\c:\\")).toBe("C:");
  });

  it("不把相对路径、设备路径或未归一化父级当成有效导航挂载点", () => {
    const odd = volume("odd", [
      "D:", "D:relative", "\\\\?\\Volume{abc}\\", "\\\\.\\PhysicalDrive0",
      "\\\\server", "D:\\path\\..\\other", "D:\\", "d:/",
    ], ["E:", "not-a-drive"]);
    expect(browseableMounts(odd)).toEqual(["D:\\", "E:\\"]);
    expect(knownFolderVolume("D:relative", [odd])).toBeNull();
    expect(knownFolderVolume("D:\\..\\relative", [odd])).toBeNull();
  });

  it("相同精度的跨卷冲突不冒充已定位到唯一卷", () => {
    const first = volume("old", ["Z:\\"]);
    const second = volume("new", [], ["Z:"]);
    expect(knownFolderVolume("z:\\Folder", [first, second])).toBeNull();
  });
});
