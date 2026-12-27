/*
 * ajmalps.com, the Tools page's liquid glass cards.
 * One canvas behind the cards. It draws glossy pipes in the cards' own tints,
 * then every card as a real slab of glass over them: light is bent by Snell's
 * law through a rounded edge (red, green and blue slightly apart), clear in the
 * middle, lit by a lamp that follows the pointer. The text is cut into it (tools.css).
 * After Apple's description of Liquid Glass (WWDC25, session 219).
 *
 * Nothing depends on it. Without WebGL 2, or when the visitor asks for less
 * transparency or more contrast, the cards stay the site's plain raised cards.
 * It draws only when something moves, and never while off screen.
 */
(function () {
  'use strict';
  var sec = document.getElementById('browser-tools');
  var grid = sec && sec.querySelector('.cards');
  if (!grid || !window.matchMedia) return;
  var solid = [matchMedia('(prefers-reduced-transparency: reduce)'), matchMedia('(prefers-contrast: more)'), matchMedia('(forced-colors: active)')];
  if (solid.some(function (m) { return m.matches; })) return;
  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  var cv = document.createElement('canvas');
  cv.className = 'glass-fx'; cv.setAttribute('aria-hidden', 'true');
  var gl = cv.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power' });
  if (!gl) return;

  var VERT = '#version 300 es\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}';
  var HEAD = '#version 300 es\nprecision highp float;out vec4 o;uniform vec2 uRes;uniform float uDpr;\n';

  /* ---------- what is behind the glass: glossy pipes on the page's own grey ---------- */
  var SCENE = HEAD + [
    'uniform vec3 uBg;uniform vec4 uBand;uniform float uTall,uShift;',
    // a pipe: x offset, y swing, z phase, w radius; it runs along u and swings in v
    'const int N=4;',
    'const vec4 T[N]=vec4[N](vec4(.60,.28,2.2,.115),vec4(.10,.62,4.1,.062),vec4(-.18,.54,1.3,.112),vec4(.24,.64,5.3,.055));',
    'const vec3 C[N]=vec3[N](vec3(.14,.76,.69),vec3(.28,.54,1.),vec3(.98,.72,.24),vec3(.97,.98,1.));',
    'float tube(vec2 q,int i,float H,out vec2 perp){',
    '  float f=6.2832/(H*(4.6+.7*float(i%3)));float a=q.x*f+T[i].z+uShift*(.7+.25*float(i%4));',
    '  float y=H*(T[i].x+T[i].y*sin(a)),s=H*T[i].y*cos(a)*f;float k=inversesqrt(1.+s*s);',
    '  perp=vec2(-s,1.)*k;return (q.y-y)*k;}',
    'void main(){',
    '  vec2 p=vec2(gl_FragCoord.x,uRes.y-gl_FragCoord.y)/uDpr;',
    '  vec2 q=p-uBand.xy;if(uTall>.5)q=q.yx;float H=uBand.z;',
    '  vec3 c=uBg;float cov=0.;vec3 L=normalize(vec3(-.45,-.75,.62));',
    '  for(int i=0;i<N;i++){',
    '    vec2 n;float R=max(11.,H*T[i].w);',
    '    vec2 so=vec2(R*.35,R*.8);if(uTall>.5)so=so.yx;',
    '    float ds=abs(tube(q-so,i,H,n));float sh=smoothstep(R*1.7,R*.2,ds);',
    '    c*=1.-.2*sh;',
    '    float d=tube(q,i,H,n);if(uTall>.5)n=n.yx;',
    '    float s=clamp(d/R,-1.,1.),z=sqrt(1.-s*s);vec3 N3=vec3(n*s,z);',
    '    float dif=max(dot(N3,L),0.);vec3 h=normalize(L+vec3(0,0,1));float sp=max(dot(N3,h),0.);',
    '    vec3 b=C[i];vec3 col=b*(.50+.62*dif);',
    '    col+=b*b*.22*pow(1.-z,2.)*step(0.,-dot(N3,L)+.4);',      // light bounced back by the page
    '    col+=vec3(1.)*(.95*pow(sp,140.)+.30*pow(sp,18.));',        // lacquer
    '    col=mix(col,vec3(1.),.28*pow(1.-z,3.));',
    '    c=mix(c,col,smoothstep(R+.6,R-.6,abs(d)));',
    '  }',
    // fades into the page before it reaches the text above and below
    '  float e=min(p.y,uRes.y/uDpr-p.y);c=mix(uBg,c,smoothstep(uBand.w*.22,uBand.w*1.05,e));',
    '  o=vec4(c,1.);}'
  ].join('\n');

  /* ---------- the glass ---------- */
  var GLASS = HEAD + [
    'const int M=8;uniform sampler2D uTex;uniform int uN;uniform vec4 uCard[M];uniform vec4 uCfg[M];',   // cfg: hover, press, thickness
    'uniform vec2 uLamp;uniform float uRad,uBez;uniform vec2 uGlow;',
    'float box(vec2 p,vec2 b,float r){vec2 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,q.y),0.)-r;}',
    'vec3 tap(vec2 p,float lod){p*=uDpr;return textureLod(uTex,vec2(p.x,uRes.y-p.y)/uRes,lod).rgb;}',
    'vec3 frost(vec2 p,float r){if(r<.6)return tap(p,0.);vec3 s=vec3(0.);float l=max(0.,log2(r*uDpr*.36));',
    '  for(int i=0;i<24;i++){float k=(float(i)+.5)/24.,a=float(i)*2.39996;s+=tap(p+vec2(cos(a),sin(a))*sqrt(k)*r,l);}return s/24.;}',
    'float lum(vec3 c){return dot(pow(c,vec3(2.2)),vec3(.2126,.7152,.0722));}',
    'void main(){',
    '  vec2 p=vec2(gl_FragCoord.x,uRes.y-gl_FragCoord.y)/uDpr;vec3 c=tap(p,0.);',
    '  int hit=-1;float sd=1e4,shade=0.;vec2 lp;vec3 lit0=vec3(0.);',
    '  for(int i=0;i<uN;i++){',
    '    vec2 q=p-uCard[i].xy;float th=uCfg[i].z,hv=uCfg[i].x;float d=box(q,uCard[i].zw,uRad);',
    // shadow: a tight one where it touches, a deep soft one, and the light the slab lets through
    '    float far=box(q-vec2(6.,20.+6.*hv),uCard[i].zw-8.,uRad),near=box(q-vec2(1.,4.),uCard[i].zw-1.,uRad);',
    '    float out1=smoothstep(-1.,1.,d);',
    '    shade=max(shade,out1*th*((.27+.07*hv)*exp(-max(far,0.)*max(far,0.)/900.)+.13*exp(-max(near,0.)*max(near,0.)/40.)));',
    '    if(q.y>0.){float ca=exp(-pow((d-7.)/5.,2.))*smoothstep(uCard[i].w-14.,uCard[i].w+6.,q.y)*smoothstep(0.,60.,uCard[i].z-abs(q.x));lit0+=frost(p-vec2(0.,26.),16.)*.34*ca*th;}',
    '    if(d<sd){sd=d;hit=i;lp=q;}',
    '  }',
    '  float ed=smoothstep(4.,46.,min(p.y,uRes.y/uDpr-p.y));c=c*(1.-shade*ed)+lit0*ed;',   // neighbours share one shadow, they do not add up
    '  if(hit>=0&&sd<1.){',
    '    vec4 cf=uCfg[hit];vec2 hs=uCard[hit].zw;float th=cf.z;',
    '    vec2 e=vec2(.6,0.);vec2 g=normalize(vec2(box(lp+e,hs,uRad)-box(lp-e,hs,uRad),box(lp+e.yx,hs,uRad)-box(lp-e.yx,hs,uRad))+1e-5);',
    '    float B=uBez*mix(.55,1.,th),t=clamp(-sd/B,0.,1.);',
    // a rounded (squircle) edge: height and slope across the bevel
    '    float u=1.-t,u4=u*u*u*u;float h=pow(max(1.-u4,1e-4),.25);float sl=t<1.?min(u*u*u/pow(max(1.-u4,1e-3),.75),3.2):0.;',
    '    vec3 n=normalize(vec3(g*sl,1.));float D=B*mix(1.1,2.3,th)*(1.+.12*cf.x);',
    // clear all through: the flat middle only magnifies a little, as a thick slab does
    '    float mid=smoothstep(.1,1.3,-sd/B);vec2 mag=-lp*.045*th;',
    '    vec3 r;for(int k=0;k<3;k++){vec3 v=refract(vec3(0.,0.,-1.),n,1./(1.44+.055*float(k)));vec2 of=v.xy/max(-v.z,.2)*h*D;r[k]=tap(p+of+mag,0.)[k];}',
    '    float g0=dot(r,vec3(.3,.59,.11));r=mix(vec3(g0),r,1.12);',
    // no veil over the text; only what is too dark to read on is lifted, in its own hue
    '    float y=max(lum(clamp(r,0.,1.)),.01),T=.25;',
    '    if(y<T){vec3 q=clamp(r*pow(T/y,.4545),0.,1.);float z=lum(q);q=pow(mix(pow(q,vec3(2.2)),vec3(1.),clamp((T-z)/(1.-z),0.,1.)),vec3(.4545));r=mix(r,q,mid);}',
    // the lamp: opposite edges light up along its direction
    '    vec2 ld=normalize(uLamp-uCard[hit].xy+vec2(0.,-1.));float a=dot(g,ld);',
    '    float edge=1.-t;float lit=pow(max(a,0.),2.2)+.62*pow(max(-a,0.),2.6);',
    '    float fz=pow(1.-n.z,1.6);',
    '    r*=1.-.20*th*fz*(1.-lit);',                                            // edge glass is denser
    '    r+=vec3(1.)*th*lit*(.50*smoothstep(.35,1.,edge)*fz+.24*exp(-pow((t-.46)/.13,2.)));',
    '    float rim=smoothstep(2.1,.5,abs(sd+1.1));r=mix(r,vec3(1.),rim*(.30+.70*lit)*mix(.75,1.,th));',
    // the sky's reflection on the polished face: brightest at the lit corner
    '    vec2 w=lp/hs;float face=dot(w,normalize(ld*vec2(1.,1.1)));',
    '    r+=vec3(1.)*th*mid*(.05*smoothstep(.3,1.3,face)+.07*smoothstep(-.012,.012,face-.52-.10*w.x*w.x));',
    // touched: it lights up from within, starting under the pointer
    '    float gd=length(p-uGlow);r+=vec3(1.)*(cf.x*.10+cf.y*.16)*exp(-gd*gd/(12000.+30000.*cf.y));',
    '    c=mix(c,clamp(r,0.,1.),smoothstep(.6,-.6,sd));',
    '  }',
    '  o=vec4(clamp(c,0.,1.),1.);}'
  ].join('\n');

  function program(src) {
    var p = gl.createProgram();
    [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, src]].forEach(function (s) {
      var sh = gl.createShader(s[0]); gl.shaderSource(sh, s[1]); gl.compileShader(sh); gl.attachShader(p, sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) console.warn('glass: ' + gl.getShaderInfoLog(sh));
    });
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
    var u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (var i = 0; i < n; i++) { var name = gl.getActiveUniform(p, i).name.replace('[0]', ''); u[name] = gl.getUniformLocation(p, name); }
    return { p: p, u: u };
  }
  var scene = program(SCENE), glass = program(GLASS);
  if (!scene || !glass) return;
  gl.bindVertexArray(gl.createVertexArray());
  var tex = gl.createTexture(), fbo = gl.createFramebuffer();

  /* ---------- layout ---------- */
  var PAD = 92, // the canvas reaches this far past the cards, all round
     els = [].slice.call(grid.querySelectorAll('.card')).slice(0, 8);
  var st = els.map(function (el) { return { el: el, soon: el.classList.contains('soon'), over: 0, down: 0, h: 0, p: 0 }; });
  var bg = (getComputedStyle(document.body).backgroundColor.match(/[\d.]+/g) || [211, 215, 219]).slice(0, 3).map(function (v) { return v / 255; });
  var W = 0, H = 0, dpr = 1, cap = 2, bez = 24, rects = new Float32Array(32), cfg = new Float32Array(32);
  var lamp = { x: 0, y: 0, tx: 0, ty: 0 }, glow = [0, 0], shift = 0, tshift = 0, dirty = true;

  sec.insertBefore(cv, sec.firstChild);
  sec.classList.add('glass-on');

  function layout() {
    PAD = innerWidth < 760 ? 56 : 92;
    var s = sec.getBoundingClientRect(), g = grid.getBoundingClientRect();
    W = Math.round(s.width); H = Math.round(g.height + PAD * 2);
    cv.style.top = (g.top - s.top - PAD) + 'px'; cv.style.height = H + 'px';
    dpr = Math.min(window.devicePixelRatio || 1, cap);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    bez = W < 760 ? 19 : 25;
    st.forEach(function (o, i) {
      var w = o.el.offsetWidth / 2, h = o.el.offsetHeight / 2;
      rects.set([g.left - s.left + o.el.offsetLeft + w, PAD + o.el.offsetTop + h, w, h], i * 4);
    });
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cv.width, cv.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (!lamp.x) { lamp.x = lamp.tx = W * 0.16; lamp.y = lamp.ty = -H * 0.9; }
    // drawn at once: a resized canvas is blank, and blank here means black
    drawScene(); drawGlass(); dirty = false;
  }

  function drawScene() {
    var tall = H > W;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, cv.width, cv.height);
    gl.useProgram(scene.p);
    gl.uniform2f(scene.u.uRes, cv.width, cv.height); gl.uniform1f(scene.u.uDpr, dpr);
    gl.uniform3fv(scene.u.uBg, bg);
    gl.uniform4f(scene.u.uBand, W / 2, H / 2, tall ? W / 2 : (H - PAD * 2) / 2 + 26, PAD);
    gl.uniform1f(scene.u.uTall, tall ? 1 : 0); gl.uniform1f(scene.u.uShift, shift);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, tex); gl.generateMipmap(gl.TEXTURE_2D);
  }
  function drawGlass() {
    var r = new Float32Array(rects);
    st.forEach(function (o, i) {
      r[i * 4 + 1] -= 4 * o.h - 3 * o.p;
      cfg.set([o.h, o.p, o.soon ? 0.6 : 1, 0], i * 4);
      o.el.style.transform = o.h || o.p ? 'translateY(' + (3 * o.p - 4 * o.h).toFixed(2) + 'px)' : '';
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, cv.width, cv.height);
    gl.useProgram(glass.p);
    gl.uniform2f(glass.u.uRes, cv.width, cv.height); gl.uniform1f(glass.u.uDpr, dpr);
    gl.uniform1i(glass.u.uN, st.length); gl.uniform4fv(glass.u.uCard, r); gl.uniform4fv(glass.u.uCfg, cfg);
    gl.uniform2f(glass.u.uLamp, lamp.x, lamp.y); gl.uniform2f(glass.u.uGlow, glow[0], glow[1]);
    gl.uniform1f(glass.u.uRad, 30); gl.uniform1f(glass.u.uBez, bez);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /* ---------- draw only while something is moving, and only in view ---------- */
  var raf = 0, last = 0, seen = false, slow = 0;
  function wake() { if (!raf && seen) { last = 0; raf = requestAnimationFrame(tick); } }
  function ease(from, to, k, eps) { var v = from + (to - from) * k; return Math.abs(to - v) < eps ? to : v; }
  function tick(now) {
    raf = 0;
    var gap = last ? now - last : 16; last = now;
    // a machine that cannot keep up gets fewer pixels, not a slow page
    slow = gap > 45 ? slow + 1 : Math.max(0, slow - 1);
    if (slow > 6 && cap > 0.75) { cap = cap > 1 ? 1 : 0.75; slow = 0; layout(); }
    var k = reduce ? 1 : 1 - Math.exp(-Math.min(gap, 50) / 90), moving = false;
    var s0 = shift; shift = ease(shift, tshift, k, 0.0005);
    if (dirty || shift !== s0) drawScene();
    dirty = false;
    lamp.x = ease(lamp.x, lamp.tx, k, 0.5); lamp.y = ease(lamp.y, lamp.ty, k, 0.5);
    st.forEach(function (o) {
      o.h = ease(o.h, o.over, k, 0.004); o.p = ease(o.p, o.down, Math.min(1, k * 2), 0.004);
      if (o.h !== o.over || o.p !== o.down) moving = true;
    });
    drawGlass();
    if (moving || shift !== tshift || lamp.x !== lamp.tx || lamp.y !== lamp.ty) raf = requestAnimationFrame(tick);
  }

  if (!reduce) shift = tshift = (window.scrollY || 0) * 0.0016;
  layout();
  new IntersectionObserver(function (es) {
    seen = es[es.length - 1].isIntersecting;
    if (seen) wake(); else if (raf) { cancelAnimationFrame(raf); raf = 0; }
  }, { rootMargin: '120px' }).observe(cv);
  if (window.ResizeObserver) new ResizeObserver(function () { if (Math.round(grid.offsetHeight + PAD * 2) !== H || Math.round(sec.offsetWidth) !== W) layout(); }).observe(grid);
  addEventListener('resize', function () { if (Math.round(sec.offsetWidth) !== W || Math.min(window.devicePixelRatio || 1, cap) !== dpr) layout(); });

  // the pipes slide a little slower than the page, so the glass is always bending something new
  function onScroll() { if (!reduce) { tshift = (window.scrollY || 0) * 0.0016; wake(); } }
  addEventListener('scroll', onScroll, { passive: true });

  function at(e) { var b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; }
  if (!reduce) addEventListener('pointermove', function (e) {
    if (!seen || e.pointerType !== 'mouse') return;
    var q = at(e); glow = q; lamp.tx = q[0]; lamp.ty = q[1] - 240; wake();
  }, { passive: true });
  st.forEach(function (o) {
    if (o.soon) return;
    var set = function (key, v) { return function (e) { if (key === 'down' && v) glow = at(e); if (key === 'over' && e.pointerType !== 'mouse') return; o[key] = v; wake(); }; };
    o.el.addEventListener('pointerenter', set('over', 1));
    o.el.addEventListener('pointerleave', function () { o.over = o.down = 0; wake(); });
    o.el.addEventListener('pointerdown', set('down', 1));
    ['pointerup', 'pointercancel'].forEach(function (n) { o.el.addEventListener(n, set('down', 0)); });
  });

  /* back to the plain cards if the graphics context goes or the visitor changes their mind */
  function off() { seen = false; if (raf) cancelAnimationFrame(raf); raf = 0; cv.style.display = 'none'; sec.classList.remove('glass-on'); els.forEach(function (el) { el.style.transform = ''; }); }
  cv.addEventListener('webglcontextlost', off);
  solid.forEach(function (m) { if (m.addEventListener) m.addEventListener('change', function () { if (m.matches) off(); }); });
})();
