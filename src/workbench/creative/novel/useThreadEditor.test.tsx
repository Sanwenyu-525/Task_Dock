/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelStoryThreadSave:vi.fn(),novelStoryThreadLinksSet:vi.fn(),novelStoryThreadDelete:vi.fn(),novelStoryThreadDeleteImpact:vi.fn() }));
vi.mock("./ipc", () => api);
import { useThreadEditor } from "./useThreadEditor";
import type { NovelStoryThread } from "./arcsThreads";
import type { ThreadDataState } from "./useThreadData";
import { activeModuleGuard } from "../../../lib/moduleGuard";

const thread:NovelStoryThread={id:"t1",projectId:"p1",threadKind:"clue",title:"钥匙",description:"旧稿",status:"planned",importance:3,
  expectedPayoff:"",actualPayoff:"",createdAt:"2026-12-01",updatedAt:"2026-12-01",revision:1};
function data(overrides:Partial<ThreadDataState>={}):ThreadDataState {
  return {threads:[thread],links:[],statusHistory:[],warnings:[],chapters:[],scenes:[],events:[],plotlines:[],outlineNodes:[],
    loaded:true,loading:false,snapshotVersion:1,loadError:null,refsLoading:false,
    refErrors:{chapters:null,scenes:null,timeline:null,storyPlanning:null},reload:vi.fn().mockResolvedValue(undefined),
    reloadCore:vi.fn().mockResolvedValue(undefined),reloadRefs:vi.fn().mockResolvedValue(undefined),...overrides};
}
const draftLink={role:"setup" as const,targetType:"chapter" as const,targetId:"ch1",note:"待保存关联"};
const savedLink={...draftLink,id:"l1",projectId:"p1",threadId:"t1",targetName:"第一章",invalid:false,createdAt:"2026-12-01"};
function deferred<T>() {let resolve!:(value:T)=>void;const promise=new Promise<T>((r)=>{resolve=r;});return {promise,resolve};}
const notice=vi.fn();
function hook(current=data()) {
  return renderHook(({project="p1",archived=false,current})=>useThreadEditor({projectId:project,archived,onNotice:notice},current,current.threads),
    {initialProps:{project:"p1",archived:false,current}});
}
beforeEach(()=>{vi.resetAllMocks();});
afterEach(cleanup);

