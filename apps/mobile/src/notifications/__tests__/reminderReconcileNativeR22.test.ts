// Actual reminderEngine + reminders + SQLite; only Expo notification/native APIs
// are replaced by an isolated stable-ID map. This never invokes Android or sends
// a real notification.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDatabase, openDatabase } from "../../db/database";
import { listReminderSchedules } from "../../db/reminderSchedule";
import { createTask, updateTask } from "../../db/tasks";
import { clearTaskReminder, MAX_SCHEDULED_REMINDERS, rebuildAllReminders, rescheduleAllReminders } from "../reminderEngine";
import { cancelReminder, reminderId, scheduleReminder } from "../reminders";

const native=vi.hoisted(()=>{
  const requests=new Map<string,{title:string;at:number;data?:Record<string,unknown>}>();
  const rejectSchedule=new Set<string>();
  const rejectAfterStore=new Set<string>();
  const rejectCancel=new Set<string>();
  const permission={granted:true,canAskAgain:false};
  const list={fail:false};
  return {
    requests,rejectSchedule,rejectAfterStore,rejectCancel,permission,list,
    schedule:vi.fn(async(request:{identifier?:string;content:{body:string;data?:Record<string,unknown>};trigger:{date:Date}|null})=>{
      const id=request.identifier??"unrelated";
      if(rejectSchedule.has(id))throw new Error("native schedule refused "+id);
      if(request.trigger){
        const at=request.trigger.date.getTime();
        // Expo Android can return the identifier for expired DATE requests
        // while removing them instead of arming an alarm.
        if(at>Date.now())requests.set(id,{title:request.content.body,at,data:request.content.data});
        else requests.delete(id);
      }
      // Installed Expo Android stores NotificationRequest before setupAlarm.
      // A listed request can exist despite a rejected native schedule ACK.
      if(rejectAfterStore.has(id))throw new Error("native schedule result unknown "+id);
      return id;
    }),
    cancel:vi.fn(async(id:string)=>{
      if(rejectCancel.has(id))throw new Error("native cancel refused "+id);
      // Expo explicitly resolves for a missing scheduled identifier too.
      requests.delete(id);
    }),
    scheduled:vi.fn(async()=>{
      if(list.fail)throw new Error("native list unavailable");
      return [...requests].map(([identifier,request])=>({identifier,content:{data:request.data},trigger:{type:"date",value:request.at}}));
    }),
    requestPermission:vi.fn(async()=>permission),
  };
});
vi.mock("react-native",()=>({Platform:{OS:"android"}}));
vi.mock("expo-notifications",()=>({
  setNotificationChannelAsync:async()=>undefined,
  setNotificationCategoryAsync:async()=>undefined,
  getPermissionsAsync:async()=>native.permission,
  requestPermissionsAsync:native.requestPermission,
  scheduleNotificationAsync:native.schedule,
  cancelScheduledNotificationAsync:native.cancel,
  getAllScheduledNotificationsAsync:native.scheduled,
  AndroidImportance:{DEFAULT:3},
  SchedulableTriggerInputTypes:{DATE:"date"},
}));

beforeEach(async()=>{
  await closeDatabase();
  await openDatabase();
  native.requests.clear();
  native.rejectSchedule.clear();
  native.rejectAfterStore.clear();
  native.rejectCancel.clear();
  native.permission.granted=true;
  native.permission.canAskAgain=false;
  native.list.fail=false;
  native.schedule.mockClear();
  native.cancel.mockClear();
  native.scheduled.mockClear();
  native.requestPermission.mockClear();
});
afterEach(async()=>{
  await closeDatabase();
  vi.useRealTimers();
});
async function task(title:string,offset=120_000){
  return createTask({title,remindAt:Date.now()+offset});
}

