export function motionFilter({threshold=7,release=3,interval=120}={}){
  if(![threshold,release,interval].every(Number.isFinite)||release<0||threshold<=release||interval<0)throw Error("Invalid motion settings");
  let gravity=null,armed=true,last=-Infinity;
  return {reset(){gravity=null;armed=true;last=-Infinity;},sample(event,now){
    const valid=v=>v&&[v.x,v.y,v.z].every(n=>Number.isFinite(n)&&Math.abs(n)<=1000);
    if(!event||!Number.isFinite(now))return {available:false,pulse:false,level:0};
    let a=event.acceleration;if(valid(a))gravity=null;
    if(!valid(a)){
      const g=event.accelerationIncludingGravity;
      if(!valid(g))return {available:false,pulse:false,level:0};
      if(!gravity){gravity={x:g.x,y:g.y,z:g.z};return {available:true,pulse:false,level:0};}
      for(const k of ["x","y","z"])gravity[k]=gravity[k]*.88+g[k]*.12;
      a={x:g.x-gravity.x,y:g.y-gravity.y,z:g.z-gravity.z};
    }
    const level=Math.hypot(a.x,a.y,a.z);
    if(level<release)armed=true;
    const pulse=armed&&level>=threshold&&now-last>=interval;
    if(pulse){armed=false;last=now;}
    return {available:true,pulse,level};
  }};
}
