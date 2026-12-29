import { PipelineError } from "./url-resolver";
const MODELS=["whisper-large-v3-turbo","whisper-large-v3"] as const;
type SpeechModel=typeof MODELS[number];
type Usage={at:number;model:SpeechModel;seconds:number};
type Reservation={remaining:Record<SpeechModel,number>;calls:Record<SpeechModel,number>};
const state=globalThis as typeof globalThis & {__scriptxSpeechBudget?:{usage:Usage[];reservations:Map<string,Reservation>}};
const HOURLY=1500, DAILY=6000;
function get():{usage:Usage[];reservations:Map<string,Reservation>}{return state.__scriptxSpeechBudget??=( {usage:[],reservations:new Map<string,Reservation>()} );}
function limitError(){return new PipelineError("rate_limit","Free speech audio budget is unavailable. Wait for the rolling free-tier window to recover.",429);}
function validModel(model:string):model is SpeechModel{return MODELS.includes(model as SpeechModel);}
function secondsFor(duration:number){if(!Number.isFinite(duration)||duration<=0)throw limitError();return Math.ceil(Math.max(10,duration));}
function available(model:SpeechModel,now=Date.now()){
  const s=get();s.usage=s.usage.filter(u=>u.at>now-86400000);
  const day=s.usage.filter(u=>u.model===model).reduce((n,u)=>n+u.seconds,0);
  const hour=s.usage.filter(u=>u.model===model&&u.at>now-3600000).reduce((n,u)=>n+u.seconds,0);
  const pending=[...s.reservations.values()].reduce((n,r)=>n+r.remaining[model],0);
  return Math.max(0,Math.min(HOURLY-hour-pending,DAILY-day-pending));
}
function availableCalls(model:SpeechModel,now=Date.now()){
  const s=get();const daily=s.usage.filter(u=>u.model===model&&u.at>now-86400000).length;
  const minute=s.usage.filter(u=>u.model===model&&u.at>now-60000).length;
  const pending=[...s.reservations.values()].reduce((n,r)=>n+r.calls[model],0);
  return Math.max(0,Math.min(8-minute-pending,80-daily-pending));
}
export function reserveLongSpeechBudget(id:string,chunkLengths:number[]):()=>void{
  if(get().reservations.has(id)||!chunkLengths.length)throw limitError();
  // Reserve worst-case one turbo and one alternate model attempt for each chunk.
  const amount=chunkLengths.reduce((n,x)=>n+secondsFor(x),0);
  if(MODELS.some(m=>available(m)<amount||availableCalls(m)<chunkLengths.length))throw limitError();
  get().reservations.set(id,{remaining:{"whisper-large-v3-turbo":amount,"whisper-large-v3":amount},calls:{"whisper-large-v3-turbo":chunkLengths.length,"whisper-large-v3":chunkLengths.length}});
  return ()=>{get().reservations.delete(id);};
}
export function consumeSpeechBudget(model:string,duration:number,reservationId?:string){
  if(!validModel(model))return; // Other providers remain independently disabled/configured by owner.
  const seconds=secondsFor(duration),s=get();
  if(reservationId){
    const r=s.reservations.get(reservationId);
    if(!r||r.remaining[model]<seconds||r.calls[model]<1)throw limitError();
    r.remaining[model]-=seconds;r.calls[model]--;
  }else if(available(model)<seconds||availableCalls(model)<1)throw limitError();
  // Charge local conservative budget on attempt, including a provider-side rejection.
  s.usage.push({at:Date.now(),model,seconds});
}
export function speechBudgetSnapshot(){return Object.fromEntries(MODELS.map(m=>[m,available(m)]));}