describe("real reminder cleanup and native failure boundaries",()=>{
  it("直接排期没有SQLite ledger：移除任务提醒后对账应只取消该应用旧ID、保留其它通知和仍有效任务",async()=>{
    const removed=await task("removed");
    const kept=await task("kept",240_000);
    const oldId=reminderId(removed.id), keepId=reminderId(kept.id);
    // Explicit migration fixture: legacy direct native ACK did not write ledger.
    for(const item of [removed,kept])native.requests.set(reminderId(item.id),{
      title:item.title,at:item.remindAt!,data:{kind:"task-reminder",taskId:item.id},
    });
    expect(await listReminderSchedules()).toEqual([]);
    const unrelated=new Map([
      ["other-notification",{title:"unrelated",at:Date.now()+500_000}],
      ["remind-lookalike",{title:"wrong kind",at:Date.now()+500_000,data:{kind:"other-kind",taskId:"lookalike"}}],
      ["remind-mismatch",{title:"wrong task ID",at:Date.now()+500_000,data:{kind:"task-reminder",taskId:"different"}}],
      ["remind-missing",{title:"no marker",at:Date.now()+500_000}],
    ]);
    for(const [key,value] of unrelated)native.requests.set(key,value);
    expect([...native.requests.keys()].sort()).toEqual([oldId,keepId,...unrelated.keys()].sort());

    await updateTask(removed.id,{remindAt:null});
    await rescheduleAllReminders();
    expect.soft(native.requests.has(oldId)).toBe(false);
    expect.soft(native.cancel.mock.calls.map(args=>args[0])).toEqual([oldId]);
    expect(native.requests.has(keepId)).toBe(true);
    for(const [key,value] of unrelated)expect(native.requests.get(key)).toEqual(value);
    expect(await listReminderSchedules()).toMatchObject([{taskId:kept.id,occurrenceAt:kept.remindAt}]);
  });

  it("当前直接native ACK必须写精确ledger，仍有效的相同时间通知后续0重排",async()=>{
    const item=await task("direct confirmed");
    const id=reminderId(item.id);
    expect(await scheduleReminder(item.id,item.title,item.remindAt!)).toBe(true);
    expect.soft(await listReminderSchedules()).toMatchObject([{taskId:item.id,occurrenceAt:item.remindAt,notificationId:id}]);
    native.schedule.mockClear();
    expect.soft(await rescheduleAllReminders()).toMatchObject({scheduled:0,skipped:1});
    expect.soft(native.schedule).not.toHaveBeenCalled();
    expect(native.cancel).not.toHaveBeenCalled();
    expect(native.requests.get(id)).toMatchObject({title:item.title,at:item.remindAt});
  });

  it("已确认ledger但native实际请求时刻不符：不能仅凭ID认成已排",async()=>{
    const item=await task("wrong native date");
    const id=reminderId(item.id);
    await rescheduleAllReminders();
    const previous=native.requests.get(id)!;
    native.requests.set(id,{...previous,at:item.remindAt!+120_000});
    expect.soft(await rescheduleAllReminders()).toMatchObject({scheduled:1});
    expect.soft(native.requests.get(id)?.at).toBe(item.remindAt);
    expect(await listReminderSchedules()).toMatchObject([{taskId:item.id,occurrenceAt:item.remindAt,notificationId:id}]);
  });

  it("原生取消失败必须保留已知排期证据、真实失败；下一轮成功才清DB和通知",async()=>{
    const removed=await task("will remove");
    const id=reminderId(removed.id);
    expect(await rescheduleAllReminders()).toMatchObject({scheduled:1});
    const before=await listReminderSchedules();
    expect(before).toMatchObject([{taskId:removed.id,occurrenceAt:removed.remindAt}]);
    await updateTask(removed.id,{remindAt:null});
    native.rejectCancel.add(id);
    await expect.soft(rescheduleAllReminders()).rejects.toThrow(/native cancel refused/);
    expect.soft(await listReminderSchedules()).toEqual(before);
    expect(native.requests.has(id)).toBe(true);
    native.rejectCancel.clear();
    expect(await rescheduleAllReminders()).toMatchObject({scheduled:0});
    expect.soft(native.requests.has(id)).toBe(false);
    expect(await listReminderSchedules()).toEqual([]);
    expect.soft(native.cancel.mock.calls.map(args=>args[0])).toEqual([id,id]);
  });

  it("首个原生调度拒绝不能阻断后面有效任务，失败不得写成已排；下一轮只补实际失败项",async()=>{
    const failed=await task("bad",90_000);
    const good=await task("good",180_000);
    const badId=reminderId(failed.id),goodId=reminderId(good.id);
    native.rejectSchedule.add(badId);
    await expect(rescheduleAllReminders()).rejects.toThrow(/native schedule refused/);
    expect(native.requests.has(badId)).toBe(false);
    expect.soft(native.requests.has(goodId)).toBe(true);
    expect.soft(await listReminderSchedules()).toMatchObject([{taskId:good.id,occurrenceAt:good.remindAt}]);

    native.rejectSchedule.clear();
    native.schedule.mockClear();
    expect.soft(await rescheduleAllReminders()).toMatchObject({scheduled:1,skipped:1});
    expect.soft(native.schedule.mock.calls.map(args=>args[0].identifier)).toEqual([badId]);
    expect((await listReminderSchedules()).map(r=>r.taskId).sort()).toEqual([failed.id,good.id].sort());
  });

  it("已知ledger、系统列表读取失败：保留旧证据及真错误，不盲重写；重新查明确实丢失才补排",async()=>{
    const item=await task("lost by system");
    const id=reminderId(item.id);
    await rescheduleAllReminders();
    expect(native.requests.has(id)).toBe(true);
    const previous=await listReminderSchedules();
    native.requests.delete(id);
    native.schedule.mockClear();
    native.list.fail=true;
    await expect.soft(rescheduleAllReminders()).rejects.toThrow(/native list unavailable/);
    expect(await listReminderSchedules()).toEqual(previous);
    expect(native.schedule).not.toHaveBeenCalled();
    native.list.fail=false;
    expect(await rescheduleAllReminders()).toMatchObject({scheduled:1,skipped:0});
    expect(native.requests.get(id)).toMatchObject({title:item.title,at:item.remindAt});
    expect(await listReminderSchedules()).toMatchObject([{taskId:item.id,occurrenceAt:item.remindAt}]);
  });

  it("系统列表失败时即使有新任务也不按未知预算盲排；保留旧ledger与真实错误",async()=>{
    const previous=await task("confirmed existing");
    await rescheduleAllReminders();
    const ledger=await listReminderSchedules();
    const pending=await task("new while list unavailable",240_000);
    native.list.fail=true;
    native.schedule.mockClear();
    await expect.soft(rescheduleAllReminders()).rejects.toThrow(/native list unavailable/);
    expect.soft(native.schedule).not.toHaveBeenCalled();
    expect.soft(native.requests.has(reminderId(pending.id))).toBe(false);
    expect.soft(await listReminderSchedules()).toEqual(ledger);
    native.list.fail=false;
    expect.soft(await rescheduleAllReminders()).toMatchObject({scheduled:1,skipped:1});
    expect(native.requests.has(reminderId(previous.id))).toBe(true);
    expect(native.requests.has(reminderId(pending.id))).toBe(true);
  });

  it("已知ledger对应的native同ID现为foreign：清理与force rebuild都不能取消或覆盖",async()=>{
    const item=await task("known ledger");
    const id=reminderId(item.id);
    await rescheduleAllReminders();
    const ledger=await listReminderSchedules();
    const foreign={title:"foreign",at:Date.now()+240_000,data:{kind:"other",taskId:item.id}};
    native.requests.set(id,foreign);
    await updateTask(item.id,{remindAt:null});
    native.cancel.mockClear();
    native.schedule.mockClear();
    await expect.soft(rescheduleAllReminders()).rejects.toThrow();
    expect.soft(native.requests.get(id)).toEqual(foreign);
    expect.soft(await listReminderSchedules()).toEqual(ledger);
    // Restore only the fake native request to expose each independent guard.
    native.requests.set(id,foreign);
    await expect.soft(rebuildAllReminders()).rejects.toThrow();
    expect.soft(native.requests.get(id)).toEqual(foreign);
    native.requests.set(id,foreign);
    await expect.soft(clearTaskReminder(item.id)).rejects.toThrow();
    expect.soft(native.requests.get(id)).toEqual(foreign);
    expect.soft(native.cancel).not.toHaveBeenCalled();
    expect(native.schedule).not.toHaveBeenCalled();
  });

  it("新提醒期望ID已经被foreign native request占用：直接排期和对账均拒绝覆盖",async()=>{
    const item=await task("foreign collision");
    const id=reminderId(item.id);
    const foreign={title:"foreign",at:Date.now()+240_000,data:{kind:"task-reminder",taskId:"different"}};
    native.requests.set(id,foreign);
    await expect.soft(scheduleReminder(item.id,item.title,item.remindAt!)).rejects.toThrow();
    expect.soft(native.requests.get(id)).toEqual(foreign);
    native.requests.set(id,foreign);
    await expect.soft(rescheduleAllReminders()).rejects.toThrow();
    expect.soft(native.requests.get(id)).toEqual(foreign);
    expect.soft(native.schedule).not.toHaveBeenCalled();
    expect(await listReminderSchedules()).toEqual([]);
  });

  it("权限请求期间时间已过，不可将Expo返回已失效ID冒充排期成功",async()=>{
    vi.useFakeTimers();
    const item=await task("expired during permission",1000);
    native.permission.granted=false;
    native.permission.canAskAgain=true;
    native.requestPermission.mockImplementationOnce(async()=>{
      vi.setSystemTime(item.remindAt!+1);
      return {granted:true,canAskAgain:true};
    });
    expect.soft(await scheduleReminder(item.id,item.title,item.remindAt!)).toBe(false);
    expect(native.requests.has(reminderId(item.id))).toBe(false);
    expect.soft(native.schedule).not.toHaveBeenCalled();
    expect(await listReminderSchedules()).toEqual([]);
  });

  it("native执行期间日期已过且返回ID：不写未来排期ledger",async()=>{
    vi.useFakeTimers();
    const item=await task("expired inside native",1000);
    native.schedule.mockImplementationOnce(async request=>{
      vi.setSystemTime(item.remindAt!+1);
      return request.identifier!;
    });
    expect.soft(await scheduleReminder(item.id,item.title,item.remindAt!)).toBe(false);
    expect(native.requests.has(reminderId(item.id))).toBe(false);
    expect(await listReminderSchedules()).toEqual([]);
  });

  it("schedule拒绝时native可能已经保留同ID请求：不可认成已排或当场盲重试",async()=>{
    const item=await task("unknown native outcome");
    const id=reminderId(item.id);
    native.rejectAfterStore.add(id);
    await expect(rescheduleAllReminders()).rejects.toThrow(/native schedule result unknown/);
    expect(native.requests.has(id)).toBe(true);
    expect(await listReminderSchedules()).toEqual([]);
    expect(native.schedule.mock.calls.map(args=>args[0].identifier)).toEqual([id]);
    native.rejectAfterStore.clear();
    expect(await rescheduleAllReminders()).toMatchObject({scheduled:1});
    expect(native.schedule.mock.calls.map(args=>args[0].identifier)).toEqual([id,id]);
    expect(native.requests.size).toBe(1);
    expect(await listReminderSchedules()).toMatchObject([{taskId:item.id,occurrenceAt:item.remindAt}]);
  });

  it("未知取消的遗留native ID仍占用64条预算，不可超限创建；确认清除后补足",async()=>{
    const orphanId=reminderId("legacy-orphan");
    native.requests.set(orphanId,{title:"old",at:Date.now()+1_000_000,data:{kind:"task-reminder",taskId:"legacy-orphan"}});
    native.rejectCancel.add(orphanId);
    for(let i=0;i<MAX_SCHEDULED_REMINDERS;i++)await task("valid "+i,120_000+i*1000);
    await expect.soft(rescheduleAllReminders()).rejects.toThrow(/native cancel refused/);
    expect.soft(native.requests.size).toBe(MAX_SCHEDULED_REMINDERS);
    expect.soft((await listReminderSchedules()).length).toBe(MAX_SCHEDULED_REMINDERS-1);
    expect(native.requests.has(orphanId)).toBe(true);
    native.rejectCancel.clear();
    expect.soft(await rescheduleAllReminders()).toMatchObject({scheduled:1,skipped:MAX_SCHEDULED_REMINDERS-1});
    expect.soft(native.requests.has(orphanId)).toBe(false);
    expect(native.requests.size).toBe(MAX_SCHEDULED_REMINDERS);
    expect(await listReminderSchedules()).toHaveLength(MAX_SCHEDULED_REMINDERS);
  });

  it("无权限且未排期：不写假ledger、不发送原生调度（控制）",async()=>{
    await task("permission denied");
    native.permission.granted=false;
    expect(await rescheduleAllReminders()).toMatchObject({scheduled:0,skipped:1});
    expect(await listReminderSchedules()).toEqual([]);
    expect(native.requests.size).toBe(0);
    expect(native.schedule).not.toHaveBeenCalled();
    expect(native.requestPermission).not.toHaveBeenCalled();
  });

  it("整体重建原生取消拒绝不能删除证据、不能提前报告完成",async()=>{
    const item=await task("rebuild");
    await rescheduleAllReminders();
    const before=await listReminderSchedules();
    const id=reminderId(item.id);
    native.rejectCancel.add(id);
    await expect.soft(rebuildAllReminders()).rejects.toThrow(/native cancel refused/);
    expect.soft(await listReminderSchedules()).toEqual(before);
    expect(native.requests.has(id)).toBe(true);
    native.rejectCancel.clear();
    expect(await rebuildAllReminders()).toMatchObject({scheduled:1});
    expect(await listReminderSchedules()).toMatchObject([{taskId:item.id,occurrenceAt:item.remindAt}]);
  });

  it("普通轮在途时并发force rebuild必须真实重建一次、不能复用普通结果或重复取消",async()=>{
    const item=await task("forced after normal");
    const id=reminderId(item.id);
    await rescheduleAllReminders();
    native.schedule.mockClear();
    native.cancel.mockClear();
    let entered!:()=>void, release!:()=>void;
    const started=new Promise<void>(resolve=>{entered=resolve;});
    const gate=new Promise<void>(resolve=>{release=resolve;});
    native.scheduled.mockImplementationOnce(async()=>{
      entered();
      await gate;
      return [...native.requests].map(([identifier,request])=>({identifier,content:{data:request.data},trigger:{type:"date",value:request.at}}));
    });
    const normal=rescheduleAllReminders();
    await started;
    const first=rebuildAllReminders();
    const second=rebuildAllReminders();
    release();
    expect(await normal).toMatchObject({scheduled:0,skipped:1});
    expect(await first).toMatchObject({scheduled:1});
    expect(await second).toMatchObject({scheduled:1});
    expect.soft(native.cancel.mock.calls.map(args=>args[0])).toEqual([id]);
    expect.soft(native.schedule.mock.calls.map(args=>args[0].identifier)).toEqual([id]);
    expect(await listReminderSchedules()).toMatchObject([{taskId:item.id,occurrenceAt:item.remindAt}]);
  });

  it("单个清理拒绝保留真实ledger；普通API仍兼容best-effort取消（控制）",async()=>{
    const item=await task("clear");
    const id=reminderId(item.id);
    await rescheduleAllReminders();
    const before=await listReminderSchedules();
    native.rejectCancel.add(id);
    await expect(cancelReminder(item.id)).resolves.toBeUndefined();
    await expect.soft(clearTaskReminder(item.id)).rejects.toThrow(/native cancel refused/);
    expect.soft(await listReminderSchedules()).toEqual(before);
    expect(native.requests.has(id)).toBe(true);
    native.rejectCancel.clear();
    await clearTaskReminder(item.id);
    expect(await listReminderSchedules()).toEqual([]);
    expect(native.requests.has(id)).toBe(false);
  });
});
