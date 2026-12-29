import { open, unlink } from "node:fs/promises";
import { TextDecoder } from "node:util";
import type { IncomingMessage } from "node:http";
import { safeFollow, validatePublicUrl, NetworkPolicyError } from "./safe-http";

const LIMITS={bytes:50*1024*1024,playlistBytes:256*1024,segments:180,durationSeconds:900,wallMs:120_000,variants:16} as const;
type FetchOptions=NonNullable<Parameters<typeof safeFollow>[1]>;
type Segment={url:string;seconds:number};
type Playlist={kind:"master";variant:string}|{kind:"media";segments:Segment[];durationSeconds:number};
function reject(reason:string):never{throw new NetworkPolicyError("HLS: "+reason);}
function safeUri(raw:string,base:string){
  if(!raw||raw.length>2048||/[\x00-\x20\x7f\\]/.test(raw))reject("malformed URI.");
  let url:URL;try{url=new URL(raw,base);}catch{return reject("malformed URI.");}
  if(url.hash)reject("URI fragments are not supported.");
  return validatePublicUrl(url.href,true).href;
}
function attrs(s:string){
  const out=new Map<string,string>();let i=0;
  while(i<s.length){
    const m=/^([A-Z0-9-]+)=("([^"\r\n]*)"|[^,\s"]+)/.exec(s.slice(i));
    if(!m||out.has(m[1]))reject("invalid master attributes.");
    out.set(m[1],m[3]??m[2]);i+=m[0].length;
    if(i===s.length)break;
    if(s[i++]!==","||i===s.length)reject("invalid master attributes.");
  }
  return out;
}
/** Deliberately small, fail-closed subset: one-level master, continuous TS VOD.
 * No URI-bearing extensions beyond variant/segment lines; never forward playlist
 * text to FFmpeg. Reject key, map, byterange, live, discontinuity and alternate audio. */
