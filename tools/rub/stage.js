// 產生「搓手」訓練影像的 3D 場景（three.js）。訓練資料和端到端測試共用這一份。
// 座標：鏡頭在 +z 往 -z 看，x 向右、y 向上，單位公尺。side -1 是畫面左邊的手。
// 真值：image-left 的手往指尖方向的相對位移 = A·sin(2π·phase)，phase 每加 1 就是一個來回。
import * as THREE from '/t/three/build/three.module.js';
import { GLTFLoader } from '/t/three/examples/jsm/loaders/GLTFLoader.js';

const RAD = Math.PI / 180, V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

export function rng(seed) {
  let a = (seed * 2654435761) >>> 0;
  const r = () => { a = (a + 0x6d2b79f5) >>> 0; let x = Math.imul(a ^ (a >>> 15), 1 | a); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  const u = (lo, hi) => lo + (hi - lo) * r();
  return { r, u, log: (lo, hi) => Math.exp(u(Math.log(lo), Math.log(hi))), pick: (l) => l[Math.floor(r() * l.length)], p: (q) => r() < q,
    n: () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r()), tri: (c, w) => c + (r() + r() - 1) * w,
    weight: (o) => { const k = Object.keys(o); let s = r() * k.reduce((q, i) => q + o[i], 0); for (const i of k) if ((s -= o[i]) < 0) return i; return k.at(-1); } };
}
/** 幾個正弦疊成的平滑亂數，頻率落在 lo～hi */
function wobble(R, lo, hi, n = 3) {
  const a = Array.from({ length: n }, () => [R.log(lo, hi), R.u(0, 6.28), R.u(.4, 1)]), s = a.reduce((q, i) => q + i[2], 0);
  return (t) => a.reduce((q, [f, p, w]) => q + w * Math.sin(6.2832 * f * t + p), 0) / s;
}
const smooth = (x) => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };

/** 一段影片的全部參數。over 可以指定固定值（測試情境用）。 */
export function makeSpec(seed, over = {}) {
  const R = rng(seed), o = { seed };
  o.kind = over.kind ?? R.weight({ rub: 60, still: 6, shift: 12, cam: 3, wave: 3, single: 3, fingers: 4, enter: 3, face: 3, clap: 3 });
  o.sec = 6;
  o.aspect = R.weight({ [16 / 9]: 70, [4 / 3]: 15, [9 / 16]: 15 }) * 1;
  o.fov = o.aspect < 1 ? R.u(52, 75) : R.u(34, 58);
  o.fps = R.pick([15, 15, 20, 24, 25, 30, 30, 30, 30, 60]);
  o.drop = R.p(.4) ? R.u(0, .12) : 0;
  o.dist = R.tri(.62, .32);                         // .30～.94
  if (R.p(.75)) { o.tilt = R.tri(3, 36); o.yaw = R.tri(0, 36); } else { o.tilt = R.u(35, 100); o.yaw = R.tri(0, 30); }
  if (o.kind === 'wave' || o.kind === 'single') { o.tilt = R.u(-30, 110); o.yaw = R.u(-80, 80); }      // 單手：各種方向
  o.roll = R.tri(0, 14);
  // 搓動
  o.hz = R.p(.8) ? R.u(1.4, 5.2) : R.u(.5, 6);
  o.amp = Math.min(R.log(.011, .07), 1.5 / (6.28 * o.hz));   // 兩手相對位移的半幅
  o.share = R.p(.15) ? R.pick([.05, .95]) : R.tri(.5, .35);
  o.vary = R.u(.03, .3); o.ampVary = R.u(0, .45);
  o.pauses = R.p(.35) ? R.pick([1, 1, 2]) : 0;
  o.lead = R.p(.35) ? R.u(.2, 1.2) : 0;             // 開頭先不動
  o.leave = R.p(.06);
  o.ortho = R.tri(0, .35); o.twist = R.tri(0, 2.2); o.harm = R.tri(0, .16);
  o.common = R.p(.6) ? R.u(0, .35) : 0; o.drift = R.p(.7) ? R.log(.003, .035) : .001; o.swayHz = R.log(.1, 1.4);
  // 整體移動（負樣本）
  o.shiftHz = R.log(.5, 5); o.shiftAmp = Math.min(R.log(.012, .09), 1.3 / (6.28 * o.shiftHz));
  o.shiftDir = R.pick([[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 1], [.7, .7, 0], [0, .6, .8], [.6, 0, .8]]);
  o.rock = R.p(.3) ? R.u(3, 18) : R.u(0, 3);        // 兩手一起轉
  o.shake = o.kind === 'cam' ? R.u(.6, 4) : R.p(.12) ? R.u(.1, .8) : R.u(0, .06);
  o.stick = R.p(.12);
  // 光、影像品質
  o.light = R.log(.25, 2); o.expo = R.log(.55, 1.5); o.noise = R.p(.25) ? R.u(.03, .075) : R.u(.003, .028);
  o.shutter = R.log(.004, .045); o.soft = R.p(.3) ? R.u(1, 4.5) : R.u(.2, 1);   // 模糊：單位千分之一畫面高
  o.tone = R.log(.3, 2.8); o.warm = R.u(-.13, .13);
  o.look = R.r();                                    // 其餘外觀的亂數種子
  Object.assign(o, over);
  return o;
}

