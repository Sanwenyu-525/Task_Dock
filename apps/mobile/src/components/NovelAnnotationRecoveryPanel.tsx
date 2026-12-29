import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { readAnnotationRecovery, formatAnnotationRecoveryText, type AnnotationRecoveryPage, type AnnotationRecoveryEntry } from "../db/novelAnnotationSync";
import { captureNovelProgressPermit, type NovelProgressPermit } from "../db/novelProgress";
import { writeClipboard } from "../features/tools/shared/nativeTools";
import { useToast } from "../feedback/ToastProvider";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";
import { AppIcon } from "./icons/AppIcon";

/** Existing annotation list's read-only recovery section. Nothing is attached to a new chapter. */
export function NovelAnnotationRecoveryPanel({projectId,sourceSignal,version}:{
  projectId:string;sourceSignal:AbortSignal|undefined;version:number;
}) {
  const {tokens}=useTheme();
  const {showToast}=useToast();
  const [expanded,setExpanded]=useState(false);
  const [limit,setLimit]=useState(20);
  const [reload,setReload]=useState(0);
  const [state,setState]=useState<{signal:AbortSignal;projectId:string;version:number;limit:number;status:"loading"|"error"|"unavailable"|"ready";page?:AnnotationRecoveryPage;permit?:NovelProgressPermit}|null>(null);
  const [detailKey,setDetailKey]=useState<string|null>(null);
  const copying=useRef(false);
  const visible=state && state.signal===sourceSignal && state.projectId===projectId && state.version===version && state.limit===limit && !sourceSignal?.aborted ? state : null;
  const unreadable = visible?.page?.unreadableCount ?? 0;
  const unknown = visible?.page?.unknownProjectCount ?? 0;
  const viewRef = useRef({ projectId, sourceSignal, version, limit, expanded });
  viewRef.current = { projectId, sourceSignal, version, limit, expanded };
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(()=>{
    setLimit(20);setDetailKey(null);setExpanded(false);setState(null);
    const abort=()=>{setState(null);setDetailKey(null);setExpanded(false)};
    sourceSignal?.addEventListener("abort",abort);
    return ()=>sourceSignal?.removeEventListener("abort",abort);
  },[projectId,sourceSignal]);
  useEffect(()=>{
    if(!expanded || !sourceSignal || sourceSignal.aborted) return;
    let cancelled=false;
    const request={signal:sourceSignal,projectId,version,limit};
    setState({...request,status:"loading"});
    void (async()=>{
      try{
        const permit=await captureNovelProgressPermit(sourceSignal);
        if(!permit) {if(!cancelled && !sourceSignal.aborted)setState({...request,status:"unavailable"});return;}
        const page=await readAnnotationRecovery(permit,projectId,limit);
        if(!cancelled && !sourceSignal.aborted)setState({...request,status:"ready",page,permit});
      }catch{
        if(!cancelled && !sourceSignal.aborted)setState({...request,status:"error"});
      }
    })();
    return ()=>{cancelled=true};
  },[expanded,projectId,sourceSignal,version,limit,reload]);

  const copy=async(entry:AnnotationRecoveryEntry)=>{
    if(copying.current || !visible?.permit || !visible.page || !sourceSignal || sourceSignal.aborted) return;
    const permit=visible.permit, source=visible.page;
    const stillHere = () => {
      const current = viewRef.current;
      return mounted.current && !sourceSignal.aborted && current.expanded && current.projectId === projectId &&
        source.projectId === projectId && current.sourceSignal === sourceSignal && current.version === version && current.limit === limit;
    };
    if (!stillHere()) return;
    const quoted=formatAnnotationRecoveryText(entry,source.sourceName);
    copying.current=true;
    try{
      // Confirm exact origin and present snapshot again; never export a stale or re-paired view.
      const actual=await readAnnotationRecovery(permit,projectId,limit);
      const found=actual.entries.find(item=>item.key===entry.key);
      if (!stillHere()) return;
      if(actual.sourceBinding!==source.sourceBinding || !found || quoted!==formatAnnotationRecoveryText(found,actual.sourceName)) throw new Error("Recovery source changed");
      await writeClipboard(quoted);
      if (stillHere()) showToast("历史批注已复制");
    }catch{if (stillHere()) {showToast("历史记录已变化，请重新核对后复制","warn","top");setReload(v=>v+1);}}
    finally{copying.current=false;}
  };
  return (
    <View style={[styles.container,{backgroundColor:tokens.card,borderColor:tokens.cardBorder}]}>
      <Pressable accessibilityRole="button" accessibilityState={{expanded}} onPress={()=>setExpanded(v=>!v)} style={styles.heading}>
        <Text style={[styles.title,{color:tokens.text}]}>批注历史与恢复</Text>
        <Text style={[styles.action,{color:tokens.accentText}]}>{expanded?"收起":"展开"}</Text>
      </Pressable>
      {expanded ? <>
        <Text style={[styles.meta,{color:tokens.muted}]}>仅查看、复制原章节与冲突历史，不改正文或重新关联。</Text>
        {!sourceSignal || sourceSignal.aborted || visible?.status==="unavailable" ?
          <Text style={[styles.meta,{color:tokens.muted}]}>当前配对来源未核实，不显示其它来源的记录。</Text>
          : !visible || visible.status==="loading" ? <ActivityIndicator color={tokens.accent} accessibilityLabel="正在读取批注历史"/>
          : visible.status==="error" ? <Pressable accessibilityRole="button" style={styles.actionButton} onPress={()=>setReload(v=>v+1)}><Text style={{color:tokens.danger}}>历史读取失败，重试</Text></Pressable>
          : visible.page ? <>
            <Text style={[styles.meta,{color:tokens.muted}]}>当前配对来源：{visible.page.sourceName}</Text>
            {unreadable > 0 ? <Text role="alert" style={[styles.meta, { color: tokens.warn }]}>{unreadable} 条本页历史无法核对，原始记录仍保留。</Text> : null}
            {unknown > 0 ? <Text role="alert" style={[styles.meta, { color: tokens.warn }]}>{unknown} 条当前来源历史无法确认作品归属，未归入本作品；请在本机历史核对。</Text> : null}
            {visible.page.entries.length === 0 && unreadable === 0 && unknown === 0 && !visible.page.hasMore
              ? <Text style={[styles.meta,{color:tokens.muted}]}>暂无退役章节批注或冲突历史。</Text> : null}
            {visible.page.entries.map(entry=><View key={entry.key} style={[styles.entry,{borderColor:tokens.cardBorder}]}>
              <Pressable accessibilityRole="button" accessibilityState={{expanded:detailKey===entry.key}} onPress={()=>setDetailKey(key=>key===entry.key?null:entry.key)} style={styles.heading}>
                <View style={{flex:1,gap:4}}>
                  <Text style={[styles.title,{color:tokens.text}]}>{entry.kind==="resolution"?"冲突处理记录":"原章节不在活动目录"}</Text>
                  <Text style={[styles.meta,{color:tokens.muted}]} numberOfLines={1}>原章节 ID：{entry.local.chapterId}</Text>
                  <Text style={[styles.meta,{color:tokens.textSoft}]} numberOfLines={2}>{entry.local.excerpt}</Text>
                  <Text style={[styles.meta,{color:tokens.muted}]}>{entry.kind==="resolution"?(entry.resolution==="local"?"曾选择保留本机":"曾选择采用电脑"):entry.state==="pending"?"待同步已保留":entry.state==="conflict"?"冲突已保留":"最后已核实状态"}</Text>
                </View>
                <Text style={[styles.action,{color:tokens.accentText}]}>{detailKey===entry.key?"收起":"查看"}</Text>
              </Pressable>
              {detailKey===entry.key ? <>
                <Text selectable style={[styles.detail,{color:tokens.text}]}>{formatAnnotationRecoveryText(entry,visible.page!.sourceName)}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="复制这条历史批注备份" onPress={()=>void copy(entry)} style={styles.actionButton}>
                  <AppIcon name="download" size={14} color={tokens.accentText}/><Text style={[styles.action,{color:tokens.accentText}]}>复制备份</Text>
                </Pressable>
              </>:null}
            </View>)}
            {visible.page.hasMore ? (limit<500?<Pressable accessibilityRole="button" onPress={()=>setLimit(n=>Math.min(500,n+20))} style={styles.actionButton}><Text style={[styles.action,{color:tokens.accentText}]}>查看更多</Text></Pressable>:<Text style={[styles.meta,{color:tokens.muted}]}>本页最多显示最近 500 条，其他历史仍保留在数据库。</Text>):null}
          </>:null}
      </>:null}
    </View>
  );
}
const styles=StyleSheet.create({
  container:{padding:space.md,gap:8,borderWidth:1,borderRadius:radius.row,marginTop:space.md,marginBottom:space.md},
  heading:{flexDirection:"row",alignItems:"center",gap:8,minHeight:44},
  title:{fontSize:font.meta,fontWeight:"700",flexShrink:1},
  meta:{fontSize:font.label,lineHeight:19},
  action:{fontSize:font.label,fontWeight:"600"},
  entry:{borderTopWidth:StyleSheet.hairlineWidth,paddingTop:space.sm,gap:8},
  detail:{fontSize:font.label,lineHeight:20},
  actionButton:{minHeight:44,flexDirection:"row",alignItems:"center",justifyContent:"center",gap:6},
});
