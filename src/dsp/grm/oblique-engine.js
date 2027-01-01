// Oblique: up to eight tilted reading heads over ten seconds of spectrum. Each head is a delay and a band of frequencies;
// tilted, it reads high and low frequencies at different times. This is the engine from public/oblique.html (the page
// keeps its own copy); the effect renders it offline.
// Runs in an AudioWorklet, or on the main thread as a fallback.
class FFT{constructor(n){this.n=n;this.c=new Float32Array(n/2);this.s=new Float32Array(n/2);for(let i=0;i<n/2;i++){this.c[i]=Math.cos(2*Math.PI*i/n);this.s[i]=Math.sin(2*Math.PI*i/n)}}
  // in-place radix 2; pauses every few thousand steps so long transforms can be spread over many audio blocks
  *run(x,y,sg){const n=this.n;let q=0;for(let i=1,j=0;i<n;i++){let b=n>>1;for(;j&b;b>>=1)j^=b;j^=b;if(i<j){let t=x[i];x[i]=x[j];x[j]=t;t=y[i];y[i]=y[j];y[j]=t}if(!(i&8191))yield}
    for(let h=1;h<n;h*=2){const st=n/2/h;for(let i=0;i<n;i+=2*h)for(let k=0;k<h;k++){const a=i+k,b=a+h,c=this.c[k*st],s=sg*this.s[k*st],r=x[b]*c-y[b]*s,m=x[b]*s+y[b]*c;x[b]=x[a]-r;y[b]=y[a]-m;x[a]+=r;y[a]+=m;if(++q>=4096){q=0;yield}}}}
  now(x,y,sg){for(const _ of this.run(x,y,sg));}}
