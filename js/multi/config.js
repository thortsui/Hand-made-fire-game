// 多人模式的所有數值。位置用「樹幹長度」當單位：最左邊 0、最右邊 1。時間沒寫的是秒，NET 裡是毫秒。

export const VERSION = 'fire-1';    // 規則或傳輸格式有改就要換，新舊版才不會混在一起玩

export const RULE = {
  time: 45,                 // 一局幾秒，時間到木頭燒光
  countdown: 3,
  minPlayers: 2, maxPlayers: 8,

  // —— 溫度場 ——
  cells: 64,                // 樹幹切成幾格（格點是 cells + 1 個）
  ambient: 25, maxTemp: 800,
  heatRadius: .5,           // 熱傳到多遠。0.5＝在正中央鑽，邊緣剛好是樹幹兩端
  halfAt: 2 / 3,            // 在半徑的幾分之幾，升溫是中心的一半
  heatPerStroke: 2.8,       // 每個「單向」讓鑽的那一點升溫幾度
  crowdHeat: .3,            // 人越多熱源越多，每多一人就把每下的熱除以 1 + 這個值，免得很快全部到上限
  cool: .07,                // 每秒散掉多少比例的升溫（約 10 秒剩一半）

  // —— 火 ——
  speedTau: .4,             // 搓動速度的平滑時間；停手約 1 秒火就小很多
  refRise: 400, refHz: 5,   // 升溫 400 度、每秒 5 個來回 ＝ 火力 100
  heatPow: .35, speedPow: 1.5,  // 火力＝升溫^heatPow × 速度^speedPow。速度的次方大＝搓得快比站在熱的地方重要；兩個都是 1 就一樣重要
  maxHz: 8,                 // 超過這個速度的次數不算（手做不到，可能是誤判或亂送資料）
  burst: 8,                 // 網路卡住後，一次最多補算幾個單向
  finalAvg: 1,              // 勝負看最後幾秒的平均火力

  // —— 移動和推擠 ——
  width: .1,                // 每人占的寬度
  speed: .7,                // 每秒最多移動多少
  follow: 8,                // 追手的靈敏度
  pushBase: 1, pushPerHz: .5,   // 推力 ＝ 1 + 0.5 × 每秒來回數
  pushAway: .35,            // 離線的人推力很小，不會變成路障
  edge: .02, lean: .35,     // 手已經在最邊邊還想往外：慢慢滑過去的速度
};

export const STEER = {      // 手在鏡頭裡的位置 → 樹幹上的位置
  reach: .28,               // 從畫面中間往左右各多少（畫面寬度的比例）就走完整根樹幹
  minReach: .16,            // 手離鏡頭很近時，至少保留這麼多
  smooth: .09,              // 平滑時間
  dead: .008,               // 小於這個的晃動不理會（樹幹長度）
  keep: 600,                // 看不到手多久之後，才當作手離開（毫秒）
  // 左右甩得非常快時，搓動不算。單位：每秒移動幾個手長。量過（tests/multi-slide）：單純橫移本來就算 0 下，所以只擋很誇張的速度，免得邊搓邊移被少算
  slideWindow: 260, slideOk: 5, slideMax: 9, slideHold: 200,
};

// 多人模式要一直知道手在哪裡，所以找手比單人頻繁（單人是 350）
export const SPOT_EVERY = 130;

export const NET = {
  proto: 1, prefix: 'thortsui-makefire-',
  snap: 66, input: 66, ping: 1000, tick: 100,   // 快照、輸入、心跳、內部檢查的間隔
  quiet: 4000,              // 多久沒消息算離開
  grace: 12000,             // 等候室裡，斷線的人保留多久
  hold: 6000, choose: 2500, // 換房主：總共停 6 秒，第 2.5 秒公布接手的人
  giveUp: 40000,            // 換房主最久等多久
  hidden: 2500,             // 房主切到背景多久就主動交棒
  dial: 9000, candDial: 3500, hello: 6000, pending: 16,
  // 訪客資料上限：每秒幾則、一次最多幾則、壞幾則就請出去
  guest: { msg: 1024, cast: 16, rate: 20, burst: 50, castRate: 30, castBurst: 60, strikes: 20, flood: 200 },
};