export function parseHlsPlaylist(text:string,base:string):Playlist{
  if(text.length>LIMITS.playlistBytes||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))reject("invalid playlist text.");
  const lines=text.replace(/^\uFEFF/,"").split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  if(lines.shift()!=="#EXTM3U")reject("missing EXTM3U header.");
  if(lines.length>LIMITS.segments*4+64)reject("too many playlist lines.");
  let variantBandwidth:number|null=null,duration:number|null=null,seenEnd=false,seenTarget=false,total=0;
  let mode:"master"|"media"|null=null;
  const variants:{url:string;bandwidth:number}[]=[], segments:Segment[]=[];
  const segmentUris=new Set<string>();
  const setMode=(m:typeof mode)=>{if(mode!==null&&mode!==m)reject("mixed master and media tags.");mode=m;};
  for(const line of lines){
    if(seenEnd)reject("data after ENDLIST.");
    if(line.startsWith("#")){
      if(!line.startsWith("#EXT"))continue; // ordinary comment, never interpreted by FFmpeg
      if(variantBandwidth!==null||duration!==null)reject("missing URI after playlist tag.");
      if(/^#EXT-X-VERSION:[1-7]$/.test(line)||line==="#EXT-X-INDEPENDENT-SEGMENTS")continue;
      if(line.startsWith("#EXT-X-STREAM-INF:")){
        setMode("master");const a=attrs(line.slice(18));
        // An external audio track or unknown extension introduces unfetched URIs.
        for(const k of a.keys())if(!["BANDWIDTH","AVERAGE-BANDWIDTH","CODECS","RESOLUTION","FRAME-RATE","CLOSED-CAPTIONS"].includes(k))reject("unsupported master variant attributes.");
        if(a.has("CLOSED-CAPTIONS")&&a.get("CLOSED-CAPTIONS")!=="NONE")reject("alternate tracks are unsupported.");
        const b=a.get("BANDWIDTH");if(!b||!/^\d{1,10}$/.test(b)||Number(b)<=0)reject("invalid master bandwidth.");
        variantBandwidth=Number(b);continue;
      }
      if(line.startsWith("#EXTINF:")){
        setMode("media");const m=/^#EXTINF:(\d{1,4}(?:\.\d{1,6})?),[^\r\n]*$/.exec(line);
        if(!m||Number(m[1])<=0||Number(m[1])>60)reject("invalid or oversized segment duration.");
        duration=Number(m[1]);continue;
      }
      if(/^#EXT-X-TARGETDURATION:[1-9]\d?$/.test(line)){
        setMode("media");if(seenTarget)reject("duplicate target duration.");seenTarget=true;continue;
      }
      if(/^#EXT-X-MEDIA-SEQUENCE:\d{1,16}$/.test(line)||line==="#EXT-X-PLAYLIST-TYPE:VOD"){setMode("media");continue;}
      if(line==="#EXT-X-ENDLIST"){setMode("media");seenEnd=true;continue;}
      reject("unsupported or unsafe tag; only unencrypted continuous TS VOD is supported.");
    }
    if(variantBandwidth!==null){
      variants.push({url:safeUri(line,base),bandwidth:variantBandwidth});variantBandwidth=null;
      if(variants.length>LIMITS.variants)reject("too many master variants.");
    }else if(duration!==null){
      const url=safeUri(line,base);if(segmentUris.has(url))reject("duplicate segment URI.");segmentUris.add(url);
      segments.push({url,seconds:duration});total+=duration;duration=null;
      if(segments.length>LIMITS.segments||total>LIMITS.durationSeconds)reject("playlist exceeds duration or segment limit.");
    }else reject("unexpected URI line.");
  }
  if(variantBandwidth!==null||duration!==null)reject("truncated playlist.");
  if(variants.length)return {kind:"master",variant:variants.sort((a,b)=>a.bandwidth-b.bandwidth)[0].url};
  if(!segments.length||!seenEnd||!seenTarget)reject("not a complete VOD playlist.");
  return {kind:"media",segments,durationSeconds:total};
}

export function looksLikeTransportStream(header:Buffer):boolean{
  return header.length>=377&&header[0]===0x47&&header[188]===0x47&&header[376]===0x47;
}

export async function downloadHlsVod(raw:string,target:string,maxBytes=LIMITS.bytes,options:Pick<FetchOptions,"resolver"|"requestForTest">={}):Promise<{bytes:number;durationSeconds:number;segments:number}>{
  // options are injected only by unit tests; never exposed through the API.
  const deadline=Date.now()+LIMITS.wallMs;let total=0,sourceBytes=0;
  const ceiling=Math.min(maxBytes,LIMITS.bytes);
  const visitedPlaylists=new Set<string>();
  function remaining(){const n=deadline-Date.now();if(n<=0)reject("download deadline exceeded.");return n;}
  async function get(rawUrl:string,max:number,allowed:string[]):Promise<{response:IncomingMessage;url:URL}>{
    const {response,url}=await safeFollow(rawUrl,{...options,httpsOnly:true,maxRedirects:3,deadlineMs:Math.min(15_000,remaining())});
    const type=String(response.headers["content-type"]||"").split(";")[0].trim().toLowerCase();
    const encoding=String(response.headers["content-encoding"]||"identity").toLowerCase();
    const declared=response.headers["content-length"];const n=declared===undefined?null:Number(declared);
    if(Date.now()>=deadline||url.hash||response.statusCode!==200||!allowed.includes(type)||encoding!=="identity"||
      n!==null&&(!Number.isSafeInteger(n)||n<=0||n>Math.min(max,ceiling-total))){
      response.destroy();reject("response rejected by content, status, size or deadline policy.");
    }
    return {response,url};
  }
  async function body(response:IncomingMessage,max:number,consume:(chunk:Buffer)=>Promise<void>){
    let size=0;if(Date.now()>=deadline){response.destroy();reject("download deadline exceeded.");}
    const timer=setTimeout(()=>response.destroy(new NetworkPolicyError("HLS: response deadline exceeded.")),Math.min(15_000,remaining()));
    try{
      for await(const chunk of response){
        const b=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
        remaining();size+=b.length;total+=b.length;
        if(size>max||total>ceiling)reject("combined network size exceeded.");
        await consume(b);
      }
      if(!size)reject("empty response.");
      return size;
    }finally{clearTimeout(timer);response.destroy();}
  }
  async function playlist(url:string):Promise<Playlist>{
    const u=safeUri(url,url);
    if(visitedPlaylists.has(u))reject("playlist loop.");
    const {response,url:resolved}=await get(u,LIMITS.playlistBytes,["application/vnd.apple.mpegurl","application/x-mpegurl","audio/mpegurl","audio/x-mpegurl","text/plain","application/octet-stream"]);
    if(visitedPlaylists.has(resolved.href)){response.destroy();reject("playlist loop.");}
    visitedPlaylists.add(u);visitedPlaylists.add(resolved.href);
    const chunks:Buffer[]=[];
    await body(response,LIMITS.playlistBytes,async b=>{chunks.push(b);});
    let text:string;try{text=new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks));}catch{return reject("invalid UTF-8 playlist.");}
    return parseHlsPlaylist(text,resolved.href);
  }
  let selected=await playlist(raw);
  if(selected.kind==="master")selected=await playlist(selected.variant);
  if(selected.kind!=="media")reject("nested master playlists are unsupported.");
  const out=await open(target,"wx",0o600);
  let complete=false;
  try{
    for(const segment of selected.segments){
      const {response}=await get(segment.url,ceiling-sourceBytes,["video/mp2t","audio/mp2t","application/octet-stream"]);
      let bytes=0;
      await body(response,ceiling-sourceBytes,async chunk=>{
        // Every complete MPEG-TS packet must start with a sync byte. Do not
        // trust extensions/MIME; reject disguised nested playlists and fMP4.
        for(let i=(188-bytes%188)%188;i<chunk.length;i+=188)if(chunk[i]!==0x47)reject("segment is not standard 188-byte MPEG-TS.");
        let offset=0;while(offset<chunk.length){
          const {bytesWritten}=await out.write(chunk,offset,chunk.length-offset,null);
          if(!bytesWritten)reject("local write failed.");offset+=bytesWritten;
        }
        bytes+=chunk.length;sourceBytes+=chunk.length;
      });
      if(bytes<188*3||bytes%188!==0)reject("truncated transport stream segment.");
    }
    complete=true;return {bytes:sourceBytes,durationSeconds:selected.durationSeconds,segments:selected.segments.length};
  }finally{await out.close();if(!complete)await unlink(target).catch(()=>{});}
}
