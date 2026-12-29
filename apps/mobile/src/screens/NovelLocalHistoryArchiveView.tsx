// Read-only history in the existing local recovery sheet. Never reuse an
// archived selected version as an editing, restore or sending authorization.
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { AppIcon } from "../components/icons/AppIcon";
import { connectionSignal } from "../db/syncConnection";
import {
  listNovelHistoryRecovery, readNovelHistoryRecovery, prepareNovelHistoryRecoveryExport,
  type HistoryRecoveryCatalog, type HistoryRecoveryEntry, type HistoryRecoverySelection,
} from "../db/novelDraftHistoryRecovery";
import { writeClipboard } from "../features/tools/shared/nativeTools";
import { novelDraftPreviewPage } from "../lib/novelDraftPreviewPage";
import { formatNovelUpdatedAt } from "../lib/novelFormat";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";

type Ready=Extract<Awaited<ReturnType<typeof readNovelHistoryRecovery>>, {status:"ready"}>;
type ViewState={kind:"loading"} | {kind:"error";message:string} |
  {kind:"list";catalog:HistoryRecoveryCatalog;page:number} |
  {kind:"detail";record:Ready;selection:HistoryRecoverySelection;catalog:HistoryRecoveryCatalog;listPage:number;previewPage:number};
interface Lease {signal:AbortSignal;busy:boolean;dispose:()=>void}
const PAGE_SIZE=20;
const matches=(record:HistoryRecoveryEntry, selection:HistoryRecoverySelection)=>
  record.projectId===selection.projectId&&record.chapterId===selection.chapterId&&record.versionId===selection.versionId&&
  record.versionToken===selection.versionToken&&JSON.stringify(record.source)===JSON.stringify(selection.source);
const sourceLabel=(entry:HistoryRecoveryEntry)=>{
  if(entry.source.kind==="legacy-unknown")return "本机旧历史 · 来源未知";
  if(entry.source.kind==="local")return "本机独立历史";
  const [instance,device,hash]=JSON.parse(entry.source.destination) as [string,string,string];
  return "已记录原来源 · "+(instance||"未记录实例")+" / "+device+" / "+hash.slice(0,12)+"…";
};
const timeLabel=(entry:HistoryRecoveryEntry)=>entry.savedAt!==null&&entry.savedAt>0&&Number.isFinite(new Date(entry.savedAt).getTime())
  ?formatNovelUpdatedAt(entry.savedAt):"保存时间未知";
const badge=(entry:HistoryRecoveryEntry)=>entry.integrity==="raw-backup"?"未核验原始备份":"原始历史版本";
const rowKey=(entry:HistoryRecoveryEntry)=>JSON.stringify([entry.source,entry.projectId,entry.chapterId,entry.versionId,entry.versionToken]);

