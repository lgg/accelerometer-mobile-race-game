export function createRace({target=100,seconds=45,maxPlayers=4,random=Math.random,allowReconnect=false}={}){
  if(![60,100,150].includes(target)||![30,45,60].includes(seconds)||!Number.isInteger(maxPlayers)||maxPlayers<1||maxPlayers>4)throw Error("Invalid settings");
  let phase="lobby", round=0, startAt=0, endAt=0, winner=null, players=new Map();
  const colors=["mint","blue","pink","gold"];
  function add(id,name,{bot=false,connected=true}={}){
    if(phase!=="lobby"||players.size>=maxPlayers||typeof id!=="string"||!id||id.length>80||players.has(id)||typeof bot!=="boolean")return false;
    const slot=colors.findIndex(c=>![...players.values()].some(p=>p.color===c));
    players.set(id,{id,name:String(name||"Racer").trim().slice(0,24)||"Racer",color:colors[slot],bot,connected:Boolean(connected),score:0,last:-Infinity});return true;
  }
  function connection(id,connected,{preserve=false}={}){
    const p=players.get(id);if(!p||p.bot)return false;
    if(!connected&&phase==="lobby"&&!preserve){players.delete(id);return true;}
    p.connected=Boolean(connected);
    if(!preserve&&(phase==="running"||phase==="countdown")&&![...players.values()].some(p=>p.connected&&!p.bot)){phase="finished";winner=null;}
    return true;
  }
  function start(now){
    if(phase!=="lobby"||!Number.isFinite(now)||![...players.values()].some(p=>p.connected&&!p.bot))return false;
    round++;phase="countdown";startAt=now+3000;endAt=startAt+seconds*1000;winner=null;
    for(const p of players.values()){p.score=0;p.last=-Infinity;}
    return true;
  }
  function finish(id){phase="finished";winner=id;}
  function tick(now){
    if(!Number.isFinite(now))return;
    if(phase==="countdown"&&now>=startAt){if(!allowReconnect&&![...players.values()].some(p=>p.connected&&!p.bot)){finish(null);return;}phase="running";}
    if(phase!=="running")return;
    if(now>=endAt){
      const contenders=[...players.values()].filter(p=>p.connected).sort((a,b)=>b.score-a.score);
      finish(contenders.length&&contenders[0].score>0&&(contenders.length===1||contenders[0].score!==contenders[1].score)?contenders[0].id:null);return;
    }
    for(const p of players.values()){
      if(p.bot&&now-p.last>=220&&random()<0.45){p.last=now;p.score=Math.min(target,p.score+2);if(p.score>=target){finish(p.id);break;}}
    }
  }
  function move(id,requestedRound,now,points=2){
    if(phase!=="running"||requestedRound!==round||now<startAt||now>=endAt||!Number.isFinite(now)||!Number.isInteger(points)||points<1||points>4)return false;
    const p=players.get(id);
    if(!p||p.bot||!p.connected||now-p.last<120)return false;
    p.last=now;p.score=Math.min(target,p.score+points);if(p.score>=target)finish(id);return true;
  }
  function removeOffline(id){const p=players.get(id);if(!p||p.connected||p.bot||phase!=="lobby")return false;return players.delete(id);}
  function reset({preserveOffline=new Set()}={}){
    if(phase!=="finished")return false;
    for(const [id,p] of players){if(!p.connected&&!preserveOffline.has(id))players.delete(id);else {p.score=0;p.last=-Infinity;}}
    phase="lobby";winner=null;return true;
  }
  function snapshot(now){
    return {phase,round,target,seconds,winner,remaining:phase==="countdown"?Math.max(0,startAt-now):phase==="running"?Math.max(0,endAt-now):0,players:[...players.values()].map(({id,name,color,bot,connected,score})=>({id,name,color,bot,connected,score}))};
  }
  return {add,connection,start,tick,move,reset,snapshot,removeOffline};
}
