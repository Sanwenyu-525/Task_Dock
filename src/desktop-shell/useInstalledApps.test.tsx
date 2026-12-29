/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopShellApp } from "../lib/bridge";

const read = vi.hoisted(() => vi.fn());
vi.mock("../lib/bridge", async (importOriginal) => ({
  ...await importOriginal<typeof import("../lib/bridge")>(),
  desktopShellInstalledApps: read,
}));
import { useInstalledApps } from "./useInstalledApps";

function app(id: string): DesktopShellApp {
  return { target_id: "installed:"+id, display_name:id, category:"工具", favorite:false,
    search_keys:[id], last_used_at:null, use_count:0, running:false, is_foreground:false };
}
function deferred() {
  let resolve!: (apps: DesktopShellApp[]) => void;
  let reject!: (error: Error) => void;
  const promise=new Promise<DesktopShellApp[]>((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}

beforeEach(()=>read.mockReset());
afterEach(cleanup);

describe("安装索引最近有效回读", () => {
  it("旧成功不清当前读取失败或替换最后确认的清单，显式新读才恢复", async () => {
    const initial=[app("已确认")], older=deferred(), latest=deferred(), recovered=[app("恢复")];
    read.mockResolvedValueOnce(initial).mockImplementationOnce(()=>older.promise).mockImplementationOnce(()=>latest.promise)
      .mockResolvedValueOnce(recovered);
    const hook=renderHook(useInstalledApps);
    await waitFor(()=>expect(hook.result.current.apps).toEqual(initial));
    act(()=>{void hook.result.current.refresh();void hook.result.current.refresh();});
    await act(async()=>latest.reject(new Error("当前失败")));
    expect(hook.result.current.apps).toEqual(initial);
    expect(hook.result.current.error).toContain("当前失败");
    await act(async()=>older.resolve([app("旧")]));
    expect({apps:hook.result.current.apps,error:hook.result.current.error}).toEqual({apps:initial,error:"Error: 当前失败"});
    await act(async()=>{await hook.result.current.refresh();});
    expect(hook.result.current.apps).toEqual(recovered);
    expect(hook.result.current.error).toBeNull();
  });

  it("卸载后的旧refresh引用不能再触发扫描，旧结果不影响重新挂载", async () => {
    const a=deferred();
    read.mockImplementationOnce(()=>a.promise).mockResolvedValue([app("新会话")]);
    const first=renderHook(useInstalledApps);
    await waitFor(()=>expect(read).toHaveBeenCalledTimes(1));
    const obsolete=first.result.current.refresh;
    first.unmount();
    const second=renderHook(useInstalledApps);
    await waitFor(()=>expect(second.result.current.apps).toEqual([app("新会话")]));
    const calls=read.mock.calls.length;
    await act(async()=>{await obsolete();a.resolve([app("旧会话")]);});
    expect(read).toHaveBeenCalledTimes(calls);
    expect(second.result.current.apps).toEqual([app("新会话")]);
  });

  it("非数组或空错误不得冒充已确认空列表，真实空回读才成功", async () => {
    read.mockResolvedValueOnce(null).mockRejectedValueOnce("").mockResolvedValueOnce([]);
    const hook=renderHook(useInstalledApps);
    await waitFor(()=>expect(hook.result.current.loading).toBe(false));
    expect(hook.result.current.error).toContain("Invalid installed app index");
    await act(async()=>{await hook.result.current.refresh();});
    expect(hook.result.current.error).toBeTruthy();
    await act(async()=>{await hook.result.current.refresh();});
    expect(hook.result.current.error).toBeNull();
    expect(hook.result.current.apps).toEqual([]);
  });

});
