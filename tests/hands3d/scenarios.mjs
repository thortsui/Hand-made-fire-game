// 3D 手測試的情境。tune、tune2 用來調參數；holdout 是參數鎖定後才寫的，只驗證、不拿來調。
// （tune2 原本是第一版的驗證組，抓到 5 個錯之後用來改演算法，所以不能再當驗證。）
// hz 每秒來回；tilt 手指朝向（0 指向鏡頭、90 朝上）；amp 單手位移振幅（公尺）；
// yaw／pitch 鏡頭方位與俯角（度）；dist 鏡頭距離（公尺）；mode：rub／still／shift／leave
const D = { hz: 3, fps: 30, sec: 10, tilt: 55, amp: .03, yaw: 0, pitch: 8, dist: .6, mode: 'rub', dir: 'z', stick: true, light: 1, seed: 1 };
const s = (name, o) => ({ ...D, ...(o.mode === 'shift' ? { amp: .045 } : {}), name, ...o });

export const tune = [
  s('1 Hz、30 fps 正面', { hz: 1 }),
  s('2 Hz、30 fps 正面', { hz: 2 }),
  s('3 Hz、30 fps 正面', { hz: 3 }),
  s('4 Hz、30 fps 正面', { hz: 4 }),
  s('3 Hz、15 fps 正面', { hz: 3, fps: 15 }),
  s('3 Hz 略偏側 20°', { yaw: 20 }),
  s('3 Hz 略俯視 25°', { pitch: 25 }),
  s('3 Hz 近 0.42 m', { dist: .42 }),
  s('3 Hz 遠 0.95 m', { dist: .95 }),
  s('3 Hz 手指朝上 75°', { tilt: 75 }),
  s('靜止合掌', { mode: 'still' }),
  s('一起左右平移 2 Hz', { mode: 'shift', dir: 'x', hz: 2 }),
  s('一起上下平移 2 Hz', { mode: 'shift', dir: 'y', hz: 2 }),
  s('3 Hz、一手離開 0.8 秒', { mode: 'leave' }),
  s('2.5 Hz 偏側 -12°', { hz: 2.5, yaw: -12, seed: 2 }),
  s('3 Hz 偏側 28°、近', { yaw: 28, dist: .5, seed: 3 }),
  s('一起左右平移 3 Hz、偏側 15°', { mode: 'shift', dir: 'x', hz: 3, yaw: 15, seed: 4 }),
  s('一起前後平移 2 Hz', { mode: 'shift', dir: 'z', hz: 2, seed: 5 }),
  s('一起小幅左右晃 2 Hz（±2 cm）', { mode: 'shift', dir: 'x', hz: 2, amp: .02, seed: 6 }),
  s('3 Hz 沿手指方向、沒有木棍', { dir: 'finger', stick: false, seed: 7 }),
];

