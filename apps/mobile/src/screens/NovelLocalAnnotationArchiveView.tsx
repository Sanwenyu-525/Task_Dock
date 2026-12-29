/** Explicit local historical annotation read/export, mounted only inside recovery sheet. */
import {useCallback,useEffect,useRef,useState} from "react";
import {ActivityIndicator,Pressable,ScrollView,StyleSheet,Text,View} from "react-native";
import {AppIcon} from "../components/icons/AppIcon";
import {connectionSignal} from "../db/syncConnection";
import {
  listLocalAnnotationArchive,readLocalAnnotationArchivePage,readLocalAnnotationArchiveEntry,
  type LocalAnnotationArchiveCatalog,type LocalAnnotationArchivePage,type LocalAnnotationArchiveScope,
  type LocalAnnotationArchiveSource,type LocalAnnotationArchiveEntry,type LocalAnnotationArchiveSelection,
  type LocalAnnotationArchiveDetail,
} from "../db/novelAnnotationSync";
import {writeClipboard} from "../features/tools/shared/nativeTools";
import {useTheme} from "../theme/ThemeProvider";
import {font,radius,space} from "../theme/tokens";

const PAGE_SIZE=20;
type Detail=Extract<LocalAnnotationArchiveDetail,{status:"ready"}>;
type ViewState=
  | {kind:"loading"}
  | {kind:"error";message:string}
  | {kind:"catalog";catalog:LocalAnnotationArchiveCatalog;offset:number}
  | {kind:"page";page:LocalAnnotationArchivePage;scope:LocalAnnotationArchiveScope;offset:number;catalogOffset:number}
  | {kind:"detail";detail:Detail;selection:LocalAnnotationArchiveSelection;offset:number;catalogOffset:number};
interface Lease {signal:AbortSignal;detach:()=>void;busy:boolean}

function sourceLabel(source:LocalAnnotationArchiveSource):string {
  // The persisted tuple is an origin identity, not a current device name.
  const [instanceId,deviceId,fingerprint]=JSON.parse(source.destination) as [string,string,string];
  return `实例 ${instanceId || "（未记录）"} · 设备 ${deviceId} · 指纹 ${fingerprint.slice(0,12)}…`;
}
const stateLabel=(state:LocalAnnotationArchiveEntry["state"])=>state==="pending"?"待同步已保留":state==="conflict"?"冲突已保留":"最后已核实";
const dateLabel=(at:number|null)=>at!==null && Number.isFinite(new Date(at).getTime()) ? new Date(at).toLocaleString() : "时间未核实";
const sameSource=(one:LocalAnnotationArchiveScope,two:LocalAnnotationArchiveScope)=>one.destination===two.destination && one.projectId===two.projectId && one.sourceSignal===two.sourceSignal;
const matches=(detail:Detail,selection:LocalAnnotationArchiveSelection)=>sameSource(detail.source,selection) &&
  detail.entry.key===selection.key && detail.versionToken===selection.versionToken &&
  detail.entry.local.projectId===selection.projectId;

