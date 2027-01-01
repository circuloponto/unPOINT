// Evolution: the timbre of the sound is sampled at more or less regular intervals, and the output glides from one sampled
// timbre to the next. This is the engine from public/evolution.html (the page keeps its own copy); the effect renders it offline.
class FFT{constructor(n){this.n=n;this.c=new Float32Array(n/2);this.s=new Float32Array(n/2);for(let i=0;i<n/2;i++){this.c[i]=Math.cos(2*Math.PI*i/n);this.s[i]=Math.sin(2*Math.PI*i/n)}
    this.rev=new Uint32Array(n);for(let i=1,j=0;i<n;i++){let b=n>>1;for(;j&b;b>>=1)j^=b;j^=b;this.rev[i]=j}}
  // in-place radix 2: sg -1 analyses, +1 builds the sound back (not scaled)
  run(x,y,sg){const n=this.n,rv=this.rev;for(let i=1;i<n;i++){const j=rv[i];if(i<j){let t=x[i];x[i]=x[j];x[j]=t;t=y[i];y[i]=y[j];y[j]=t}}
    for(let h=1;h<n;h*=2){const st=n/2/h;for(let i=0;i<n;i+=2*h)for(let k=0;k<h;k++){const a=i+k,b=a+h,c=this.c[k*st],s=sg*this.s[k*st],r=x[b]*c-y[b]*s,m=x[b]*s+y[b]*c;x[b]=x[a]-r;y[b]=y[a]-m;x[a]+=r;y[a]+=m}}}}
