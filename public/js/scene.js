'use strict';
// The live box: rendered food falls into the crate with real physics. Loaded only where it is shown, and still when motion is reduced.
(() => {
  const ART = window.OB_ART, calm = matchMedia('(prefers-reduced-motion:reduce)'), FOOD = { staples: ['rice', 'yam'], vegetables: ['tomato', 'pepper', 'leaves', 'scotch', 'onion', 'carrot'], fruits: ['plantain', 'orange', 'pineapple', 'avocado'], protein: ['eggs'], essentials: ['oil'], other: ['carrot'] };
  const MIX = ['tomato', 'yam', 'orange', 'leaves', 'onion', 'plantain', 'pepper', 'eggs', 'pineapple', 'scotch', 'avocado', 'oil', 'carrot', 'tomato', 'orange', 'pepper'];
  let engine; const load = () => (engine = engine || new Promise((ok, no) => { const s = document.createElement('script'); s.src = '/js/vendor/matter.min.js'; s.onload = () => ok(window.Matter); s.onerror = no; document.head.append(s); }));
  const pics = {}, pic = n => (pics[n] = pics[n] || new Promise(ok => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = `/art/${n}.webp`; }));
  const UP = 90; // the canvas reaches above its frame, so food never meets a hard edge
  function scene(el) {
    el.classList.add('scene'); el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<img class="bk" src="/art/box-back.webp" alt=""><canvas></canvas><img class="fr" src="/art/box-front.webp" alt="">';
    const cv = el.querySelector('canvas'), cx = cv.getContext('2d'), box = el.querySelector('.fr'); let M, world, list = [], want = [], timers = [], raf = 0, W, H, G, visible = true, ready = false;
    const measure = () => { W = el.clientWidth; H = el.clientHeight; const w = box.offsetWidth, h = w * ART.boxRatio, l = (W - w) / 2, t = H - h; box.style.height = el.querySelector('.bk').style.height = `${h}px`; const d = Math.min(2, devicePixelRatio || 1); cv.width = W * d; cv.height = (H + UP) * d; cx.setTransform(d, 0, 0, d, 0, UP * d); G = { l, r: l + w, t, b: H, w, h }; };
    function build() {
      measure(); if (!W || !H) return; if (world) M.Composite.clear(world.world, false); world = M.Engine.create({ enableSleeping: true, gravity: { x: 0, y: 1.25 } });
      const wall = (x, y, w, h) => M.Bodies.rectangle(x, y, w, h, { isStatic: true, friction: .6 }), floor = G.b - G.h * .52, tall = Math.max(G.h * 3, H * 2);
      M.Composite.add(world.world, [wall(W / 2, floor + 40, G.w, 80), wall(G.l + G.w * .035 - 40, floor - tall / 2, 80, tall), wall(G.r - G.w * .035 + 40, floor - tall / 2, 80, tall)]); list = [];
    }
    async function add(name, i, settled) {
      const a = ART.items[name], img = await pic(name); if (!img || !world) return; const s = G.w * .3 * a.s, n = 14, pts = [];
      for (let k = 0; k < n; k++) { const t = 2 * Math.PI * k / n, x = Math.cos(t) * a.w * s / 2, y = Math.sin(t) * a.h * s / 2; pts.push({ x: x * Math.cos(a.a) - y * Math.sin(a.a), y: x * Math.sin(a.a) + y * Math.cos(a.a) }); }
      const x = G.l + G.w * (.2 + .6 * ((i * .618 + Math.random() * .12) % 1)), b = M.Bodies.fromVertices(x, settled ? G.t - i * s * .55 : -UP - s * .6, [pts], { restitution: .28, friction: .5, frictionAir: .012, density: .002, sleepThreshold: 45 }); if (!b) return;
      M.Body.setAngle(b, (Math.random() - .5) * 1.3); M.Body.setAngularVelocity(b, (Math.random() - .5) * .12); M.Composite.add(world.world, b); list.push({ b, img, a, s, name });
    }
    function draw() { cx.clearRect(0, -UP, W, H + UP); for (const { b, img, a, s } of list) { cx.save(); cx.translate(b.position.x, b.position.y); cx.rotate(b.angle); cx.drawImage(img, -a.cx * s, -a.cy * s, s, s); cx.restore(); } }
    let last = 0; const loop = now => { raf = 0; const dt = Math.min(34, now - last || 16); last = now; M.Engine.update(world, 16.6); if (dt > 26) M.Engine.update(world, 16.6); draw(); if (visible && (timers.length || list.some(i => !i.b.isSleeping))) raf = requestAnimationFrame(loop); };
    const wake = () => { if (!raf && ready && visible) { last = 0; raf = requestAnimationFrame(loop); } };
    // Keep the pile inside the frame: stop adding food once the space above the crate floor is used.
    const fit = names => { let room = (G.b - G.h * .52) * G.w * .93 * .66; return names.filter((n, i) => { const a = ART.items[n]; if (!a) return false; const s = G.w * .3 * a.s; room -= .785 * a.w * a.h * s * s; return i < 4 || room > 0; }); };
    async function fill(names) {
      want = names; if (!ready) return; timers.forEach(clearTimeout); timers = []; if (!world) build(); if (!world) return; names = fit(names);
      const have = list.map(i => i.name), next = [...names]; for (let i = list.length - 1; i >= 0; i--) { const k = next.indexOf(have[i]); if (k >= 0) next.splice(k, 1); else { M.Composite.remove(world.world, list[i].b); list.splice(i, 1); } } list.forEach(i => M.Sleeping.set(i.b, false));
      if (calm.matches) { for (const [i, n] of next.entries()) await add(n, i, true); for (let k = 0; k < 420; k++) M.Engine.update(world, 16.6); draw(); return; }
      next.forEach((n, i) => { const t = setTimeout(() => { timers = timers.filter(x => x !== t); add(n, i).then(wake); }, 90 + i * 115); timers.push(t); }); wake();
    }
    const at = e => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top - UP }; }; let prev = null;
    el.addEventListener('pointermove', e => { if (!ready || calm.matches || e.pointerType === 'touch') return; const p = at(e); if (prev) for (const i of list) { const d = Math.hypot(i.b.position.x - p.x, i.b.position.y - p.y); if (d < i.s * .45) { M.Sleeping.set(i.b, false); M.Body.setVelocity(i.b, { x: Math.max(-7, Math.min(7, (p.x - prev.x) * .5)), y: Math.max(-7, Math.min(5, (p.y - prev.y) * .5)) }); } } prev = p; wake(); });
    el.addEventListener('pointerdown', e => { if (!ready || calm.matches) return; const p = at(e); for (const i of list) { M.Sleeping.set(i.b, false); const d = Math.hypot(i.b.position.x - p.x, i.b.position.y - p.y); if (d < i.s) { M.Body.setVelocity(i.b, { x: (i.b.position.x - p.x) * .06, y: -9 }); M.Body.setAngularVelocity(i.b, (Math.random() - .5) * .3); } } wake(); });
    new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) wake(); }).observe(el);
    let rz; new ResizeObserver(() => { clearTimeout(rz); rz = setTimeout(() => { if (!ready || (el.clientWidth === W && el.clientHeight === H)) return; build(); const n = want; want = []; fill(n); }, 160); }).observe(el);
    const boot = () => { measure(); return load().then(m => { M = m; ready = true; return fill(want); }).catch(() => {}); }; if (box.complete) boot(); else box.addEventListener('load', boot, { once: true });
    return { fill, mix: n => fill(MIX.slice(0, n)), from: items => { const seen = {}, out = []; for (const i of items) { const pool = FOOD[i.categoryKey] || FOOD.other, k = seen[i.categoryKey] = (seen[i.categoryKey] ?? -1) + 1; for (let q = 0; q < Math.min(2, Math.max(1, Math.round(i.quantity / 2))); q++) out.push(pool[(k + q) % pool.length]); } return fill(out.slice(0, 18)); } };
  }
  window.OB = Object.assign(window.OB || {}, { scene });
  const auth = document.getElementById('authScene'); if (auth) scene(auth).mix(matchMedia('(min-width:960px)').matches ? 15 : 11);
})();
