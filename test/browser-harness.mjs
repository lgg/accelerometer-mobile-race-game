// Lightweight deterministic browser/transport harness. No real network or DOM is required.
export function makeBrowser(source,html,modules,clock,transport,{mobile=false,motionApi=null,vibrate=null}={}){
  const nodes=new Map(), listeners=new Map();
  function element(tagName="DIV"){return {tagName,textContent:"",hidden:false,disabled:false,checked:true,value:"",children:[],dataset:{},style:{setProperty(){}},classList:{add(){},remove(){}},append(...x){this.children.push(...x);for(const n of x)n.parent=this;},replaceChildren(...x){this.children=x;},remove(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);},setAttribute(){},addEventListener(){},focus(){},select(){},getContext(){return {fillRect(){}};}};}
  for(const match of html.matchAll(/<([a-z]+)[^>]*\bid="([^"]+)"/g))nodes.set(match[2],element(match[1].toUpperCase()));
  const get=id=>{if(!nodes.has(id))throw Error("Missing "+id);return nodes.get(id);};const buttons=["home","host","join","solo"].map(go=>Object.assign(element("BUTTON"),{dataset:{go}}));const brand=element("A"),meta=element("META");
  get("max-players").value="8";get("target").value="100";get("duration").value="60";get("bots").value="1";get("nickname").value=mobile?"Phone":"Desktop";get("network-mode").value="auto";
  const document={getElementById:get,documentElement:element("HTML"),querySelectorAll:()=>buttons,querySelector:s=>s===".brand"?brand:meta,createElement:element,visibilityState:"visible",addEventListener(n,fn){listeners.set(n,fn);},head:element("HEAD")};
  const window={scrollTo(){},addEventListener(n,fn){listeners.set(n,fn);},removeEventListener(n,fn){if(listeners.get(n)===fn)listeners.delete(n);},DeviceMotionEvent:motionApi,Peer:transport.DirectPeer,mqtt:{connect(){}},qrcode:()=>({addData(){},make(){},getModuleCount(){return 21},isDark(){return false}}),RTCPeerConnection:function(){},isSecureContext:true};
  const location={pathname:"/accelerometer-mobile-race-game/",origin:"https://example.test",search:"",hash:""};
  class InviteURL{constructor(path,origin){this.base=origin+path;this.params=[];this.searchParams={set:(k,v)=>this.params.push(k+"="+v)};}get href(){return this.base+"?"+this.params.join("&");}}
  const globals={document,window,location,history:{replaceState(){}},localStorage:{getItem(){return null},setItem(){}},navigator:{userAgent:mobile?"Android":"Desktop",...(vibrate?{vibrate}: {})},performance:{now:()=>clock.time},crypto:transport.crypto,confirm:()=>true,setTimeout:clock.timeout,setInterval:clock.interval,clearTimeout:clock.clear,clearInterval:clock.clear,URL:InviteURL,URLSearchParams:class{get(){return null}},...modules,isMobileDevice:()=>mobile,createRelayPeer:transport.relay,startRoomDirectory:transport.advertise,lookupRoomCode:transport.lookup,createWebRtcPeer:(Peer,id,opts)=>modules.createWebRtcPeer(Peer,id,opts,{setTimer:clock.timeout,clearTimer:clock.clear})};
  new Function(...Object.keys(globals),source.replace(/^import .*;\n/gm,""))(...Object.values(globals));
  return {get,go:mode=>buttons.find(b=>b.dataset.go===mode).onclick(),submit:()=>get("settings").onsubmit({preventDefault(){}}),listeners,document};
}
export function fakeClock(){
  let time=0,seq=0;const tasks=new Map();
  const timer=(fn,delay,repeat)=>{const id=++seq;tasks.set(id,{fn,at:time+delay,delay:repeat?delay:0});return id;};
  return {get time(){return time;},get count(){return tasks.size;},timeout:(fn,delay)=>timer(fn,delay,false),interval:(fn,delay)=>timer(fn,delay,true),clear:id=>tasks.delete(id),advance(ms){const end=time+ms;while(true){const next=[...tasks].filter(([,v])=>v.at<=end).sort((a,b)=>a[1].at-b[1].at||a[0]-b[0])[0];if(!next)break;const [id,t]=next;time=t.at;if(t.delay)t.at+=t.delay;else tasks.delete(id);t.fn();}time=end;}};
}
export function fakeTransport(clock){
  let seed=0;const rooms=new Map(),directory=new Map(),peers=[],pairs=[];const rules={drop:()=>false,delay:()=>1,failSignaling:0};
  const crypto={getRandomValues(a){for(let i=0;i<a.length;i++)a[i]=(seed+i)%256;seed++;return a;}};
  class Emitter{constructor(){this.handlers={}}on(n,fn){(this.handlers[n]||=[]).push(fn)}emit(n,...args){for(const f of this.handlers[n]||[])f(...args)}}
  class Conn extends Emitter{
    constructor(side){super();this.open=false;this.closed=false;this.side=side;this.transport="relay";this.stage="created";}
    send(data){if(!this.open)return;if(rules.closeOnSend?.(this.side,data)){this.close();return;}if(rules.drop(this.side,data))return;const other=this.other;clock.timeout(()=>{if(other.open)other.emit("data",data);},rules.delay(this.side,data));}
    close(){if(this.closed)return;this.closed=true;this.open=false;clock.clear(this.retry);this.emit("close");if(!this.other.closed){this.other.closed=true;this.other.open=false;clock.clear(this.other.retry);this.other.emit("close");}}
  }
  class Peer extends Emitter{
    constructor(id,host=false){super();this.id=id;this.host=host;this.destroyed=false;this.disconnected=true;this.conns=[];peers.push(this);clock.timeout(()=>this.reconnect(),1);}
    reconnect(){if(this.destroyed||!this.disconnected)return;if(rules.failSignaling>0){rules.failSignaling--;this.emit("error",{type:"relay-network"});this.emit("disconnected");return;}this.disconnected=false;if(this.host)rooms.set(this.id,this);this.emit("open",this.id);}
    connect(id){const c=new Conn("phone"),h=new Conn("host");c.other=h;h.other=c;this.conns.push(c);pairs.push({c,h,peer:this});const tryOpen=()=>{if(c.closed||this.destroyed||this.disconnected)return;const remote=rooms.get(id);if(!remote||remote.destroyed||remote.disconnected){c.retry=clock.timeout(tryOpen,1500);return;}remote.conns.push(h);remote.emit("connection",h);if(h.closed)return;h.open=true;h.emit("open");c.open=true;c.emit("open");};c.retry=clock.timeout(tryOpen,1);return c;}
    outage(){this.disconnected=true;if(this.host)rooms.delete(this.id);for(const c of this.conns)c.close();this.emit("disconnected");}
    flushAndDestroy(){clock.timeout(()=>this.destroy(),5);}
    destroy(){this.destroyed=true;this.disconnected=true;if(this.host)rooms.delete(this.id);for(const c of this.conns)c.close();}
  }
  class DirectPeer extends Peer{constructor(id){super(id||"client-"+peers.length,Boolean(id));}get open(){return !this.disconnected&&!this.destroyed;}}
  return {crypto,peers,pairs,rules,Peer,DirectPeer,advertise({code,room,onStatus,isAvailable}){directory.set(code,{room,isAvailable});onStatus("ready");return ()=>directory.delete(code);},lookup({code}){const entry=directory.get(code);return {promise:entry?.isAvailable()?Promise.resolve(entry.room):Promise.reject(Error("Room code not found")),cancel(){}};},relay:({room,host})=>new Peer(room,host)};
}
