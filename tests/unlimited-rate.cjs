// Artificial allowance regression. Run once for unlimited and once finite.
const assert=require("node:assert/strict"),fs=require("node:fs"),ts=require("typescript");
require.extensions[".ts"]=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,f);
const mode=process.argv[2]||"unlimited";process.env.SCRIPTX_DAILY_FREE_LIMIT=mode==="unlimited"?"0":"3";
delete process.env.NEXT_PUBLIC_SUPABASE_URL;delete process.env.SUPABASE_SERVICE_ROLE_KEY;
const store=require("../src/lib/store.ts"),budget=require("../src/lib/speech-budget.ts");
(async()=>{
 if(mode==="unlimited"){
  assert(store.unlimitedMode());for(let i=0;i<12;i++){const release=await store.reserveIpDailyRun("owner-test");assert(release);release();const state=await store.recordSuccessfulIpDailyRun("owner-test");assert(state.unlimited&&state.used===i+1&&state.limit===0&&!state.founder);}
  assert((await store.checkIpDailyRunAvailable("owner-test")).allowed);
  budget.consumeSpeechBudget("whisper-large-v3-turbo",1500);
  assert.throws(()=>budget.consumeSpeechBudget("whisper-large-v3-turbo",1),e=>e.statusCode===429);
  console.log("PASS unlimited artificial app runs beyond 3; real per-model rolling free budget remains enforced.");
 }else{
  for(let i=0;i<3;i++){const release=await store.reserveIpDailyRun("future-public");assert(release);release();await store.recordSuccessfulIpDailyRun("future-public");}
  assert.equal(await store.reserveIpDailyRun("future-public"),null);
  const founder=await store.reserveIpDailyRun("future-public",true);assert(founder);founder();const info=await store.recordSuccessfulIpDailyRun("future-public",true);assert(info.unlimited&&info.founder);
  assert(!(await store.getIpRateLimitStatus("future-public")).unlimited);
  console.log("PASS future finite public cap and authenticated founder-only artificial bypass; no provider budget bypass.");
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
