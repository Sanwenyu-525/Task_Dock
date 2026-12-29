import { NativeModule, requireOptionalNativeModule } from "expo-modules-core";

export interface NativeTextCaret {
  offset:number;left:number;top:number;height:number;
  rootLeft:number;rootTop:number;width:number;textHeight:number;
}
export interface NativeReaderLine {start:number;end:number;top:number;bottom:number;exactBoundaries:boolean}
export interface NativeReaderBounds {top:number;bottom:number;width:number}
export interface NativeReaderLines {displayText:string;width:number;lines:NativeReaderLine[]}
interface NovelTextLayoutNative extends NativeModule {
  linesAsync?(tag:number,expected:string,contentTag:number):Promise<NativeReaderLines|null>;
  boundsAsync?(tag:number,contentTag:number):Promise<NativeReaderBounds|null>;
  scrollOffsetAsync?(tag:number):Promise<number|null>;
  pointAsync(tag:number,expected:string,pageX:number,pageY:number):Promise<NativeTextCaret|null>;
  caretAsync(tag:number,expected:string,offset:number,affinityEnd:boolean):Promise<NativeTextCaret|null>;
}
const native=requireOptionalNativeModule<NovelTextLayoutNative>("TaskDockNovelTextLayout");
export const nativeNovelTextLayoutAvailable=native!==null && native!==undefined;
function checked(result:NativeTextCaret|null,expected:string):NativeTextCaret|null {
  if(!result || !Number.isSafeInteger(result.offset) || result.offset<0 || result.offset>expected.length ||
    !["left","top","height","rootLeft","rootTop","width","textHeight"].every(k=>Number.isFinite(result[k as keyof NativeTextCaret])) ||
    result.width<=0 || result.textHeight<=0 || result.height<=0) return null;
  return result;
}
export async function nativeNovelPoint(tag:number|null,expected:string,pageX:number,pageY:number):Promise<NativeTextCaret|null>{
  if(!native || tag===null || !Number.isSafeInteger(tag) || !Number.isFinite(pageX)||!Number.isFinite(pageY))return null;
  try{return checked(await native.pointAsync(tag,expected,pageX,pageY),expected)}catch{return null}
}
export async function nativeNovelCaret(tag:number|null,expected:string,offset:number,affinityEnd=false):Promise<NativeTextCaret|null>{
  if(!native || tag===null || !Number.isSafeInteger(tag) || !Number.isSafeInteger(offset)||offset<0||offset>expected.length)return null;
  try{return checked(await native.caretAsync(tag,expected,offset,affinityEnd),expected)}catch{return null}
}

export const nativeNovelPageLayoutAvailable=typeof native?.linesAsync==="function" && typeof native?.boundsAsync==="function" && typeof native?.scrollOffsetAsync==="function";
export async function nativeNovelLines(tag:number|null,expected:string,contentTag:number):Promise<NativeReaderLines|null>{
  if(!native?.linesAsync || tag===null || !Number.isSafeInteger(tag) || !Number.isSafeInteger(contentTag))return null;
  try{
    const result=await native.linesAsync(tag,expected,contentTag);
    if(!result || result.displayText!==expected || !(result.width>0) || !Array.isArray(result.lines) || !result.lines.length)return null;
    return result;
  }catch{return null}
}
export async function nativeNovelBounds(tag:number|null,contentTag:number):Promise<NativeReaderBounds|null>{
  if(!native?.boundsAsync || tag===null || !Number.isSafeInteger(tag) || !Number.isSafeInteger(contentTag))return null;
  try{
    const result=await native.boundsAsync(tag,contentTag);
    return result && [result.top,result.bottom,result.width].every(Number.isFinite) && result.bottom>result.top && result.width>0 ? result:null;
  }catch{return null}
}
export async function nativeNovelScrollOffset(tag:number|null):Promise<number|null>{
  if(!native?.scrollOffsetAsync || tag===null || !Number.isSafeInteger(tag))return null;
  try{const offset=await native.scrollOffsetAsync(tag);return typeof offset==="number"&&Number.isFinite(offset)&&offset>=0 ? offset:null}catch{return null}
}