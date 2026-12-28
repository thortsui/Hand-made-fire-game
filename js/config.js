// 遊戲參數集中在這裡，要調難度只改這個檔。

export const GAME = {
  roundMs: 10_000,          // 一回合 10 秒
  countdownMs: 3_000,       // 倒數 3、2、1
  // 溫度 0～1，到 1 就起火。每個「單向」加 1/58，
  // 也就是連續搓約 29～30 個來回會起火（峰谷判定在最後會晚半拍，所以略小於 60）。
  heatPerHalfStroke: 1 / 58,
  idleGraceMs: 450,         // 超過這麼久沒有新的單向動作，就算停下來
  coolPerSecond: 0.16,      // 停下來時每秒降溫
  rainCoolPerSecond: 0.45,  // 失敗下雨時，畫面上的降溫速度
  countdownLostMs: 900,     // 倒數時手離開這麼久，就回到等待
  minTempC: 25,             // 畫面上顯示的溫度範圍（只是顯示用）
  maxTempC: 400,
};

export const READY = {
  twoHandsMs: 500,          // 兩手靠近，維持多久算就位
  oneHandRecentMs: 650,     // 剛看過兩隻手，現在合掌只剩一隻
  oneHandMs: 1_200,         // 從頭到尾只看到一隻（合掌被看成一隻）
  spotMs: 700,              // 找到合掌的手（指尖朝鏡頭也算），維持多久算就位
  spotScore: .6,
  gapMs: 300,               // 容許中斷
  maxDistance: 1.25,        // 兩手中心距離，單位是手的大小
  minSize: 0.10,            // 手太小（離太遠）不算，單位是畫面高度
};

// 找合掌的手（js/rubnet.js 的 HandsFinder）
export const SPOT = {
  waitEveryMs: 90,          // 等待就位時，多久找一次
  playEveryMs: 350,         // 倒數和遊戲中，多久找一次
  minScore: .5,             // 分數低於這個就當作沒找到
  movingScore: .3,          // 有在動的話，門檻可以低一點
  keepMs: 450,              // 找到後，多久內還算看得到
};

// 只給模擬模式（?sim=）用：依關節座標計數。真的鏡頭用 js/rubnet.js 的模型和 COUNT_RULE。
export const COUNTER = {
  minHalfMs: 50,            // 單向最短時間；要小於 15 fps 的一格（67 ms），5 Hz 才追得到
  windowMs: 1_000,          // 估計方向和振幅用的時間窗
  gapMs: 450,               // 中斷超過這麼久，重新找起點（次數不歸零）
  relThreshold: 0.36,       // 遲滯門檻：最近振幅的比例
  minTwo: 0.13,             // 遲滯門檻下限（單位：手的大小）
  minOne: 0.16,
  jump: 1.2,                // 一格之間跳這麼多，視為配對錯誤
};