describe("故事线编辑基线",()=>{
  it("外部刷新保留草稿和原版本，显式放弃后才绑定新版本",async()=>{
    const initial=data(); const h=hook(initial);
    act(()=>h.result.current.setDraft({...h.result.current.draft,title:"本地草稿"}));
    const latest=data({threads:[{...thread,title:"CLI 新稿",revision:2}],snapshotVersion:2});
    h.rerender({project:"p1",archived:false,current:latest});
    expect(h.result.current.draft.title).toBe("本地草稿");
    api.novelStoryThreadSave.mockRejectedValueOnce(new Error("版本冲突"));
    await act(()=>h.result.current.saveThread());
    expect(api.novelStoryThreadSave).toHaveBeenLastCalledWith("p1",expect.objectContaining({title:"本地草稿"}),"t1",1);
    expect(h.result.current.draft.title).toBe("本地草稿");
    expect(h.result.current.saveError).toBe("版本冲突");
    expect(activeModuleGuard()?.isDirty()).toBe(true);
    act(()=>h.result.current.discard());
    expect(h.result.current.draft.title).toBe("CLI 新稿");
    api.novelStoryThreadSave.mockResolvedValue({...thread,title:"CLI 新稿",revision:3});
    await act(()=>h.result.current.saveThread());
    expect(api.novelStoryThreadSave).toHaveBeenLastCalledWith("p1",expect.anything(),"t1",2);
  });
  it("保存条目保留关联草稿，下一次保存关联使用自己成功写入后的版本",async()=>{
    const h=hook();
    act(()=>{h.result.current.setDraft({...h.result.current.draft,title:"正文修改"});h.result.current.setLinks([draftLink]);});
    api.novelStoryThreadSave.mockResolvedValue({...thread,title:"正文修改",revision:2});
    await act(()=>h.result.current.saveThread());
    expect(h.result.current.links).toEqual([draftLink]);
    expect(h.result.current.dirty).toBe(true);
    api.novelStoryThreadLinksSet.mockResolvedValue([savedLink]);
    await act(()=>h.result.current.saveLinks());
    expect(api.novelStoryThreadLinksSet).toHaveBeenCalledWith("p1","t1",[draftLink],2);
    expect(h.result.current.draft.title).toBe("正文修改");
    expect(h.result.current.dirty).toBe(false);
  });
  it("保存关联保留正文草稿，不把稍后外部版本静默绑定给旧正文",async()=>{
    const h=hook();
    act(()=>{h.result.current.setDraft({...h.result.current.draft,title:"未提交正文"});h.result.current.setLinks([draftLink]);});
    api.novelStoryThreadLinksSet.mockResolvedValue([savedLink]);
    await act(()=>h.result.current.saveLinks());
    const latest=data({threads:[{...thread,title:"CLI 更新",revision:3}],links:[savedLink],snapshotVersion:2});
    h.rerender({project:"p1",archived:false,current:latest});
    expect(h.result.current.draft.title).toBe("未提交正文");
    api.novelStoryThreadSave.mockRejectedValue(new Error("冲突"));
    await act(()=>h.result.current.saveThread());
    expect(api.novelStoryThreadSave).toHaveBeenCalledWith("p1",expect.objectContaining({title:"未提交正文"}),"t1",2);
  });
  it("外部删除保留可复制草稿并阻止再写，放弃后退出失效条目",async()=>{
    const h=hook();
    act(()=>h.result.current.setDraft({...h.result.current.draft,title:"保留内容"}));
    h.rerender({project:"p1",archived:false,current:data({threads:[],snapshotVersion:2})});
    expect(h.result.current.missing).toBe(true);
    expect(h.result.current.selected?.id).toBe("t1");
    expect(h.result.current.draft.title).toBe("保留内容");
    await act(()=>h.result.current.saveThread());
    expect(api.novelStoryThreadSave).not.toHaveBeenCalled();
    act(()=>h.result.current.discard());
    expect(h.result.current.selected).toBeNull();
    expect(h.result.current.dirty).toBe(false);
  });
  it("归档仍保护草稿；同轮重复点击只提交一次；卸载后不通知或刷新",async()=>{
    const current=data();const h=hook(current);
    act(()=>h.result.current.setDraft({...h.result.current.draft,title:"草稿"}));
    h.rerender({project:"p1",archived:true,current});
    expect(activeModuleGuard()?.isDirty()).toBe(true);
    await act(()=>h.result.current.saveThread());
    expect(api.novelStoryThreadSave).not.toHaveBeenCalled();
    h.rerender({project:"p1",archived:false,current});
    const pending=deferred<NovelStoryThread>();api.novelStoryThreadSave.mockReturnValue(pending.promise);
    let first!:Promise<void>;let second!:Promise<void>;
    act(()=>{first=h.result.current.saveThread();second=h.result.current.saveThread();});
    expect(api.novelStoryThreadSave).toHaveBeenCalledTimes(1);
    h.unmount();
    await act(async()=>{pending.resolve({...thread,revision:2});await Promise.all([first,second]);});
    expect(notice).not.toHaveBeenCalled();expect(current.reload).not.toHaveBeenCalled();
  });
  it("同步提交票据阻止同一轮尚未渲染的条目导航与新建",async()=>{
    const second={...thread,id:"t2",title:"第二条"};
    const h=hook(data({threads:[thread,second]}));
    const pending=deferred<NovelStoryThread>();api.novelStoryThreadSave.mockReturnValue(pending.promise);
    let saving!:Promise<void>;
    act(()=>{
      const editor=h.result.current;
      saving=editor.saveThread(); // 当前无脏稿，下面必须由同步写票据拦住，而不只是 dirty。
      expect(editor.selectThread(second)).toBe(false);
      editor.startCreate(); editor.clearSelection();
    });
    expect(h.result.current.selectedId).toBe(thread.id);
    expect(h.result.current.creating).toBe(false);
    expect(h.result.current.saving).toBe(true);
    await act(async()=>{pending.resolve({...thread,revision:2});await saving;});
    act(()=>{expect(h.result.current.selectThread(second)).toBe(true);});
    expect(h.result.current.selectedId).toBe(second.id);
  });
  it("项目 A 到 B 再回 A 后，旧处理器仍不能提交",async()=>{
    const h=hook(); const old=h.result.current.saveThread;
    h.rerender({project:"p2",archived:false,current:data({threads:[],snapshotVersion:1})});
    h.rerender({project:"p1",archived:false,current:data()});
    await act(()=>old());
    expect(api.novelStoryThreadSave).not.toHaveBeenCalled();
  });
  it("创建版条目不能接受关联写入后的新版预览，补读后才可确认",async()=>{
    const initial=data();const h=hook(initial);
    const preview={projectId:"p1",target:{id:"t1",title:"钥匙",revision:2},impact:{links:1,statusHistory:1},previewHash:"latest-impact"};
    api.novelStoryThreadDeleteImpact.mockResolvedValue(preview);
    await act(()=>h.result.current.askDelete(thread));
    expect(h.result.current.deleteTarget).toBeNull();
    expect(h.result.current.saveError).toContain("未取得当前线索的删除影响");
    expect(initial.reloadCore).toHaveBeenCalledTimes(1);
    expect(api.novelStoryThreadDelete).not.toHaveBeenCalled();
    const latest=data({threads:[{...thread,revision:2}],links:[savedLink],snapshotVersion:2});
    h.rerender({project:"p1",archived:false,current:latest});
    expect(h.result.current.links).toEqual([draftLink]);
    await act(()=>h.result.current.askDelete(h.result.current.selected!));
    expect(h.result.current.deleteTarget).toEqual(preview);
  });
  it("同版本等价快照回读保留线索删除确认及原始指纹",async()=>{
    const latestThread={...thread,revision:2};
    const h=hook(data({threads:[latestThread],links:[savedLink]}));
    const preview={projectId:"p1",target:{id:"t1",title:"钥匙",revision:2},impact:{links:1,statusHistory:1},previewHash:"confirmed-impact"};
    api.novelStoryThreadDeleteImpact.mockResolvedValue(preview);
    await act(()=>h.result.current.askDelete(latestThread));
    const confirmed=h.result.current.deleteTarget;
    h.rerender({project:"p1",archived:false,current:data({threads:[{...latestThread}],links:[{...savedLink}],snapshotVersion:2})});
    expect(h.result.current.deleteTarget).toBe(confirmed);
    expect(api.novelStoryThreadDeleteImpact).toHaveBeenCalledTimes(1);
    api.novelStoryThreadDelete.mockResolvedValue({ok:true});
    await act(()=>h.result.current.deleteThread());
    expect(api.novelStoryThreadDelete).toHaveBeenCalledExactlyOnceWith("p1","t1",2,"confirmed-impact");
  });
});