class Base{
  constructor(sr){this.sr=sr;this.s=null;this.src=null;this.sp=0;this.rate=1;this.playing=false;this.mode='idle';this.master=0;this.ctl=0;this.A={};this.n={};this.capq=[];this.z=1;this.wet=1;this.gn=1;this.l=0;this.r=0}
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
// Tilted reading heads: each frequency of a head is read at its own delay.
class Engine extends Base{
  static map(k,n){switch(k){case'delay':return n*10;case'freq':return 30*Math.pow(600,n);case'len':return n*Math.SQRT2;case'ang':return n*170-85;case'amp':return n*72-60;case'pan':return n*2-1;case'gain':return n*120-96;default:return n}}
  constructor(sr){super(sr);const N=this.N=2048,H=this.H=512;this.f=new FFT(N);this.win=Float32Array.from({length:N},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/N));this.iL=new Float32Array(N);this.iR=new Float32Array(N);this.w=0;this.c=0;
    this.F=Math.ceil(10*sr/H)+4;this.K=N/2;this.h=[0,1,2,3].map(()=>new Float32Array(this.F*this.K));this.fi=0;this.x=new Float32Array(N);this.y=new Float32Array(N);
    this.o=[0,1,2,3].map(()=>new Float32Array(N));this.O=[0,1,2,3,4,5,6,7].map(()=>new Float32Array(this.K));this.hd=Array.from({length:8},()=>({g:0}));this.fl=this.fr=0;this.cols=[];
    this.yk=Float32Array.from({length:this.K},(_,k)=>k?Math.log(k*sr/N/30)/Math.log(600):-9);this.colk=Array.from({length:97},(_,i)=>30*Math.pow(600,i/96)*N/sr)}
  control(dt){const s=this.s;for(const k of['smooth','width','mix','gain'])this.n[k]=this.walk(k,s.p[k],s.p[k].n,dt);this.tg=this.n.gain<=0?0:Math.pow(10,Engine.map('gain',this.n.gain)/20)}
  tick(a,b){const m=this.N-1,w=this.w&m;this.iL[w]=Base.lim(a+this.fl);this.iR[w]=Base.lim(b+this.fr);const c=this.c;this.l=this.o[0][c];this.r=this.o[1][c];this.fl=this.o[2][c];this.fr=this.o[3][c];this.w++;if(++this.c>=this.H){this.c=0;this.frame()}}
  frame(){const{N,H,K,x,y,win,h}=this,m=N-1,s=this.s,M=Engine.map,dt=H/this.sr;
    for(let i=0;i<N;i++){const j=(this.w+i)&m;x[i]=this.iL[j]*win[i];y[i]=this.iR[j]*win[i]}this.f.now(x,y,-1);
    this.fi=(this.fi+1)%this.F;const o=this.fi*K,pw=this.O[7];h[0][o]=h[1][o]=h[2][o]=h[3][o]=0;
    for(let k=1;k<K;k++){const a=x[k],b=y[k],c=x[N-k],d=y[N-k];h[0][o+k]=(a+c)/2;h[1][o+k]=(b-d)/2;h[2][o+k]=(b+d)/2;h[3][o+k]=(c-a)/2;pw[k]=Math.sqrt(a*a+b*b+c*c+d*d)}
    const col=new Uint8Array(96);for(let i=0;i<96;i++){let v=0;for(let k=Math.max(1,Math.floor(this.colk[i]));k<=Math.min(K-1,Math.ceil(this.colk[i+1]));k++)v=Math.max(v,pw[k]);col[i]=Math.max(0,Math.min(255,(20*Math.log10(v/N*2+1e-7)+75)*3.6))}this.cols.push(col);if(this.cols.length>60)this.cols.shift();
    for(const q of this.O)q.fill(0);const[Lr,Li,Rr,Ri,Fr,Fi,Gr,Gi]=this.O,wd=this.n.width,sm=this.n.smooth;
    for(let i=0;i<8;i++){const q=s.heads[i],e=this.hd[i];const v=e.v||(e.v={});for(const k of['delay','freq','len','ang','amp','fb','pan']){const n=this.walk(k+i,s.p[k],q[k],dt);v[k]=v[k]===undefined||!q.on?n:v[k]+(n-v[k])*.35}
      e.g+=((q.on&&!q.mute?1:0)-e.g)*.3;if(e.g<.001)continue;
      const th=M('ang',v.ang)*Math.PI/180,cs=Math.cos(th),sn=Math.sin(th),half=Math.max(.012/cs,M('len',v.len)/2),am=e.g*(v.amp<=0?0:Math.pow(10,M('amp',v.amp)/20)),fb=v.fb*.98*e.g,pn=M('pan',v.pan),pl=Math.cos((pn+1)*Math.PI/4)*1.4142,pr=Math.sin((pn+1)*Math.PI/4)*1.4142,sd=wd*(1-Math.abs(pn));
      for(let k=1;k<K;k++){const t=(this.yk[k]-v.freq)/cs,u=Math.abs(t)/half;if(u>=1)continue;const g=u<=1-sm?1:.5+.5*Math.cos(Math.PI*(u-1+sm)/sm);
        const D=Math.min(10*this.sr,Math.max(0,(v.delay+t*sn)*10*this.sr))-N,E=D>0?D:0,j=Math.round(E/H),fr=E-j*H,p=((this.fi-j+this.F)%this.F)*K+k,an=-2*Math.PI*k*fr/N,c=Math.cos(an)*g,z=Math.sin(an)*g;
        const a=h[0][p]*c-h[1][p]*z,b=h[0][p]*z+h[1][p]*c,a2=h[2][p]*c-h[3][p]*z,b2=h[2][p]*z+h[3][p]*c;Fr[k]+=a*fb;Fi[k]+=b*fb;Gr[k]+=a2*fb;Gi[k]+=b2*fb;
        const mr=(a+a2)/2,mi=(b+b2)/2,sr=(a-a2)/2*sd,si=(b-b2)/2*sd;Lr[k]+=(mr*pl+sr)*am;Li[k]+=(mi*pl+si)*am;Rr[k]+=(mr*pr-sr)*am;Ri[k]+=(mi*pr-si)*am}}
    this.syn(Lr,Li,Rr,Ri,this.o[0],this.o[1]);this.syn(Fr,Fi,Gr,Gi,this.o[2],this.o[3]);
    const sv=s.heads[s.sel],hv=this.hd[s.sel].v;if(sv&&hv)for(const k in hv)this.n[k]=hv[k]}
  syn(a,b,c,d,ol,or){const{N,H,K,x,y,win}=this;x.fill(0);y.fill(0);for(let k=1;k<K;k++){x[k]=a[k]-d[k];y[k]=b[k]+c[k];x[N-k]=a[k]+d[k];y[N-k]=c[k]-b[k]}this.f.now(x,y,1);
    ol.copyWithin(0,H);or.copyWithin(0,H);ol.fill(0,N-H);or.fill(0,N-H);const g=1/N/1.5;for(let i=0;i<N;i++){ol[i]+=x[i]*win[i]*g;or[i]+=y[i]*win[i]*g}}
  extra(){const c=this.cols;this.cols=[];return{cols:c,rate:this.sr/this.H,h:this.hd.map(e=>e.v?[e.v.delay,e.v.freq,e.v.len,e.v.ang]:null)}}
}

export { Engine };
