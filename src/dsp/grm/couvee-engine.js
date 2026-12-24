// Couvée grain streams: the audio engine, shared by the instrument (inside an AudioWorklet) and the effect (rendered offline).
// Every setting is read at the moment a grain is born. Plain JavaScript on purpose: the worklet loads this file as text.
class Base{
  constructor(sr){this.sr=sr;this.post=null;this.s=null;this.src=null;this.sp=0;this.rate=1;this.playing=false;this.mode='idle';this.master=0;this.ctl=0;this.A={};this.n={};this.capq=[];this.z=1;this.wet=1;this.gn=1;this.l=0;this.r=0}
  static secs(n){return 60*n*n*n}
  // agitation: a smooth random walk with a new target each period
  walk(id,q,n,dt){const s=this.s,a=this.A[id]||(this.A[id]={a:0,b:Math.random()*2-1,p:0,x:0}),g=s.groups[q.g];if(!(s.run&&q.on))return n;
    a.p+=dt/Math.max(.004,Base.secs(g.spd));if(a.p>=1){a.p%=1;a.a=a.b;a.b=Math.random()*2-1}a.x=a.a+(a.b-a.a)*(.5-.5*Math.cos(Math.PI*a.p));n+=a.x*g.amp*.5;return n<0?0:n>1?1:n}
  static lim(x){const a=Math.abs(x);return a<.7?x:Math.sign(x)*(.7+.3*Math.tanh((a-.7)/.3))}
  process(iL,iR,oL,oR,n){
    if(!this.s){oL.fill(0);oR.fill(0);return}const cl=this.cap?new Float32Array(n):null,cr=cl?new Float32Array(n):null;
    for(let t=0;t<n;t++){
      if(this.ctl--<=0){this.ctl=63;this.control(64/this.sr)}
      const ml=iL?iL[t]:0,mr=iR?iR[t]:ml,on=this.playing||this.mode==='live';let a=0,b=0,l=0,r=0;
      if(this.mode==='take'){this.rl[this.rn]=ml;this.rr[this.rn]=mr;if(++this.rn>=this.rl.length)this.stopRec()}
      else if(this.mode==='live'){a=ml;b=mr}
      else if(this.playing&&this.src){const[u,v]=this.src,i=this.sp|0,f=this.sp-i,j=(i+1)%u.length;a=u[i]+(u[j]-u[i])*f;b=v[i]+(v[j]-v[i])*f;this.sp+=this.rate;if(this.sp>=u.length)this.sp%=u.length}
      this.master+=((on?1:0)-this.master)*(on?.005:.0008);
      if(on||this.master>1e-4){this.tick(a,b);this.wet+=(this.n.mix*this.on()-this.wet)*.002;this.gn+=(this.tg-this.gn)*.002;const w=this.wet,g=this.gn*this.master;l=Base.lim((this.l*w+a*(1-w))*g);r=Base.lim((this.r*w+b*(1-w))*g)}
      oL[t]=l;oR[t]=r;if(cl){cl[t]=l;cr[t]=r}}
    if(cl)this.capq.push([cl,cr])}
  on(){return 1}
  stopRec(){if(this.mode==='take'&&this.rn>200){const n=this.rn;for(let i=0;i<200;i++){const g=i/200;for(const c of[this.rl,this.rr]){c[i]*=g;c[n-1-i]*=g}}this.src=[this.rl.slice(0,n),this.rr.slice(0,n)];this.rate=1;this.sp=0;this.done=true}this.mode='idle'}
  viz(){const r={...this.extra(),n:{...this.n},cap:this.capq,mode:this.mode,rn:this.rn||0,done:this.done};this.capq=[];this.done=false;return r}
  msg(d){if(d.t==='state')this.s=d.s;else if(d.t==='load'){this.src=[d.l,d.r];this.rate=d.rate/this.sr;this.sp=0}else if(d.t==='play')this.playing=d.on;
    else if(d.t==='rec'){this.mode=d.mode;if(d.mode==='take'){const n=60*this.sr|0;this.rl=new Float32Array(n);this.rr=new Float32Array(n);this.rn=0}}
    else if(d.t==='stop')this.stopRec();else if(d.t==='cap')this.cap=d.on;else if(d.t==='sample')this.req=true}
}
// Grain streams with a birth clock. Every setting is read at the moment a grain is born.
class Engine extends Base{
  static map(k,n){switch(k){case'birth':return .1*Math.pow(5000,n);case'length':return Math.pow(4000,n);case'delay':return n*n*4000;case'pitch':case'sweep':return n*48-24;case'cut':return 40*Math.pow(450,n);case'level':return n*48-48;case'pan':return n*2-1;case'streams':return Math.round(Math.pow(32,n));case'gain':return n*120-96;default:return n}}
  static rate(n){return .02*Math.pow(1000,n)}
  static cyc(n){return 2+Math.round(n*30)}
  static note(f){return 440*Math.pow(2,Math.round(12*Math.log2(f/440))/12)}
  constructor(sr){super(sr);this.b=new Float32Array(2**20);this.m=2**20-1;this.w=0;this.t=0;this.fb=0;this.dc=0;this.dx=0;this.nm=.5;this.nt=.5;this.act=[];this.pool=Array.from({length:192},()=>({}));this.st=Array.from({length:32},(_,i)=>({wait:1,c:0,ag:{}}));this.pk=new Float32Array(130);this.pc=0;this.pm=0;this.born=0;this.gs=0;this.cn=0}
  // modulator, -1..1. i: stream, c: grains born so far in it
  mod(q,k,i,c){if(q.sh===4)return Math.random()*2-1;
    if(q.sh===5){const s=this.st[i].ag,a=s[k]||(s[k]={t:this.t,a:0,b:Math.random()*2-1,p:0});a.p+=(this.t-a.t)*Engine.rate(q.spd);a.t=this.t;if(a.p>=1){a.p%=1;a.a=a.b;a.b=Math.random()*2-1}return a.a+(a.b-a.a)*(.5-.5*Math.cos(Math.PI*a.p))}
    let p=(q.cg?c/Engine.cyc(q.spd):this.t*Engine.rate(q.spd))+q.ph*i/this.N;p-=Math.floor(p);
    return q.sh===0?Math.sin(2*Math.PI*p):q.sh===1?2*p-1:q.sh===2?1-2*p:q.st[Math.min(7,(p+1e-6)*8|0)]}
  val(k,i,c){const q=this.s.p[k];let n=q.n;if(this.s.run&&q.on)n+=this.mod(q,k,i,c)*q.amp*.5;n=n<0?0:n>1?1:n;if(!i)this.n[k]=n;return n}
  control(dt){this.N=Engine.map('streams',this.s.p.streams.n);if(this.playing||this.mode==='live')this.t+=dt;for(const k of['feedback','mix','gain','stagger','streams'])this.val(k,0,this.st[0].c);this.tg=this.n.gain<=0?0:Math.pow(10,Engine.map('gain',this.n.gain)/20)
    this.nt=1/Math.sqrt(Math.max(1,this.gs*.7));this.gs+=(this.act.length-this.gs)*.01;
    // realign the streams when their number or stagger changes
    const g=this.N+this.n.stagger*7.13;if(Math.abs(g-this.lg)>1e-6||this.lg===undefined){this.lg=g;const I=this.per||this.sr*.1,w=this.st[0].wait;for(let i=1;i<32;i++)this.st[i].wait=Math.max(1,w+I*this.n.stagger*i/this.N)}}
  birth(i){const st=this.st[i],M=Engine.map,s=this.s,sr=this.sr,c=st.c++,v=k=>this.val(k,i,c);
    let f=M('birth',v('birth'));if(s.lock)f=Engine.note(f);let L=Math.max(24,M('length',v('length'))*sr/1000);const I=Math.max(sr/f,L*this.N/170);st.wait+=I;if(!i)this.per=I;
    const lv=v('level');let p0=M('pitch',v('pitch')),p1=p0+M('sweep',v('sweep'));if(s.disc)p0=Math.round(p0),p1=Math.round(p1);
    // how far ahead of real time (or of a held buffer) this grain will read
    let k=0,lead=0;const h=s.hold?0:1;for(;;){k=0;lead=0;for(let j=1;j<=12;j++){k+=Math.pow(2,(p0+(p1-p0)*(j-.5)/12)/12)*L/12;lead=Math.max(lead,k-h*j*L/12)}if(k<this.m*.55)break;L*=.5}
    const dl=v('delay'),cut=v('cut'),res=v('res'),dr=v('drive'),pn=M('pan',v('pan')),so=v('soft'),at=v('attack');if(lv<=0||this.act.length>=192)return;const g=this.pool.pop();if(!g)return;
    const d=Math.min(this.m-L-8,4+lead+M('delay',dl)*sr/1000);g.pos=this.w-d;g.i=0;g.L=L;g.r=Math.pow(2,p0/12);g.k=Math.pow(2,(p1-p0)/12/L);
    const e=Math.min(12,L/4),z=so*L;g.fa=Math.max(e,z*at);g.fz=Math.max(e,z*(1-at));
    g.fl=!(s.filt===0&&cut>=.995);if(g.fl){const w=Math.tan(Math.PI*Math.min(.47,M('cut',cut)/sr)),q=2-1.94*res;g.a1=1/(1+w*(w+q));g.a2=w*g.a1;g.a3=w*g.a2;g.q=q;g.z1=g.z2=0}
    g.dr=dr*dr*40;g.dg=(1+g.dr)/(1+dr*3);const am=Math.pow(10,M('level',lv)/20),an=(pn+1)*Math.PI/4;g.gl=Math.cos(an)*1.4142*am;g.gr=Math.sin(an)*1.4142*am;g.am=am;g.d=M('delay',dl)/4000;g.p0=p0;g.p1=p1;g.s=i;g.e=0;this.act.push(g);this.born++}
  tick(a,b){const x=(a+b)*.5+this.fb*(this.n.feedback||0)*.95;this.dc=x-this.dx+.9995*this.dc;this.dx=x;const q=Base.lim(this.dc),B=this.b,m=this.m;
    if(!this.s.hold){B[this.w&m]=q;this.w++;const h=Math.abs(q);if(h>this.pm)this.pm=h;if(++this.pc>=4*this.sr/130){this.pk.copyWithin(1,0);this.pk[0]=this.pm;this.pm=0;this.pc=0}}
    for(let i=0;i<this.N;i++){const s=this.st[i];if(--s.wait<=0)this.birth(i)}
    let l=0,r=0;const A=this.act,mode=this.s.filt;
    for(let j=A.length-1;j>=0;j--){const g=A[j];let e=1,z=g.i/g.fa;if(z<1)e=z*z*(3-2*z);z=(g.L-g.i)/g.fz;if(z<1)e*=z*z*(3-2*z);
      const i=Math.floor(g.pos),f=g.pos-i,y0=B[(i-1)&m],y1=B[i&m],y2=B[(i+1)&m],y3=B[(i+2)&m],c=.5*(y2-y0),d=y0-2.5*y1+2*y2-.5*y3,u=.5*(y3-y0)+1.5*(y1-y2);let y=((u*f+d)*f+c)*f+y1;g.pos+=g.r;g.r*=g.k;
      if(g.dr>0)y=y*g.dg/(1+g.dr*Math.abs(y));
      if(g.fl){const v3=y-g.z2,v1=g.a1*g.z1+g.a2*v3,v2=g.z2+g.a2*g.z1+g.a3*v3;g.z1=2*v1-g.z1;g.z2=2*v2-g.z2;y=mode===0?v2:mode===1?v1*g.q*1.4:y-g.q*v1-v2}
      y*=e;g.e=e;l+=y*g.gl;r+=y*g.gr;if(++g.i>=g.L){A[j]=A[A.length-1];A.pop();this.pool.push(g)}}
    this.nm+=(this.nt-this.nm)*.0005;l*=this.nm;r*=this.nm;this.l=l;this.r=r;this.fb=Base.lim((l+r)*.5)}
  extra(){const f=[];for(const g of this.act)f.push(g.d,g.L/this.sr/4,g.p0,g.p1,g.e*g.am,g.s,g.i/g.L);const c=this.st[0].c;return{f,pk:this.pk.slice(),born:this.born,c,t:this.t,hz:this.per?this.sr/this.per:0}}
}

export { Base, Engine };
