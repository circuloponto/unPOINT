// Hachoir fragment shuffler: one granulator that chops the last three seconds into fragments replayed at random delays.
// This is the engine from public/hachoir.html (the page keeps its own copy); the effect renders it offline.
class Engine{
  constructor(sr){this.sr=sr;const n=sr>50000?2**21:2**20;this.b=new Float32Array(n);this.m=n-1;this.w=0;this.s=null;
    this.src=null;this.sp=0;this.rate=1;this.playing=false;this.mode='idle';this.master=0;this.fb=0;this.dc=0;this.dx=0;this.ctl=0;this.norm=.25;
    this.st=[0,1,2,3].map(i=>({wait:i*400+1}));this.v=Array.from({length:48},()=>({on:false}));this.A={};this.n={};this.pk=new Float32Array(130);this.pc=0;this.pm=0;this.bl=Math.round(3*sr/130);this.capq=[]}
  static map(k,n){switch(k){case'gain':return n*96-96;case'fragment':return Math.pow(3000,n);case'delay':return n*3000;case'pi':case'pf':return n*48-24;case'rp':return n*n*24;case'g1':case'g2':case'g3':return n*36-18;case'f1':case'f2':case'f3':return 40*Math.pow(400,n);default:return n}}
  // one EQ band: 0 low shelf, 1 bell, 2 high shelf
  static band(t,f,db,sr){const A=Math.pow(10,db/40),w=2*Math.PI*Math.min(f,sr*.45)/sr,c=Math.cos(w),al=Math.sin(w)/2/(t===1?.9:.707);if(t===1){const a=1+al/A;return[(1+al*A)/a,-2*c/a,(1-al*A)/a,-2*c/a,(1-al/A)/a]}
    const q=2*Math.sqrt(A)*al,k=t?-1:1,a=(A+1)+k*(A-1)*c+q;return[A*((A+1)-k*(A-1)*c+q)/a,k*2*A*((A-1)-k*(A+1)*c)/a,A*((A+1)-k*(A-1)*c-q)/a,-k*2*((A-1)+k*(A+1)*c)/a,((A+1)+k*(A-1)*c-q)/a]}
  static db(b,f,sr){const w=2*Math.PI*f/sr,c=Math.cos(w),d=Math.cos(2*w),n=b[0]*b[0]+b[1]*b[1]+b[2]*b[2]+2*(b[0]*b[1]+b[1]*b[2])*c+2*b[0]*b[2]*d,m=1+b[3]*b[3]+b[4]*b[4]+2*(b[3]+b[3]*b[4])*c+2*b[4]*d;return 10*Math.log10(Math.max(1e-9,n/m))}
  static secs(n){return 60*n*n*n}
  control(dt){const s=this.s;for(const k in s.p){const q=s.p[k],a=this.A[k]||(this.A[k]={a:0,b:Math.random()*2-1,p:0,x:0}),g=s.groups[q.g];
      // smooth random walk: a new target each period
      if(s.run&&q.on){a.p+=dt/Math.max(.004,Engine.secs(g.spd));if(a.p>=1){a.p%=1;a.a=a.b;a.b=Math.random()*2-1}const e=.5-.5*Math.cos(Math.PI*a.p);a.x=a.a+(a.b-a.a)*e}
      const n=q.n+(s.run&&q.on?a.x*g.amp*.5:0);this.n[k]=n<0?0:n>1?1:n}
    const N=this.n,M=Engine.map;this.ig=N.gain<=0?0:Math.pow(10,M('gain',N.gain)/20);
    // boosts would make the feedback loop run away, so it is turned down by as much
    this.sf=Math.pow(10,-Math.max(0,M('g1',N.g1),M('g2',N.g2),M('g3',N.g3),0)/20)/(1+N.scat*1.5);const still=Math.abs(M('pi',N.pi))+Math.abs(M('pf',N.pf))+M('rp',N.rp)<.05,c=still?Math.exp(-M('delay',N.delay)/8):0;this.nt=.5-.25*c;
    this.L=Math.max(16,M('fragment',N.fragment)*this.sr/1000);this.F=Math.max(12,N.envelope*this.L/2);if(this.F>this.L/2)this.F=this.L/2;this.hop=this.L-this.F;
    for(const t of this.st)if(t.wait>this.hop)t.wait=this.hop*(.5+Math.random()*.5)}
  spawn(i){const N=this.n,M=Engine.map;if(Math.random()>=N.density)return;const v=this.v.find(v=>!v.on);if(!v)return;
    const L=this.L,j=(Math.random()*2-1)*M('rp',N.rp),p0=M('pi',N.pi)+j,p1=M('pf',N.pf)+j;
    // a fragment read faster than real time must start far enough in the past
    let c=0,lead=0;for(let k=1;k<=16;k++){c+=Math.pow(2,(p0+(p1-p0)*(k-.5)/16)/12)*L/16;lead=Math.max(lead,c-k*L/16)}
    const rnd=Math.random()*M('delay',N.delay)*this.sr/1000,d=Math.min(this.m-L-8,4+lead+rnd);
    v.on=true;v.i=0;v.L=L;v.F=this.F;v.pos=this.w-d;v.r=Math.pow(2,p0/12);v.k=Math.pow(2,(p1-p0)/12/L);v.d=rnd;v.p0=p0;v.p1=p1;v.lane=i;
    v.eq=[];v.ev=[];for(let t=0;t<3;t++){const R=()=>Math.random()*2-1,db=Math.max(-24,Math.min(24,M('g'+(t+1),N['g'+(t+1)])+R()*N.scat*18)),f=Math.max(30,Math.min(18000,M('f'+(t+1),N['f'+(t+1)])*Math.pow(2,R()*N.scat*2)));v.ev.push(f,db);if(Math.abs(db)>.05)v.eq.push([...Engine.band(t,f,db,this.sr),0,0])}
    const an=(1+(Math.random()*2-1)*N.stereo)*Math.PI/4;v.gl=Math.cos(an)*1.4142;v.gr=Math.sin(an)*1.4142}
  rd(p){const b=this.b,m=this.m,i=Math.floor(p),f=p-i,y0=b[(i-1)&m],y1=b[i&m],y2=b[(i+1)&m],y3=b[(i+2)&m],c=.5*(y2-y0),d=y0-2.5*y1+2*y2-.5*y3,e=.5*(y3-y0)+1.5*(y1-y2);return((e*f+d)*f+c)*f+y1}
  static lim(x){const a=Math.abs(x);return a<.7?x:Math.sign(x)*(.7+.3*Math.tanh((a-.7)/.3))}
  process(iL,iR,oL,oR,n){
    if(!this.s){oL.fill(0);oR.fill(0);return}const s=this.s,out=Math.pow(10,s.out/20),cl=this.cap?new Float32Array(n):null,cr=cl?new Float32Array(n):null;
    for(let t=0;t<n;t++){
      if(this.ctl--<=0){this.ctl=31;this.control(32/this.sr)}
      const ml=iL?iL[t]:0,mr=iR?iR[t]:ml;let a=0,b=0;
      if(this.mode==='take'){this.rl[this.rn]=ml;this.rr[this.rn]=mr;const h=Math.max(Math.abs(ml),Math.abs(mr));if(h>this.pm)this.pm=h;if(++this.rn>=this.rl.length)this.stopRec()}
      else if(this.mode==='live'){a=ml;b=mr}
      else if(this.playing&&this.src){const[l,r]=this.src,i=this.sp|0,f=this.sp-i,j=(i+1)%l.length;a=l[i]+(l[j]-l[i])*f;b=r[i]+(r[j]-r[i])*f;this.sp+=this.rate;if(this.sp>=l.length)this.sp%=l.length}
      a*=this.ig;b*=this.ig;const x=(a+b)*.5+this.fb*this.n.feedback*.98*this.sf;
      this.dc=x-this.dx+.9995*this.dc;this.dx=x;const wv=Engine.lim(this.dc);this.b[this.w&this.m]=wv;this.w++;
      if(this.mode!=='take'&&Math.abs(wv)>this.pm)this.pm=Math.abs(wv);
      if(++this.pc>=this.bl){this.pk.copyWithin(1,0);this.pk[0]=this.pm;this.pm=0;this.pc=0}
      let l=0,r=0,mo=0;
      for(let i=0;i<4;i++)if(--this.st[i].wait<=0){this.st[i].wait+=this.hop;this.spawn(i)}
      for(let i=0;i<48;i++){const v=this.v[i];if(!v.on)continue;let e=1;const z=Math.min(v.i,v.L-v.i);if(z<v.F)e=.5-.5*Math.cos(Math.PI*z/v.F);
        let q=this.rd(v.pos);for(const c of v.eq){const y=c[0]*q+c[5];c[5]=c[1]*q-c[3]*y+c[6];c[6]=c[2]*q-c[4]*y;q=y}q*=e;v.pos+=v.r;v.r*=v.k;mo+=q;l+=q*v.gl;r+=q*v.gr;if(++v.i>=v.L)v.on=false}
      this.norm+=(this.nt-this.norm)*.0005;this.fb=mo*this.norm;l*=this.norm;r*=this.norm;
      const on=this.playing||this.mode==='live'?1:0;this.master+=(on-this.master)*(on?.005:.00012);
      const w=this.n.mix;l=Engine.lim((l*w+a*(1-w))*out*this.master);r=Engine.lim((r*w+b*(1-w))*out*this.master);if(this.mode==='take')l=r=0;
      oL[t]=l;oR[t]=r;if(cl){cl[t]=l;cr[t]=r}}
    if(cl)this.capq.push([cl,cr])}
  stopRec(){if(this.mode==='take'&&this.rn>200){const n=this.rn;for(let i=0;i<200;i++){const g=i/200;for(const c of[this.rl,this.rr]){c[i]*=g;c[n-1-i]*=g}}this.src=[this.rl.slice(0,n),this.rr.slice(0,n)];this.rate=1;this.sp=0;this.done=true}this.mode='idle'}
  viz(){const f=[],m=this.sr*3;for(const v of this.v)if(v.on)f.push(v.d/m,v.L/m,v.i/v.L,v.p0,v.p1,v.lane);
    const ev=[];for(const v of this.v)if(v.on&&v.ev&&ev.length<14)ev.push([Math.sin(Math.PI*v.i/v.L),...v.ev]);
    const r={f,ev,sr:this.sr,n:{...this.n},pk:this.pk.slice(),cap:this.capq,mode:this.mode,rn:this.rn||0,done:this.done};this.capq=[];this.done=false;return r}
  msg(d){if(d.t==='state')this.s=d.s;else if(d.t==='load'){this.src=[d.l,d.r];this.rate=d.rate/this.sr;this.sp=0}
    else if(d.t==='play'){this.playing=d.on;if(d.on&&this.master<.01){this.b.fill(0);this.fb=0;for(const v of this.v)v.on=false}}
    else if(d.t==='rec'){this.mode=d.mode;if(d.mode==='take'){const n=60*this.sr|0;this.rl=new Float32Array(n);this.rr=new Float32Array(n);this.rn=0}}
    else if(d.t==='stop')this.stopRec();else if(d.t==='cap')this.cap=d.on}
}

export { Engine };
