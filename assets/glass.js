/*
 * ajmalps.com, the Tools page's liquid glass cards.
 * One canvas behind the cards draws each of them as a clear slab of glass lying
 * on the page: a rounded, polished edge lit by a lamp that follows the pointer,
 * a deep shadow, and the card's own tint caught in the edge as coloured light.
 * The text is cut into it (tools.css).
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
  /* ---------- the glass ---------- */
  var GLASS = '#version 300 es\nprecision highp float;out vec4 o;\n' + [
    'const int M=8;uniform vec2 uRes;uniform float uDpr;uniform vec3 uBg;uniform int uN;uniform vec4 uCard[M],uTint[M];uniform vec3 uCfg[M];',   // cfg: hover, press, thickness
    'uniform vec2 uLamp;uniform float uRad,uBez;uniform vec2 uGlow;',
    'float box(vec2 p,vec2 b,float r){vec2 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,q.y),0.)-r;}',
    'void main(){',
    '  vec2 p=vec2(gl_FragCoord.x,uRes.y-gl_FragCoord.y)/uDpr;vec3 c=uBg;',
    '  int hit=-1;vec3 c0=uBg;float sd=1e4,shade=0.;vec2 lp;vec3 lit0=vec3(0.);',
    '  for(int i=0;i<uN;i++){',
    '    vec2 q=p-uCard[i].xy;float th=uCfg[i].z,hv=uCfg[i].x;float d=box(q,uCard[i].zw,uRad);',
    // shadow: a tight one where it touches, a deep soft one, and the light the slab lets through
    '    float far=box(q-vec2(6.,20.+6.*hv),uCard[i].zw-8.,uRad),near=box(q-vec2(1.,4.),uCard[i].zw-1.,uRad);',
    '    float out1=smoothstep(-1.,1.,d);',
    '    shade=max(shade,out1*th*((.21+.07*hv)*exp(-max(far,0.)*max(far,0.)/900.)+.13*exp(-max(near,0.)*max(near,0.)/40.)));',
    '    if(q.y>0.){float ca=exp(-pow((d-7.)/5.,2.))*smoothstep(uCard[i].w-14.,uCard[i].w+6.,q.y)*smoothstep(0.,60.,uCard[i].z-abs(q.x));lit0+=mix(vec3(.8),uTint[i].rgb,.55*uTint[i].a)*.30*ca*th;}',
    '    if(d<sd){sd=d;hit=i;lp=q;}',
    '  }',
    '  float ed=smoothstep(4.,46.,min(p.y,uRes.y/uDpr-p.y));c=c*(1.-shade*ed)+lit0*ed;',   // neighbours share one shadow, they do not add up
    '  if(hit>=0&&sd<1.){',
    '    vec3 cf=uCfg[hit];vec2 hs=uCard[hit].zw;float th=cf.z;',
    '    vec2 e=vec2(.6,0.);vec2 g=normalize(vec2(box(lp+e,hs,uRad)-box(lp-e,hs,uRad),box(lp+e.yx,hs,uRad)-box(lp-e.yx,hs,uRad))+1e-5);',
    '    float B=uBez*mix(.55,1.,th),t=clamp(-sd/B,0.,1.);',
    // a rounded (squircle) edge: height and slope across the bevel
    '    float u=1.-t,u4=u*u*u*u;float h=pow(max(1.-u4,1e-4),.25);float sl=t<1.?min(u*u*u/pow(max(1.-u4,1e-3),.75),3.2):0.;',
    '    vec3 n=normalize(vec3(g*sl,1.));',
    '    float fz=pow(1.-n.z,1.6),mid=smoothstep(.1,1.3,-sd/B);',
    // clear: the page shows straight through, a touch brighter; the steep edge gathers its light and shade
    '    vec3 r=c0*mix(1.,1.035,mid);float side=dot(g,normalize(vec2(-.45,-.9)));',
    '    r*=1.+th*fz*(.16*side-.10);r*=1.-.055*th*exp(-pow((t-.7)/.26,2.));',
    // the card's tint runs round the edge from its top right corner, as light does in coloured glass
    '    vec4 tn=uTint[hit];float cor=smoothstep(1.35,.0,length((lp-vec2(hs.x,-hs.y))/vec2(hs.y*1.7)));float far2=smoothstep(.9,.0,length((lp-vec2(-hs.x,hs.y))/vec2(hs.y*1.5)));',
    '    float tk=tn.a*(cor+.55*far2);r=mix(r,tn.rgb*(.82+.45*(1.-t)),clamp(tk*(.92*smoothstep(1.,.25,t)+.10*exp(-3.*t*B/40.)*mid),0.,1.));',
    // the lamp: opposite edges light up along its direction
    '    vec2 ld=normalize(uLamp-uCard[hit].xy+vec2(0.,-1.));float a=dot(g,ld);',
    '    float edge=1.-t;float lit=pow(max(a,0.),2.2)+.62*pow(max(-a,0.),2.6);',
    '    r*=1.-.20*th*fz*(1.-lit);',                                            // edge glass is denser
    '    r+=vec3(1.)*th*lit*(.50*smoothstep(.35,1.,edge)*fz+.16*exp(-pow((t-.5)/.2,2.)));',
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
  var glass = program(GLASS);
  if (!glass) return;
  gl.bindVertexArray(gl.createVertexArray());

  /* ---------- layout ---------- */
  var PAD = 92, // the canvas reaches this far past the cards, all round
     els = [].slice.call(grid.querySelectorAll('.card')).slice(0, 8);
  var st = els.map(function (el) { return { el: el, soon: el.classList.contains('soon'), over: 0, down: 0, h: 0, p: 0 }; });
  var bg = (getComputedStyle(document.body).backgroundColor.match(/[\d.]+/g) || [211, 215, 219]).slice(0, 3).map(function (v) { return v / 255; });
  var W = 0, H = 0, dpr = 1, cap = 2, bez = 24, rects = new Float32Array(32), cfg = new Float32Array(24), tints = new Float32Array(32);
  var lamp = { x: 0, y: 0, tx: 0, ty: 0 }, glow = [0, 0];

  sec.insertBefore(cv, sec.firstChild);
  sec.classList.add('glass-on');

  function layout() {
    PAD = innerWidth < 760 ? 56 : 92;
    var s = sec.getBoundingClientRect(), g = grid.getBoundingClientRect();
    W = Math.round(s.width); H = Math.round(g.height + PAD * 2);
    cv.style.top = (g.top - s.top - PAD) + 'px'; cv.style.height = H + 'px';
    dpr = Math.min(window.devicePixelRatio || 1, cap);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    bez = W < 760 ? 14 : 17;
    st.forEach(function (o, i) {
      var w = o.el.offsetWidth / 2, h = o.el.offsetHeight / 2;
      rects.set([g.left - s.left + o.el.offsetLeft + w, PAD + o.el.offsetTop + h, w, h], i * 4);
    });
    if (!lamp.x) { lamp.x = lamp.tx = W * 0.16; lamp.y = lamp.ty = -H * 0.9; }
    // drawn at once: a resized canvas is blank, and blank here means black
    drawGlass();
  }

  function drawGlass() {
    var r = new Float32Array(rects);
    st.forEach(function (o, i) {
      r[i * 4 + 1] -= 4 * o.h - 3 * o.p;
      cfg.set([o.h, o.p, o.soon ? 0.6 : 1], i * 3);
      o.el.style.transform = o.h || o.p ? 'translateY(' + (3 * o.p - 4 * o.h).toFixed(2) + 'px)' : '';
    });
    gl.viewport(0, 0, cv.width, cv.height);
    gl.useProgram(glass.p);
    gl.uniform2f(glass.u.uRes, cv.width, cv.height); gl.uniform1f(glass.u.uDpr, dpr);
    gl.uniform1i(glass.u.uN, st.length); gl.uniform4fv(glass.u.uCard, r); gl.uniform3fv(glass.u.uCfg, cfg); gl.uniform4fv(glass.u.uTint, tints); gl.uniform3fv(glass.u.uBg, bg);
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
    lamp.x = ease(lamp.x, lamp.tx, k, 0.5); lamp.y = ease(lamp.y, lamp.ty, k, 0.5);
    st.forEach(function (o) {
      o.h = ease(o.h, o.over, k, 0.004); o.p = ease(o.p, o.down, Math.min(1, k * 2), 0.004);
      if (o.h !== o.over || o.p !== o.down) moving = true;
    });
    drawGlass();
    if (moving || lamp.x !== lamp.tx || lamp.y !== lamp.ty) raf = requestAnimationFrame(tick);
  }

  st.forEach(function (o, i) {   // the same --tint the plain cards use
    var m = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(getComputedStyle(o.el).getPropertyValue('--tint').trim());
    if (m) tints.set([parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255, 1], i * 4);
  });
  layout();
  new IntersectionObserver(function (es) {
    seen = es[es.length - 1].isIntersecting;
    if (seen) wake(); else if (raf) { cancelAnimationFrame(raf); raf = 0; }
  }, { rootMargin: '120px' }).observe(cv);
  if (window.ResizeObserver) new ResizeObserver(function () { if (Math.round(grid.offsetHeight + PAD * 2) !== H || Math.round(sec.offsetWidth) !== W) layout(); }).observe(grid);
  addEventListener('resize', function () { if (Math.round(sec.offsetWidth) !== W || Math.min(window.devicePixelRatio || 1, cap) !== dpr) layout(); });

  // no mouse to follow on a phone: there the lamp swings a little as the page scrolls
  if (!reduce && !matchMedia('(pointer: fine)').matches) addEventListener('scroll', function () {
    lamp.tx = W * (0.5 + 0.42 * Math.sin((window.scrollY || 0) * 0.006 - 1.2)); wake();
  }, { passive: true });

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