export const tune2 = [
  s('1 Hz、15 fps 正面', { hz: 1, fps: 15, seed: 21 }),
  s('2 Hz、15 fps 偏側 -15°', { hz: 2, fps: 15, yaw: -15, seed: 22 }),
  s('4 Hz、15 fps 正面', { hz: 4, fps: 15, seed: 23 }),
  s('3.5 Hz 偏側 -25°', { hz: 3.5, yaw: -25, seed: 24 }),
  s('2.5 Hz 俯視 35°、近', { hz: 2.5, pitch: 35, dist: .48, seed: 25 }),
  s('3 Hz 沒有實體木棍', { stick: false, seed: 26 }),
  s('3 Hz 手指較平 40°', { tilt: 40, seed: 27 }),
  s('3 Hz 光線暗', { light: .4, seed: 28 }),
  s('3 Hz 沿手指方向搓', { dir: 'finger', seed: 29 }),
  s('4 Hz 幅度小 2 cm、遠 0.8 m', { hz: 4, amp: .02, dist: .8, seed: 30 }),
  s('靜止合掌、15 fps、偏側', { mode: 'still', fps: 15, yaw: 18, seed: 31 }),
  s('靜止合掌、遠、光線暗', { mode: 'still', dist: .95, light: .5, seed: 32 }),
  s('一起前後平移 1.5 Hz', { mode: 'shift', dir: 'z', hz: 1.5, seed: 33 }),
  s('一起左右平移 3 Hz、俯視', { mode: 'shift', dir: 'x', hz: 3, pitch: 25, seed: 34 }),
  s('3.5 Hz、15 fps、一手離開 0.8 秒', { mode: 'leave', hz: 3.5, fps: 15, seed: 35 }),
];
export const holdout = [
  s('1 Hz、30 fps 偏側 10°', { hz: 1, yaw: 10, seed: 51 }),
  s('2 Hz、30 fps 俯視 18°', { hz: 2, pitch: 18, seed: 52 }),
  s('3 Hz、15 fps 偏側 22°、遠 0.8 m', { fps: 15, yaw: 22, dist: .8, seed: 53 }),
  s('3.3 Hz、30 fps 正面、近 0.45 m', { hz: 3.3, dist: .45, seed: 54 }),
  s('4 Hz、30 fps 偏側 -18°', { hz: 4, yaw: -18, seed: 55 }),
  s('4 Hz、15 fps 俯視 20°、沒有木棍', { hz: 4, fps: 15, pitch: 20, stick: false, seed: 56 }),
  s('3 Hz 鏡頭略低 -12°', { pitch: -12, seed: 57 }),
  s('2.5 Hz 遠 1.05 m、光線暗', { hz: 2.5, dist: 1.05, light: .45, seed: 58 }),
  s('3 Hz 手指 65°、大幅 4 cm、沒有木棍', { tilt: 65, amp: .04, stick: false, seed: 59 }),
  s('3.2 Hz、一手離開 0.8 秒、偏側 10°', { hz: 3.2, mode: 'leave', yaw: 10, seed: 60 }),
  s('靜止合掌、近 0.42 m、沒有木棍', { mode: 'still', dist: .42, stick: false, seed: 61 }),
  s('靜止合掌、15 fps、俯視 25°', { mode: 'still', fps: 15, pitch: 25, seed: 62 }),
  s('一起上下平移 3 Hz、15 fps', { mode: 'shift', dir: 'y', hz: 3, fps: 15, seed: 63 }),
  s('一起左右平移 2.5 Hz、偏側 -20°', { mode: 'shift', dir: 'x', hz: 2.5, yaw: -20, seed: 64 }),
  s('一起前後平移 3 Hz、近 0.45 m', { mode: 'shift', dir: 'z', hz: 3, dist: .45, seed: 65 }),
  s('一起小幅上下晃 3 Hz（±1.5 cm）', { mode: 'shift', dir: 'y', hz: 3, amp: .015, seed: 66 }),
];
const D2 = { hz: 3, fps: 30, sec: 10, tilt: 0, amp: .03, yaw: 0, pitch: 0, dist: .6, mode: 'rub', dir: 'finger', stick: false, light: 1, seed: 1 };
const s2 = (name, o) => ({ ...D2, name, ...o });
export const front = [
 ...[1,2,3,4,5].flatMap(hz=>[30,15].map(fps=>s2(`${hz}Hz ${fps}fps`,{hz,fps,seed:hz*10+fps}))),
 s2('3Hz near .4',{dist:.4}), s2('3Hz far .9',{dist:.9}), s2('3Hz small 1.5cm',{amp:.015}),
 s2('3Hz yaw30',{yaw:30}), s2('3Hz yaw-20',{yaw:-20}), s2('3Hz pitch30',{pitch:30}), s2('3Hz pitch-20',{pitch:-20}), s2('3Hz tilt25',{tilt:25}), s2('3Hz tilt-20',{tilt:-20}),
 s2('3Hz dark',{light:.4}), s2('still',{mode:'still'}), s2('shift z 2Hz',{mode:'shift',dir:'z',hz:2,amp:.04}), s2('shift x 2Hz',{mode:'shift',dir:'x',hz:2,amp:.04}),
];

export const all = { tune, tune2, holdout, front };
