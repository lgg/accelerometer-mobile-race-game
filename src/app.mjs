import {createRace} from './engine.mjs?v=1.1.4';
import {motionFilter,isMobileDevice,MOTION_TICK,SENSOR_STALE,requestVibration} from './motion.mjs?v=1.1.4';
import {validateState, parseInvite, acceptState, parseShortCode, formatShortCode, newShortCode, ROOM_SIZES, DEFAULT_ROOM_SIZE} from './protocol.mjs?v=1.1.4';
import {CONNECT_TIMEOUT, REGISTER_TIMEOUT, MAX_ATTEMPTS, STARTUP_TIMEOUT, RESUME_TIMEOUT, PROTOCOL_VERSION, RECONNECT_GRACE, HEARTBEAT_INTERVAL, HOST_STALE, CLIENT_STALE, registrationState, iceConfig, readTurn, monitorConnection, createWebRtcPeer} from './network.mjs?v=1.1.4';
import {createRelayPeer,startRoomDirectory,lookupRoomCode} from './relay.mjs?v=1.1.4';
function boot(){
  const $=id=>document.getElementById(id);
  const now=()=>performance.now();
  const randomId=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("");
  const validRoom=s=>/^mr-(?:r-)?[a-f0-9]{32}$/.test(s);
  const validToken=s=>typeof s==="string"&&/^[a-f0-9]{32}$/.test(s);
  const libraries=new Map();
  function loadScript(name,url,check){
    if(check())return Promise.resolve();
    if(libraries.has(name))return libraries.get(name);
    const promise=new Promise((resolve,reject)=>{
      const script=document.createElement("script");script.src=url;script.async=true;script.crossOrigin="anonymous";
      const fail=()=>{clearTimeout(timer);script.remove();reject(new Error(name+" could not load. Check your internet connection and retry."));};
      const timer=setTimeout(fail,12000);
      script.onerror=fail;script.onload=()=>{clearTimeout(timer);if(check())resolve();else fail();};
      document.head.append(script);
    }).catch(error=>{libraries.delete(name);throw error;});
    libraries.set(name,promise);return promise;
  }
  const loadPeer=()=>loadScript("PeerJS","https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js",()=>typeof window.Peer==="function");
  const loadRelay=()=>loadScript("MQTT relay library","https://cdn.jsdelivr.net/npm/mqtt@5.15.1/dist/mqtt.min.js",()=>typeof window.mqtt?.connect==="function");
  const loadQR=()=>loadScript("QR library","https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js",()=>typeof window.qrcode==="function");
  const mobile=isMobileDevice();let session=null,mode="home",generation=0,theme="dark",audio=null;
  try{theme=localStorage.getItem("motionrace-theme")==="light"?"light":"dark";}catch{}
  function applyTheme(){
    document.documentElement.dataset.theme=theme;$("theme").textContent=theme==="dark"?"☀ Light":"☾ Dark";
    $("theme").setAttribute("aria-label","Switch to "+(theme==="dark"?"light":"dark")+" theme");
    document.querySelector('meta[name="theme-color"]').content=theme==="dark"?"#10141e":"#f4f7fa";
    try{localStorage.setItem("motionrace-theme",theme);}catch{}
  }
  applyTheme();$("theme").onclick=()=>{theme=theme==="dark"?"light":"dark";applyTheme();};
  function show(id){for(const x of ["home","setup","game"])$(x).hidden=x!==id;window.scrollTo(0,0);}
  function status(msg){$("setup-status").textContent=msg;}
  function active(s){return Boolean(s&&session===s&&!s.closed);}
  function safeSend(conn,data){if(!conn?.open)return false;try{const volatile=data.type==="state"&&data.sync==null;const limit=volatile?65536:262144;if((conn.dataChannel?.bufferedAmount||0)>limit)return false;const result=conn.send(data);return result!==false&&conn.open;}catch{return false;}}
  function stopSession(graceful=false){
    generation++;
    const s=session;session=null;if(!s)return;
    s.closed=true;s.directoryStop?.();s.lookupCancel?.();clearInterval(s.loop);clearInterval(s.watchdog);clearInterval(s.heartbeat);clearInterval(s.helloTimer);clearTimeout(s.retry);clearTimeout(s.connectTimeout);clearTimeout(s.startupTimeout);clearTimeout(s.resumeTimer);clearTimeout(s.sensorTimer);clearInterval(s.motionLoop);clearTimeout(s.reconnectSignal);
    for(const timer of s.handshakes?.values()||[])clearTimeout(timer);for(const d of s.diagnostics.values())d.dispose?.();s.diagnostics.clear();
    if(typeof navigator.vibrate==="function")try{navigator.vibrate(0);}catch{}
    if(s.motionHandler)window.removeEventListener("devicemotion",s.motionHandler);
    if(s.wake)Promise.resolve(s.wake.release()).catch(()=>{});
    const dispose=()=>{for(const c of s.connections||[])try{c.close();}catch{}try{s.conn?.close();}catch{}try{s.peer?.destroy();}catch{}};
    if(graceful){
      let sent=false;
      if(s.mode==="join"&&s.conn?.open)sent=safeSend(s.conn,{type:"leave"});
      if(s.mode==="host")for(const [c] of s.members)sent=safeSend(c,{type:"room-closed"})||sent;
      if(s.compat&&s.peer?.flushAndDestroy){s.peer.flushAndDestroy();return;}
      // Give a direct data channel a bounded opportunity to deliver its last control message.
      if(sent&&!s.compat){setTimeout(dispose,300);return;}
    }
    dispose();
  }
  function cleanURL(){if(location.search||location.hash)try{history.replaceState(null,"",location.pathname);}catch{}}
  function go(next,room=""){
    if(next==="home"&&session&&session.state&&["running","countdown"].includes(session.state.phase)&&!confirm("Leave the current race?"))return;
    stopSession(true);mode=next;if(next==="home"){cleanURL();show("home");return;}
    $("setup-title").textContent={host:"Host a game",join:"Join a game",solo:"Solo race"}[next];
    $("setup-desc").textContent={host:"Open this screen on a computer or TV, then invite friends.",join:"Enter the 8-digit code from the host screen or paste an invite link.",solo:mobile?"Race against bots by moving your phone.":"Race against bots using Space or the Boost button."}[next];
    $("room-fields").hidden=next!=="join";$("race-fields").hidden=next==="join";$("bot-field").hidden=next!=="solo";$("capacity-field").hidden=next!=="host";
    $("network-options").hidden=next==="solo";$("compat-field").hidden=next!=="host";$("compat").checked=next==="host";$("room-code").required=next==="join";$("room-code").value=room;$("submit").disabled=false;
    $("submit").textContent={host:"Create room",join:"Connect",solo:"Play solo"}[next];status("");show("setup");
  }
  document.querySelectorAll("[data-go]").forEach(b=>b.onclick=()=>go(b.dataset.go));
  $("room-code").addEventListener("input",()=>{const field=$("room-code"),value=field.value;if(/^[0-9\s-]+$/.test(value)){const digits=value.replace(/[\s-]/g,"");if(digits.length<=8){const formatted=digits.length>4?digits.slice(0,4)+" "+digits.slice(4):digits;if(value!==formatted)field.value=formatted;}}});
  function audioUnlock(){
    if(!$("sound").checked)return;
    try{const Audio=window.AudioContext||window.webkitAudioContext;if(!Audio)return;audio||=new Audio();if(audio.state==="suspended")audio.resume().catch(()=>{});}catch{}
  }
  function vibrate(pattern){const result=requestVibration(navigator,pattern,document.visibilityState==="visible");$("vibration-status").textContent={accepted:"Vibration request accepted by browser (physical vibration not confirmed).",blocked:"Vibration blocked. Check browser and system vibration settings, Silent and Do Not Disturb modes.",unsupported:"Automatic vibration is unavailable in this browser; use sound and visual feedback.",hidden:"Vibration requires the visible game screen."}[result];return result;}
  $("test-vibration").onclick=()=>{audioUnlock();if(active(session))vibrate([500,150,500]);};
  function signal(kind){
    if($("feedback").checked){
      if(mobile)vibrate(kind==="finish"?[220,100,220]:180);
      for(const panel of [$("race-panel"),$("controller")]){panel.classList.remove("flash");void panel.offsetWidth;panel.classList.add("flash");}
    }
    if($("sound").checked&&audio?.state==="running")try{
      const osc=audio.createOscillator(),gain=audio.createGain(),t=audio.currentTime;
      osc.type="sine";osc.frequency.setValueAtTime(kind==="finish"?740:440,t);osc.frequency.exponentialRampToValueAtTime(kind==="finish"?1100:660,t+.16);
      gain.gain.setValueAtTime(.0001,t);gain.gain.exponentialRampToValueAtTime(.09,t+.025);gain.gain.exponentialRampToValueAtTime(.0001,t+.22);
      osc.connect(gain);gain.connect(audio.destination);osc.start(t);osc.stop(t+.23);
    }catch{}
  }
  $("sound").addEventListener("change",audioUnlock);
  function openGame(s){
    $("mode-label").textContent={host:"HOST SCREEN",join:"PLAYER CONTROLLER",solo:"SOLO MODE"}[s.mode];
    $("host-controls").hidden=s.mode==="join";$("invite").hidden=s.mode!=="host";$("controller").hidden=s.mode==="host";
    $("lanes").replaceChildren();$("lanes").dataset.compact="false";s.lanes=new Map();$("race-result").hidden=true;$("race-result").dataset.outcome="";$("result-title").textContent="";$("result-message").textContent="";
    $("race-title").textContent="Waiting for racers";$("race-status").textContent="";$("timer").textContent="—";$("start").disabled=true;$("again").hidden=true;$("start").hidden=false;
    $("retry-host").hidden=true;$("retry-connection").hidden=true;$("boost").disabled=true;$("boost").hidden=mobile;$("motion").hidden=true;$("motion-alert").hidden=true;$("motion-meter").hidden=!mobile;$("controller-title").textContent="Ready?";$("motion-status").textContent=mobile?"Checking motion sensor…":"Use Space or Boost during the race.";$("motion").disabled=false;$("motion").textContent="Enable motion";$("meter").style.width="0%";
    $("qr").replaceChildren();$("network-status").textContent="";$("copy-status").textContent="";$("connection-status").textContent="";$("controller").classList.remove("flash");$("game").dataset.mode=s.mode;$("host-diagnostics").textContent="";$("join-diagnostics").textContent="";$("sensor-diagnostics").textContent="";$("test-vibration").hidden=!mobile;$("vibration-status").textContent=mobile?(typeof navigator.vibrate==="function"?"Test vibration to check device feedback.":"Automatic vibration is not supported in this browser. The test will report support."):"";$("motion-details").hidden=!mobile;$("native-haptic-test").hidden=!mobile||typeof navigator.vibrate==="function"||!(/iPhone|iPad|iPod/i.test(navigator.userAgent||"")||(/Mac/i.test(navigator.platform||"")&&(navigator.maxTouchPoints||0)>1));show("game");if(mobile&&s.mode!=="host")startMotion(s);
  }
  function el(tag,cls,text){const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;}
  function renderResult(s,state,me,win){
    const panel=$("race-result");
    if(state.phase!=="finished"||s.mode!=="host"&&!me){panel.hidden=true;return;}
    const outcome=s.mode==="host"?(win?"winner":"neutral"):!win?"neutral":state.winner===s.playerId?"winner":"loser";
    const title=outcome==="winner"?(s.mode==="host"?win.name+" wins!":"You win!"):outcome==="loser"?"Good luck next time!":"Round over!";
    const message=s.mode==="host"?(win?win.score+" points · What a race!":"No winner this round. Ready for a rematch?"):outcome==="winner"?me.score+" points · You left the competition in the dust!":outcome==="loser"?(win.name+" takes the win. More turbo next time!"):("No winner this round. Bring on the rematch!");
    if($("result-title").textContent!==title)$("result-title").textContent=title;
    if($("result-message").textContent!==message)$("result-message").textContent=message;
    panel.dataset.outcome=outcome;panel.hidden=false;
  }
  function render(s,state){
    if(!active(s)||!validateState(state))return;
    const prev=s.state;if(!acceptState(prev,state))return;s.state=state;
    const me=state.players.find(p=>p.id===s.playerId),win=state.players.find(p=>p.id===state.winner);
    renderResult(s,state,me,win);
    const n=state.players.filter(p=>p.connected&&!p.bot).length;$("lanes").dataset.compact=String(state.players.length>8);
    const title={lobby:"Waiting for racers",countdown:"Get ready!",running:"Race in progress",finished:win?win.name+" wins!":"Round ended — no winner"}[state.phase];
    if($("race-title").textContent!==title)$("race-title").textContent=title;
    $("timer").textContent=["running","countdown"].includes(state.phase)?String(Math.ceil(state.remaining/1000)):"—";
    const note=state.phase==="lobby"?n+" player"+(n===1?"":"s")+" ready"+(s.mode==="solo"?"":" · "+state.players.length+"/"+state.maxPlayers+" slots occupied")+" · First to "+state.target+" points":state.phase==="countdown"?"Get your controller ready":state.phase==="running"?"First to "+state.target+" points wins":"Final scores · "+(win?"Congratulations!":"Tie, timeout with no score, or all players left.");
    if($("race-status").textContent!==note)$("race-status").textContent=note;
    for(const [id,lane] of s.lanes)if(!state.players.some(p=>p.id===id)){lane.root.remove();s.lanes.delete(id);}
    for(const p of state.players){
      let l=s.lanes.get(p.id);
      if(!l){
        const root=el("div","lane"),label=el("div","lane-label"),name=el("span"),score=el("span"),track=el("div","track"),trail=el("div","trail"),racer=el("div","racer","➜");
        track.setAttribute("aria-hidden","true");label.append(name,score);track.append(trail,racer);root.append(label,track);$("lanes").append(root);
        l={root,name,score,track,trail,racer};s.lanes.set(p.id,l);
      }
      l.root.dataset.self=String(p.id===s.playerId);
      const name=p.name+(p.id===s.playerId?" (you)":"")+(p.bot?" · BOT":"")+(p.connected?"":" · offline");
      if(l.name.textContent!==name)l.name.textContent=name;
      const score=p.score+" / "+state.target;if(l.score.textContent!==score)l.score.textContent=score;
      const progress=p.score/state.target;l.track.style.setProperty("--lane","var(--"+p.color+")");l.track.style.setProperty("--progress",String(progress));l.trail.style.width=progress*100+"%";
    }
    if(s.mode!=="join"){
      $("start").hidden=state.phase!=="lobby";$("start").disabled=n===0||Boolean(s.offline&&s.mode==="host");$("again").hidden=state.phase!=="finished";
    }
    if(s.mode!=="host"){
      const connected=s.mode==="solo"||s.ready&&s.conn?.open&&!s.awaitingFresh&&!s.offline;
      const wasMoving=s.canMove;s.canMove=Boolean(connected&&me?.connected&&state.phase==="running"&&document.visibilityState==="visible");if(mobile&&(!s.canMove||!wasMoving))s.filter.clearCredit();$("boost").disabled=mobile||!s.canMove;
      $("controller-title").textContent=!connected?"Connecting…":!me?"Waiting for registration":state.phase==="running"?"Go!":state.phase==="finished"?"Race complete":state.phase==="countdown"?"Get ready!":"Waiting for start";
      if(!prev||prev.round!==state.round||prev.phase!==state.phase){
        if(state.phase==="running"){s.filter.clearCredit();s.lastPulse=-Infinity;if(s.startFeedback!==state.round){s.startFeedback=state.round;s.motionQuietUntil=now()+250;signal("start");}}else $("meter").style.width="0%";
        if(state.phase==="finished"&&s.finishFeedback!==state.round){s.finishFeedback=state.round;signal("finish");}
      }
    }
    syncWake(s);
  }
  function sendState(s,c,id,type="state",state=s.race.snapshot(now()),sync=null){return safeSend(c,{type,id,state,revision:++s.revision,sync});}
  function publish(s){
    if(!active(s)||!s.race)return;
    const publication=s.publication=(s.publication||0)+1;const t=now(),snapshot=s.race.snapshot(t);render(s,snapshot);
    const key=snapshot.round+":"+snapshot.phase+":"+snapshot.players.map(p=>p.id+":"+p.connected+":"+p.score).join(",");const large=snapshot.players.length>8,interval=snapshot.phase==="running"||snapshot.phase==="countdown"?(large?400:250):1200;
    for(const [conn,record] of s.members||[])if(record?.confirmed){if(s.publication!==publication)return;if(record.lastKey!==key||t-(record.lastSent??-Infinity)>=interval){if(t-(record.lastSent??-Infinity)<(large?400:180)&&record.lastPhase===snapshot.phase&&record.lastRound===snapshot.round)continue;if(!sendState(s,conn,record.id,"state",snapshot))continue;if(s.publication!==publication)return;record.lastKey=key;record.lastSent=t;record.lastPhase=snapshot.phase;record.lastRound=snapshot.round;}}
  }
  function pulse(s,points=2){
    if(!active(s)||!s.canMove||s.state?.phase!=="running"||document.visibilityState!=="visible"||now()-s.lastPulse<120)return;
    s.lastPulse=now();
    if(s.mode==="solo"){s.race.move(s.playerId,s.state.round,s.lastPulse,points);publish(s);}
    else if(s.ready&&s.conn?.open)safeSend(s.conn,{type:"move",round:s.state.round,points});
  }
  $("boost").onclick=()=>{if(mobile)return;audioUnlock();if(session)pulse(session);};
  window.addEventListener("keydown",event=>{
    if(mobile||event.code!=="Space"||!session||$("boost").disabled||event.target?.isContentEditable||(/^(INPUT|SELECT|TEXTAREA|BUTTON|A)$/.test(event.target?.tagName||"")&&event.target!==$("boost")))return;
    event.preventDefault();if(event.repeat)return;audioUnlock();pulse(session);
  });
  async function syncWake(s){
    const wanted=active(s)&&s.state&&["countdown","running"].includes(s.state.phase)&&(s.mode!=="join"||s.ready)&&document.visibilityState==="visible";
    if(!wanted){if(s.wake){const w=s.wake;s.wake=null;try{await w.release();}catch{}}return;}
    if(!navigator.wakeLock||s.wake||s.wakePending||(s.wakeRetryAt||0)>now())return;
    s.wakePending=true;try{
      const lock=await navigator.wakeLock.request("screen");
      if(!active(s)||!["running","countdown"].includes(s.state?.phase)||(s.mode==="join"&&!s.ready)||document.visibilityState!=="visible"){await lock.release();return;}
      s.wake=lock;lock.addEventListener("release",()=>{if(s.wake===lock)s.wake=null;});
    }catch{s.wakeRetryAt=now()+10000;}finally{s.wakePending=false;}
  }
  function revalidate(s){
    if(!active(s)||s.rejected||s.exhausted||s.offline)return;
    if(s.mode==="host"){renderCodeStatus(s);s.hostResumeUntil=now()+RESUME_TIMEOUT;if(s.race&&!s.directoryStop&&!s.directoryStarting&&!s.peer?.disconnected&&!s.peer?.destroyed)advertiseRoom(s);if(s.race)publish(s);if(s.peer?.destroyed&&s.race){hostUnavailable(s,"Signaling stopped. Retry to restore the same room.");return;}if(s.peer?.disconnected)retrySignal(s);else if(s.race&&s.peer&&!s.peer.destroyed)$("network-status").textContent=s.compat?"Room online · encrypted experimental WebSocket relay.":"Room online · direct WebRTC connection when possible.";return;}
    if(s.mode!=="join")return;
    if(s.peer?.destroyed){finishJoin(s,"Connection service stopped. Retry the same room.");return;}
    if(s.peer?.disconnected)retrySignal(s);
    if(!s.conn){s.reconnectNow?.();return;}
    if(!s.ready)return;
    s.awaitingFresh=true;s.syncToken=randomId();s.canMove=false;$("boost").disabled=true;$("connection-status").textContent="Checking connection…";
    const conn=s.conn,challenge=s.syncToken;clearTimeout(s.resumeTimer);
    s.resumeTimer=setTimeout(()=>{if(active(s)&&s.conn===conn&&s.awaitingFresh&&s.syncToken===challenge)s.loseConnection?.("No fresh state after resume. Reconnecting…");},RESUME_TIMEOUT);
    safeSend(conn,{type:"heartbeat",id:s.playerId,sync:challenge});
  }
  document.addEventListener("visibilitychange",()=>{const s=session;if(!s)return;s.wakeRetryAt=0;s.filter.reset();if(document.visibilityState==="visible"){if(s.motionHandler){s.lastSensor=null;probeMotion(s);}if(s.mode==="solo"&&s.state)render(s,s.state);else revalidate(s);}else{clearTimeout(s.resumeTimer);s.canMove=false;$("boost").disabled=true;}syncWake(s);});
  window.addEventListener("offline",()=>{const s=session;if(!active(s)||s.mode==="solo"||s.rejected)return;s.offline=true;if(s.exhausted)return;clearTimeout(s.retry);s.retry=null;clearTimeout(s.reconnectSignal);s.reconnectSignal=null;clearTimeout(s.resumeTimer);s.canMove=false;$("boost").disabled=true;if(s.mode==="join"){if(s.conn)s.loseConnection?.("Network offline · waiting for connection…");}else {$("start").disabled=true;renderCodeStatus(s);}$(s.mode==="host"?"network-status":"connection-status").textContent="Network offline · waiting for connection…";});
  window.addEventListener("online",()=>{const s=session;if(!active(s)||s.mode==="solo")return;s.offline=false;revalidate(s);});
  function motionNotice(s,message,action=false,label="Enable motion"){
    if(!active(s))return;$("motion-status").textContent=message;$("motion-alert").hidden=!action;$("motion-alert-text").textContent=message;$("motion").hidden=!action;$("motion").textContent=label;
  }
  function probeMotion(s){
    clearTimeout(s.sensorTimer);s.motionProbeAt=now();motionNotice(s,"Checking motion sensor…");
    s.sensorTimer=setTimeout(()=>{if(active(s)&&document.visibilityState==="visible"&&(s.lastSensor==null||now()-s.lastSensor>1800))motionNotice(s,typeof window.DeviceMotionEvent?.requestPermission==="function"?"Motion access required. Tap Enable motion to play.":"No motion data. Check browser motion sensor settings, then retry.",true,typeof window.DeviceMotionEvent?.requestPermission==="function"?"Enable motion":"Retry motion");},2200);
  }
  function startMotion(s){
    if(!window.isSecureContext||!window.DeviceMotionEvent){motionNotice(s,"Motion unavailable. Open this game in a supported browser over HTTPS.",true);$("motion").hidden=true;return;}
    s.motionHandler=event=>{
      if(!active(s)||document.visibilityState!=="visible")return;
      const t=now(),reading=s.filter.sample(event,t);if(!reading.available)return;
      const recovered=s.lastSensor==null||t-s.lastSensor>1800||!$("motion-alert").hidden;s.lastSensor=t;
      if(recovered){clearTimeout(s.sensorTimer);motionNotice(s,"Motion ready. Move continuously to race.");}
      if(s.state?.phase==="running"||s.state?.phase==="lobby")$("meter").style.width=(reading.intensity*100).toFixed(0)+"%";
      if(!s.canMove||t<(s.motionQuietUntil||0))s.filter.clearCredit();
    };
    window.addEventListener("devicemotion",s.motionHandler,{passive:true});probeMotion(s);
    s.motionLoop=setInterval(()=>{
      if(!active(s)||document.visibilityState!=="visible")return;
      const t=now(),d=s.filter.diagnostics();
      if(s.lastSensor!=null&&t-s.lastSensor>1800){$("meter").style.width="0%";if($("motion-alert").hidden)motionNotice(s,"Motion sensor stopped. Check permissions and retry.",true,"Retry motion");}
      if(d.last!=null&&t-d.last>SENSOR_STALE)$("meter").style.width="0%";
      $("sensor-diagnostics").textContent=d.source?d.source+" · "+d.hz.toFixed(0)+" Hz · level "+d.level.toFixed(1)+" m/s² · peak "+d.peak.toFixed(1)+" m/s²":"No valid sensor readings yet";
      if(!s.canMove||t<(s.motionQuietUntil||0)){s.filter.clearCredit();return;}
      const points=s.filter.take(t);if(points>0)pulse(s,points);
    },MOTION_TICK);
  }
  $("motion").onclick=async()=>{
    const s=session;if(!active(s)||s.mode==="host"||!mobile||s.motionPending||!s.motionHandler)return;audioUnlock();
    s.motionPending=true;$("motion").disabled=true;
    try{
      if(typeof window.DeviceMotionEvent.requestPermission==="function"&&await window.DeviceMotionEvent.requestPermission()!=="granted")throw Error("Motion permission denied");
      if(!active(s))return;s.filter.reset();s.lastSensor=null;probeMotion(s);
    }catch(error){if(active(s))motionNotice(s,(error?.message||"Motion unavailable")+". Check browser permissions and retry.",true,"Enable motion");}
    finally{if(active(s)){$("motion").disabled=false;s.motionPending=false;}}
  };
  $("start").onclick=()=>{const s=session;if(!s?.race||s.mode==="host"&&s.offline)return;audioUnlock();if(s.mode==="host")expireReservations(s,now());s.race.start(now());publish(s);};
  $("again").onclick=()=>{const s=session;if(!s?.race)return;if(s.mode==="host")expireReservations(s,now());s.race.reset({preserveOffline:s.mode==="host"?new Set([...s.reservations.keys(),...[...s.members.values()].filter(rec=>s.confirmedIds.has(rec.id)).map(rec=>rec.id)]):undefined});if(s.mode==="host"){const ids=new Set(s.race.snapshot(now()).players.map(p=>p.id));for(const [token,id] of s.tokens)if(!ids.has(id)){s.tokens.delete(token);s.tokenAttempts.delete(token);}for(const id of s.reservations.keys())if(!ids.has(id))s.reservations.delete(id);for(const id of s.confirmedIds)if(!ids.has(id))s.confirmedIds.delete(id);for(const rec of [...s.members.values()])if(!ids.has(rec.id))rec.terminate();}publish(s);};
  function makeSession(mode){return {mode,closed:false,lastPulse:-Infinity,filter:motionFilter(),connections:new Set(),diagnostics:new Map(),members:new Map(),tokens:new Map(),tokenAttempts:new Map(),confirmedIds:new Set(),reservations:new Map(),handshakes:new Map(),lanes:new Map(),ready:false,canMove:false,revision:0,receivedRevision:0,offline:false};}
  function initLocal(s,race){s.race=race;openGame(s);publish(s);s.loop=setInterval(()=>{if(active(s)){s.race.tick(now());publish(s);}},100);}
  function solo(s,opts){
    s.playerId="solo";const race=createRace(opts);race.add(s.playerId,"You");
    for(let i=0;i<Number($("bots").value);i++)race.add("bot-"+i,["Nova","Turbo","Pixel"][i],{bot:true});
    initLocal(s,race);
  }
  function qrInvite(s,room){
    const url=new URL(location.pathname,location.origin);url.searchParams.set("room",room);url.searchParams.set("v","1.1.4");
    $("invite-link").value=url.href;$("invite-code").value=room;$("short-code").value=formatShortCode(s.shortCode);$("qr").textContent="Generating QR…";
    loadQR().then(()=>{
      if(!active(s))return;
      const qr=window.qrcode(0,"M");qr.addData(url.href);qr.make();const count=qr.getModuleCount(),scale=5,margin=4;
      const canvas=document.createElement("canvas");canvas.width=canvas.height=(count+margin*2)*scale;canvas.setAttribute("role","img");canvas.setAttribute("aria-label","Scan to join room");
      const ctx=canvas.getContext("2d");ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle="#111";
      for(let y=0;y<count;y++)for(let x=0;x<count;x++)if(qr.isDark(y,x))ctx.fillRect((x+margin)*scale,(y+margin)*scale,scale,scale);
      $("qr").replaceChildren(canvas);
    }).catch(()=>{if(active(s))$("qr").textContent="QR unavailable. Use the invite link or code.";});
  }
  async function copyField(id){
    const field=$(id),s=session;try{await navigator.clipboard.writeText(field.value);if(active(s))$("copy-status").textContent="Copied.";}
    catch{if(active(s)){field.focus();field.select();$("copy-status").textContent="Select and copy the highlighted text.";}}
  }
  $("copy").onclick=()=>copyField("invite-link");$("copy-code").onclick=()=>copyField("short-code");
  function expireReservations(s,t){
    let changed=false;
    for(const rec of [...s.members.values()])if(!rec.confirmed&&(rec.registrationUntil<=t||s.confirmedIds.has(rec.id)&&rec.reservationUntil<=t))rec.terminate();
    for(const [id,expiry] of s.reservations){if(t<expiry)continue;s.reservations.delete(id);s.confirmedIds.delete(id);for(const [token,value] of s.tokens)if(value===id){s.tokens.delete(token);s.tokenAttempts.delete(token);}s.race.removeOffline(id);changed=true;}
    if(changed)publish(s);
  }
  function hostConnection(s,c){
    if(!active(s)||s.connections.size>=(s.hostOptions?.maxPlayers||DEFAULT_ROOM_SIZE)*3){try{c.close();}catch{}return;}
    s.connections.add(c);let rec=null,closedFlag=false,rejecting=false,opened=false;
    const report=message=>{if(active(s))$("host-diagnostics").textContent=message;};
    const diagnostic=monitorConnection(c,report);s.diagnostics.set(c,diagnostic);
    function armHandshake(ms){clearHandshake();s.handshakes.set(c,setTimeout(()=>{if(!rec?.confirmed){report("Incoming registration timed out · "+diagnostic());terminate();}},ms));}
    armHandshake(CONNECT_TIMEOUT+5000);
    const openedChannel=()=>{if(opened||closedFlag||rejecting||rec)return;opened=true;report("Data channel open · awaiting registration");armHandshake(REGISTER_TIMEOUT);};
    c.on("open",openedChannel);if(c.open)openedChannel();
    function clearHandshake(){clearTimeout(s.handshakes.get(c));s.handshakes.delete(c);}
    function closed(){
      if(closedFlag)return;closedFlag=true;diagnostic.dispose?.();s.diagnostics.delete(c);clearHandshake();s.connections.delete(c);
      if(!active(s)||!rec||s.members.get(c)!==rec)return;
      s.members.delete(c);s.race.connection(rec.id,false,{preserve:true});
      const expiry=rec.confirmed?now()+RECONNECT_GRACE:rec.reservationUntil;
      if(s.confirmedIds.has(rec.id)&&expiry>now()&&s.race.snapshot(now()).players.some(p=>p.id===rec.id))s.reservations.set(rec.id,expiry);
      else {s.reservations.delete(rec.id);s.confirmedIds.delete(rec.id);s.race.removeOffline(rec.id);s.tokens.delete(rec.token);s.tokenAttempts.delete(rec.token);}
      publish(s);
    }
    function terminate(){closed();try{c.close();}catch{}}
    function reject(reason){if(rejecting||closedFlag)return;rejecting=true;safeSend(c,{type:"reject",reason});if(closedFlag)return;clearHandshake();s.handshakes.set(c,setTimeout(terminate,2000));}
    c.on("data",msg=>{
      if(!active(s)||closedFlag||rejecting||!msg||typeof msg!=="object"||Array.isArray(msg))return;
      if(!rec){
        if(msg.type==="hello"&&msg.version!==PROTOCOL_VERSION){reject("Incompatible game version. Refresh the game on all devices.");return;}
        if(msg.type!=="hello"||!validToken(msg.token)||typeof msg.name!=="string"||msg.name.length>24||!Number.isSafeInteger(msg.attempt)||msg.attempt<1){reject("Invalid player request.");return;}
        expireReservations(s,now());if(closedFlag||!active(s))return;let id=s.tokens.get(msg.token);if(id&&msg.attempt<=(s.tokenAttempts.get(msg.token)||0)){reject("Outdated connection attempt.");return;}
        const existing=Boolean(id&&s.race.snapshot(now()).players.some(p=>p.id===id));
        const replaced=[];let reservationUntil=0,registrationUntil=now()+REGISTER_TIMEOUT+5000;
        if(existing){
          reservationUntil=s.reservations.get(id)||0;
          for(const [other,old] of s.members)if(old.id===id&&other!==c){
            reservationUntil=old.confirmed?now()+RECONNECT_GRACE:old.reservationUntil;
            if(!old.confirmed)registrationUntil=old.registrationUntil;
            s.members.delete(other);replaced.push(old);
          }
          s.race.connection(id,false,{preserve:true});
        }else{
          if(id){s.tokens.delete(msg.token);s.tokenAttempts.delete(msg.token);s.confirmedIds.delete(id);}id=randomId();
          if(!s.race.add(id,msg.name,{connected:false})){reject("Room is full or a race has started. Try again in the lobby.");return;}
          s.tokens.set(msg.token,id);
        }
        s.reservations.delete(id);s.tokenAttempts.set(msg.token,msg.attempt);
        rec={id,token:msg.token,lastSeen:now(),confirmed:false,reservationUntil,registrationUntil,terminate};s.members.set(c,rec);
        // Install the replacement before closing an old channel, whose close can synchronously tear down the transport.
        for(const old of replaced)old.terminate();
        if(closedFlag||!active(s)||s.members.get(c)!==rec)return;
        const deadline=s.confirmedIds.has(id)?Math.min(registrationUntil,reservationUntil):registrationUntil;
        if(deadline<=now()){terminate();return;}
        armHandshake(deadline-now());
        sendState(s,c,id,"welcome");if(closedFlag)return;report("Player awaiting confirmation · "+diagnostic());publish(s);return;
      }
      if(s.members.get(c)!==rec)return;
      if(msg.type==="leave"){s.members.delete(c);s.reservations.delete(rec.id);s.confirmedIds.delete(rec.id);s.tokens.delete(rec.token);s.tokenAttempts.delete(rec.token);s.race.connection(rec.id,false,{preserve:true});s.race.removeOffline(rec.id);terminate();publish(s);return;}
      if(msg.type==="hello"&&msg.token===rec.token&&msg.version===PROTOCOL_VERSION&&msg.attempt===s.tokenAttempts.get(rec.token)){rec.lastSeen=now();sendState(s,c,rec.id,"welcome");return;}
      if(msg.type==="heartbeat"){if(msg.id!==rec.id)return;rec.lastSeen=now();if(!rec.confirmed){if(rec.registrationUntil<=now()||s.confirmedIds.has(rec.id)&&rec.reservationUntil<=now()){terminate();return;}if(!s.race.connection(rec.id,true)){terminate();return;}rec.confirmed=true;rec.reservationUntil=0;rec.registrationUntil=0;s.confirmedIds.add(rec.id);clearHandshake();report("Player confirmed · "+diagnostic());sendState(s,c,rec.id,"welcome");if(closedFlag)return;publish(s);}if(!closedFlag&&validToken(msg.sync))sendState(s,c,rec.id,"state",s.race.snapshot(now()),msg.sync);return;}
      if(rec.confirmed&&msg.type==="move"&&Number.isSafeInteger(msg.round)&&Number.isInteger(msg.points)&&msg.points>=1&&msg.points<=4){rec.lastSeen=now();s.race.move(rec.id,msg.round,now(),msg.points);}
    });
    c.on("close",closed);c.on("error",terminate);
  }
  function stopJoinTransport(s){
    clearTimeout(s.retry);s.retry=null;clearTimeout(s.connectTimeout);clearTimeout(s.startupTimeout);clearTimeout(s.resumeTimer);clearTimeout(s.reconnectSignal);s.reconnectSignal=null;
    clearInterval(s.heartbeat);clearInterval(s.watchdog);clearInterval(s.helloTimer);
    const old=s.peer;s.peer=null;s.conn=null;s.loseConnection=null;s.reconnectNow=null;s.ready=false;s.pendingId=null;s.awaitingFresh=false;s.syncToken=null;s.canMove=false;s.connections.clear();for(const d of s.diagnostics.values())d.dispose?.();s.diagnostics.clear();s.helloSent=null;syncWake(s);
    try{old?.destroy();}catch{}
  }
  function finishJoin(s,message,{retry=true}={}){
    s.exhausted=true;stopJoinTransport(s);$("boost").disabled=true;$("controller-title").textContent="Connection lost";$("connection-status").textContent=message;$("retry-connection").hidden=!retry;
  }
  $("retry-connection").onclick=()=>{const s=session;if(!active(s)||s.mode!=="join"||!s.exhausted||s.rejected)return;if(s.offline||navigator.onLine===false){$("connection-status").textContent="Network offline. Reconnect to the internet, then retry.";return;}try{join(s,s.room,s.name,true);}catch(error){finishJoin(s,"Unable to restart connection: "+String(error?.message||"network error").slice(0,120));}};
  function hostUnavailable(s,message){
    s.exhausted=true;clearTimeout(s.reconnectSignal);s.reconnectSignal=null;renderCodeStatus(s);
    $("network-status").textContent=message;$("retry-host").hidden=false;
  }
  $("retry-host").onclick=()=>{
    const s=session;if(!active(s)||s.mode!=="host"||!s.race||!s.exhausted)return;
    if(s.offline||navigator.onLine===false){$("network-status").textContent="Network offline. Reconnect to the internet, then retry.";return;}
    s.exhausted=false;s.signalAttempts=0;s.signalOnlineAt=null;s.signalPaused=false;$("retry-host").hidden=true;
    if(s.peer&&!s.peer.destroyed){
      if(s.peer.disconnected){$("network-status").textContent="Restoring room…";retrySignal(s);}
      else revalidate(s);
      return;
    }
    try{host(s,s.hostOptions,true);}catch(error){hostUnavailable(s,"Unable to restore room: "+String(error?.message||"network error").slice(0,120));}
  };
  function retrySignal(s){
    if(!active(s)||!s.peer||s.peer.destroyed||s.exhausted||s.rejected||s.offline||!s.peer.disconnected)return;
    if(s.reconnectSignal||s.peer.connecting||s.signalPaused)return;
    if(s.signalOnlineAt!=null&&now()-s.signalOnlineAt>30000)s.signalAttempts=0;
    s.signalOnlineAt=null;
    if((s.signalAttempts||0)>=6){if(s.mode==="join"&&!s.compat&&s.ready&&s.conn?.open){s.signalPaused=true;$("join-diagnostics").textContent="Signaling unavailable · existing WebRTC data channel remains active.";return;}if(s.mode==="host"&&!s.race){failSetup(s,"Network service unavailable after repeated attempts. Try again.");return;}s.exhausted=true;if(s.mode==="join"){finishJoin(s,"Network service unavailable. Retry the same room when connectivity returns.");}else hostUnavailable(s,"Network service unavailable. Retry to restore the same room.");return;}
    const peer=s.peer;s.reconnectSignal=setTimeout(()=>{if(!active(s)||s.peer!==peer)return;s.reconnectSignal=null;if(!s.offline&&!s.rejected&&!s.exhausted&&peer.disconnected&&!peer.destroyed){s.signalAttempts=(s.signalAttempts||0)+1;try{peer.reconnect();}catch{}if(s.peer===peer&&peer.disconnected&&!peer.connecting)retrySignal(s);}},Math.min(12000,2500+2000*(s.signalAttempts||0)));
  }
  function failSetup(s,msg){
    if(!active(s))return;stopSession();show("setup");$("submit").disabled=false;status(msg);
  }
  function renderCodeStatus(s){if(!active(s))return;const state=s.directoryState;$("code-status").textContent=s.offline||s.exhausted||s.peer?.disconnected||s.peer?.destroyed?"Room connection interrupted. Code will work when it is restored.":state==="ready"?"Enter these eight digits to join.":state==="unavailable"?"Short code lookup unavailable. Use the link or QR.":"Activating short code…";}
  function advertiseRoom(s){if(s.directoryStop||s.directoryStarting){renderCodeStatus(s);return;}s.directoryStarting=true;s.directoryState="connecting";renderCodeStatus(s);loadRelay().then(()=>{if(!active(s))return;s.directoryStop=startRoomDirectory({code:s.shortCode,room:s.room,mqtt:window.mqtt,isAvailable:()=>active(s)&&!s.offline&&!s.exhausted&&Boolean(s.peer&&!s.peer.disconnected&&!s.peer.destroyed),onStatus:state=>{if(active(s)){s.directoryState=state;renderCodeStatus(s);}}});}).catch(()=>{if(active(s)){s.directoryState="unavailable";renderCodeStatus(s);}}).finally(()=>s.directoryStarting=false);}
  function host(s,opts,restarting=false){
    s.hostOptions=opts;s.shortCode||=newShortCode(crypto);const room=restarting?s.room:(s.compat?"mr-r-":"mr-")+randomId();s.room=room;const peer=s.peer=s.compat?createRelayPeer({room,host:true,mqtt:window.mqtt}):createWebRtcPeer(window.Peer,room,{debug:1,config:iceConfig(s.networkMode,s.turn)});
    const currentPeer=()=>active(s)&&s.peer===peer;
    if(!restarting)s.startupTimeout=setTimeout(()=>{if(currentPeer())failSetup(s,"Could not create room. Check the network service and try again.");},STARTUP_TIMEOUT);
    peer.on("connection",c=>{if(currentPeer()&&s.race&&!s.exhausted&&!s.offline)hostConnection(s,c);else c.close();});
    peer.on("open",()=>{
      if(!currentPeer()||s.exhausted)return;clearTimeout(s.reconnectSignal);s.reconnectSignal=null;s.signalOnlineAt=now();$("retry-host").hidden=true;
      if(!s.race){clearTimeout(s.startupTimeout);initLocal(s,createRace({...opts,allowReconnect:true}));qrInvite(s,room);s.watchdog=setInterval(()=>{if(!active(s)||document.visibilityState!=="visible"||now()<(s.hostResumeUntil||0))return;const t=now();for(const rec of [...s.members.values()])if(t-rec.lastSeen>HOST_STALE)rec.terminate();expireReservations(s,t);},3000);}
      advertiseRoom(s);$("network-status").textContent=s.offline?"Network offline · waiting for connection…":s.compat?"Room online · encrypted experimental WebSocket relay.":"Room online · direct WebRTC connection when possible.";
    });
    peer.on("disconnected",()=>{if(!currentPeer())return;if(s.exhausted)return;if(s.offline)return;if(s.race){renderCodeStatus(s);$("network-status").textContent="Signaling disconnected. Existing players may still be connected; retrying…";}else status("Network service disconnected · retrying…");retrySignal(s);});
    peer.on("error",error=>{
      if(!currentPeer()||s.exhausted)return;
      if(s.offline){if(peer.destroyed&&s.race)hostUnavailable(s,"Network offline. Restore connectivity, then retry the room.");return;}
      if(!s.race){if(peer.destroyed||error.type==="relay-init"){failSetup(s,"Room creation failed: "+(error.type||"network error"));return;}status("Network service interrupted · retrying…");retrySignal(s);return;}
      $("network-status").textContent="Signaling issue: "+(error.type||"network error");
      if(peer.destroyed)hostUnavailable(s,"Signaling stopped. Retry to restore the same room.");
      else if(peer.disconnected)retrySignal(s);
    });
  }
  function join(s,room,name,restarting=false){
    if(restarting)stopJoinTransport(s);s.room=room;s.token||=randomId();s.name=name;s.attempt=0;s.totalFailures=0;s.signalAttempts=0;s.signalPaused=false;s.signalOnlineAt=null;s.connectedAt=null;s.everOpened=false;s.exhausted=false;s.rejected=false;const peer=s.peer=s.compat?createRelayPeer({room,host:false,mqtt:window.mqtt}):createWebRtcPeer(window.Peer,undefined,{debug:1,config:iceConfig(s.networkMode,s.turn)});
    if(!restarting)openGame(s);$("retry-connection").hidden=true;$("controller-title").textContent="Connecting…";$("connection-status").textContent="Connecting to host…";
    const currentPeer=()=>active(s)&&s.peer===peer;
    function connect(){
      if(!currentPeer()||s.offline||peer.destroyed||peer.disconnected||peer.connecting||s.conn||s.rejected||s.exhausted)return;
      clearTimeout(s.retry);clearInterval(s.helloTimer);s.ready=false;s.pendingId=null;s.receivedRevision=0;s.awaitingFresh=false;s.syncToken=null;s.canMove=false;$("controller-title").textContent="Connecting…";$("boost").disabled=true;
      let c;try{c=s.peer.connect(room,{reliable:true,serialization:"json"});}catch{}if(!currentPeer()){try{c?.close();}catch{}return;}if(!c){if(peer.disconnected||peer.connecting){retrySignal(s);return;}s.attempt++;if(s.attempt>=MAX_ATTEMPTS){finishJoin(s,"Unable to open a connection. Retry the same room.");return;}$("connection-status").textContent="Transport unavailable. Retrying…";s.retry=setTimeout(connect,2500);return;}s.conn=c;s.connections.add(c);const attempt=s.connectionAttempt=(s.connectionAttempt||0)+1;
      const current=()=>currentPeer()&&s.conn===c;
      const report=message=>{if(current())$("join-diagnostics").textContent=message;};
      const diagnostic=monitorConnection(c,report);s.diagnostics.set(c,diagnostic);
      function lost(reason){
        if(!current())return;clearTimeout(s.connectTimeout);clearTimeout(s.resumeTimer);clearInterval(s.helloTimer);s.awaitingFresh=false;s.syncToken=null;s.ready=false;s.pendingId=null;s.canMove=false;s.connectedAt=null;s.conn=null;s.connections.delete(c);syncWake(s);
        const lastDiagnostic=diagnostic();diagnostic.dispose?.();s.diagnostics.delete(c);try{c.close();}catch{}
        if(!currentPeer())return;
        $("boost").disabled=true;$("controller-title").textContent="Connection lost";$("connection-status").textContent=reason;$("join-diagnostics").textContent=reason+" · "+lastDiagnostic;
        if(s.rejected||s.exhausted){finishJoin(s,reason,{retry:false});return;}
        if(s.signalPaused){s.signalPaused=false;s.signalAttempts=0;retrySignal(s);}
        if(!currentPeer()||s.offline||s.exhausted)return;
        s.attempt++;s.totalFailures=(s.totalFailures||0)+1;if(s.attempt>=MAX_ATTEMPTS||s.totalFailures>=6){finishJoin(s,"Connection retry limit reached. Check diagnostics or retry the same room.");return;}
        s.retry=setTimeout(connect,Math.min(8000,1000*2**(s.attempt-1)));
      }
      function opened(){if(!current()||s.helloSent===c)return;s.helloSent=c;clearTimeout(s.connectTimeout);$("connection-status").textContent=(s.compat?"Relay channel":"Data channel")+" open · registering…";s.connectTimeout=setTimeout(()=>lost("Registration timed out. Retrying…"),REGISTER_TIMEOUT);const hello=()=>{if(current()&&!s.ready){safeSend(c,{type:"hello",token:s.token,name:s.name,version:PROTOCOL_VERSION,attempt});if(current()&&s.pendingId)safeSend(c,{type:"heartbeat",id:s.ready?s.playerId:s.pendingId});}};s.helloTimer=setInterval(hello,1000);hello();}
      s.connectTimeout=setTimeout(()=>lost((s.compat?"Relay":"WebRTC")+" channel timed out. Retrying…"),CONNECT_TIMEOUT);
      c.on("open",opened);
      c.on("data",msg=>{
        if(!current()||!c.open||!msg||typeof msg!=="object")return;
        if(msg.type==="room-closed"){s.rejected=true;lost("Host closed the room. Join a new room.");return;}
        if(msg.type==="reject"){s.rejected=true;lost(String(msg.reason||"Host rejected connection").slice(0,180));return;}
        const registration=registrationState(msg,s.ready?s.playerId:s.pendingId);
        if(registration&&validateState(msg.state)&&ROOM_SIZES.includes(msg.state.maxPlayers)&&Number.isSafeInteger(msg.revision)&&msg.revision>0){
          if(s.ready&&registration.confirmed&&s.awaitingFresh&&msg.sync===s.syncToken&&msg.revision<=s.receivedRevision){s.awaitingFresh=false;s.syncToken=null;clearTimeout(s.resumeTimer);s.lastStateAt=now();if(!s.offline)$("connection-status").textContent="Connected to host";if(s.state)render(s,s.state);return;}
          if(msg.revision<=s.receivedRevision)return;
          if(!s.ready){if(s.state&&(msg.state.maxPlayers!==s.state.maxPlayers||msg.state.target!==s.state.target||msg.state.seconds!==s.state.seconds)){s.rejected=true;lost("Room settings changed. Join a new room.");return;}s.receivedRevision=msg.revision;s.pendingId=registration.id;if(!registration.confirmed){$("connection-status").textContent="Player registered · confirming connection…";safeSend(c,{type:"heartbeat",id:s.ready?s.playerId:s.pendingId});return;}s.state=null;s.playerId=registration.id;s.ready=true;clearInterval(s.helloTimer);clearTimeout(s.connectTimeout);safeSend(c,{type:"heartbeat",id:s.ready?s.playerId:s.pendingId});}
          if(!current()||!registration.confirmed||msg.revision<s.receivedRevision)return;
          if(!acceptState(s.state,msg.state))return;
          if(!s.name)s.name=msg.state.players.find(p=>p.id===s.playerId)?.name||"";
          s.receivedRevision=msg.revision;s.lastStateAt=now();if(s.awaitingFresh&&msg.sync===s.syncToken){s.awaitingFresh=false;s.syncToken=null;clearTimeout(s.resumeTimer);}if(s.connectedAt==null)s.connectedAt=now();
          if(now()-s.connectedAt>30000){s.attempt=0;s.totalFailures=0;}
          if(!s.offline&&!s.awaitingFresh&&$("connection-status").textContent!=="Connected to host")$("connection-status").textContent="Connected to host";
          $("join-diagnostics").textContent=diagnostic()+" · registered · state received · attempt "+attempt;
          render(s,msg.state);
        }
      });
      c.on("close",()=>lost("Connection lost. Reconnecting…"));c.on("error",error=>lost("Connection error ("+(error?.type||"transport")+"). Reconnecting…"));
      s.loseConnection=lost;if(c.open)opened();
    }
    s.reconnectNow=connect;
    s.heartbeat=setInterval(()=>{if(currentPeer()&&!s.offline&&(s.ready||s.pendingId))safeSend(s.conn,{type:"heartbeat",id:s.ready?s.playerId:s.pendingId,sync:s.awaitingFresh?s.syncToken:null});},HEARTBEAT_INTERVAL);
    s.watchdog=setInterval(()=>{if(currentPeer()&&!s.offline&&s.ready&&!s.awaitingFresh&&document.visibilityState==="visible"&&now()-s.lastStateAt>CLIENT_STALE)s.loseConnection?.("Host stopped responding. Reconnecting…");},3000);
    s.startupTimeout=setTimeout(()=>{if(currentPeer()&&!s.everOpened)finishJoin(s,s.offline?"Network offline. Restore connectivity, then retry.":"Signaling service unavailable. Retry the same room.");},STARTUP_TIMEOUT);
    peer.on("open",()=>{if(!currentPeer()||s.rejected||s.exhausted)return;s.everOpened=true;clearTimeout(s.startupTimeout);clearTimeout(s.reconnectSignal);s.reconnectSignal=null;s.signalOnlineAt=now();s.signalPaused=false;if(!s.conn&&!s.rejected&&!s.exhausted){clearTimeout(s.connectTimeout);connect();}});
    peer.on("disconnected",()=>{if(currentPeer()&&!s.rejected&&!s.exhausted&&!s.offline){if(!s.conn||s.compat){s.canMove=false;$("boost").disabled=true;$("connection-status").textContent="Network service disconnected · reconnecting…";}retrySignal(s);}});
    peer.on("error",error=>{
      if(!currentPeer())return;
      if(s.rejected||s.exhausted||s.offline)return;if(peer.destroyed||error.type==="relay-init"){finishJoin(s,"Unable to connect: "+(error.type||"network error"));return;}if(!s.ready)$("join-diagnostics").textContent="Network event: "+String(error.type||"unknown").slice(0,40);
      if(error.type==="peer-unavailable"&&s.conn&&!s.ready)s.loseConnection?.("Host not found. Retrying…");
      else if(s.peer.disconnected)retrySignal(s);
    });
  }
  $("settings").onsubmit=async event=>{
    event.preventDefault();if(session)return;audioUnlock();const selected=mode,short=parseShortCode($("room-code").value);let room=parseInvite($("room-code").value);const name=$("nickname").value.trim().slice(0,24);
    if(selected!=="solo"&&navigator.onLine===false){status("Network offline. Connect to the internet and try again.");return;}
    if(selected==="join"&&!validRoom(room)&&!short){status("Enter the 8-digit room code or paste the invite link.");return;}
    const maxPlayers=selected==="host"?Number($("max-players").value):4;
    if(selected==="host"&&!ROOM_SIZES.includes(maxPlayers)){status("Choose a supported room size.");return;}
    const opts={target:Number($("target").value),seconds:Number($("duration").value),maxPlayers};
    let turn=null;
    const s=session=makeSession(selected),g=++generation;s.compat=selected==="host"?$("compat").checked:selected==="join"&&room.startsWith("mr-r-");s.networkMode=$("network-mode").value||"auto";s.turn=turn;$("submit").disabled=true;
    try{
      if(selected==="solo"){solo(s,opts);return;}
      if(selected==="join"&&short&&!room){status("Finding room "+formatShortCode(short)+"…");await loadRelay();if(!active(s)||g!==generation)return;const lookup=lookupRoomCode({code:short,mqtt:window.mqtt});s.lookupCancel=lookup.cancel;room=await lookup.promise;s.lookupCancel=null;if(!active(s)||g!==generation)return;s.compat=room.startsWith("mr-r-");}
      if(!s.compat){turn=readTurn($("turn-url").value,$("turn-user").value,$("turn-password").value);if(s.networkMode==="relay"&&!turn)throw Error("Relay-only mode requires your own TURN server credentials.");s.turn=turn;}
      status(s.compat?"Connecting to the experimental relay…":"Connecting to the signaling service…");if(s.compat)await loadRelay();else await loadPeer();
      if(!active(s)||g!==generation)return;
      if(!s.compat&&!window.RTCPeerConnection)throw Error("WebRTC is not supported in this browser. Try a compatibility room.");
      if(selected==="host")host(s,opts);else join(s,room,name);
    }catch(error){failSetup(s,error.message||"Unable to start");}
  };
  window.addEventListener("pagehide",()=>stopSession(false));
  document.querySelector(".brand").addEventListener("click",event=>{event.preventDefault();go("home");});
  window.addEventListener("pageshow",event=>{if(event.persisted){stopSession();go("home");}});
  const room=new URLSearchParams(location.search).get("room");if(room&&validRoom(room))go("join",room);else show("home");
}
boot();