/** 由參數算出動作：phase(t)、env(t)、整體位移等 */
export function makeMotion(o) {
  const R = rng(o.seed * 7 + 3), N = 1000, dt = (o.sec + 1) / N;
  const rub = o.kind === 'rub';
  const pauses = []; if (rub) {
    if (o.lead) pauses.push([-9, o.lead]);
    for (let i = 0; i < o.pauses; i++) { const a = R.u(1.2, o.sec - 1.2); pauses.push([a, a + R.u(.4, 1.6)]); }
    if (o.leave) { const a = R.u(1.5, o.sec - 2); o.leaveAt ??= a; pauses.push([o.leaveAt - .05, o.leaveAt + .9]); }
  }
  const ramp = R.u(.08, .2), fv = wobble(R, .15, .9), av = wobble(R, .2, 1.5);
  const env = (t) => rub ? pauses.reduce((e, [a, b]) => Math.min(e, 1 - smooth((t - a) / ramp + .5) * (1 - smooth((t - b) / ramp + .5))), 1) : 0;
  const P = new Float64Array(N + 1); let p = R.r() * (o.phase0 === undefined ? 1 : 0) + (o.phase0 ?? 0);
  const p0 = p, E = new Float64Array(N + 1);
  const T0 = -.5;
  for (let i = 0; i <= N; i++) { const t = T0 + i * dt; E[i] = env(t); P[i] = p; if (rub) p += dt * o.hz * Math.exp(o.vary * fv(t)) * E[i]; }
  const at = (A, t) => { const x = Math.max(0, Math.min(N - 1e-6, (t - T0) / dt)), i = Math.floor(x); return A[i] + (A[i + 1] - A[i]) * (x - i); };
  const phase = (t) => at(P, t) - at(P, 0), base = at(P, 0);
  const w = [0, 1, 2].map(() => wobble(R, o.swayHz * .6, o.swayHz * 1.6, 2)), trem = [0, 1, 2, 3, 4, 5].map(() => wobble(R, 5, 10, 2));
  const shp = R.u(0, 6.28), sv = wobble(R, .2, .6), cd = [R.u(-1, 1), R.u(-1, 1), R.u(-1, 1)], ch = R.p(.7) ? 1 : 2, cph = R.u(0, 1);
  const cam = [wobble(R, .5, 5), wobble(R, .5, 5), wobble(R, .5, 5)];
  const active = rub ? 0 : ['shift', 'wave', 'single', 'clap'].includes(o.kind) ? 1 : 0;
  const sp = (t) => Math.sin(6.2832 * o.shiftHz * t + shp + .8 * sv(t));
  // 手的顫抖：平常很小；tremorMax 用來產生「幅度很小但很規律」的顫抖，不能算成搓動
  const Q = rng(o.seed * 11 + 5), tremAmp = o.tremorMax ? Q.u(.0004, o.tremorMax) : .0008, tremHz = Q.u(4, 9), tremSine = o.tremorMax && Q.p(.7), tremPh = [0, 1, 2, 3, 4, 5].map(() => [Q.u(.9, 1.1), Q.u(0, 6.28)]);
  const tremor = (i, t) => tremAmp * (tremSine ? Math.sin(6.2832 * tremHz * tremPh[i][0] * t + tremPh[i][1]) : trem[i](t));
  return {
    phase: (t) => base + phase(t), env: (t) => at(E, t), hz: (t) => (phase(t + .02) - phase(t - .02)) / .04,
    rel: (t) => { const q = 6.2832 * (base + phase(t)); return o.amp * Math.exp(o.ampVary * av(t) - .3 * o.ampVary) * (Math.sin(q) + o.harm * Math.sin(2 * q)); },
    common: (t) => {
      const c = w.map((f) => o.drift * f(t)), q = 6.2832 * (ch * (base + phase(t)) + cph);
      for (let i = 0; i < 3; i++) c[i] += o.common * o.amp * cd[i] * Math.sin(q) * at(E, t);
      if (o.kind === 'shift') for (let i = 0; i < 3; i++) c[i] += o.shiftAmp * o.shiftDir[i] * sp(t);
      return c;
    },
    rock: (t) => (o.kind === 'shift' ? o.rock * Math.sin(6.2832 * o.shiftHz * t + shp + 1) : 0),
    swing: (t) => active * sp(t), trem: tremor, cam: cam.map((f) => (t) => o.shake * f(t)),
  };
}