export function NovelLocalAnnotationArchiveView({isActive}:{isActive:()=>boolean}) {
  const {tokens}=useTheme();
  const [view,setView]=useState<ViewState>({kind:"loading"});
  const [copying,setCopying]=useState(false);
  const [notice,setNotice]=useState<{text:string;failed:boolean}|null>(null);
  const leaseRef=useRef<Lease|null>(null);
  const dispose=useCallback(()=>{
    const old=leaseRef.current;leaseRef.current=null;old?.detach();
  },[]);
  const current=useCallback((lease:Lease)=>isActive() && leaseRef.current===lease && lease.signal===connectionSignal() && !lease.signal.aborted,[isActive]);
  const begin=useCallback((signal:AbortSignal)=>{
    if(!isActive() || signal.aborted || signal!==connectionSignal())return null;
    dispose();
    const lease:Lease={signal,busy:true,detach:()=>undefined};
    const abort=()=>{
      if(isActive() && leaseRef.current===lease){
        dispose();setView({kind:"error",message:"配对已变化，请重新读取并选择历史来源。"});setNotice(null);setCopying(false);
      }
    };
    lease.detach=()=>signal.removeEventListener("abort",abort);
    leaseRef.current=lease;
    signal.addEventListener("abort",abort,{once:true});
    if(signal.aborted || signal!==connectionSignal()){abort();return null}
    setView({kind:"loading"});setNotice(null);setCopying(false);
    return lease;
  },[dispose,isActive]);
  const fail=useCallback((lease:Lease,message:string)=>{
    if(current(lease)){dispose();setView({kind:"error",message});setNotice(null);setCopying(false)}
  },[current,dispose]);
  const catalogAt=useCallback(async(offset=0)=>{
    const signal=connectionSignal(),lease=begin(signal);
    if(!lease)return;
    try{
      const catalog=await listLocalAnnotationArchive(PAGE_SIZE,offset);
      if(!current(lease))return;
      if(catalog.sourceSignal!==signal){fail(lease,"历史来源已变化，请重新读取。");return}
      lease.busy=false;setView({kind:"catalog",catalog,offset});
    }catch{fail(lease,"历史批注目录读取失败，原记录仍保留。")}
  },[begin,current,fail]);
  useEffect(()=>{void catalogAt();return dispose},[catalogAt,dispose]);

  async function pageAt(scope:LocalAnnotationArchiveScope,offset:number,catalogOffset:number){
    const old=leaseRef.current;
    if(!old || !current(old) || old.busy || old.signal!==scope.sourceSignal)return;
    const lease=begin(scope.sourceSignal);if(!lease)return;
    try{
      const page=await readLocalAnnotationArchivePage(scope,PAGE_SIZE,offset);
      if(!current(lease))return;
      if(page.source.destination!==scope.destination || page.source.projectId!==scope.projectId){fail(lease,"原始来源不一致，请重新选择。");return}
      lease.busy=false;setView({kind:"page",page,scope,offset,catalogOffset});
    }catch{fail(lease,"所选历史来源已变化或读取失败，请重新选择。")}
  }
  async function openEntry(entry:LocalAnnotationArchiveEntry){
    if(view.kind!=="page" || !view.page.entries.includes(entry))return;
    const old=leaseRef.current;
    if(!old || !current(old) || old.busy || old.signal!==view.scope.sourceSignal)return;
    const selection={...view.scope,key:entry.key,versionToken:entry.versionToken};
    const {offset,catalogOffset}=view;
    const lease=begin(view.scope.sourceSignal);if(!lease)return;
    try{
      const detail=await readLocalAnnotationArchiveEntry(selection);
      if(!current(lease))return;
      if(detail.status!=="ready" || !matches(detail,selection) || detail.entry.annotationId!==entry.annotationId ||
        detail.entry.local.chapterId!==entry.chapterId){fail(lease,"所选记录已变化、不可读或不存在，请重新读取。");return}
      lease.busy=false;setView({kind:"detail",detail,selection,offset,catalogOffset});
    }catch{fail(lease,"所选历史记录核对失败，原记录仍保留。")}
  }
  async function copy(){
    if(view.kind!=="detail")return;
    const lease=leaseRef.current;
    if(!lease || !current(lease) || lease.busy || lease.signal!==view.selection.sourceSignal)return;
    const {detail,selection}=view;
    lease.busy=true;setCopying(true);setNotice(null);
    try{
      const actual=await readLocalAnnotationArchiveEntry(selection);
      if(!current(lease))return;
      if(actual.status!=="ready" || !matches(actual,selection) || actual.exportText!==detail.exportText ||
        actual.entry.annotationId!==detail.entry.annotationId || actual.entry.local.chapterId!==detail.entry.local.chapterId){
        fail(lease,"历史记录已有变化，不能复制旧预览，请重新读取。");return
      }
      // Explicit user click, exact scope/version checked immediately before the OS boundary.
      // Once handed to the clipboard, the OS write cannot be revoked by closing this view.
      try{
        await writeClipboard(actual.exportText);
        if(current(lease))setNotice({text:"历史批注已复制到本机剪贴板。",failed:false});
      }catch{if(current(lease))setNotice({text:"复制失败，原记录仍保留。",failed:true})}
    }catch{fail(lease,"历史记录核对失败，请重新读取。")}
    finally{if(current(lease)){lease.busy=false;setCopying(false)}}
  }
  if(!isActive())return null;

  const action=(text:string,label:string,onPress:()=>void,disabled=false)=>(
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} accessibilityState={{disabled}}
      onPress={onPress} style={[styles.action,{borderColor:tokens.cardBorder,opacity:disabled?0.5:1}]}>
      <Text style={[styles.actionText,{color:tokens.accentText}]}>{text}</Text>
    </Pressable>
  );
  const pagination=(offset:number,next:number|null,onPage:(offset:number)=>void)=>(
    <View style={styles.pagination}>
      {action("上一页","历史批注上一页",()=>onPage(Math.max(0,offset-PAGE_SIZE)),offset===0)}
      <Text style={[styles.hint,{color:tokens.muted}]}>第 {Math.floor(offset/PAGE_SIZE)+1} 页</Text>
      {action("下一页","历史批注下一页",()=>{if(next!==null)onPage(next)},next===null)}
    </View>
  );
  if(view.kind==="loading")return <View style={styles.empty}><ActivityIndicator color={tokens.accent}/><Text style={[styles.hint,{color:tokens.muted}]}>正在读取本机历史批注…</Text></View>;
  if(view.kind==="error")return <View style={styles.empty}><Text accessibilityRole="alert" style={[styles.hint,{color:tokens.danger}]}>{view.message}</Text>{action("重新读取","重新读取本机历史批注",()=>void catalogAt())}</View>;
  if(view.kind==="catalog")return <>
    <Text style={[styles.hint,{color:tokens.muted}]}>按原始设备和作品查看本机历史；不关联当前作品、不修改正文、不发送。</Text>
    <ScrollView style={styles.scroll} contentContainerStyle={styles.list}>
      {view.catalog.unreadableGroups>0?<Text accessibilityRole="alert" style={[styles.hint,{color:tokens.warn}]}>本页有 {view.catalog.unreadableGroups} 组不可读，原记录仍保留。</Text>:null}
      {view.catalog.groups.length===0?<Text style={[styles.hint,{color:tokens.muted}]}>本页暂无可读历史批注来源。</Text>:null}
      {view.catalog.groups.map(source=>(
        <Pressable key={JSON.stringify([source.destination,source.projectId])} accessibilityRole="button"
          accessibilityLabel={`查看历史批注来源：${source.destination} / ${source.projectId}`}
          onPress={()=>void pageAt({destination:source.destination,projectId:source.projectId,sourceSignal:view.catalog.sourceSignal},0,view.offset)}
          style={[styles.row,{borderColor:tokens.cardBorder,backgroundColor:tokens.card}]}>
          <AppIcon name="fileDoc" size={18} color={tokens.accentText}/>
          <View style={styles.grow}>
            <Text style={[styles.title,{color:tokens.text}]}>{source.projectId}</Text>
            <Text style={[styles.hint,{color:tokens.muted}]}>{sourceLabel(source)}</Text>
            <Text style={[styles.hint,{color:tokens.muted}]}>{source.sourceKind==="current-mirror"?"当前目录不可见或冲突历史":"历史来源 · 未关联当前目录"} · {source.count} 条 · {dateLabel(source.latestAt)}</Text>
          </View>
          <AppIcon name="chevronRight" color={tokens.faint} size={16}/>
        </Pressable>
      ))}
    </ScrollView>
    {pagination(view.offset,view.catalog.nextOffset,offset=>void catalogAt(offset))}
    {action("刷新来源","刷新本机历史批注来源",()=>void catalogAt())}
  </>;
  if(view.kind==="page")return <>
    {action("返回来源","返回历史批注来源",()=>void catalogAt(view.catalogOffset))}
    <Text style={[styles.title,{color:tokens.text}]}>{view.page.source.projectId}</Text>
    <Text style={[styles.hint,{color:tokens.muted}]}>{sourceLabel(view.page.source)}</Text>
    <Text style={[styles.hint,{color:tokens.muted}]}>仅本页元数据；目录变化时可刷新。</Text>
    <ScrollView style={styles.scroll} contentContainerStyle={styles.list}>
      {view.page.unreadableCount>0?<Text accessibilityRole="alert" style={[styles.hint,{color:tokens.warn}]}>本页有 {view.page.unreadableCount} 条不可读，原数据仍保留。</Text>:null}
      {view.page.entries.length===0?<Text style={[styles.hint,{color:tokens.muted}]}>本页暂无可读记录。</Text>:null}
      {view.page.entries.map(entry=><Pressable key={entry.key} accessibilityRole="button" accessibilityLabel={`查看历史批注：${entry.key}`}
        onPress={()=>void openEntry(entry)} style={[styles.row,{borderColor:tokens.cardBorder,backgroundColor:tokens.card}]}>
        <View style={styles.grow}><Text style={[styles.title,{color:tokens.text}]}>{entry.kind==="resolution"?"冲突处理记录":"原始来源批注"}</Text>
          <Text style={[styles.hint,{color:tokens.muted}]}>原章节：{entry.chapterId} · {stateLabel(entry.state)}</Text>
          <Text style={[styles.hint,{color:tokens.faint}]}>批注 ID：{entry.annotationId} · {dateLabel(entry.eventAt)}</Text></View>
        <AppIcon name="chevronRight" color={tokens.faint} size={16}/>
      </Pressable>)}
    </ScrollView>
    {pagination(view.offset,view.page.nextOffset,offset=>void pageAt(view.scope,offset,view.catalogOffset))}
    {action("刷新记录","刷新历史批注记录",()=>void pageAt(view.scope,0,view.catalogOffset))}
  </>;
  return <>
    {action("返回记录","返回历史批注记录",()=>void pageAt(view.selection,view.offset,view.catalogOffset),copying)}
    <ScrollView style={styles.scroll} contentContainerStyle={styles.list}>
      <Text accessibilityLabel="本机历史批注详细内容" selectable style={[styles.body,{color:tokens.textSoft}]}>{view.detail.exportText}</Text>
      <Text style={[styles.hint,{color:tokens.muted}]}>仅复制备份。系统剪贴板内容需自行保管，关闭本页不能撤回已复制的内容。</Text>
    </ScrollView>
    {notice?<Text accessibilityRole="alert" style={[styles.hint,{color:notice.failed?tokens.danger:tokens.ok}]}>{notice.text}</Text>:null}
    {action(copying?"正在核验…":"复制完整备份","复制本机历史批注完整备份",()=>void copy(),copying)}
  </>;
}
const styles=StyleSheet.create({
  empty:{alignItems:"center",gap:space.md,paddingVertical:space.md},grow:{flex:1,minWidth:0},
  scroll:{flexShrink:1,minHeight:0,maxHeight:420},list:{gap:space.sm,paddingBottom:space.md},
  row:{flexDirection:"row",alignItems:"center",gap:space.sm,minHeight:44,borderRadius:radius.row,borderWidth:StyleSheet.hairlineWidth,padding:space.md},
  title:{fontSize:font.body,fontWeight:"700"},hint:{fontSize:font.meta,lineHeight:18},body:{fontSize:font.reading,lineHeight:font.reading+9},
  pagination:{flexDirection:"row",justifyContent:"space-between",alignItems:"center",gap:space.sm},
  action:{minHeight:44,justifyContent:"center",alignItems:"center",borderRadius:radius.control,borderWidth:StyleSheet.hairlineWidth,paddingHorizontal:space.md},
  actionText:{fontSize:font.body,fontWeight:"700"},
});
