(function () {
  // Ace in 3D, for the sign-in screen: the mentor's character as a solid, lit object that turns
  // its head, blinks, wears shades and throws its cap. It is drawn by one fragment shader (the
  // shapes are distance fields, so there is no model file and no library) on a small canvas.
  //
  // Units: Ace's head is a ball of radius 1 at the origin. The canvas shows WIDTH x (TOP + BOTTOM)
  // of them, and EDGE is the height of the paper's top edge: below it only the fingers are drawn,
  // so Ace seems to stand behind the paper and hold on to it.
  window.AceIIIT = window.AceIIIT || {};

  var WIDTH = 3.6;
  var TOP = 3.1;
  var BOTTOM = 1.2;
  var EDGE = -0.74;

  var VERTEX = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";

  var FRAGMENT = [
    "precision highp float;",
    "uniform vec2 uRes;uniform vec3 uView;", // uView: units per pixel, centre y in units, edge
    "uniform mat3 uHead,uCap;uniform vec3 uPos,uCapPos;uniform vec2 uSq,uEye;",
    "uniform vec3 uLid,uHalf,uMouth;uniform vec4 uBrow;uniform vec3 uSkin;", // see FACES
    "uniform vec4 uFace;", // mouth open, grin size, shades height, smirk
    "uniform vec3 uT0,uT1,uT2,uT3;uniform vec3 uGrip;", // uGrip: y and x scale of the edge, hold
    "uniform float uBelow,uGrin;",
    "const float CAP=.68;", // the cap is drawn small: a hat that is nearly too little
    "const vec3 L=vec3(-.46,.74,.49);",
    "float ell(vec3 p,vec3 r){float a=length(p/r),b=length(p/(r*r));return a*(a-1.)/b;}",
    "float cap(vec3 p,vec3 a,vec3 b,float r){vec3 q=p-a,d=b-a;return length(q-d*clamp(dot(q,d)/dot(d,d),0.,1.))-r;}",
    "float box(vec3 p,vec3 b,float r){vec3 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,max(q.y,q.z)),0.)-r;}",
    "float arc(vec2 p,float ra){p.x=abs(p.x);return .6*p.x>.8*p.y?length(p-vec2(.8,.6)*ra):abs(length(p)-ra);}",
    // From the world to the head: squash and stretch, and a body a little wider at the bottom, like a bun.
    "vec3 toHead(vec3 p){vec3 h=uHead*(p-uPos);h=vec3(h.x*uSq.y,h.y*uSq.x,h.z*uSq.y);h.xz/=1.-.09*h.y;return h;}",
    // The mouth, seen from the front: tiny, between the eyes. A smile, an open grin or an 'o'.
    "float mouth(vec2 q){q.y-=uFace.w*q.x*.5;q.x-=uFace.w*.04;",
    "float n=length(vec2(max(abs(q.x)-.07,0.),q.y+.28))-.024,s=uMouth.x>0.?mix(n,arc(vec2(q.x,-(q.y+.2)),.105)-.026,uMouth.x):mix(n,arc(vec2(q.x,q.y+.37),.1)-.026,-uMouth.x);",
    "float o=length((q-vec2(0.,-.29))*vec2(1.1,.92))-.058-.05*uFace.y;",
    "vec2 g=q-vec2(0.,-.235);float w=max(length(g)-.105-.05*uFace.y,g.y-2.2*g.x*g.x)-.02;return mix(mix(s,w,uGrin),o,uFace.x);}",
    "vec2 near(vec2 a,float d,float m){return d<a.x?vec2(d,m):a;}",
    "vec3 lens(vec3 h){vec3 m=vec3(abs(h.x)-.37,h.y+.02-uFace.z,h.z-1.05);float c=.985,s=.174;return vec3(c*m.x+s*(-m.z),m.y,s*m.x+c*m.z);}",

    // Two round mitts holding the paper's edge.
    "vec2 mitts(vec3 p){float k=uGrip.z;if(k<.02)return vec2(1e3,0.);vec3 q=vec3(abs(p.x)-.83*uGrip.y,p.y-uGrip.x+.015,p.z-1.15);",
    "q.xy=mat2(.985,.174,-.174,.985)*q.xy;return vec2(ell(q,vec3(.185,.15,.16)*k),1.);}",

    // Materials: 1 gold skin, 2 eye, 3 cap cloth, 4 gold trim, 5 shades, 6 brow
    "vec2 map(vec3 p){vec2 r=mitts(p);if(uBelow>.5)return r;",
    "vec3 h=toHead(p);float l=length(h),d=l-1.;",
    "if(d<.5){",
    " if(h.z>0.){vec2 k2=vec2(abs(h.x)-.6,h.y+.32);d-=.03*exp(-9.*dot(k2,k2));float g=max(mouth(h.xy),.93-l);d=-(-d<g?-d:g)>d?-g:d;float k=max(.045-abs(d+g),0.)/.045;d+=k*k*.011;}",
    " r=near(r,d,1.);",
    " vec3 m=vec3(abs(h.x),h.yz);",
    " float sg=h.x<0.?-1.:1.,cl=sg>0.?uLid.x:uLid.y;if(cl<.9){vec3 e=vec3((h.x-uEye.x)*sg-.37,h.y+.09-uEye.y,h.z-.85);e.xz=mat2(.93,.367,-.367,.93)*e.xz;r=near(r,ell(e,vec3(.188,.25*(1.-.9*cl),.13)*uSkin.y),2.);}",
    " if(uBrow.x>.05){float y=.27+uBrow.y+uBrow.w*sg;vec2 a=vec2(.25,y+uBrow.z),b=vec2(.44,y-.05-uBrow.z*.5);r=near(r,cap(m,vec3(a,sqrt(1.-dot(a,a))),vec3(b,sqrt(1.-dot(b,b))),.031*uBrow.x),6.);}",
    "}else r.x=min(r.x,d-.12);",
    "if(uFace.z<1.75){vec3 e=lens(h);",
    " vec2 q=abs(e.xy+vec2(0.,.02*e.x))-vec2(.1,.08);float s=length(max(q,0.))+min(max(q.x,q.y),0.)-.2;",
    " vec2 w=vec2(s,abs(e.z)-.022);r=near(r,length(max(w,0.))+min(max(w.x,w.y),0.)-.022,5.);",
    " vec3 m=vec3(abs(h.x),h.y-uFace.z,h.z);r=near(r,cap(m,vec3(0.,.05,1.09),vec3(.12,.03,1.08),.034),5.);",
    " r=near(r,cap(m,vec3(.64,.07,.92),vec3(1.1,.1,.05),.034),5.);}",
    "vec3 c=uCap*(p-uCapPos)/CAP;",
    "if(length(c)<1.9){",
    " float t=clamp((c.y+.47)/.47,0.,1.);d=max(length(c.xz)-mix(.7,.6,t),abs(c.y+.22)-.25);r=near(r,(d*.92-.015)*CAP,3.);",
    " vec3 b=vec3((c.x+c.z)*.7071,c.y-.05,(c.z-c.x)*.7071);b.y+=.035*dot(b.xz,b.xz);r=near(r,box(b,vec3(.84,.06,.84),.04)*.9*CAP,3.);",
    " r=near(r,ell(c-vec3(0.,.13,0.),vec3(.13,.075,.13))*CAP,4.);",
    " r=near(r,cap(c,vec3(0.,.14,0.),vec3(1.1,.085,.06),.03)*CAP,4.);",
    "}else r.x=min(r.x,(length(c)-1.4)*CAP);",
    "if(length(p-uT1)<1.3){r=near(r,cap(p,uT0,uT1,.024),4.);r=near(r,cap(p,uT1,uT2,.024),4.);",
    " vec3 q=p-uT2,v=uT3-uT2;float t=clamp(dot(q,v)/dot(v,v),0.,1.);r=near(r,length(q-v*t)-mix(.055,.12,smoothstep(.1,.45,t)),4.);}else r.x=min(r.x,length(p-uT1)-.9);",
    "return r;}",

    "vec3 normal(vec3 p){vec2 e=vec2(.0025,-.0025);return normalize(e.xyy*map(p+e.xyy).x+e.yyx*map(p+e.yyx).x+e.yxy*map(p+e.yxy).x+e.xxx*map(p+e.xxx).x);}",
    "float shade(vec3 p){float r=1.,t=.05;for(int i=0;i<14;i++){float d=map(p+L*t).x;r=min(r,7.*d/t);t+=clamp(d,.04,.22);if(r<.02||t>2.6)break;}return smoothstep(0.,1.,clamp(r,0.,1.));}",

    // The room Ace reflects: a warm studio with one big soft lamp, a dimmer one at the side, and a red desk.
    "float lamp(vec3 d,vec3 n,vec2 s,float soft){float z=dot(d,n);if(z<.01)return 0.;vec3 x=normalize(cross(vec3(0.,1.,0.),n)),y=cross(n,x);",
    "return smoothstep(soft,-soft,length(vec2(dot(d,x),dot(d,y))/z/s)-1.);}",
    "vec3 room(vec3 d){vec3 c=mix(vec3(.2,.045,.028),vec3(.62,.5,.4),smoothstep(-.5,.9,d.y));",
    "c+=lamp(d,normalize(vec3(-.6,.66,.62)),vec2(.46,.36),.28)*vec3(4.4,4.2,3.8);",
    "c+=lamp(d,normalize(vec3(.95,.3,.25)),vec2(.2,.6),.7)*vec3(.7,.6,.5);",
    "c+=lamp(d,normalize(vec3(.1,-.55,.6)),vec2(.9,.4),.8)*vec3(.5,.26,.16);return c;}",

    "vec3 paint(vec3 p,vec3 v,float m){",
    "vec3 n=normal(p),h=toHead(p),r=reflect(v,n);float nl=dot(n,L),nv=max(-dot(n,v),0.),f=pow(1.-nv,5.);",
    "float s=nl>-.2?shade(p+n*.01):0.;float ao=clamp(.35+map(p+n*.22).x*2.95,0.,1.);",
    "float up=n.y*.5+.5;vec3 sky=mix(vec3(.36,.1,.06),vec3(.62,.58,.54),up)*ao;vec3 key=vec3(2.5,2.3,2.)*s;",
    "vec3 c;",
    "if(m<1.5){",
    " bool face=h.z>0.&&length(h)<1.09;vec3 b=vec3(1.,.54,.055);float w=clamp((nl+.45)/1.45,0.,1.);key=mix(face?vec3(2.,1.45,1.):vec3(1.25,.8,.5),vec3(2.5,2.3,2.),s);ao=mix(ao,1.,face?.8:.4);if(face)sky=mix(sky,vec3(.72,.5,.36),.6);",
    " if(face){float ck=length((vec2(abs(h.x),h.y)-vec2(.65,-.3))*vec2(1.,1.4));b=mix(b,vec3(1.,.2,.17),min(.97,.85*uSkin.x)*smoothstep(.25+.05*(uSkin.x-1.),.07,ck));}",
    " c=b*(key*w*w*.5+sky*.62)+vec3(.5,.1,.003)*(1.-abs(nl))*.32*ao;", // light passing through the edge of the shadow
    " float in_=face?smoothstep(.985,.955,length(h))*smoothstep(.02,-.005,mouth(h.xy)):0.;vec3 tg=mix(vec3(.13,.018,.018),vec3(.95,.2,.17),uGrin*(1.-uFace.x)*smoothstep(.012,-.012,length((h.xy-vec2(0.,-.355))*vec2(1.,1.2))-.07));c=mix(c,tg,in_*step(uView.z,p.y));",
    " c+=room(r)*(.05+.95*f)*mix(.35,1.,ao)*(1.-.85*in_)+room(r)*vec3(1.,.66,.2)*.12*ao*(1.-in_);",
    // A closed eye is an arc: upwards when happy, downwards when resting.
    " float cl=h.x>0.?uLid.x:uLid.y;if(face&&cl>.6){vec2 q=vec2(abs(h.x)-.37,h.y+.09);float a=mix(arc(vec2(q.x,-q.y+.08),.155),arc(vec2(q.x,q.y+.1),.155),uLid.z);c=mix(c,vec3(.03,.012,.01),smoothstep(.012,-.008,a-.027)*smoothstep(.6,.95,cl));}",
    // The tongue, stuck out.
    " if(face&&uMouth.y>.05){vec2 q=(h.xy-vec2(.012,-.305-.035*uMouth.y))/vec2(.052,.075*uMouth.y);float a=length(q);c=mix(c,vec3(1.,.27,.25)*(key*.28+sky*.6)*(1.-.35*smoothstep(.25,.05,abs(q.x))),smoothstep(1.,.86,a)*step(h.y,-.285));}",
    "}else if(m<2.5){",
    // Eyes: all pupil, dark and wet, with a warm glow at the bottom and two catchlights.
    " float sg=h.x<0.?-1.:1.;vec2 w=vec2(h.x-uEye.x-sg*.37,h.y+.09-uEye.y),z=w/vec2(.188,.25)/uSkin.y;float cl=sg>0.?uLid.x:uLid.y;",
    " vec3 b=mix(vec3(.013,.008,.009),vec3(.5,.17,.035),smoothstep(-.05,-1.,z.y)*smoothstep(1.02,.7,length(z)));",
    " c=b*(key*max(nl*.7+.3,0.)*.4+sky*.9)+room(r)*(.01+.35*f);",
    " float gl=min(length(w-vec2(-.055,.095))-.07,length(w-vec2(.07,-.085))-.034);c=mix(c,vec3(2.6),smoothstep(.01,-.008,gl)*(1.-cl));",
    // Eyelids: the upper one comes down (uHalf.x) and can slant (uHalf.y); the lower one squints (uHalf.z).
    " vec3 lid=vec3(1.,.5,.05)*(key*max(nl*.6+.4,0.)*.5+sky*.8)+room(r)*.05;float up_=w.y-(.29-uHalf.x*.42+uHalf.y*w.x*sg),lo=w.y+.29-uHalf.z*.24+.6*w.x*w.x;",
    " c=mix(c,lid,smoothstep(-.008,.008,up_));c=mix(c,vec3(.05,.02,.012),smoothstep(.026,.012,abs(up_))*smoothstep(.05,.2,uHalf.x+uHalf.y));",
    " c=mix(c,lid,smoothstep(.008,-.008,lo)*step(.02,uHalf.z));c=mix(c,vec3(.2,.07,.02),smoothstep(.02,.008,abs(lo))*smoothstep(.05,.3,uHalf.z)*.8);",
    "}else if(m<3.5){",
    " vec3 k=uCap*(p-uCapPos)/CAP;vec3 b=vec3((k.x+k.z)*.7071,k.y,(k.z-k.x)*.7071);float e=max(abs(b.x),abs(b.z));",
    " vec3 a=vec3(.013,.010,.012);c=a*(key*max(nl,0.)+sky)+vec3(.2,.15,.16)*pow(1.-nv,4.)*ao*.3+room(r)*(.012+.10*f);",
    " float tr=0.;if(b.y>-.03)tr=max(smoothstep(.812,.822,e),smoothstep(.012,.004,abs(e-.715))*step(.02,b.y));",
    " tr=max(tr,smoothstep(.028,.02,abs(k.y+.425))*step(b.y,-.05));",
    " c=mix(c,vec3(1.,.62,.13)*(key*max(nl,0.)*.35+sky*.5)+room(r)*vec3(1.,.68,.24)*.62,tr);",
    "}else if(m<4.5){",
    " float t=dot(p-uT2,normalize(uT3-uT2));vec3 si=normalize(cross(uT3-uT2,vec3(0.,0.,1.)));float th=.82+.18*sin(dot(normalize(p-uT2),si)*(t>.06&&length(p-uT2)<.5?46.:0.)+1.57);",
    " c=(vec3(1.,.6,.11)*(key*max(nl*.8+.2,0.)*.5+sky*.7)+room(r)*vec3(1.,.68,.24)*.42*ao)*th;",
    "}else if(m<5.5){",
    " vec3 e=lens(h);c=vec3(.01)*(key*max(nl,0.)+sky)+room(r)*(.07+.8*f)*vec3(.92,.97,1.05);",
    " c+=vec3(.10,.035,.012)*smoothstep(.12,-.2,e.y)*step(abs(e.x),.29);",
    "}else c=vec3(.03,.018,.014)*(key*max(nl,0.)+sky)+room(r)*.03;",
    "return c;}",

    "vec2 ball(vec3 o,vec3 d,vec3 c,float r){vec3 q=o-c;float b=dot(q,d),h=b*b-dot(q,q)+r*r;return h<0.?vec2(1e3,-1e3):vec2(-b-sqrt(h),-b+sqrt(h));}",
    "float gBelow;",
    "void main(){",
    "vec2 u=vec2((gl_FragCoord.x-.5*uRes.x)*uView.x,gl_FragCoord.y*uView.x-uView.y);",
    "vec3 ro=vec3(0.,1.05,6.92);vec3 fw=normalize(-ro),rt=vec3(1.,0.,0.),upv=cross(rt,fw);",
    "vec3 rd=normalize(rt*u.x+upv*u.y-ro);",
    "vec2 a=ball(ro,rd,uPos+vec3(0.,.05,0.),1.42),b=ball(ro,rd,uCapPos,1.5),c=ball(ro,rd,uT1,.75),g=ball(ro,rd,vec3(0.,uGrip.x,1.2),1.62);",
    "float t0=min(min(a.x,b.x),min(c.x,g.x)),t1=max(max(a.y,b.y),max(c.y,g.y));",
    "if(t1<0.){gl_FragColor=vec4(0.);return;}",
    "float t=max(t0,0.),px=uView.x*.9,cov=0.;vec2 q=vec2(1.,0.);float last=1e3,best=1e3,bt=t;",
    "for(int i=0;i<64;i++){q=map(ro+rd*t);if(q.x<best){best=q.x;bt=t;}if(q.x<.0012||t>t1)break;t+=q.x*.9;}",
    "vec4 o=vec4(0.);",
    "if(t<t1&&q.x<.02)cov=1.;else cov=smoothstep(px,0.,best);",
    "if(cov>.004){vec3 p=ro+rd*(cov<1.?bt:t);vec2 k=map(p);vec3 col=paint(p,rd,k.y);",
    "col=col*(2.2*col+.06)/(col*(1.95*col+.62)+.13);o=vec4(pow(clamp(col,0.,1.),vec3(.4545)),1.)*cov;}",
    // Below the edge: the mitts' shadow on the paper.
    "if(uBelow>.5&&cov<1.){float d=length(vec2(abs(u.x-.03)-.85,u.y-uView.z+.1)/vec2(.3,.21));o+=vec4(.16,.07,.03,1.)*.34*smoothstep(1.,.25,d)*uGrip.z*(1.-cov);}",
    "gl_FragColor=o;}"
  ].join("\n");

  // ---- Small 3x3 rotation helpers (row-major, local to world) -----------------------------
  var CAP = 0.68; // same as in the shader

  /*
   * Ace's faces. Anything left out keeps its REST value.
   *   half, slant, squint  upper lid lowered, its slant (inner end down), lower lid raised
   *   wide                 size of the eyes
   *   shut, wink, arc      both eyes closed, the right one closed; closed eyes curve up (1) or down (0)
   *   brow, up, ang, odd   brows visible, raised, inner ends up (+) or down (-), one higher than the other
   *   curve, grin, big     mouth from frown (-1) over flat (0) to smile (1); open grin; how large
   *   open, smirk, tongue  an 'o'; crooked; tongue out
   *   blush, tilt, look    cheeks; head to one side; where to look, before the pointer matters again
   *   move                 what the body does, see MOVES in draw()
   */
  var REST = { half: 0, slant: 0, squint: 0, wide: 1, shut: 0, wink: 0, arc: 1, brow: 0, up: 0, ang: 0, odd: 0, curve: 1, grin: 0, big: 0, open: 0, smirk: 0, tongue: 0, blush: 1, tilt: 0 };
  var FACES = {
    cheer: { grin: 1, big: 0.35, blush: 1.15, move: "hop" },
    sweet: { grin: 1, blush: 1.3, tilt: 0.12 },
    puppy: { wide: 1.13, brow: 1, up: 0.03, ang: 0.06, curve: 0.8, blush: 1.35, tilt: -0.16, look: [-0.45, -0.35] },
    smug: { half: 0.55, slant: 0.35, brow: 1, ang: -0.02, odd: 0.05, smirk: 1, tilt: 0.1, look: [-0.85, 0.05] },
    dare: { half: 0.4, slant: 0.4, brow: 1, ang: -0.03, grin: 1, smirk: 0.8, big: 0.2, tilt: -0.1, look: [-0.5, 0.45], move: "brows" },
    wink: { wink: 1, brow: 1, odd: -0.05, up: 0.02, grin: 1, big: 0.3, blush: 1.25, tilt: 0.2, look: [-0.5, 0] },
    cheeky: { wink: 1, tongue: 1, brow: 1, odd: -0.05, blush: 1.4, tilt: -0.2, look: [-0.5, 0] },
    laugh: { shut: 1, grin: 1, big: 1, blush: 1.5, look: [-0.2, -0.5], move: "laugh" },
    shock: { wide: 1.2, brow: 1, up: 0.1, open: 1, big: 0.5, blush: 0.8, look: [-0.4, -0.1], move: "jump" },
    sleepy: { half: 0.95, slant: -0.12, open: 1, big: 0.2, tilt: 0.24, look: [-0.1, 0.5], move: "yawn" },
    bored: { half: 0.72, curve: 0, brow: 1, up: -0.02, tilt: 0.1, move: "roll" },
    suspicious: { half: 0.6, slant: 0.12, squint: 0.8, brow: 1, ang: -0.05, odd: 0.05, curve: -0.12, tilt: -0.12, look: [-0.95, 0.05] },
    pout: { half: 0.2, slant: 0.45, brow: 1, ang: -0.09, curve: -1, blush: 1.7, look: [-0.6, 0.1], move: "puff" },
    sad: { wide: 1.08, brow: 1, up: 0.02, ang: 0.09, curve: -0.8, tilt: 0.14, look: [-0.3, 0.45] },
    shy: { half: 0.25, curve: 1, blush: 1.9, tilt: 0.2, look: [0.75, 0.45] },
    proud: { shut: 1, brow: 1, up: 0.03, curve: 1, smirk: 0.4, blush: 1.2, tilt: -0.1, look: [0.15, -0.8] },
    cool: { smirk: 1, curve: 1 }
  };

  function mul(a, b) {
    var o = [];
    for (var r = 0; r < 3; r += 1) for (var c = 0; c < 3; c += 1) o.push(a[r * 3] * b[c] + a[r * 3 + 1] * b[c + 3] + a[r * 3 + 2] * b[c + 6]);
    return o;
  }
  function rotX(a) { var c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, c, -s, 0, s, c]; }
  function rotY(a) { var c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 1, 0, -s, 0, c]; }
  function rotZ(a) { var c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, s, c, 0, 0, 0, 1]; }
  function apply(m, v) {
    return [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
  }
  function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function ease(t) { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); }

  function spring(value, stiffness, damping) {
    return {
      x: value, v: 0, to: value,
      step: function (dt) {
        this.v += ((this.to - this.x) * stiffness - this.v * damping) * dt;
        this.x += this.v * dt;
        return this.x;
      }
    };
  }

  function part01(s) { return Math.max(0, Math.min(1, s.x)); }

  function compile(gl) {
    function shader(type, source) {
      var s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      return s;
    }
    var program = gl.createProgram();
    var vs = shader(gl.VERTEX_SHADER, VERTEX);
    var fs = shader(gl.FRAGMENT_SHADER, FRAGMENT);
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    return {
      program: program,
      error: function () { return gl.getShaderInfoLog(fs) || gl.getProgramInfoLog(program) || "unknown"; }
    };
  }

  /**
   * Draws Ace on a canvas. onReady runs once the first picture is up; onFail if this browser
   * can't draw it (the caller then shows the flat Ace). reduced: no motion, one still per state.
   */
  function create(canvas, options) {
    var reduced = options.reduced;
    var gl = null;
    try {
      gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, powerPreference: "low-power", failIfMajorPerformanceCaveat: !options.allowSoftware });
    } catch (_e) { /* handled below */ }
    if (!gl || gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT).precision < 23) {
      options.onFail("no WebGL");
      return null;
    }
    // Without a graphics chip the processor would draw every pixel, at a few pictures a second.
    var named = gl.getExtension("WEBGL_debug_renderer_info");
    var chip = String(gl.getParameter(named ? named.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    if (!options.allowSoftware && /swiftshader|llvmpipe|softpipe|software|basic render/i.test(chip)) {
      options.onFail("no graphics chip");
      return null;
    }

    var built = compile(gl);
    var parallel = gl.getExtension("KHR_parallel_shader_compile");
    var at = null; // uniform locations, once linked
    var alive = true;
    var visible = true;
    var frame = 0;
    var before = 0;
    var clock = 0;
    var slow = 0;
    var scale = 2;

    // What Ace is doing
    var yaw = spring(0, 70, 9);
    var pitch = spring(0, 70, 10);
    var eyeX = spring(0, 260, 26);
    var eyeY = spring(0, 260, 26);
    var lift = spring(-2.6, 95, 12);
    var squash = spring(1, 260, 13);
    var shades = spring(1.9, 120, 13);
    var shut = spring(0, 420, 38); // the right eye
    var shutLeft = spring(0, 420, 38);
    var tilt = spring(0, 60, 8);
    var part = {}; // everything in REST that eases by itself
    Object.keys(REST).forEach(function (name) {
      if (name !== "shut" && name !== "wink" && name !== "tilt") part[name] = spring(name === "grin" ? 1 : REST[name], 190, 21);
    });
    var face = "sweet";
    var faceAt = 0;
    var mood = "idle";
    var aim = [0, 0];
    var aimedAt = -10;
    var blinkAt = 2;
    var blinkUntil = 0;
    var tossAt = -10;
    var refuseAt = -10;
    var talkUntil = -10;
    var pokedAt = -10;
    var tiltAt = 4;
    var tiltSide = 1;
    var landed = true;
    var tassel = null;

    function resize() {
      var ratio = Math.min(window.devicePixelRatio || 1, 2);
      var w = Math.round(canvas.clientWidth * Math.min(scale, Math.max(ratio, scale === 2 ? 2 : ratio)));
      var h = Math.round(w * (TOP + BOTTOM) / WIDTH);
      if (w && (canvas.width !== w || canvas.height !== h)) { canvas.width = w; canvas.height = h; }
    }

    // The tassel is three points on a string: it swings with the cap and never enters the head.
    function swing(anchor, head, dt) {
      var lengths = [0.2, 0.14, 0.25];
      if (!tassel) {
        tassel = [1, 2, 3].map(function (i) { return { p: add(anchor, [0.02, -0.27 * i, 0.02]), o: add(anchor, [0.02, -0.27 * i, 0.02]) }; });
      }
      tassel.forEach(function (n) {
        for (var k = 0; k < 3; k += 1) {
          var now = n.p[k];
          n.p[k] = now + (now - n.o[k]) * 0.965 + (k === 1 ? -11 * dt * dt : 0);
          n.o[k] = now;
        }
      });
      for (var pass = 0; pass < 5; pass += 1) {
        var from = anchor;
        tassel.forEach(function (n, i) {
          var d = [n.p[0] - from[0], n.p[1] - from[1], n.p[2] - from[2]];
          var len = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]) || 1;
          for (var k = 0; k < 3; k += 1) n.p[k] = from[k] + d[k] / len * lengths[i];
          var o = [n.p[0] - head[0], n.p[1] - head[1], n.p[2] - head[2]];
          var gap = Math.sqrt(o[0] * o[0] + o[1] * o[1] + o[2] * o[2]) || 1;
          if (gap < 1.2) for (var j = 0; j < 3; j += 1) n.p[j] = head[j] + o[j] / gap * 1.2;
          from = n.p;
        });
      }
    }

    function draw(dt) {
      clock += dt;
      var toss = clock - tossAt;
      var tossing = toss >= 0 && toss < 1.55;
      var refusing = clock - refuseAt < 1.5;
      var worn = mood === "shades" ? FACES.cool : mood === "shut" ? FACES.proud : tossing ? FACES.shock : FACES[face];
      var since = clock - faceAt;
      var move = mood === "idle" && !tossing && !reduced ? worn.move : "";
      function want(name) { return worn[name] === undefined ? REST[name] : worn[name]; }

      // Where to look: at the pointer or caret; after a while without either, around the room.
      var tx = aim[0];
      var ty = aim[1];
      if (!reduced && clock - aimedAt > 5) {
        tx = Math.sin(clock * 0.45) * 0.55;
        ty = Math.sin(clock * 0.31 + 1) * 0.3;
      }
      // A face looks its own way first (at the reader, away, at the ceiling), then follows again.
      var own = worn.look && !tossing ? Math.max(0.25, 1 - Math.max(0, since - 2.2) / 0.8) : 0;
      if (own) { tx = tx * (1 - own) + worn.look[0] * own; ty = ty * (1 - own) + worn.look[1] * own; }
      if (tossing) { tx = 0; ty = -1; }
      if (move === "roll" && since > 0.25 && since < 1.5) { // rolls its eyes
        var turnBy = (since - 0.25) / 1.25 * Math.PI;
        tx = -Math.cos(turnBy) * 1.1; ty = -Math.sin(turnBy) * 1.5;
      }
      yaw.to = tx * 0.4 + (refusing ? Math.sin((clock - refuseAt) * 17) * 0.55 * (1 - (clock - refuseAt) / 1.5) : 0);
      pitch.to = ty * 0.2;
      eyeX.to = tx * 0.075;
      eyeY.to = -ty * 0.05;
      Object.keys(part).forEach(function (name) { part[name].to = want(name); });
      shut.to = Math.max(want("shut"), want("wink"));
      shutLeft.to = want("shut");
      tilt.to = want("tilt");
      lift.to = 0.03;
      squash.to = toss >= 0 && toss < 0.16 || clock - pokedAt < 0.12 ? 0.82 : 1;
      shades.to = mood === "shades" ? 0 : 1.9;

      // MOVES
      if (move === "hop" && since < 0.9) lift.to = 0.03 + Math.abs(Math.sin(since * 7)) * 0.13;
      if (move === "jump" && since < 0.22) lift.to = 0.34;
      if (move === "laugh" && since < 2.4) {
        lift.to = 0.03 + Math.abs(Math.sin(since * 11)) * 0.09;
        tilt.to = Math.sin(since * 11) * 0.07;
        part.big.to = 0.6 + 0.4 * Math.sin(since * 22);
      }
      if (move === "brows" && since < 2) part.up.to = Math.sin(since * 13) > 0 ? 0.08 : 0;
      if (move === "yawn") {
        part.open.to = since < 1.7 ? 1 : 0;
        part.big.to = since < 1.4 ? 1.1 : 0;
        if (since < 1.5) shut.to = shutLeft.to = part.arc.to = since > 0.35 ? 0.97 : 0;
        part.arc.to = 0;
        if (since < 1.5) pitch.to = -0.16;
      }
      if (move === "puff") squash.to = since < 1.4 ? 0.93 + 0.03 * Math.sin(since * 9) : 0.96;
      if (toss >= 1.4 && toss < 3.4 && !reduced && mood === "idle") lift.to = Math.abs(Math.sin((toss - 1.4) * 7.2)) * 0.15;

      // Talking opens and closes the mouth.
      if (clock < talkUntil && !tossing && mood !== "shades") {
        var says = 0.5 + 0.5 * Math.sin(clock * 24);
        if (part.grin.to > 0.5) part.big.to = says; else part.open.to = says * 0.8;
      }
      // Every few seconds a curious tilt of the head, to one side and then the other.
      if (clock > tiltAt + 1.6) { tiltAt = clock + 3 + Math.random() * 4; tiltSide = -tiltSide; }
      if (clock > tiltAt && !refusing) tilt.to += tiltSide * 0.13;
      if (clock > blinkAt) { blinkUntil = clock + 0.12; blinkAt = clock + 1.8 + Math.random() * 3.6; }
      if (!reduced && clock < blinkUntil && !want("shut")) { shut.to = 1; shutLeft.to = 1; }
      if (tossing) landed = false;
      else if (!landed) { landed = true; squash.v = -3.4; pitch.v += 2; }

      [yaw, pitch, eyeX, eyeY, lift, squash, shades, shut, shutLeft, tilt].concat(Object.keys(part).map(function (name) { return part[name]; })).forEach(function (s) {
        if (reduced) { s.x = s.to; s.v = 0; } else { for (var i = 0; i < 4; i += 1) s.step(dt / 4); }
      });

      var breathe = reduced ? 0 : Math.sin(clock * 2.1) * 0.024;
      var sy = squash.x - 0.06 + breathe * 0.9; // a little wider than tall
      var head = [0, lift.x + breathe - (1 - squash.x) * 0.8, 0];
      var turn = mul(rotY(yaw.x), mul(rotX(pitch.x - 0.06), rotZ(-yaw.x * 0.22 + tilt.x + (reduced ? 0 : Math.sin(clock * 0.9) * 0.05))));

      // The cap: on the head, or in the air (up and down on a parabola, two full spins).
      var air = tossing ? Math.max(0, Math.min(1, (toss - 0.16) / 1.34)) : 0;
      var up = 4 * air * (1 - air) * 1.6;
      var spin = tossing ? ease(air) * Math.PI * 2 : 0;
      var capTurn = mul(turn, mul(rotX(0.2 + spin * 2), mul(rotY(spin), rotZ(-0.2))));
      var capAt = add(add(head, apply(turn, [0.13, 1.12 * sy, -0.02])), [0, up, 0]);
      var anchor = add(capAt, apply(capTurn, [1.1 * CAP, 0.085 * CAP, 0.06 * CAP]));
      if (reduced) { tassel = null; swing(anchor, head, 0); } else { swing(anchor, head, Math.max(dt, 0.008)); }

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(at.uRes, canvas.width, canvas.height);
      gl.uniform3f(at.uView, WIDTH / canvas.width, BOTTOM, EDGE);
      gl.uniformMatrix3fv(at.uHead, false, turn);
      gl.uniformMatrix3fv(at.uCap, false, capTurn);
      gl.uniform3fv(at.uPos, head);
      gl.uniform3fv(at.uCapPos, capAt);
      gl.uniform2f(at.uSq, 1 / sy, 1 / (2 - sy));
      gl.uniform2f(at.uEye, eyeX.x, eyeY.x);
      gl.uniform3f(at.uLid, part01(shut), part01(shutLeft), part01(part.arc));
      gl.uniform3f(at.uHalf, part01(part.half), part.slant.x, part01(part.squint));
      gl.uniform4f(at.uBrow, part01(part.brow), part.up.x, part.ang.x, part.odd.x);
      gl.uniform3f(at.uMouth, Math.max(-1, Math.min(1, part.curve.x)), part01(part.tongue), 0);
      gl.uniform3f(at.uSkin, part.blush.x, part.wide.x, 0);
      gl.uniform4f(at.uFace, part01(part.open), Math.max(0, part.big.x), shades.x, part.smirk.x);
      gl.uniform1f(at.uGrin, part01(part.grin));
      gl.uniform3fv(at.uT0, anchor);
      gl.uniform3fv(at.uT1, tassel[0].p);
      gl.uniform3fv(at.uT2, tassel[1].p);
      gl.uniform3fv(at.uT3, tassel[2].p);
      gl.uniform3f(at.uGrip, grip.y, grip.x, Math.max(0, Math.min(1, 1 + lift.x * 1.6)));

      // Above the paper's edge: everything. Below it: fingers only.
      var cut = Math.round((EDGE + BOTTOM) / (TOP + BOTTOM) * canvas.height);
      gl.enable(gl.SCISSOR_TEST);
      gl.uniform1f(at.uBelow, 0);
      gl.scissor(0, cut, canvas.width, canvas.height - cut);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.uniform1f(at.uBelow, 1);
      gl.scissor(0, 0, canvas.width, cut);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // Where the paper's edge lies in the plane of the fingers (z = 1.2), seen from the camera.
    var grip = (function () {
      var eye = [0, 1.05, 6.92];
      var len = Math.sqrt(1.05 * 1.05 + 6.92 * 6.92);
      var upward = [0, 6.92 / len, -1.05 / len];
      var d = [0, upward[1] * EDGE - eye[1], upward[2] * EDGE - eye[2]];
      var k = (1.2 - eye[2]) / d[2];
      return { y: eye[1] + d[1] * k, x: k };
    })();

    function loop(now) {
      frame = 0;
      if (!alive) return;
      if (!canvas.isConnected) { destroy(); return; }
      if (!visible || document.hidden) return;
      var gap = before ? (now - before) / 1000 : 1 / 30;
      // Standing still, 30 pictures a second are plenty.
      var busy = Math.abs(yaw.v) + Math.abs(pitch.v) + Math.abs(lift.v) + Math.abs(shades.v) > 0.25 || clock - tossAt < 3.4;
      if (!busy && gap < 0.03) { frame = window.requestAnimationFrame(loop); return; }
      before = now;
      // A slow graphics chip gets a smaller picture rather than a stutter, and if even that is slow, none.
      if (gap > 0.045 && gap < 2) {
        slow += gap > 0.2 ? 6 : 1;
        if (slow > 24 && scale === 1) { destroy(); options.onFail("too slow"); return; }
        if (slow > 24) { scale = scale === 2 ? 1.4 : 1; slow = 0; resize(); }
      } else if (slow > 0) slow -= 0.5;
      draw(Math.min(gap, 1 / 24));
      frame = window.requestAnimationFrame(loop);
    }

    function wake() {
      if (!alive || !at) return;
      if (reduced) { draw(0.016); return; }
      if (!frame) { before = 0; frame = window.requestAnimationFrame(loop); }
    }

    function destroy() {
      if (!alive) return;
      alive = false;
      window.cancelAnimationFrame(frame);
      if (watcher) watcher.disconnect();
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("resize", onResize);
      var lose = gl.getExtension("WEBGL_lose_context");
      if (lose) lose.loseContext();
    }

    function onResize() {
      if (!canvas.isConnected) { destroy(); return; }
      resize();
      wake();
    }

    function start() {
      if (!alive) return;
      if (!canvas.isConnected) { destroy(); return; }
      if (parallel && !gl.getProgramParameter(built.program, parallel.COMPLETION_STATUS_KHR)) { window.setTimeout(start, 30); return; }
      if (!gl.getProgramParameter(built.program, gl.LINK_STATUS)) {
        var why = built.error();
        destroy();
        options.onFail(why);
        return;
      }
      gl.useProgram(built.program);
      at = {};
      ["uRes", "uView", "uHead", "uCap", "uPos", "uCapPos", "uSq", "uEye", "uLid", "uHalf", "uMouth", "uBrow", "uSkin", "uFace", "uT0", "uT1", "uT2", "uT3", "uGrip", "uBelow", "uGrin"].forEach(function (name) {
        at[name] = gl.getUniformLocation(built.program, name);
      });
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.bindAttribLocation(built.program, 0, "a");
      gl.vertexAttribPointer(gl.getAttribLocation(built.program, "a"), 2, gl.FLOAT, false, 0, 0);
      resize();
      if (reduced) lift.x = 0;
      wake();
      options.onReady();
    }

    canvas.addEventListener("webglcontextlost", function (event) {
      event.preventDefault();
      if (!alive) return;
      destroy();
      if (canvas.isConnected) options.onFail("context lost");
    });
    var watcher = "IntersectionObserver" in window ? new IntersectionObserver(function (entries) {
      visible = entries[entries.length - 1].isIntersecting;
      if (visible) { resize(); wake(); }
    }) : null;
    if (watcher) watcher.observe(canvas);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("resize", onResize);
    window.setTimeout(start, 0);

    return {
      /** dx, dy: -1 to 1, from Ace to what it should look at (down is positive). */
      look: function (dx, dy) { aim = [dx, dy]; aimedAt = clock; if (reduced) wake(); },
      mood: function (name) { if (mood !== name) { mood = name; wake(); } },
      toss: function () { if (!reduced) { tossAt = clock; wake(); } },
      refuse: function () { if (!reduced) { refuseAt = clock; wake(); } },
      talk: function () { if (!reduced) { talkUntil = clock + 0.8; wake(); } },
      poke: function () { if (!reduced) { pokedAt = clock; wake(); } },
      /** One of FACES. */
      face: function (name) { if (FACES[name] && name !== face) { face = name; faceAt = clock; blinkUntil = 0; blinkAt = Math.max(blinkAt, clock + 1.2); wake(); } }
    };
  }

  window.AceIIIT.ace3d = { create: create, FACES: Object.keys(FACES), WIDTH: WIDTH, HEIGHT: TOP + BOTTOM, BELOW_EDGE: BOTTOM + EDGE };
})();
