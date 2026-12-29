# 第三方檔案

| 檔案 | 來源 | 授權 |
|---|---|---|
| `mediapipe/vision_bundle.mjs`、`mediapipe/wasm/*` | npm `@mediapipe/tasks-vision` **0.10.35**，未修改 | Apache-2.0（`mediapipe/LICENSE`） |
| `mediapipe/hand_landmarker.task` | Google 官方模型 HandLandmarker (full) float16 版本 1：<https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task><br>SHA-256 `fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1` | Apache-2.0（依[模型頁](https://huggingface.co/litert-community/MediaPipe-HandLandmarker-Full)） |
| `fonts/NotoSerifTC-Black-subset.woff2` | Google Fonts 的 Noto Serif TC（900），只留標題用到的字 | SIL OFL 1.1（`fonts/OFL.txt`） |
| `fonts/NotoSerifTC-Black-multi.woff2` | 同上，多人頁標題和數字用到的字 | SIL OFL 1.1（`fonts/OFL.txt`） |
| `peerjs.min.js` | npm `peerjs` **1.5.5**，未修改（和 Sheep year game 同一份）；只有多人頁會載入 | MIT（`peerjs-LICENSE.txt`） |

## 為什麼不是最新的 MediaPipe

2026-12-28 查到的最新版是 1.5.0。實際看過套件內容：1.0.0 起會把使用統計送到 `odml.pa.googleapis.com`
（[官方隱私說明](https://developers.google.com/edge/mediapipe/solutions/privacy)也寫會傳送效能與使用統計，沒有提到關閉方法）。
0.10.35 是最後一個沒有這段程式的正式版，手部模型相同，所以用這一版。升級前要先重新檢查這一點。

標題用的字有增減時，要重新產生字型子集，否則新字會改用系統字型。
