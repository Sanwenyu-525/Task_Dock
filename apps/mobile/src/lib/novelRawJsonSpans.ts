// Lossless navigation of a validated JSON document. Shared by the two v1 KV writers.
interface Member {
  key:string;keyStart:number;valueStart:number;valueEnd:number;commaBefore:number|null;commaAfter:number|null;
}
export interface JsonObjectSpan { members:Member[];close:number }
export function createJsonSpanEditor(invalid: () => never) {
  const whitespace = (text:string,i:number) => {
    while(i<text.length && /[ \t\r\n]/.test(text[i])) i++;
    return i;
  };
  function quotedEnd(text:string,start:number):number {
    if(text[start]!=='"') return invalid();
    for(let i=start+1;i<text.length;i++){
      if(text[i]==='\\') { i++; continue; }
      if(text[i]==='"')return i+1;
    }
    return invalid();
  }
  /** Boundaries only: JSON.parse already validated syntax. Do not materialize
   * opaque descendants (possibly future-format numbers or duplicate fields)
   * again during a write. Iterative scanning handles deeply nested values. */
  function valueEnd(text:string,start:number):number {
    if(text[start]==='"')return quotedEnd(text,start);
    if(text[start]==='{'||text[start]==='['){
      let depth=0;
      for(let i=start;i<text.length;i++){
        const char=text[i];
        if(char==='"'){i=quotedEnd(text,i)-1;continue;}
        if(char==='{'||char==='[')depth++;
        if(char==='}'||char===']'){depth--;if(depth===0)return i+1;}
      }
      return invalid();
    }
    let i=start;
    while(i<text.length&&!/[ \t\r\n,}\]]/.test(text[i]))i++;
    if(i===start)return invalid();
    return i;
  }
  function scanObject(text:string,start=whitespace(text,0)):JsonObjectSpan {
    if(text[start]!=="{")return invalid();
    const members:Member[]=[];
    let i=whitespace(text,start+1),commaBefore:number|null=null;
    while(text[i]!=="}"){
      const keyStart=i,keyEnd=quotedEnd(text,i);
      const key=JSON.parse(text.slice(keyStart,keyEnd)) as string;
      const colon=whitespace(text,keyEnd);
      if(text[colon]!==":")return invalid();
      const valueStart=whitespace(text,colon+1),end=valueEnd(text,valueStart);
      const separator=whitespace(text,end);
      const commaAfter=text[separator]===","?separator:null;
      if(commaAfter===null && text[separator]!=="}")return invalid();
      members.push({key,keyStart,valueStart,valueEnd:end,commaBefore,commaAfter});
      if(commaAfter===null){i=separator;break;}
      commaBefore=commaAfter;i=whitespace(text,commaAfter+1);
    }
    return {members,close:i};
  }
  function root(raw:string):JsonObjectSpan {
    let parsed:unknown;
    try { parsed=JSON.parse(raw); } catch {return invalid();}
    if(!parsed || typeof parsed !== "object" || Array.isArray(parsed))return invalid();
    return scanObject(raw);
  }
  function exactMember(span:JsonObjectSpan,key:string):Member|null {
    const matches=span.members.filter(member=>member.key===key);
    if(matches.length>1)return invalid();
    return matches[0]??null;
  }
  const splice=(raw:string,start:number,end:number,next:string)=>raw.slice(0,start)+next+raw.slice(end);
  function put(raw:string,span:JsonObjectSpan,key:string,value:string):string {
    const old=exactMember(span,key);
    return old ? splice(raw,old.valueStart,old.valueEnd,value)
      : splice(raw,span.close,span.close,`${span.members.length?",":""}${JSON.stringify(key)}:${value}`);
  }
  function remove(raw:string,span:JsonObjectSpan,key:string):string {
    const item=exactMember(span,key);
    if(!item)return raw;
    if(item.commaAfter!==null)return splice(raw,item.keyStart,item.commaAfter+1,"");
    if(item.commaBefore!==null)return splice(raw,item.commaBefore,item.valueEnd,"");
    return splice(raw,item.keyStart,item.valueEnd,"");
  }
  return { root, scanObject, exactMember, put, remove, whitespace, valueEnd };
}
