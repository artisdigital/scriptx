const assert=require("node:assert/strict"),fs=require("node:fs"),ts=require("typescript");
require.extensions[".ts"]=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,f);
const auth=require("../src/lib/founder-auth.ts"),route=require("../src/app/api/founder/route.ts");
const original=process.env.SCRIPTX_FOUNDER_PASSCODE;
const origin="https://scriptx.example";
const make=(method="GET",body,headers={})=>new Request(origin+"/api/founder",{method,headers:{origin,"content-type":"application/json","sec-fetch-site":"same-origin","x-forwarded-for":"192.0.2.1",...headers},...(body!==undefined?{body:typeof body==="string"?body:JSON.stringify(body)}:{})});
(async()=>{
 try{
  delete process.env.SCRIPTX_FOUNDER_PASSCODE;
  assert.equal(auth.founderAuthEnabled(),false);assert.equal(auth.authenticateFounder("any"),null);assert.equal(auth.verifyFounderSession("any"),false);
  assert.deepEqual(await route.GET(make()).json(),{enabled:false,authenticated:false});
  assert.equal((await route.POST(make("POST",{passcode:"any"}))).status,401);
  process.env.SCRIPTX_FOUNDER_PASSCODE="short";assert.equal(auth.founderAuthEnabled(),false);
  const pass="synthetic-very-long-founder-only-passcode";process.env.SCRIPTX_FOUNDER_PASSCODE=pass;assert(auth.founderAuthEnabled());
  const now=Math.floor(Date.now()/1000),token=auth.authenticateFounder(pass,now);
  assert(token&&auth.verifyFounderSession(token,now));assert.notEqual(token,auth.authenticateFounder(pass,now));assert(!token.includes(pass));
  assert.equal(auth.authenticateFounder(pass+"x"),null);
  const parts=token.split("."),tampered=[...parts];tampered[1]="A"+parts[1].slice(1);if(tampered[1]===parts[1])tampered[1]="B"+parts[1].slice(1);
  assert(!auth.verifyFounderSession(tampered.join("."),now));
  assert(!auth.verifyFounderSession(token,now+auth.FOUNDER_SESSION_SECONDS));assert(!auth.verifyFounderSession(token,now-1));
  assert(!auth.verifyFounderSession(token+".extra",now));
  assert(!auth.verifyFounderSession(parts.slice(0,3).concat("A".repeat(43)).join("."),now));
  process.env.SCRIPTX_FOUNDER_PASSCODE=pass+"-rotated";assert(!auth.verifyFounderSession(token,now));process.env.SCRIPTX_FOUNDER_PASSCODE=pass;
  assert(!auth.isFounderRequest(make("GET",undefined,{"x-founder":"true","authorization":"Bearer "+token})));
  assert(!auth.isFounderRequest(make("GET",undefined,{cookie:auth.FOUNDER_COOKIE_NAME+"="+token+"; "+auth.FOUNDER_COOKIE_NAME+"="+token})));
  const badOrigin=await route.POST(make("POST",{passcode:pass},{origin:"https://attacker.example","sec-fetch-site":"cross-site"}));assert.equal(badOrigin.status,403);
  assert.equal((await route.POST(make("POST",{passcode:pass},{origin:"https://attacker.example"}))).status,403);
  assert.equal((await route.POST(make("POST",{passcode:pass},{"sec-fetch-site":"same-site"}))).status,403);
  assert.equal((await route.POST(make("POST",{passcode:pass},{"content-type":"text/plain"}))).status,401);
  assert.equal((await route.POST(make("POST",{"passcode":"x".repeat(3000)}))).status,401);
  assert.equal((await route.POST(make("POST",{passcode:"incorrect"}))).status,401);
  const login=await route.POST(make("POST",{passcode:pass}));assert.equal(login.status,200);assert.deepEqual(await login.json(),{enabled:true,authenticated:true});
  const c=login.headers.get("set-cookie");assert(c.startsWith("__Host-scriptx-founder="));assert(c.includes("Max-Age=2592000"));for(const flag of ["Path=/","HttpOnly","Secure","SameSite=Strict"])assert(c.includes(flag));assert(!c.includes(pass));assert.equal(login.headers.get("cache-control"),"no-store");
  const cookie=c.split(";")[0],logged=make("GET",undefined,{cookie});
  assert(auth.isFounderRequest(logged));assert.deepEqual(await route.GET(logged).json(),{enabled:true,authenticated:true});
  const logout=route.DELETE(make("DELETE",undefined,{cookie}));assert.equal(logout.status,200);assert(logout.headers.get("set-cookie").includes("Max-Age=0"));assert.deepEqual(await logout.json(),{enabled:true,authenticated:false});
  assert.equal(route.DELETE(make("DELETE",undefined,{origin:"https://attacker.example",cookie})).status,403);
  // Per-IP quota and globally bounded attempts fail closed despite spoofed IPs.
  const later=Date.now()+16*60*1000;
  for(let i=0;i<5;i++)assert(auth.takeFounderLoginAttempt(make("POST",{},{"x-forwarded-for":"198.51.100.1"}),later));
  assert(!auth.takeFounderLoginAttempt(make("POST",{},{"x-forwarded-for":"1.1.1.1, 198.51.100.1"}),later));
  for(let i=2;i<=26;i++)assert(auth.takeFounderLoginAttempt(make("POST",{},{"x-forwarded-for":"198.51.100."+i}),later));
  assert(!auth.takeFounderLoginAttempt(make("POST",{},{"x-forwarded-for":"198.51.100.99"}),later));
  assert(auth.takeFounderLoginAttempt(make("POST",{},{"x-forwarded-for":"198.51.100.1"}),later+16*60*1000));
  console.log("PASS founder disabled/config validation, constant-time hash authentication, random opaque cookie, canonical/tamper/expiry/rotation/duplicate-cookie checks, status/logout, same-origin CSRF, bounded request body, per-IP + global limits. No network/provider calls.");
 }finally{if(original===undefined)delete process.env.SCRIPTX_FOUNDER_PASSCODE;else process.env.SCRIPTX_FOUNDER_PASSCODE=original;}
})().catch(e=>{console.error(e);process.exitCode=1;});