export async function createStage({ gl, photos = [], handUrls = ['/hand_real.glb', '/hand_anime.glb'] } = {}) {
  gl ??= new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
  gl.shadowMap.enabled = true; gl.autoClear = false; gl.toneMapping = THREE.NoToneMapping; gl.outputColorSpace = THREE.LinearSRGBColorSpace;
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(45, 1, .05, 12);
  const loader = new GLTFLoader(), models = [];
  for (const u of handUrls) {
    const g = await loader.loadAsync(u); let m; g.scene.traverse((q) => { if (q.isSkinnedMesh) m = q; });
    const img = m.material.map.image, c = document.createElement('canvas'); c.width = c.height = 16; const x = c.getContext('2d'); x.drawImage(img, 0, 0, 16, 16);
    const d = x.getImageData(0, 0, 16, 16).data, mean = [0, 0, 0]; for (let i = 0; i < 256; i++) for (let k = 0; k < 3; k++) mean[k] += ((d[i * 4 + k] / 255) ** 2.2) / 256;
    const inv = m.skeleton.boneInverses.map((q) => q.clone()), rest = inv.map((q) => q.clone().invert());
    // 骨頭順序和名稱對齊 WebXR 的 25 關節
    const names = m.skeleton.bones.map((b) => b.name);
    models.push({ geo: m.geometry, map: m.material.map, mean, inv, rest, names, joints: rest.map((q) => V().setFromMatrixPosition(q)) });
  }
  const tex = new Map(), tl = new THREE.TextureLoader();
  const photo = async (u) => { if (!tex.has(u)) { if (tex.size > 60) { const k = tex.keys().next().value; tex.get(k).dispose(); tex.delete(k); } const t = await tl.loadAsync(u); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.MirroredRepeatWrapping; tex.set(u, t); } return tex.get(u); };

  const hemi = new THREE.HemisphereLight(), key = new THREE.DirectionalLight(), fill = new THREE.DirectionalLight(), screenL = new THREE.PointLight();
  key.castShadow = true; key.shadow.mapSize.set(1024, 1024); Object.assign(key.shadow.camera, { left: -.45, right: .45, top: .45, bottom: -.45, near: .1, far: 5 }); key.shadow.bias = -.0008; key.shadow.normalBias = .002;
  scene.add(hemi, key, key.target, fill, screenL);
  const lam = (o = {}) => new THREE.MeshStandardMaterial({ roughness: .9, ...o });
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial()); scene.add(wall);
  const extra = new THREE.Mesh(new THREE.PlaneGeometry(.7, 1), new THREE.MeshBasicMaterial()); scene.add(extra);
  const cloth = lam(), skin = lam({ roughness: .6 }), hair = lam(), nailless = lam({ roughness: .5 });
  const body = new THREE.Group(); scene.add(body);
  const add = (geo, mat, p, s) => { const m = new THREE.Mesh(geo, mat); m.position.set(...p); m.scale.set(...s); m.castShadow = m.receiveShadow = true; body.add(m); return m; };
  const torso = add(new THREE.SphereGeometry(.2, 32, 24), cloth, [0, -.3, -.36], [1.15, 1.35, .6]);
  add(new THREE.CylinderGeometry(.055, .06, .14, 24), skin, [0, .04, -.35], [1, 1, 1]);
  const head = add(new THREE.SphereGeometry(.1, 32, 24), skin, [0, .19, -.33], [.82, 1.12, .95]);
  const hairM = add(new THREE.SphereGeometry(.105, 32, 24), hair, [0, .225, -.352], [.9, 1.05, .98]);
  const dark = lam({ color: '#181210' }), lip = lam({ color: '#7a3a34' });
  for (const s of [-1, 1]) { add(new THREE.SphereGeometry(.011, 12, 8), dark, [s * .032, .2, -.243], [1.3, .7, .6]); add(new THREE.BoxGeometry(.034, .006, .006), hair, [s * .033, .226, -.24], [1, 1, 1]); }
  add(new THREE.SphereGeometry(.014, 12, 8), skin, [0, .175, -.232], [.8, 1.3, 1]); add(new THREE.SphereGeometry(.02, 12, 8), lip, [0, .137, -.246], [1.2, .35, .5]);
  const stick = new THREE.Mesh(new THREE.CylinderGeometry(.006, .006, .5, 16), lam({ color: '#9a6b3f' })); scene.add(stick);
  const hands = [-1, 1].map((side) => {
    const root = new THREE.Group(); scene.add(root); root.matrixAutoUpdate = false;
    const fore = new THREE.Mesh(new THREE.CylinderGeometry(.026, .04, 1, 24), nailless), sleeve = new THREE.Mesh(new THREE.CylinderGeometry(.042, .056, 1, 24), cloth);
    for (const q of [fore, sleeve]) { q.castShadow = q.receiveShadow = true; scene.add(q); }
    return { side, root, fore, sleeve, joints: [] };
  });

  // 後製：多張子影格平均（動態模糊＋散景＋反鋸齒）→ 曝光、色調、雜訊
  const fsq = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)), fsScene = new THREE.Scene().add(fsq), fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const vs = 'varying vec2 u; void main(){u=uv; gl_Position=vec4(position.xy,0.,1.);}';
  const addMat = new THREE.ShaderMaterial({ vertexShader: vs, fragmentShader: 'uniform sampler2D a; uniform float k; varying vec2 u; void main(){gl_FragColor=vec4(min(texture2D(a,u).rgb,vec3(6.))*k,1.);}', uniforms: { a: { value: null }, k: { value: 1 } }, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, depthTest: false });
  const post = new THREE.ShaderMaterial({ vertexShader: vs, depthTest: false, uniforms: { a: { value: null }, e: { value: 1 }, n: { value: 0 }, s: { value: 0 }, w: { value: 0 }, c: { value: 1 } }, fragmentShader: `
    uniform sampler2D a; uniform float e,n,s,w,c; varying vec2 u;
    float h(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031+s); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z);}
    void main(){ vec3 x=texture2D(a,u).rgb*e*vec3(1.+w,1.,1.-w); x=(x*(2.51*x+.03))/(x*(2.43*x+.59)+.14); x=pow(clamp(x,0.,1.),vec3(1./2.2));
      x=(x-.5)*c+.5; vec2 p=gl_FragCoord.xy; float g=h(p)+h(p+71.)+h(p+13.7)-1.5; vec3 m=vec3(h(p+5.),h(p+9.),h(p+17.))-.5;
      x+=n*(g*1.6+m*1.2)*(1.3-.7*x); gl_FragColor=vec4(x,1.);}` });
  const rts = new Map();
  const rt = (n, w, h, type) => { const k = `${n}${w}x${h}`; if (!rts.has(k)) rts.set(k, new THREE.WebGLRenderTarget(w, h, { type, depthBuffer: n === 'a' })); return rts.get(k); };

  let o, M, model, look, elbows, dirs;
  const chains = [[5, 6, 7, 8, 9], [10, 11, 12, 13, 14], [15, 16, 17, 18, 19], [20, 21, 22, 23, 24]].map((c) => c.slice(1)), thumb = [1, 2, 3, 4];

  async function setup(spec, bank = photos) {
    o = spec; M = makeMotion(o); const R = rng(Math.floor(o.look * 1e9) + 11); look = {};
    model = models[(o.model ?? (R.p(.85) ? 0 : 1)) % models.length];
    // 手型
    look.sx = R.u(.88, 1.2); look.sy = R.u(.86, 1.12); look.sz = R.u(.88, 1.16); look.all = R.u(.88, 1.1);
    const fat = R.u(-.0012, .0022), g = model.geo.clone(), P = g.attributes.position, N = g.attributes.normal;
    for (let i = 0; i < P.count; i++) { P.setXYZ(i, P.getX(i) + N.getX(i) * fat, P.getY(i) + N.getY(i) * fat, P.getZ(i) + N.getZ(i) * fat); }
    const tone = [o.tone * (1 + o.warm), o.tone, o.tone * (1 - o.warm * 1.3) * Math.min(1, .8 + .2 * o.tone)];
    for (const h of hands) {
      if (h.mesh) { h.root.remove(h.mesh); h.mesh.material.dispose(); h.mesh.skeleton.dispose(); }
      const mat = new THREE.MeshStandardMaterial({ map: model.map, roughness: R.u(.4, .75) }); mat.color.setRGB(...tone);
      const bones = model.rest.map(() => { const b = new THREE.Bone(); b.matrixAutoUpdate = false; b.matrixWorldAutoUpdate = false; return b; });
      const m = new THREE.SkinnedMesh(g, mat); m.bindMode = 'detached'; m.bind(new THREE.Skeleton(bones, model.inv), new THREE.Matrix4());
      m.castShadow = m.receiveShadow = true; m.frustumCulled = false; h.mesh = m; h.root.add(m);
      const c0 = R.p(.7) ? R.u(-7, 3) : R.u(-14, 18);   // 掌心相貼時手指被推直，少數微彎或張開
      h.curl = chains.map(() => [c0 + R.u(-5, 7), c0 * .8 + R.u(-4, 8), c0 * .5 + R.u(-3, 6)]);
      if (['wave', 'single'].includes(o.kind) && R.p(.7)) h.curl = chains.map(() => (R.p(.5) ? [R.u(-5, 20), R.u(0, 20), R.u(0, 15)] : [R.u(40, 85), R.u(50, 95), R.u(30, 60)]));   // 單手比各種手勢
      const sp = R.u(-3, 9); h.spread = [sp + R.u(-2, 2), sp * .3 + R.u(-2, 2), -sp * .4 + R.u(-2, 2), -sp * 1.1 + R.u(-3, 3)];
      h.thumbR = [R.u(-22, 22), R.u(-14, 14), R.u(-22, 12)]; h.wig = chains.map(() => wobble(R, .8, 4, 2)); h.wigAmp = o.kind === 'fingers' ? R.u(8, 32) : R.p(.3) ? R.u(0, 5) : 0;
      h.mis = [R.tri(0, 14), R.tri(0, 9), R.tri(0, 7)]; h.off = [R.u(0, .005), R.tri(0, .016), R.tri(0, .02)];
      h.elbow = V(h.side * R.u(.1, .32), R.u(-.36, -.02), R.u(-.36, -.14)); h.sleeveAt = R.p(.2) ? .98 : R.u(.12, .75);
    }
    nailless.color.setRGB(...tone.map((k, i) => k * model.mean[i])); const ft = R.u(.8, 1.2); skin.color.setRGB(...tone.map((k, i) => k * ft * model.mean[i]));
    hair.color.setHSL(R.u(.02, .12), R.u(.1, .5), R.pick([.02, .04, .08, .2, .45]));
    cloth.color.setHSL(R.r(), R.u(0, .7), R.log(.02, .8)); cloth.map = bank.length && R.p(.35) ? await photo(R.pick(bank)) : null; cloth.needsUpdate = true;
    look.body = R.p(.75); look.headOff = R.tri(0, .08); look.bodyY = R.tri(-.02, .16); look.bodyZ = R.u(-.16, .1); look.bodyS = R.u(.88, 1.15);
    look.sway = [wobble(R, .1, .8), wobble(R, .1, .8)]; look.swayAmp = R.log(.002, .03); look.couple = R.u(0, .3);
    // 背景
    const setPhoto = async (mesh) => { mesh.material.map = bank.length ? await photo(R.pick(bank)) : null; mesh.material.color.setScalar(R.log(.25, 1.3)); mesh.material.needsUpdate = true; };
    await setPhoto(wall); const z = -R.u(.7, 3.2); wall.position.set(R.tri(0, .3), R.tri(0, .3), z);
    const hh = 2 * Math.tan(o.fov * RAD / 2) * (o.dist - z), img = wall.material.map?.image, ia = img ? img.width / img.height : 1.5, sc = R.u(1.25, 2.6); wall.scale.set(Math.max(hh * o.aspect, hh * ia) * sc, Math.max(hh * o.aspect / ia, hh) * sc, 1);
    extra.visible = R.p(o.kind === 'face' ? .5 : .2); if (extra.visible) { await setPhoto(extra); extra.position.set(R.tri(0, .6), R.tri(0, .3), z * R.u(.4, .8)); look.exMove = [wobble(R, .2, 3), wobble(R, .2, 3)]; look.exAmp = R.u(.02, .25); look.exP = extra.position.clone(); }
    // 光
    const L = o.light, q = [R.u(0, 1), R.u(0, 1), R.p(.5) ? R.u(0, 1) : 0, R.u(0, .6)], qs = q.reduce((a, b) => a + b, .4);
    const col = (l) => new THREE.Color().setRGB(1 + R.u(-.15, .2), 1, 1 + R.u(-.3, .2)).multiplyScalar(l);
    hemi.color.copy(col(1)); hemi.groundColor.copy(col(R.u(.15, .7))); hemi.intensity = 3 * L * (q[0] + .4) / qs;
    key.color.copy(col(1)); key.intensity = 5 * L * q[1] / qs; key.position.set(R.tri(0, 2), R.u(-.3, 2), R.u(-.8, 1.8)).normalize().multiplyScalar(2);
    key.castShadow = R.p(.85);
    fill.color.copy(col(1)); fill.intensity = 4 * L * q[2] / qs; fill.position.set(R.tri(0, 2), R.tri(.2, 1), R.u(-.6, 1.5));
    screenL.color.copy(col(1)); screenL.intensity = 1.2 * L * q[3] / qs * o.dist * o.dist * 4; screenL.position.set(0, R.u(-.1, .1), o.dist);
    look.bg = L; look.contrast = R.u(.8, 1.2);
    // 畫面位置
    const f = Math.tan(o.fov * RAD / 2); look.at = o.at ?? [R.tri(0, .45) * o.aspect, R.tri(-.05, .5)]; look.pos = V(look.at[0] * f * o.dist, look.at[1] * f * o.dist, 0);
    // 指尖正對鏡頭：依畫面位置補上視線角
    look.yaw = o.yaw * RAD - (o.aim ?? (R.p(.6) ? 1 : 0)) * Math.atan2(look.pos.x, o.dist); look.tilt = o.tilt * RAD - (o.aim ?? 1) * Math.atan2(look.pos.y, o.dist);
    dirs = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(-look.tilt, look.yaw, o.roll * RAD, 'YXZ'));
    look.seed = R.r(); look.wave = R.pick([-1, 1]);
  }

  const m4 = new THREE.Matrix4(), t1 = new THREE.Matrix4(), t2 = new THREE.Matrix4(), up = V(0, 1, 0), tmp = V();
  const about = (p, ax, ay, az) => t1.makeTranslation(p.x, p.y, p.z).clone().multiply(t2.makeRotationFromEuler(new THREE.Euler(ax * RAD, ay * RAD, az * RAD))).multiply(m4.makeTranslation(-p.x, -p.y, -p.z).clone());
  const between = (q, a, b) => { q.position.copy(a).add(b).multiplyScalar(.5); tmp.copy(a).sub(b); q.scale.y = Math.max(.01, tmp.length()); q.quaternion.setFromUnitVectors(up, tmp.normalize()); };

  function pose(t) {
    const rel = M.rel(t), c = M.common(t), rock = M.rock(t), sw = M.swing(t), k = o.kind;
    for (const h of hands) {
      const bones = h.mesh.skeleton.bones, D = model.rest.map(() => null), I = new THREE.Matrix4();
      chains.forEach((ch, i) => { let A = I; ch.forEach((j, n) => { if (n < 3) { const w = h.wigAmp * h.wig[i](t); A = A.clone().multiply(about(model.joints[j], n ? 0 : h.spread[i], 0, -(h.curl[i][n] + w))); } D[j] = A; }); });
      { let A = I; thumb.forEach((j, n) => { if (n < 3) A = A.clone().multiply(about(model.joints[j], h.thumbR[0] * (n ? .3 : .6), h.thumbR[1] * (n ? .2 : .6), h.thumbR[2] * .5)); D[j] = A; }); }
      bones.forEach((b, j) => b.matrixWorld.multiplyMatrices(D[j] ?? I, model.rest[j]));
      // 局部座標：x 向外（手背方向）、y 拇指方向、z 指尖方向；掌心在 x=0
      const s = h.side, share = s === -1 ? o.share : -(1 - o.share);
      let d = rel * share, X = s * h.off[0], Y = h.off[1] + rel * o.ortho * share, tw = o.twist * rel * 100 * share;
      let ex = V(M.trem(s + 1, t), M.trem(s + 2, t), M.trem(s + 3, t)), rx = rock, vis = true, rz = 0;
      if (k === 'clap') { X += s * o.shiftAmp * (1 + sw); }
      if (k === 'wave' || k === 'single') {
        if (s !== look.wave) vis = o.look > .5; else if (k === 'wave') rz = 35 * sw; else ex.addScaledVector(V(...o.shiftDir), o.shiftAmp * sw);
        X += s * .09; if (s !== look.wave) ex.y -= .06;
      }
      if (k === 'enter') { const p = smooth((t - 1.2 - 2.6 * o.look) / .5), q = o.shiftHz > 1.5 ? 1 - p : p; X += s * .16 * q; ex.y -= .42 * q; }
      if (k === 'face') vis = false;
      if (o.leave && k === 'rub' && s === look.wave) { const q = smooth((t - o.leaveAt) / .18) * (1 - smooth((t - o.leaveAt - .7) / .18)); ex.y -= .5 * q; X += s * .12 * q; }
      if (o.apart) X += s * o.apart * (typeof o.apart === 'function' ? 0 : 1);
      if (o.apartAt) X += s * o.apartAt(t);
      // 模型座標：手心 -x、指尖 -y、拇指 -z
      const B = new THREE.Matrix4().makeBasis(V(-1, 0, 0), V(0, 0, -1), V(0, -1, 0));      // 模型 → 局部（右手；左手再鏡像）
      const S = new THREE.Matrix4().makeScale(look.sx * look.all, look.sy * look.all, look.sz * look.all);
      const L = new THREE.Matrix4().makeTranslation(-.014, .012, .004);
      const mis = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler((h.mis[0] + tw * 3 + rx) * RAD, h.mis[1] * s * RAD, (h.mis[2] + rz) * RAD));
      const mir = new THREE.Matrix4().makeScale(s === -1 ? 1 : -1, 1, 1);
      const local = new THREE.Matrix4().makeTranslation(X, Y, d + h.off[2]).multiply(mis).multiply(mir).multiply(B).multiply(L).multiply(S);
      const W = new THREE.Matrix4().makeTranslation(look.pos.x + c[0] + ex.x, look.pos.y + c[1] + ex.y, look.pos.z + c[2] + ex.z).multiply(dirs).multiply(local);
      h.root.matrix.copy(W); h.root.matrixWorldNeedsUpdate = true; h.mesh.visible = vis; h.vis = vis;
      h.joints = model.joints.map((j, i) => j.clone().applyMatrix4(D[i] ?? I).applyMatrix4(W));
      const wr = model.joints[0].clone().add(V(-.003, .012, 0)).applyMatrix4(W), el = h.elbow.clone().multiplyScalar(look.bodyS).add(look.pos).add(tmp.set(c[0], c[1], c[2]).multiplyScalar(.5).clone()).addScaledVector(V(0, 0, 1).applyMatrix4(dirs), d * .7);
      const toEl = el.clone().sub(wr); if (toEl.length() > .27) el.copy(wr).addScaledVector(toEl.normalize(), .27);
      const mid = wr.clone().lerp(el, h.sleeveAt); between(h.fore, wr, el); between(h.sleeve, mid, el);
      const fw = .9 * look.all * look.sz; h.fore.scale.x = h.fore.scale.z = fw; h.sleeve.scale.x = h.sleeve.scale.z = fw * 1.08; h.fore.visible = vis; h.sleeve.visible = vis && h.sleeveAt < .95;
    }
    body.visible = look.body; const bs = [look.sway[0](t) * look.swayAmp + c[0] * look.couple, look.sway[1](t) * look.swayAmp + c[1] * look.couple];
    body.position.set(look.pos.x + look.headOff + bs[0], look.pos.y + look.bodyY + bs[1], look.pos.z + look.bodyZ + rel * look.couple * .2); body.scale.setScalar(look.bodyS);
    if (extra.visible) extra.position.set(look.exP.x + look.exAmp * look.exMove[0](t), look.exP.y + .4 * look.exAmp * look.exMove[1](t), look.exP.z);
    stick.visible = !!o.stick; if (o.stick) stick.position.copy(look.pos).add(V(c[0], c[1], c[2]));
    cam.fov = o.fov; cam.aspect = o.aspect; cam.position.set(0, 0, o.dist); cam.rotation.set(M.cam[0](t) * RAD, M.cam[1](t) * RAD, M.cam[2](t) * RAD * .5);
    key.target.position.copy(look.pos);
    cam.updateMatrixWorld();
  }

  /** 兩手在畫面上的範圍。單位：x、y 都用畫面高度，原點左上 */
  function box() {
    let a = 1e9, b = 1e9, c = -1e9, d = -1e9, n = 0;
    for (const h of hands) if (h.vis) for (const j of h.joints) { tmp.copy(j).applyMatrix4(cam.matrixWorldInverse).applyMatrix4(cam.projectionMatrix); const x = (tmp.x + 1) / 2 * o.aspect, y = (1 - tmp.y) / 2; a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); n++; }
    if (!n) return null;
    const m = .009 / (2 * Math.tan(o.fov * RAD / 2) * o.dist); return { x: (a + c) / 2, y: (b + d) / 2, w: c - a + 2 * m, h: d - b + 2 * m };
  }

  /** 把時間 t 的一格畫到 target（null 是畫布）。view：{x,y,size} 只畫這一塊方形，單位是畫面高度 */
  let tick = 0;
  function render(t, W, H, target, view = null, sub = 5) {
    const A = rt('a', W, H, THREE.HalfFloatType), B = rt('b', W, H, THREE.HalfFloatType), R = rng(Math.floor(look.seed * 1e8) + ++tick);
    gl.setRenderTarget(B); gl.setClearColor(0, 1); gl.clear();
    const sh = Math.min(o.shutter, .85 / o.fps), unit = view ? view.size : 1, px = H / unit;     // px：每單位畫面高有幾個像素
    for (let i = 0; i < sub; i++) {
      pose(t + sh * (i / sub));
      const r = Math.sqrt((i + .5) / sub), th = i * 2.4 + 1, q = (o.soft / 1000) * px + .35, jx = Math.cos(th) * r * q, jy = Math.sin(th) * r * q;
      if (view) { const F = H / view.size; cam.setViewOffset(F * o.aspect, F, (view.x - view.size / 2) * F + jx, (view.y - view.size / 2) * F + jy, W, H); } else cam.setViewOffset(W, H, jx, jy, W, H);
      gl.setRenderTarget(A); gl.setClearColor('#333', 1); gl.clear(); gl.render(scene, cam);
      addMat.uniforms.a.value = A.texture; addMat.uniforms.k.value = 1 / sub; fsq.material = addMat; gl.setRenderTarget(B); gl.render(fsScene, fsCam);
    }
    cam.clearViewOffset();
    Object.assign(post.uniforms.a, { value: B.texture }); post.uniforms.e.value = o.expo * .95 / Math.sqrt(o.light) / (.6 + .4 * Math.sqrt(o.light)); post.uniforms.n.value = o.noise * (view ? Math.min(1, .45 + 128 / 720 / view.size * .3) : 1); post.uniforms.s.value = R.r() * 7; post.uniforms.w.value = o.warm; post.uniforms.c.value = look.contrast;
    fsq.material = post; gl.setRenderTarget(target); gl.render(fsScene, fsCam); gl.setRenderTarget(null);
  }
  const read = new Map();
  function pixels(t, W, H, view, sub) {
    const T = rt('o', W, H, THREE.UnsignedByteType); render(t, W, H, T, view, sub); const k = W * H * 4; if (!read.has(k)) read.set(k, new Uint8Array(k)); const d = read.get(k); gl.readRenderTargetPixels(T, 0, 0, W, H, d); return d;   // 由下往上
  }
  return { gl, setup, pose, box, render, pixels, photo, get motion() { return M; }, get spec() { return o; }, models };
}

/** 影格時間：固定間隔加抖動，偶爾掉格 */
export function frameTimes(o, sec = o.sec) {
  const R = rng(o.seed * 13 + 5), out = [];
  for (let i = 0; i < sec * o.fps; i++) { if (i && R.p(o.drop)) continue; out.push(i / o.fps + R.u(-.12, .12) / o.fps); }
  return out;
}
