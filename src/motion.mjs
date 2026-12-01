export function motionFilter({noise=1.5,ceiling=16,interval=160}={}){
  if(![noise,ceiling,interval].every(Number.isFinite)||noise<0||ceiling<=noise||interval<120)throw Error("Invalid motion settings");
  let gravity=null,level=0,last=null,lastPulse=null;
  const empty=()=>({available:false,pulse:false,level:0,intensity:0,points:0});
  return {reset(){gravity=null;level=0;last=null;lastPulse=null;},sample(event,now){
    const valid=v=>v&&[v.x,v.y,v.z].every(n=>Number.isFinite(n)&&Math.abs(n)<=1000);
    if(!event||!Number.isFinite(now)||(last!==null&&now<=last))return empty();
    const dt=last===null?16:Math.min(250,now-last);
    if(last!==null&&now-last>500){gravity=null;level=0;lastPulse=null;}
    let a=event.acceleration;
    if(valid(a))gravity=null;
    else{
      const g=event.accelerationIncludingGravity;
      if(!valid(g))return empty();
      if(!gravity){gravity={x:g.x,y:g.y,z:g.z};last=now;return {...empty(),available:true};}
      const alpha=1-Math.exp(-dt/450);
      for(const k of ["x","y","z"])gravity[k]+=alpha*(g[k]-gravity[k]);
      a={x:g.x-gravity.x,y:g.y-gravity.y,z:g.z-gravity.z};
    }
    const magnitude=Math.min(ceiling,Math.hypot(a.x,a.y,a.z));
    level+=(magnitude-level)*(1-Math.exp(-dt/(magnitude>level?75:150)));
    last=now;
    const intensity=Math.max(0,Math.min(1,(level-noise)/(ceiling-noise)));
    // No wait for a return to zero: sustained movement earns points continuously.
    // Require current movement as well as a nonzero smoothed level to avoid scoring while stationary.
    const pulse=magnitude>noise&&intensity>0&&(lastPulse===null||now-lastPulse>=interval);
    const points=pulse?Math.max(1,Math.min(4,Math.ceil(intensity*4))):0;
    if(pulse)lastPulse=now;
    return {available:true,pulse,level,intensity,points};
  }};
}
export function isMobileDevice(nav=globalThis.navigator){
  if(!nav)return false;
  return nav.userAgentData?.mobile===true||/Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent||"")||(/Mac/i.test(nav.platform||"")&&(nav.maxTouchPoints||0)>1);
}