export function NovelLocalHistoryArchiveView({isActive}:{isActive:()=>boolean}) {
  const {tokens}=useTheme();
  const [view,setView]=useState<ViewState>({kind:"loading"}), viewRef=useRef(view);viewRef.current=view;
  const [copying,setCopying]=useState(false);
  const [notice,setNotice]=useState<{text:string;failed:boolean}|null>(null);
  const leaseRef=useRef<Lease|null>(null);
  const dispose=useCallback(()=>{
    const old=leaseRef.current;leaseRef.current=null;old?.dispose();
  },[]);
  const current=useCallback((lease:Lease)=>isActive()&&leaseRef.current===lease&&
    !lease.signal.aborted&&lease.signal===connectionSignal(),[isActive]);
  const fail=useCallback((lease:Lease,message:string)=>{
    if(!current(lease))return;
    dispose();setView({kind:"error",message});setCopying(false);setNotice(null);
  },[current,dispose]);
  const begin=useCallback((signal:AbortSignal)=>{
    if(!isActive()||signal.aborted||signal!==connectionSignal())return null;
    dispose();
    const lease:Lease={signal,busy:true,dispose:()=>undefined};
    const abort=()=>{
      if(!isActive()||leaseRef.current!==lease)return;
      dispose();setView({kind:"error",message:"配对已变化，请重新读取历史版本。"});setCopying(false);setNotice(null);
    };
    lease.dispose=()=>signal.removeEventListener("abort",abort);
    leaseRef.current=lease;signal.addEventListener("abort",abort,{once:true});
    if(signal.aborted||signal!==connectionSignal()){abort();return null;}
    setView({kind:"loading"});setCopying(false);setNotice(null);
    return lease;
  },[dispose,isActive]);
  const load=useCallback(async()=>{
    if(leaseRef.current?.busy)return;
    const signal=connectionSignal(),lease=begin(signal);if(!lease)return;
    try{
      const catalog=await listNovelHistoryRecovery(signal);
      if(!current(lease))return;
      if(catalog.sourceSignal!==signal){fail(lease,"历史来源已变化，请重新读取。");return;}
      lease.busy=false;setView({kind:"list",catalog,page:0});
    }catch{fail(lease,"历史版本读取失败，原始记录仍保留。");}
  },[begin,current,fail]);
  useEffect(()=>{void load();return dispose;},[load,dispose]);

  async function openEntry(entry:HistoryRecoveryEntry) {
    const old=leaseRef.current;
    if(view.kind!=="list"||viewRef.current!==view||!view.catalog.entries.includes(entry)||!old||!current(old)||old.busy)return;
    const {catalog,page}=view;
    const selection:HistoryRecoverySelection={source:entry.source,projectId:entry.projectId,chapterId:entry.chapterId,
      versionId:entry.versionId,versionToken:entry.versionToken,sourceSignal:old.signal};
    const lease=begin(old.signal);if(!lease)return;
    try{
      const record=await readNovelHistoryRecovery(selection);
      if(!current(lease))return;
      if(record.status!=="ready"||!matches(record,selection)||record.integrity!==entry.integrity){
        fail(lease,"历史版本已变化、不可读或不存在，请重新读取。");return;
      }
      lease.busy=false;setView({kind:"detail",record,selection,catalog,listPage:page,previewPage:0});
    }catch{fail(lease,"历史版本无法精确核对，原始记录仍保留。");}
  }

  async function copy(format:"text"|"json"){
    const lease=leaseRef.current;
    if(view.kind!=="detail"||viewRef.current!==view||!lease||lease.busy||!current(lease)||lease.signal!==view.selection.sourceSignal||
       (format==="text"&&view.record.integrity==="raw-backup"))return;
    const {selection,record}=view;
    lease.busy=true;setCopying(true);setNotice(null);
    try{
      // The service fences concurrent changes and returns the EXACT original
      // record's raw JSON. Never export a stale preview or reserialize it.
      const actual=await prepareNovelHistoryRecoveryExport(selection,format);
      if(!current(lease))return;
      if(actual.status!=="ready"||!matches(actual,selection)||actual.integrity!==record.integrity||actual.format!==format){
        fail(lease,"历史版本已有变化，请重新读取后复制。");return;
      }
      try{
        await writeClipboard(actual.text);
        if(current(lease))setNotice({text:format==="json"?"原始 JSON 已完整复制":"历史正文已完整复制",failed:false});
      }catch{if(current(lease))setNotice({text:"复制失败，原始记录仍保留。",failed:true});}
    }catch{fail(lease,"历史版本核对失败，请重新读取。");}
    finally{if(current(lease)){lease.busy=false;setCopying(false);}}
  }

  if(!isActive())return null;
  const action=(title:string,label:string,press:()=>void,disabled=false)=><Pressable accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={{disabled}} disabled={disabled} onPress={press}
    style={[styles.action,{borderColor:tokens.cardBorder,opacity:disabled ? 0.45 : 1}]}>
    <Text style={[styles.actionText,{color:tokens.accentText}]}>{title}</Text>
  </Pressable>;
  if(view.kind==="loading")return <View style={styles.empty}><ActivityIndicator color={tokens.accent}/>
    <Text style={{color:tokens.muted}}>正在读取历史版本…</Text></View>;
  if(view.kind==="error")return <View style={styles.empty}><Text accessibilityRole="alert" style={{color:tokens.danger}}>{view.message}</Text>
    {action("重新读取","重新读取历史版本",()=>void load())}</View>;
  if(view.kind==="list"){
    const {catalog,page}=view,entries=catalog.entries.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE);
    const pages=Math.max(1,Math.ceil(catalog.entries.length/PAGE_SIZE));
    const changePage=(next:number)=>{
      const lease=leaseRef.current;
      if(lease&&current(lease)&&!lease.busy&&next>=0&&next<pages)setView(previous=>previous===view?{...view,page:next}:previous);
    };
    return <>
      <View style={styles.toolbar}>
        <Text style={[styles.hint,styles.grow,{color:tokens.muted}]}>{catalog.entries.length} 条可导出记录 · 只读</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="刷新历史版本" onPress={()=>void load()} style={styles.iconButton}>
          <AppIcon name="refresh" size={18} color={tokens.textSoft}/>
        </Pressable>
      </View>
      <ScrollView key={"history-archive:"+page} style={styles.scroll} contentContainerStyle={styles.list}>
        {catalog.unreadableCount>0||catalog.limited?<Text accessibilityRole="alert" style={[styles.hint,{color:tokens.warn}]}>
          {catalog.unreadableCount} 条记录无法核验或超出读取范围；{catalog.limited?"本次非完整目录；":""}原始数据仍保留。
        </Text>:null}
        {entries.length===0?<Text style={{color:tokens.muted}}>暂无可导出的历史版本</Text>:null}
        {entries.map(entry=><Pressable key={rowKey(entry)} accessibilityRole="button" accessibilityLabel={"查看历史版本："+entry.versionId+" / "+entry.projectId+" / "+entry.chapterId+" / "+sourceLabel(entry)}
          onPress={()=>void openEntry(entry)} style={[styles.row,{borderColor:tokens.cardBorder,backgroundColor:tokens.card}]}>
          <View style={styles.grow}>
            <Text style={[styles.title,{color:tokens.text}]} numberOfLines={1}>{entry.title||"未命名历史"}</Text>
            <Text style={[styles.hint,{color:entry.integrity==="raw-backup"?tokens.warn:tokens.textSoft}]}>{badge(entry)} · {timeLabel(entry)}</Text>
            <Text numberOfLines={2} style={[styles.hint,{color:tokens.muted}]}>{sourceLabel(entry)} · {entry.projectId} / {entry.chapterId}</Text>
          </View>
          <AppIcon name="chevronRight" size={16} color={tokens.faint}/>
        </Pressable>)}
      </ScrollView>
      {pages>1?<View style={styles.toolbar}>
        {action("上一页","历史版本上一页",()=>changePage(page-1),page===0)}
        <Text style={[styles.hint,{color:tokens.muted}]}>{page+1} / {pages}</Text>
        {action("下一页","历史版本下一页",()=>changePage(page+1),page+1>=pages)}
      </View>:null}
    </>;
  }
  const {record}=view,rawBackup=record.integrity==="raw-backup";
  // Do not materialize an uncertain extension into a seemingly normal
  // manuscript preview. The user gets its original raw text, lexeme for lexeme.
  const text=rawBackup?record.rawJson:(JSON.parse(record.rawJson) as {content:string}).content;
  const preview=novelDraftPreviewPage(text,view.previewPage);
  const changePreview=(delta:number)=>{
    const lease=leaseRef.current,next=preview.index+delta;
    if(lease&&current(lease)&&!lease.busy&&next>=0&&next<preview.count)
      setView(previous=>previous===view?{...view,previewPage:next}:previous);
  };
  const back=()=>{
    const lease=leaseRef.current;
    if(lease&&current(lease)&&!lease.busy){setView({kind:"list",catalog:view.catalog,page:view.listPage});setNotice(null);}
  };
  return <>
    <View style={styles.toolbar}>
      {action("返回列表","返回历史版本列表",back,copying)}
      <Text style={[styles.hint,{color:rawBackup?tokens.warn:tokens.muted}]}>{badge(record)}</Text>
    </View>
    <ScrollView key={record.versionToken+":"+preview.index} style={styles.scroll} contentContainerStyle={styles.list}>
      <Text style={[styles.title,{color:tokens.text}]}>{record.title||"未命名历史"}</Text>
      <Text style={[styles.hint,{color:tokens.textSoft}]}>{timeLabel(record)} · {sourceLabel(record)}</Text>
      <Text selectable style={[styles.hint,{color:tokens.muted}]}>原作品 / 章节：{record.projectId} / {record.chapterId}</Text>
      <Text selectable style={[styles.hint,{color:tokens.muted}]}>原版本 ID：{record.versionId}</Text>
      <Text selectable style={[styles.hint,{color:tokens.muted}]}>原始快照：{record.versionToken}</Text>
      <Text accessibilityRole={rawBackup?"alert":undefined} style={[styles.hint,{color:rawBackup?tokens.warn:tokens.muted}]}>
        {rawBackup?"存在重复的未知扩展字段。仅可完整导出原始 JSON，不能作为已核验稿恢复或发送。":"仅供原文取回，不会认领来源或修改当前正文。"}
      </Text>
      <Text selectable style={[styles.body,{color:tokens.text}]}>{preview.body}</Text>
    </ScrollView>
    {preview.count>1?<View style={styles.toolbar}>
      {action("上一页","历史原文上一页",()=>changePreview(-1),copying||preview.index===0)}
      <Text style={[styles.hint,{color:tokens.muted}]}>{preview.index+1} / {preview.count}</Text>
      {action("下一页","历史原文下一页",()=>changePreview(1),copying||preview.index+1>=preview.count)}
    </View>:null}
    {notice?<Text accessibilityRole="alert" style={[styles.hint,{color:notice.failed?tokens.danger:tokens.ok}]}>{notice.text}</Text>:null}
    <View style={styles.toolbar}>
      {!rawBackup?action("复制正文","复制完整历史正文",()=>void copy("text"),copying):null}
      {action("复制原始 JSON","复制完整历史原始 JSON",()=>void copy("json"),copying)}
    </View>
  </>;
}
const styles=StyleSheet.create({
  grow:{flex:1,minWidth:0},scroll:{flexGrow:0,flexShrink:1,minHeight:0,maxHeight:420},
  list:{gap:space.sm,paddingBottom:space.lg},empty:{alignItems:"center",gap:space.md,padding:space.lg},
  toolbar:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",gap:space.sm,paddingVertical:space.xs},
  title:{fontSize:font.body,fontWeight:"600"},hint:{fontSize:font.meta,lineHeight:18},
  body:{fontSize:font.body,lineHeight:26},row:{flexDirection:"row",alignItems:"center",gap:space.sm,padding:space.md,borderWidth:StyleSheet.hairlineWidth,borderRadius:radius.row,minHeight:44},
  action:{minHeight:44,justifyContent:"center",alignItems:"center",borderWidth:StyleSheet.hairlineWidth,borderRadius:radius.control,paddingHorizontal:space.md},
  actionText:{fontSize:font.body,fontWeight:"500"},iconButton:{width:44,height:44,alignItems:"center",justifyContent:"center"},
});
