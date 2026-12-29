// Owned fixtures, actual FFmpeg chunk window extraction, intercepted provider; no network.
const assert=require("node:assert/strict"),fs=require("node:fs"),fsp=require("node:fs/promises"),os=require("node:os"),path=require("node:path"),ts=require("typescript");
require.extensions[".ts"]=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,f);
const q=process.argv[2];if(!q)throw Error("usage: node tests/long-jobs.cjs <owned-fixture-dir>");
const long=require("../src/lib/long-media.ts"),jobs=require("../src/lib/long-jobs.ts"),speech=require("../src/lib/groq-transcribe.ts"),budget=require("../src/lib/speech-budget.ts"),media=require("../src/lib/media-extractor.ts"),store=require("../src/lib/store.ts"),runtime=require("../src/lib/runtime-policy.ts");
const source=JSON.parse(fs.readFileSync(path.join(q,"offline-whisper-transcript.json"),"utf8"));let calls=0,fail=false;
global.fetch=async(url,options)=>{
  assert.equal(String(url),"https://api.groq.com/openai/v1/audio/transcriptions");calls++;
  const f=options.body.get("file");assert(f.size<20*1024*1024);
  return Response.json({text:source.text,language:"en",duration:10.701,words:source.segments.flatMap(s=>s.words),segments:source.segments.map((s,i)=>({...s,id:i,no_speech_prob:fail?.99:.05,avg_logprob:-.25,compression_ratio:1.1}))});
};
async function poll(id,token){for(let i=0;i<100;i++){const j=jobs.getLongJob(id,token);if(j&&["completed","failed"].includes(j.status))return j;await new Promise(r=>setTimeout(r,100));}throw Error("job did not finish");}
(async()=>{
 delete process.env.SCRIPTX_DAILY_FREE_LIMIT;process.env.FREE_DAILY_LIMIT="3";
 delete process.env.GROQ_API_KEY;delete process.env.OPENAI_API_KEY;delete process.env.SCRIPTX_ENABLE_LONG_JOBS;
 assert.equal(jobs.longJobsEnabled(),false);assert.equal(jobs.longJobCapabilities().max_duration_seconds,1200);
 const windows=long.planAudioWindows(1200);assert.deepEqual(windows.map(w=>w.start),[0,300,600,900]);assert(windows.every(w=>w.duration*48000/8<20*1024*1024));assert.throws(()=>long.planAudioWindows(1200.01),/20 minutes/);
 console.log("PASS default-disabled long jobs, max20min and 4x5min windows under 20MB; >20min rejected.");
 const release=budget.reserveLongSpeechBudget("synthetic",[301,301,301,301]);assert.equal(budget.speechBudgetSnapshot()["whisper-large-v3-turbo"],296);
 assert.throws(()=>budget.reserveLongSpeechBudget("too-much",[301]),e=>e.statusCode===429);
 budget.consumeSpeechBudget("whisper-large-v3-turbo",300,"synthetic");release();
 assert.equal(budget.speechBudgetSnapshot()["whisper-large-v3-turbo"],1200);assert.equal(budget.speechBudgetSnapshot()["whisper-large-v3"],1500);
 console.log("PASS rolling per-model reserve/consume/release and insufficient-budget rejection before provider.");
 const dir=await fsp.mkdtemp(path.join(os.tmpdir(),"scriptx-test-long-"));
 try{
   const f=path.join(q,"scriptx-owned-long-16min.wav");
   const info=await long.probeLongSource(f,dir);assert.equal(info.duration,960);
   const plan=long.planAudioWindows(info.duration);assert.equal(plan.length,4);
   const first=await long.readLongWindow(f,dir,plan[0],info),last=await long.readLongWindow(f,dir,plan[3],info);
   assert.equal(first.offset,0);assert.equal(last.offset,900);assert(Math.abs(first.audioEvidence.durationSeconds-300)<.4);assert(Math.abs(last.audioEvidence.durationSeconds-60)<.4);
   assert(first.audioBuffer.length<20*1024*1024&&last.audioBuffer.length<20*1024*1024);assert.deepEqual(await fsp.readdir(dir),[]);
   console.log("PASS real 960s owned WAV chunk seeks/offsets: first "+first.audioEvidence.durationSeconds+"s/"+first.audioBuffer.length+" bytes; last offset "+last.offset+"s, "+last.audioEvidence.durationSeconds+"s/"+last.audioBuffer.length+" bytes; chunk files cleaned.");
 }finally{await fsp.rm(dir,{recursive:true,force:true});}
 process.env.GROQ_API_KEY="synthetic-not-real";process.env.OPENAI_API_KEY="synthetic-not-real";process.env.SCRIPTX_ENABLE_GROQ="true";process.env.SCRIPTX_ENABLE_OPENAI="false";process.env.SCRIPTX_ENABLE_LONG_JOBS="true";
 const env=media.childMediaEnvironment();assert(!env.GROQ_API_KEY&&!env.OPENAI_API_KEY&&!env.COOKIES_B64);assert.equal(env.NO_PROXY,"");
 assert(media.mayRetryPublicTransport("HTTP Error 403: Forbidden",true));assert(media.mayRetryPublicTransport("Connection reset",true));assert(!media.mayRetryPublicTransport("HTTP 403: Sign in to confirm you're not a bot",true));assert(!media.mayRetryPublicTransport("DRM restricted HTTP403",true));assert(!media.mayRetryPublicTransport("HTTP 403",false));
 console.log("PASS sanitized child environment and bounded transport retry classification (no access/DRM wall retry).");
 const raw=fs.readFileSync(path.join(q,"scriptx-owned-speech.wav"));
 const norm=await media.normalizeUploadToAudio(new File([raw],"owned.wav",{type:"audio/wav"}));
 const t=await speech.transcribeAudioWithGroq({audioBuffer:norm.audioBuffer,filename:"audio.mp3",audioMimeType:"audio/mpeg",audioEvidence:norm.audioEvidence});
 const d=t.durationSeconds,merged=jobs.mergeVerifiedChunks([{window:{index:0,start:0,end:d,duration:d},transcription:t},{window:{index:1,start:d,end:d*2,duration:d},transcription:t}],d*2,"owned","upload");
 assert(merged.full_text.includes(source.text));assert.equal(merged.segments.length,t.segments.length*2);assert.equal(merged.segments[t.segments.length].start,d+t.segments[0].start);assert.equal(merged.words.length,t.words.length*2);assert.equal(merged.normalized_url_hash,"");assert.equal(merged.cached,false);assert.equal(merged.long_chunks.length,2);
 assert.throws(()=>jobs.mergeVerifiedChunks([{window:{index:0,start:0,end:d,duration:d},transcription:t}],d*2,"bad","upload"),/incomplete/);
 console.log("PASS measured offset merge, distinct legitimate repeats retained, incomplete results rejected, no shared cache.");
 const req=()=>new Request("http://localhost/api/jobs",{method:"POST",headers:{"content-type":"application/octet-stream","content-length":String(raw.length),"x-file-name":"owned.wav"},body:raw});
 const accepted=await jobs.startLongJob(req(),"long-test");assert(accepted.access_token&&accepted.job.id);assert(!jobs.getLongJob(accepted.job.id,"wrong"));
 const done=await poll(accepted.job.id,accepted.access_token);assert.equal(done.status,"completed");assert(done.result.full_text.includes("quick brown fox"));assert.equal(done.result.cached,false);assert.equal(done.result.canonical_url,null);assert.equal(done.chunks_completed,1);assert.equal((await store.getIpRateLimitStatus("long-test")).remaining,2);
 console.log("PASS actual async owned upload → capability polling → verified complete result, quota consumed only once.");
 fail=true;const bad=await jobs.startLongJob(req(),"long-test");const failed=await poll(bad.job.id,bad.access_token);assert.equal(failed.status,"failed");assert.equal(failed.result,undefined);assert.equal((await store.getIpRateLimitStatus("long-test")).remaining,2);fail=false;
 const saved=global.__scriptxLongJobs.get(accepted.job.id);if(saved){saved.expires_at=new Date(Date.now()-1000).toISOString();assert.equal(jobs.getLongJob(accepted.job.id,accepted.access_token),null);}
 console.log("PASS failed chunk has no partial result/cache or app quota consumption; token expiry enforced.");
 console.log("ALL LONG JOB REGRESSIONS PASS — provider transport intercepted, no paid/external calls; calls="+calls);
})().catch(e=>{console.error(e);process.exitCode=1;});
