# 搓手判斷模型：產生資料、訓練、匯出

成品是 `models/rub.bin`（兩個小網路，半精度權重），推論程式是 `js/rubnet.js`。玩遊戲不需要這個資料夾。

## 流程

| 步驟 | 檔案 | 做什麼 |
|---|---|---|
| 1 | `stage.js`、`preview.*` | 3D 場景：兩手合掌、前臂、身體、背景、光線、鏡頭雜訊和模糊；外觀和動作由種子決定 |
| 2 | `gen.*` | 渲染成影像檔，附上真正的位移、手的位置 |
| 3 | `train.py` | 訓練「看動作」的網路 |
| 4 | `train_det.py` | 訓練「找手」的網路 |
| 5 | `export.py` | 合成一個模型檔，並產生 `tests/rubnet.gold.json` 給 JavaScript 比對 |
| 對照 | `classic.py`、`evalrub.py` | 不用神經網路的做法；逐段看誤差 |

```
GAME=. HANDS=<放兩個手模型的資料夾> TOOLS=<有 playwright、three 的資料夾> BG=<背景照片> \
  node tools/rub/gen.mjs <資料夾> train 1000000 4000 6
python tools/rub/train.py --data '<資料夾>/train-*.jsonl' --tune '<資料夾>/tune-*.jsonl' --out runs/rub --ch 16,32,48,64 --hid 96
python tools/rub/train_det.py --data '<資料夾>/train-*.jsonl' --tune '<資料夾>/tune-*.jsonl' --bg <背景照片> --out runs/find
python tools/rub/export.py runs/rub/last.pt runs/find/last.pt models/rub.bin tests/rubnet.gold.json
```

`js/rubnet.js` 的前處理和計數規則要和 `common.py` 一致，改了任何一邊都要重跑 `export.py` 和 `npm test`。

## 資料來源

- **手**：使用者自己另一個專案的 3D 手模型（寫實、動漫兩種），不附在這裡。
- **背景照片**：約 730 張，CC0 或公有領域，來自 Wikimedia Commons 和 Openverse。只當 3D 場景的背景，照片本身不附在這裡，模型檔也不含照片。
- 調參和最後驗證的背景照片放在 `BG/tune`、`BG/final`，和訓練用的不重複。
- 沒有用任何使用者的照片或影片。真人影片只拿來檢查，沒有用來訓練，見 `工作日誌/2026-12-28.md`。
