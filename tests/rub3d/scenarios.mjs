// 指尖朝鏡頭的測試情境。每個情境的手型、膚色、背景、光線、雜訊都由種子隨機決定，下面只固定要量的條件。
// tune：調參用；final：最後驗證，參數鎖定後只跑一次（背景照片和種子都和訓練、調參不同）。
const W = 16 / 9, base = { aspect: W, leave: false, pauses: 0, drop: 0 };
export function build(set, salt = 0) {
  const S = (set === 'final' ? 9_000_000 : 5_500_000) + salt * 10_000; let i = 0; const L = [];
  const add = (group, name, over) => L.push({ group, name, seed: S + i++, over: { ...base, ...over } });
  const front = { kind: 'rub', tilt: 0, yaw: 0 };
  for (const dist of [.42, .82]) for (const fps of [15, 30]) for (const hz of [1, 2, 3, 4, 5]) add(hz < 2 ? '正面 1 Hz' : '正面 2～5 Hz', `${hz} Hz ${fps} fps ${dist < .5 ? '近' : '遠'}`, { ...front, hz, fps, dist });
  for (const [yaw, tilt] of [[-35, 0], [-20, 0], [20, 0], [35, 0], [0, -35], [0, -18], [0, 18], [0, 35], [-25, -25], [25, 25], [-25, 25], [25, -25]]) add('偏角', `3 Hz 左右 ${yaw}°、上下 ${tilt}°`, { kind: 'rub', hz: 3, fps: 30, yaw, tilt, aim: 1 });
  for (const [tn, tone] of [['深', .4], ['中', 1], ['淺', 2.3]]) for (const [ln, light, noise] of [['暗', .28, .05], ['一般', .9, .012], ['亮', 1.8, .006]]) add('膚色光線', `3 Hz 膚色${tn}、光線${ln}`, { ...front, hz: 3, fps: light < .5 ? 20 : 30, tone, light, noise });
  for (const amp of [.012, .018, .03, .05]) add('幅度', `3 Hz 相對幅度 ±${amp * 100} cm`, { ...front, hz: 3, fps: 30, amp });
  for (let k = 0; k < 20; k++) add('正面隨機', `隨機 ${k + 1}`, { kind: 'rub', hz: 2 + (k * .37) % 3, tilt: ((k * 17) % 60) - 30, yaw: ((k * 23) % 60) - 30, leave: false, pauses: k % 4 === 3 ? 1 : 0, drop: (k % 3) * .04 });
  for (let k = 0; k < 6; k++) add('直式手機', `直式 ${k + 1}`, { ...front, aspect: 9 / 16, hz: 2 + k * .5, fps: k % 2 ? 30 : 24 });
  for (let k = 0; k < 8; k++) add('指尖朝上', `朝上 ${k + 1}`, { kind: 'rub', hz: 2 + k * .35, tilt: 55 + k * 5, yaw: ((k * 13) % 30) - 15, fps: k % 3 ? 30 : 15 });
  for (const [kind, n] of [['still', 5], ['shift', 14], ['cam', 4], ['wave', 4], ['single', 4], ['fingers', 5], ['enter', 4], ['face', 5]]) for (let k = 0; k < n; k++) add('負樣本', `${{ still: '靜止合掌', shift: '兩手一起移動', cam: '鏡頭晃動', wave: '揮手', single: '單手動', fingers: '手指亂動', enter: '手進出', face: '只有臉／背景有人' }[kind]} ${k + 1}`, { kind, ...(kind === 'shift' ? { shiftDir: [[1, 0, 0], [0, 1, 0], [0, 0, 1]][k % 3], shiftHz: 1 + (k * .6) % 4 } : {}) });
  for (const fps of [10, 12]) for (const hz of [2, 3, 4]) add('低更新率', `${hz} Hz ${fps} fps`, { ...front, hz, fps, dist: .6 });
  return L;
}
