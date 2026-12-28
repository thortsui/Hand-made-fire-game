// 用 three.js 畫出「面對鏡頭、合掌搓木棍」的影像。手模型由執行測試的人提供（/hand.glb）。
import * as THREE from '/t/three/build/three.module.js';
import { GLTFLoader } from '/t/three/examples/jsm/loaders/GLTFLoader.js';
import { makeRandom } from '/js/sim.js';

const W = 1280, H = 720, RAD = Math.PI / 180;

function roomTexture() {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 576;
  const g = c.getContext('2d');
  g.fillStyle = '#b9b2a6'; g.fillRect(0, 0, 1024, 576);
  g.fillStyle = '#dfe9ef'; g.fillRect(90, 60, 220, 250);                         // 窗
  g.strokeStyle = '#7b6b58'; g.lineWidth = 12; g.strokeRect(90, 60, 220, 250);
  g.beginPath(); g.moveTo(200, 60); g.lineTo(200, 310); g.stroke();
  g.fillStyle = '#6d4c33'; g.fillRect(660, 40, 300, 480);                         // 書櫃
  const r = makeRandom(9);
  for (let y = 0; y < 4; y++) for (let x = 676; x < 940; x += 14 + r() * 12) {
    g.fillStyle = `hsl(${r() * 360} 35% ${30 + r() * 35}%)`; g.fillRect(x, 60 + y * 115 + r() * 14, 12, 84);
  }
  g.fillStyle = '#8a7a68'; g.fillRect(0, 500, 1024, 76);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

export async function createStage() {
  const gl = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  gl.setSize(W, H, false); gl.shadowMap.enabled = true;
  gl.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene(); scene.background = new THREE.Color('#8d877d');
  const cam = new THREE.PerspectiveCamera(46, W / H, .05, 10);
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(5.4, 3), new THREE.MeshStandardMaterial({ map: roomTexture(), roughness: 1 }));
  wall.position.set(0, .1, -1.7); scene.add(wall);
  const hemi = new THREE.HemisphereLight('#fff4e4', '#6b5a4a', 1.5);
  const key = new THREE.DirectionalLight('#fff1dc', 2.4); key.position.set(.7, 1.3, 1.1);
  key.castShadow = true; key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -.5, right: .5, top: .5, bottom: -.5, near: .1, far: 4 }); key.shadow.bias = -.0006; key.shadow.normalBias = .002;
  scene.add(hemi, key);

  const gltf = await new GLTFLoader().loadAsync('/hand.glb');
  let src; gltf.scene.traverse((o) => { if (o.isSkinnedMesh) src = o; });
  // 放鬆姿勢本來就是手指伸直，不用變形，直接當一般網格
  const skin = src.material.clone(); skin.roughness = .6;
  const cloth = new THREE.MeshStandardMaterial({ color: '#3f5568', roughness: .95 });
  const arm = new THREE.MeshStandardMaterial({ color: '#c99a7c', roughness: .65 });

  const player = new THREE.Group(); scene.add(player);
  const mesh = (geo, mat, p, sc) => { const m = new THREE.Mesh(geo, mat); m.position.set(...p); if (sc) m.scale.set(...sc); m.castShadow = m.receiveShadow = true; player.add(m); return m; };
  mesh(new THREE.SphereGeometry(.2, 32, 24), cloth, [0, -.3, -.36], [1.15, 1.35, .6]);
  mesh(new THREE.CylinderGeometry(.055, .06, .12, 24), arm, [0, .04, -.35]);
  mesh(new THREE.SphereGeometry(.1, 32, 24), arm, [0, .19, -.33], [.82, 1.12, .95]);
  mesh(new THREE.SphereGeometry(.105, 32, 24), new THREE.MeshStandardMaterial({ color: '#231a16', roughness: .9 }), [0, .225, -.35], [.88, 1.05, .98]);
  const stick = new THREE.Mesh(new THREE.CylinderGeometry(.006, .006, .52, 20), new THREE.MeshStandardMaterial({ color: '#9a6b3f', roughness: .8 }));
  stick.position.y = -.05; stick.castShadow = true; scene.add(stick);

  // 右手 -1（畫面左邊）、左手 +1（鏡像；three.js 會依負的行列式自動翻面）
  const hands = [-1, 1].map((side) => {
    const root = new THREE.Group(), pose = new THREE.Group(), m = new THREE.Mesh(src.geometry, skin);
    m.castShadow = m.receiveShadow = true;
    m.position.set(-.017, .012, .004);       // 掌心貼著原點，中間只留木棍的寬度
    pose.add(m); root.add(pose); scene.add(root);
    const fore = new THREE.Mesh(new THREE.CylinderGeometry(.027, .04, 1, 24), arm);
    const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(.043, .056, 1, 24), cloth);
    for (const q of [fore, sleeve]) { q.castShadow = q.receiveShadow = true; scene.add(q); }
    return { side, root, pose, fore, sleeve };
  });
  const up = new THREE.Vector3(0, 1, 0), v = new THREE.Vector3();
  const between = (o, a, b) => { o.position.copy(a).add(b).multiplyScalar(.5); v.copy(a).sub(b); o.scale.y = v.length(); o.quaternion.setFromUnitVectors(up, v.normalize()); };

  function pose(o, s, phase) {
    const th = o.tilt * RAD, F = new THREE.Vector3(0, Math.sin(th), Math.cos(th)), T = new THREE.Vector3(0, Math.cos(th), -Math.sin(th));
    const w = Math.sin(2 * Math.PI * phase);
    const axis = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], finger: F.toArray() }[o.dir];
    for (const h of hands) {
      // 模型：手心 -x、手指 -y、拇指 -z → 手心朝中間、手指 F、拇指 T
      const m = new THREE.Matrix4().makeBasis(new THREE.Vector3(-1, 0, 0), F.clone().negate(), T.clone().negate());
      h.pose.quaternion.setFromRotationMatrix(m);
      h.root.scale.set(h.side === -1 ? 1 : -1, 1, 1);
      const k = o.mode === 'shift' ? o.amp * w : o.mode === 'still' ? 0 : -h.side * o.amp * w;
      const p = h.root.position.set(axis[0] * k, axis[1] * k, axis[2] * k);
      p.x += h.side * .001;
      if (o.apart) p.x += h.side * o.apart;
      // 生理顫抖：1～2 mm
      p.x += .0008 * Math.sin(s * 51 + h.side); p.y += .001 * Math.sin(s * 43 + h.side * 2); p.z += .0012 * Math.sin(s * 37 + h.side * 3);
      if (o.mode === 'leave' && h.side === 1) {
        const q = Math.max(0, Math.min(1, (s - 4) / .15)) * Math.max(0, Math.min(1, (4.95 - s) / .15));
        p.y -= .6 * q; p.x += .15 * q;
      }
      const wrist = new THREE.Vector3(h.side * .022, 0, 0).addScaledVector(F, -.066).add(p);
      const elbow = new THREE.Vector3(h.side * .23, -.25, -.2).add(o.mode === 'shift' ? p.clone().multiplyScalar(.6) : p.clone().multiplyScalar(.3));
      const mid = wrist.clone().lerp(elbow, .42);
      between(h.fore, wrist, elbow); between(h.sleeve, mid, elbow);
    }
    stick.visible = o.stick;
    stick.position.x = o.mode === 'shift' && o.dir === 'x' ? hands[0].root.position.x : 0;
    const y = o.yaw * RAD, q = o.pitch * RAD;
    cam.position.set(Math.sin(y) * Math.cos(q), Math.sin(q), Math.cos(y) * Math.cos(q)).multiplyScalar(o.dist);
    cam.lookAt(0, .02, 0);
    hemi.intensity = 1.5 * o.light; key.intensity = 2.4 * o.light;
    // 自動曝光：暗的時候拉高增益，雜訊也變大
    gl.toneMappingExposure = Math.min(2, 1 / Math.sqrt(o.light));
  }

  const out = document.createElement('canvas'); out.width = W; out.height = H;
  const g = out.getContext('2d');
  const noise = document.createElement('canvas'); noise.width = noise.height = 512;
  { const n = noise.getContext('2d'), d = n.createImageData(512, 512), r = makeRandom(4);
    for (let i = 0; i < d.data.length; i += 4) { d.data[i] = r() * 255; d.data[i + 1] = r() * 255; d.data[i + 2] = r() * 255; d.data[i + 3] = 255; }
    n.putImageData(d, 0, 0); }

  /** 畫一格；快門 1/60 秒內取 4 次平均當作動態模糊 */
  function draw(o, s, phaseAt, random, blur = 4) {
    const shutter = Math.min(1 / 60 / Math.sqrt(o.light), .8 / o.fps);
    for (let i = 0; i < blur; i++) {
      const q = s + shutter * i / blur;
      pose(o, q, phaseAt(q)); gl.render(scene, cam);
      g.globalAlpha = 1 / (i + 1); g.drawImage(gl.domElement, 0, 0);
    }
    g.globalAlpha = .05 / Math.sqrt(o.light); g.fillStyle = g.createPattern(noise, 'repeat');
    const x = Math.floor(random() * 512), y = Math.floor(random() * 512);
    g.save(); g.translate(-x, -y); g.fillRect(x, y, W, H); g.restore(); g.globalAlpha = 1;
  }
  return { canvas: out, draw, W, H };
}

/** 有自然快慢變化的相位；回傳函式與總來回數 */
export function makePhase(o) {
  const a = .06 / (2 * Math.PI * .37), p = o.seed;
  const f = (s) => (s <= 0 ? 0 : o.hz * (s + a * (Math.sin(2 * Math.PI * .37 * s + p) - Math.sin(p))));
  return { at: f, total: o.mode === 'rub' || o.mode === 'leave' ? f(o.sec) : 0 };
}
