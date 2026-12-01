// All platforms use the same physical units and time-based scoring.
export const MOTION_TICK=200, SENSOR_STALE=250;
export function motionFilter({noise=.9,ceiling=9,interval=MOTION_TICK}={}){
  if(![noise,ceiling,interval].every(Number.isFinite)||noise<0||ceiling<=noise||interval<160)throw Error("Invalid motion settings");
  let gravity=null,level=0,last=null,source=null,credit=0,lastTake=null,peak=0,dtAvg=null;
  const valid=v=>v&&[v.x,v.y,v.z].every(n=>Number.isFinite(n)&&Math.abs(n)<=1000);
  const empty=()=>({available:false,intensity:0,level:0});
  function reset(){gravity=null;level=0;last=null;source=null;credit=0;lastTake=null;peak=0;dtAvg=null;}
  function sample(event,now){
    if(!event||!Number.isFinite(now)||(last!==null&&now<=last))return empty();
    // Prefer the same raw sensor path on both platforms instead of OS-specific linear acceleration filters.
    const raw=valid(event.accelerationIncludingGravity),linear=valid(event.acceleration);
    if(!raw&&!linear)return empty();
    const next=raw?"gravity":"linear";
    if(source!==next||(last!==null&&now-last>SENSOR_STALE))reset();
    const dt=last===null?0:now-last;source=next;
    let a=event.acceleration;
    if(raw){
      const g=event.accelerationIncludingGravity;
      if(!gravity){gravity={x:g.x,y:g.y,z:g.z};last=now;return {available:true,intensity:0,level:0,source};}
      const alpha=1-Math.exp(-dt/650);
      for(const k of ["x","y","z"])gravity[k]+=alpha*(g[k]-gravity[k]);
      a={x:g.x-gravity.x,y:g.y-gravity.y,z:g.z-gravity.z};
    }
    const physicalMagnitude=Math.hypot(a.x,a.y,a.z),magnitude=Math.min(ceiling,physicalMagnitude);
    const intensity=Math.max(0,Math.min(1,(magnitude-noise)/(ceiling-noise)));
    // Integrate physical movement over elapsed time, not the number of browser events.
    if(dt>0){credit=Math.min(5,credit+intensity*4*dt/interval);dtAvg=dtAvg===null?dt:dtAvg*.9+dt*.1;}
    level+=(magnitude-level)*(1-Math.exp(-(dt||16)/110));peak=Math.max(peak,physicalMagnitude);last=now;
    return {available:true,intensity:Math.max(0,Math.min(1,(level-noise)/(ceiling-noise))),level,source};
  }
  function take(now){
    if(!Number.isFinite(now)||last===null||now<last||now-last>SENSOR_STALE){credit=0;level=0;return 0;}
    if(lastTake!==null&&now-lastTake<interval-10)return 0;
    lastTake=now;const points=Math.min(4,Math.floor(credit+1e-9));credit-=points;return points;
  }
  return {reset,sample,take,clearCredit(){credit=0;},diagnostics(){return {source,hz:dtAvg?1000/dtAvg:0,level,peak,last};}};
}
export function requestVibration(nav,pattern,visible=true){
  if(!visible)return "hidden";
  if(typeof nav?.vibrate!=="function")return "unsupported";
  try{return nav.vibrate(pattern)?"accepted":"blocked";}catch{return "blocked";}
}
export function isMobileDevice(nav=globalThis.navigator){
  if(!nav)return false;
  return nav.userAgentData?.mobile===true||/Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent||"")||(/Mac/i.test(nav.platform||"")&&(nav.maxTouchPoints||0)>1);
}
