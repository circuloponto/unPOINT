// Manège: moves a sound around the listener (two channels on a round field, circling, Doppler, distance).
// This is the engine from public/manege.html (the page keeps its own copy); the effect renders it offline.
class Engine{
  // One field unit is about 10 metres: 30 ms of travel at the speed of sound.
  constructor(sr){this.sr=sr;const n=2**15;this.b=[new Float32Array(n),new Float32Array(n)];this.m=n-1;this.w=0;this.s=null;this.src=null;this.sp=0;this.rate=1;this.playing=false;this.mode='idle';this.master=0;this.ctl=0;this.A={};this.n={};this.capq=[];
    this.x=null;this.th=0;this.unit=.03*sr;this.ch=[0,1].map(()=>({px:0,py:0,d:0,gl:0,gr:0,st:0}))}
  static map(k,n){switch(k){case'x':case'y':return n*2-1;case'follow':return n*n*n*10;case'circ':return n*n*1.5;case'freq':{const x=n*2-1;return Math.sign(x)*Math.pow(Math.abs(x),4)*100}case'sep':return n*2;case'phase':return n*360-180;case'gain':return n*108-96;default:return n}}
  static secs(n){return 60*n*n*n}
  control(dt){const s=this.s,N=this.n,M=Engine.map;for(const k in s.p){const q=s.p[k],a=this.A[k]||(this.A[k]={a:0,b:Math.random()*2-1,p:0,x:0}),g=s.groups[q.g];
      if(s.run&&q.on){a.p+=dt/Math.max(.004,Engine.secs(g.spd));if(a.p>=1){a.p%=1;a.a=a.b;a.b=Math.random()*2-1}const e=.5-.5*Math.cos(Math.PI*a.p);a.x=a.a+(a.b-a.a)*e}
      const n=q.n+(s.run&&q.on?a.x*g.amp*.5:0);N[k]=n<0?0:n>1?1:n}
    this.tx=M('x',N.x);this.ty=M('y',N.y);if(this.x===null){this.x=this.x1=this.tx;this.y=this.y1=this.ty;this.R=0;this.S=M('sep',N.sep);this.P=0}
    // two equal lags: 99 % of the way after the following time
    this.kf=1-Math.exp(-6.64/(Math.max(.02,M('follow',N.follow))*this.sr));
    this.tR=M('circ',N.circ);this.tS=M('sep',N.sep);this.tP=M('phase',N.phase)*Math.PI/180;this.dth=2*Math.PI*M('freq',N.freq)/this.sr;
    this.dop=N.dop;this.amp=N.amp;this.ig=N.gain<=0?0:Math.pow(10,M('gain',N.gain)/20)}
  rd(b,p){const m=this.m,i=Math.floor(p),f=p-i,y0=b[(i-1)&m],y1=b[i&m],y2=b[(i+1)&m],y3=b[(i+2)&m],c=.5*(y2-y0),d=y0-2.5*y1+2*y2-.5*y3,e=.5*(y3-y0)+1.5*(y1-y2);return((e*f+d)*f+c)*f+y1}
  static lim(x){const a=Math.abs(x);return a<.7?x:Math.sign(x)*(.7+.3*Math.tanh((a-.7)/.3))}
  process(iL,iR,oL,oR,n){
    if(!this.s){oL.fill(0);oR.fill(0);return}const s=this.s,out=Math.pow(10,s.out/20),cl=this.cap?new Float32Array(n):null,cr=cl?new Float32Array(n):null,k=.002;this.dv=this.dv??0;
    for(let t=0;t<n;t++){
      if(this.ctl--<=0){this.ctl=31;this.control(32/this.sr)}
      const ml=iL?iL[t]:0,mr=iR?iR[t]:ml;let a=0,b=0;
      if(this.mode==='take'){this.rl[this.rn]=ml;this.rr[this.rn]=mr;if(++this.rn>=this.rl.length)this.stopRec()}
      else if(this.mode==='live'){a=ml;b=mr}
      else if(this.playing&&this.src){const[l,r]=this.src,i=this.sp|0,f=this.sp-i,j=(i+1)%l.length;a=l[i]+(l[j]-l[i])*f;b=r[i]+(r[j]-r[i])*f;this.sp+=this.rate;if(this.sp>=l.length)this.sp%=l.length}
      a*=this.ig;b*=this.ig;this.b[0][this.w&this.m]=a;this.b[1][this.w&this.m]=b;this.w++;
      this.x1+=(this.tx-this.x1)*this.kf;this.x+=(this.x1-this.x)*this.kf;this.y1+=(this.ty-this.y1)*this.kf;this.y+=(this.y1-this.y)*this.kf;
      this.R+=(this.tR-this.R)*k*.3;this.S+=(this.tS-this.S)*k*.3;this.P+=(this.tP-this.P)*k*.3;this.dv+=(this.dop-this.dv)*k*.3;
      this.th+=this.dth;if(this.th>6.283185307)this.th-=6.283185307;else if(this.th<0)this.th+=6.283185307;
      let l=0,r=0;
      for(let c=0;c<2;c++){const h=this.ch[c],an=this.th+(c?this.P:0),x=this.x+(c?.5:-.5)*this.S+this.R*Math.cos(an),y=this.y-this.R*Math.sin(an); // positive turns clockwise
        const q=Math.sqrt(x*x+y*y+1e-4),d=Math.min(this.m-8,3+q*this.unit*this.dv);h.st+=((h.d?h.d-d:0)-h.st)*.0008;h.d=d;h.px=x;h.py=y;
        const g=Math.exp(-Math.log(1+3*q)*1.3*this.amp),p=(x/Math.max(1,q)+1)*Math.PI/4;h.g=g;
        const v=this.rd(this.b[c],this.w-1-d)*g;l+=v*Math.cos(p);r+=v*Math.sin(p)}
      const on=this.playing||this.mode==='live'?1:0;this.master+=(on-this.master)*(on?.005:.0008);
      const w=this.n.mix;l=Engine.lim((l*w+a*(1-w))*out*this.master);r=Engine.lim((r*w+b*(1-w))*out*this.master);if(this.mode==='take')l=r=0;
      oL[t]=l;oR[t]=r;if(cl){cl[t]=l;cr[t]=r}}
    if(cl)this.capq.push([cl,cr])}
  stopRec(){if(this.mode==='take'&&this.rn>200){const n=this.rn;for(let i=0;i<200;i++){const g=i/200;for(const c of[this.rl,this.rr]){c[i]*=g;c[n-1-i]*=g}}this.src=[this.rl.slice(0,n),this.rr.slice(0,n)];this.rate=1;this.sp=0;this.done=true}this.mode='idle'}
  viz(){const f=this.ch.flatMap(h=>[h.px,h.py,12*Math.log2(Math.max(.02,Math.abs(1+h.st))),h.g||0]);
    const r={f,n:{...this.n},pk:[],cap:this.capq,mode:this.mode,rn:this.rn||0,done:this.done};this.capq=[];this.done=false;return r}
  msg(d){if(d.t==='state')this.s=d.s;else if(d.t==='load'){this.src=[d.l,d.r];this.rate=d.rate/this.sr;this.sp=0}
    else if(d.t==='play')this.playing=d.on;
    else if(d.t==='rec'){this.mode=d.mode;if(d.mode==='take'){const n=60*this.sr|0;this.rl=new Float32Array(n);this.rr=new Float32Array(n);this.rn=0}}
    else if(d.t==='stop')this.stopRec();else if(d.t==='cap')this.cap=d.on}
}

export { Engine };