class Engine{
  static map(k,n){switch(k){case'interval':return .02*Math.pow(1000,n);case'bands':return 256<<Math.min(4,Math.floor(n*5));case'scale':return n*48-24;case'shift':{const x=n*2-1;return Math.sign(x)*Math.pow(Math.abs(x),3)*2000}default:return n}}
  static secs(n){return 60*n*n*n}
  static lim(x){const a=Math.abs(x);return a<.7?x:Math.sign(x)*(.7+.3*Math.tanh((a-.7)/.3))}
  constructor(sr){this.sr=sr;this.s=null;this.src=null;this.sp=0;this.rate=1;this.playing=false;this.mode='idle';this.master=0;this.ctl=0;this.A={};this.n={};this.capq=[];this.wet=1;this.gn=1;this.tg=1;this.l=0;this.r=0;
    this.M=8191;this.iL=new Float32Array(8192);this.iR=new Float32Array(8192);this.w=0;this.req=false;this.wait=0;this.span=1;this.u=1;this.du=1;this.col=[0,1,2].map(()=>new Uint8Array(96));this.size(2048)}
  // the number of bands sets how fine the picture of the timbre is; the sound comes out that many samples times two later
  size(N){this.N=N;this.H=N/4;const K=this.K=N/2,z=()=>new Float32Array(K);this.f=new FFT(N);this.win=Float32Array.from({length:N},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/N));this.x=new Float32Array(N);this.y=new Float32Array(N);this.c=0;this.fresh=true;
    // lp last phase · am, af running average of level and of level × frequency · A where the glide starts · B the sampled timbre · c what sounds now · ph phase of each partial
    this.ch=[0,1].map(()=>({lp:z(),am:z(),af:z(),Am:z(),Af:z(),Bm:z(),Bf:z(),cm:z(),cf:z(),ph:z(),re:z(),im:z(),o:new Float32Array(N)}));
    this.colk=Array.from({length:97},(_,i)=>30*Math.pow(600,i/96)*N/this.sr)}
  // agitation: a smooth random walk with a new target each period
  walk(id,q,n,dt){const s=this.s,a=this.A[id]||(this.A[id]={a:0,b:Math.random()*2-1,p:0,x:0}),g=s.groups[q.g];if(!(s.run&&q.on))return n;
    a.p+=dt/Math.max(.004,Engine.secs(g.spd));if(a.p>=1){a.p%=1;a.a=a.b;a.b=Math.random()*2-1}a.x=a.a+(a.b-a.a)*(.5-.5*Math.cos(Math.PI*a.p));n+=a.x*g.amp*.5;return n<0?0:n>1?1:n}
  control(dt){const s=this.s;for(const k in s.p)this.n[k]=this.walk(k,s.p[k],s.p[k].n,dt);this.tg=Math.pow(10,(s.out||0)/20);const N=Engine.map('bands',this.n.bands);if(N!==this.N)this.size(N)}
  process(iL,iR,oL,oR,n){
    if(!this.s){oL.fill(0);oR.fill(0);return}const cl=this.cap?new Float32Array(n):null,cr=cl?new Float32Array(n):null;
    for(let t=0;t<n;t++){
      if(this.ctl--<=0){this.ctl=63;this.control(64/this.sr)}
      const ml=iL?iL[t]:0,mr=iR?iR[t]:ml,on=this.playing||this.mode==='live';let a=0,b=0,l=0,r=0;
      if(this.mode==='take'){this.rl[this.rn]=ml;this.rr[this.rn]=mr;if(++this.rn>=this.rl.length)this.stopRec()}
      else if(this.mode==='live'){a=ml;b=mr}
      else if(this.playing&&this.src){const[u,v]=this.src,i=this.sp|0,f=this.sp-i,j=(i+1)%u.length;a=u[i]+(u[j]-u[i])*f;b=v[i]+(v[j]-v[i])*f;this.sp+=this.rate;if(this.sp>=u.length)this.sp%=u.length}
      this.master+=((on?1:0)-this.master)*(on?.005:.0008);
      if(on||this.master>1e-4){this.tick(a,b);this.wet+=(this.n.mix-this.wet)*.002;this.gn+=(this.tg-this.gn)*.002;const w=this.wet,g=this.gn*this.master;l=Engine.lim((this.l*w+a*(1-w))*g);r=Engine.lim((this.r*w+b*(1-w))*g)}
      oL[t]=l;oR[t]=r;if(cl){cl[t]=l;cr[t]=r}}
    if(cl)this.capq.push([cl,cr])}
  tick(a,b){const m=this.M,c=this.c;this.iL[this.w&m]=a;this.iR[this.w&m]=b;this.w++;this.l=this.ch[0].o[c];this.r=this.ch[1].o[c];if(++this.c>=this.H){this.c=0;this.frame()}}
  // one channel's partial k: its level, and its true frequency from how far the phase turned since the last frame
  ana(q,k,re,im,al,bin){const mag=Math.sqrt(re*re+im*im),p=Math.atan2(im,re);let d=p-q.lp[k]-k*1.5707963268;q.lp[k]=p;d-=6.283185307*Math.round(d/6.283185307);
    q.am[k]+=(mag-q.am[k])*al;q.af[k]+=(mag*(k+d*.6366197724)*bin-q.af[k])*al}
  frame(){const{N,H,K,x,y,win,sr,ch}=this,m=this.M,n=this.n,bin=sr/N,ht=H/sr,w0=this.w-N,TP=6.283185307;
    for(let i=0;i<N;i++){const j=(w0+i)&m;x[i]=this.iL[j]*win[i];y[i]=this.iR[j]*win[i]}this.f.run(x,y,-1);
    // integration: how much of the time before the sample goes into it
    const T=Engine.map('interval',n.interval),tau=n.integ*T,al=this.fresh||tau<ht?1:1-Math.exp(-ht/tau);
    for(let k=1;k<K;k++){const a=x[k],b=y[k],c=x[N-k],d=y[N-k];this.ana(ch[0],k,(a+c)/2,(b-d)/2,al,bin);this.ana(ch[1],k,(b+d)/2,(c-a)/2,al,bin)}
    // a new timbre is sampled when the interval is over, or when asked; held, only when asked
    this.wait-=ht;if(this.req||this.fresh||(!this.s.hold&&this.wait<=0)){const span=T*Math.pow(4,(Math.random()*2-1)*n.random),g=n.glide*span;this.wait=this.span=span;this.req=false;
      for(const q of ch)for(let k=1;k<K;k++){q.Am[k]=q.cm[k];q.Af[k]=q.cf[k];q.Bm[k]=q.am[k];q.Bf[k]=q.am[k]>1e-9?q.af[k]/q.am[k]:k*bin}
      this.u=this.fresh||g<ht?1:0;this.du=g<ht?1:ht/g;this.fresh=false}
    this.u=Math.min(1,this.u+this.du);const e=.5-.5*Math.cos(Math.PI*this.u),ratio=Math.pow(2,Engine.map('scale',n.scale)/12),sh=Engine.map('shift',n.shift),pur=n.purity,gr=n.grain,ny=sr/2,pa=TP*ht;
    for(const q of ch){q.re.fill(0);q.im.fill(0);let mx=0;for(let k=1;k<K;k++){const v=q.cm[k]=q.Am[k]+(q.Bm[k]-q.Am[k])*e;q.cf[k]=q.Af[k]+(q.Bf[k]-q.Af[k])*e;if(v>mx)mx=v}
      // purity keeps the strongest partials; grain shakes the level and frequency of each; scale multiplies every frequency, shift adds to it
      const th=pur>0?mx*.5*Math.pow(10,-4*(1-pur)):0,t2=th*th;
      for(let k=1;k<K;k++){let mg=q.cm[k];if(mg<1e-9)continue;if(t2){const m2=mg*mg;mg*=m2/(m2+t2)}let f=q.cf[k];if(gr>0){f*=1+gr*(Math.random()-.5)*.12;mg*=1+gr*(Math.random()*2-1)}
        f=f*ratio+sh;if(f<=0||f>=ny)continue;let p=q.ph[k]+pa*f;p-=TP*Math.floor(p/TP);q.ph[k]=p;const j=Math.round(k*ratio+sh/bin);if(j<1||j>=K)continue;q.re[j]+=mg*Math.cos(p);q.im[j]+=mg*Math.sin(p)}}
    const L=ch[0],R=ch[1];x.fill(0);y.fill(0);for(let k=1;k<K;k++){const a=L.re[k],b=L.im[k],c=R.re[k],d=R.im[k];x[k]=a-d;y[k]=b+c;x[N-k]=a+d;y[N-k]=c-b}this.f.run(x,y,1);
    const g=1/N/1.5,ol=L.o,or=R.o;ol.copyWithin(0,H);or.copyWithin(0,H);ol.fill(0,N-H);or.fill(0,N-H);for(let i=0;i<N;i++){ol[i]+=x[i]*win[i]*g;or[i]+=y[i]*win[i]*g}
    // picture: the sound coming in, the timbre being glided to, and what comes out, in 96 bands
    for(let i=0;i<96;i++){let a=0,b=0,c=0;for(let k=Math.max(1,Math.floor(this.colk[i]));k<=Math.min(K-1,Math.ceil(this.colk[i+1]));k++){a=Math.max(a,L.am[k],R.am[k]);b=Math.max(b,L.Bm[k],R.Bm[k]);c=Math.max(c,Math.hypot(L.re[k],L.im[k]),Math.hypot(R.re[k],R.im[k]))}
      const lv=v=>Math.max(0,Math.min(255,(20*Math.log10(v*4/N+1e-7)+80)*3.19));this.col[0][i]=lv(a);this.col[1][i]=lv(b);this.col[2][i]=lv(c)}}
  stopRec(){if(this.mode==='take'&&this.rn>200){const n=this.rn;for(let i=0;i<200;i++){const g=i/200;for(const c of[this.rl,this.rr]){c[i]*=g;c[n-1-i]*=g}}this.src=[this.rl.slice(0,n),this.rr.slice(0,n)];this.rate=1;this.sp=0;this.done=true}this.mode='idle'}
  viz(){const r={sp:this.col.map(c=>c.slice()),prog:this.s&&this.s.hold?-1:1-Math.max(0,this.wait)/this.span,n:{...this.n},cap:this.capq,mode:this.mode,rn:this.rn||0,done:this.done};this.capq=[];this.done=false;return r}
  msg(d){if(d.t==='state')this.s=d.s;else if(d.t==='load'){this.src=[d.l,d.r];this.rate=d.rate/this.sr;this.sp=0}else if(d.t==='play')this.playing=d.on;
    else if(d.t==='rec'){this.mode=d.mode;if(d.mode==='take'){const n=60*this.sr|0;this.rl=new Float32Array(n);this.rr=new Float32Array(n);this.rn=0}}
    else if(d.t==='stop')this.stopRec();else if(d.t==='cap')this.cap=d.on;else if(d.t==='sample')this.req=true}
}

export { Engine };
