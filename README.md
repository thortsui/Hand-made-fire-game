# 鑽木取火

## 🎮 立即遊玩

### 👉 **[https://thortsui.github.io/Hand-made-fire-game/](https://thortsui.github.io/Hand-made-fire-game/)** 👈

用電腦或手機瀏覽器打開，按「開啟鏡頭」並允許使用鏡頭就能玩。

對著鏡頭搓動雙手，10 秒內把木棍搓到起火的網頁遊戲。電腦和手機瀏覽器都能玩。

## 怎麼玩

1. 按「開啟鏡頭」，允許瀏覽器使用鏡頭。
2. 裝置放穩，雙手舉到鏡頭前，合掌夾住畫面上的木棍。
3. 就位後自動倒數 3、2、1，不用碰螢幕。
4. 雙手前後快搓。一個來回算一下，10 秒內約 30 下會起火；停下來溫度會下降。
5. 起火就成功，會顯示秒數、下數和個人最佳。時間到還沒起火就會下雨，按「重試」再來。

光線亮、手離鏡頭約 40～100 公分、正對鏡頭，最容易偵測。

## 在本機開

需要 Node.js，不用安裝套件、不用建置：

```
node tools/serve.mjs
```

再用瀏覽器開 <http://localhost:8123/>。不能直接點兩下 `index.html`，瀏覽器會擋。
手機要用 `https` 網址才能使用鏡頭，所以手機請直接開上面的線上網址。

瀏覽器需求：支援 WebAssembly SIMD，例如新版 Chrome、Edge、Firefox，或 iOS 16.4 以上的 Safari。第一次開啟約下載 19 MB。

網址參數（測試用）：`?sim=good`、`slow`、`stop`、`lost`、`one` 用模擬的手，不開鏡頭；`?delegate=cpu` 強制用 CPU；`?debug` 開放內部狀態。

## 隱私

- 鏡頭影像只在你的裝置上處理，不錄影、不上傳。
- 最佳紀錄只存在這個瀏覽器的 localStorage。
- 所有檔案都從本站載入。頁面的安全設定（CSP）只准程式和本站連線。

## 程式結構

| 檔案 | 做什麼 |
|---|---|
| `js/config.js` | 難度與所有參數 |
| `js/main.js` | 主流程 |
| `js/camera.js`、`js/detector.js` | 開鏡頭、MediaPipe 偵測（GPU 失敗改用 CPU） |
| `js/pipeline.js` | 一格影像的處理順序 |
| `js/hands.js` | 兩手配對、就位判定 |
| `js/counter.js`、`js/flow.js` | 搓動計數、畫面流動 |
| `js/game.js` | 倒數、溫度、成敗 |
| `js/scene.js`、`js/effects.js`、`js/ui.js` | 木棍木板、粒子、文字面板 |
| `js/sim.js` | 合成的手（測試與模擬模式） |

### 怎麼算「一下」

合掌後，MediaPipe 幾乎都只看得到一隻手，單靠關節座標算不準。所以主要看手部區域的畫面流動：把區域切成 5×5 小格，找出最近一秒的主要運動方向，每次折返算單向一次，兩次算一下。
如果這個運動可以用「整體平移加縮放」解釋，就是兩手一起動，不算搓動。兩隻手都看得清楚時，改用兩手的相對位移。

## 測試

```
npm test                                        # 計數、畫面流動、遊戲規則
TOOLS=… OUT=… node tests/ui.mjs                 # 真瀏覽器：各尺寸、錯誤提示、真模型載入
HAND_GLB=… TOOLS=… OUT=… node tests/hands3d/run.mjs holdout   # 3D 手影像 → 真模型 → 計數
```

後兩項需要在專案外的資料夾（`TOOLS`）安裝 `playwright` 和 `three`；`HAND_GLB` 是右手模型，不附在專案裡。

**真人搓動未測。** 3D 手和真人的膚色、模糊、光線都不同，實際準確度要請人玩過才知道。結果與限制見 `工作日誌/2026-12-28.md`。

## 已知限制

- 鏡頭只有約 15 fps（多半是光線太暗）時，兩手一起快速大幅甩動可能被誤算成搓動。
- 畫面太側（超過約 28°）沒有測過。
- 1 Hz 左右的慢搓，10 下可能少算到 3 下（這個速度本來就不會起火）。
- 搓到一半有一手離開畫面，那段時間和前後各約半秒可能不算。
- 開頭和結尾合計通常少算約 1 下，起火門檻已把這點算進去。

## 第三方授權

MediaPipe Tasks Vision 0.10.35 與 HandLandmarker 模型（Apache-2.0）、Noto Serif TC 字型子集（SIL OFL 1.1）。來源與選用原因見 `vendor/README.md`。

## 修改紀錄（由 Claude 協助修改）

- 2026-12-28：第一版。完成鏡頭偵測、搓動計數、倒數與 10 秒回合、起火與下雨結果、個人最佳、各種鏡頭錯誤提示、電腦與手機版面、單元測試、瀏覽器測試和 3D 手測試。同日上線到 GitHub Pages，已確認 <https://thortsui.github.io/Hand-made-fire-game/> 能開、檔案和本機一致。真人搓動、真手機和 Safari、Firefox 還沒測。
