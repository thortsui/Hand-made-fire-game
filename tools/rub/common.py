# 搓手模型的共用部分：讀資料、模擬手部區域、前處理、網路、計數規則。
# 前處理和計數規則要和 js/rubnet.js 完全一致（tests/rubnet.test.mjs 會逐值比對）。
import glob, json, math, os
import numpy as np, torch, torch.nn as nn, torch.nn.functional as F

SIZE = 64          # 輸入邊長
ROI = 1.6          # 手部區域 = 兩手範圍長邊 × 1.6；資料裡的影像是它的 2 倍範圍
DIFF_GAIN = 4.0

class Clips:
    """讀 gen.mjs 的輸出。影像放在記憶體。"""
    def __init__(s, pattern, limit=None):
        s.items = []
        for f in sorted(glob.glob(pattern)):
            b = np.memmap(f[:-6] + '.bin', np.uint8, 'r')
            for l in open(f):
                try: h = json.loads(l)
                except ValueError: continue
                n, N = h['n'], h['N']; end = h['at'] + n * N * N
                if end > len(b) or n < 20: continue
                h['img'] = b[h['at']:end].reshape(n, N, N); h['lab'] = np.array(h['lab'], np.float32); h['kind'] = h['spec']['kind']; s.items.append(h)
                if limit and len(s.items) >= limit: break
    def __len__(s): return len(s.items)

def follow(box, rng, jitter):
    """模擬遊戲裡的手部區域：平常不動，手離中心太遠或大小差太多才重新對準。回傳每格 (x, y, 邊長, 是否剛移動)。"""
    n = len(box); out = np.zeros((n, 4), np.float32); cur = None; bias = rng.normal(0, .09 * jitter, 2) if rng else np.zeros(2); sb = math.exp(rng.uniform(-.3, .3) * jitter) if rng else 1
    for i in range(n):
        x, y, w, h = box[i]
        if w > 0:
            s = ROI * max(w, h) * sb; tx, ty = x + bias[0] * s, y + bias[1] * s
            if rng is not None and jitter: q = rng.normal(0, .03, 2); tx += q[0] * s; ty += q[1] * s
            if cur is None or math.hypot(tx - cur[0], ty - cur[1]) > .16 * cur[2] or abs(math.log(s / cur[2])) > .28: cur = [tx, ty, s]; out[i, 3] = 1
        if cur is None: cur = [.5, .5, .5]; out[i, 3] = 1
        out[i, :3] = cur
    return out

def crop(img, roi, rot=None, over=2):
    """img [n,N,N] 0～255、roi [n,4] → [n,SIZE,SIZE]。每個輸出像素取 2×2 點平均（over=1 只取一點，訓練時較快）。"""
    n, N, _ = img.shape; M = SIZE * over
    g = (torch.arange(M, device=img.device) + .5) / M - .5
    gy, gx = torch.meshgrid(g, g, indexing='ij')
    if rot is not None: c, s = torch.cos(rot)[:, None, None], torch.sin(rot)[:, None, None]; gx, gy = gx * c - gy * s, gx * s + gy * c
    else: gx, gy = gx[None], gy[None]
    x = roi[:, 0, None, None] + gx * roi[:, 2, None, None]; y = roi[:, 1, None, None] + gy * roi[:, 2, None, None]
    o = F.grid_sample(img[:, None], torch.stack([x * 2 - 1, y * 2 - 1], -1), align_corners=False, padding_mode='zeros')
    return (F.avg_pool2d(o, over) if over > 1 else o)[:, 0]

def prepare(x, moved, dt):
    """x [B,T,S,S] 灰階 0～255 → 網路輸入 [B,T,2,S,S] 與 [B,T,2]（間隔、是否中斷）"""
    m = x.mean((-1, -2), keepdim=True); sd = x.std((-1, -2), keepdim=True, unbiased=False) + 8
    d = torch.zeros_like(x); d[:, 1:] = x[:, 1:] - x[:, :-1]; d = d - d.mean((-1, -2), keepdim=True)
    cut = moved > .5; d = torch.where(cut[..., None, None], torch.zeros_like(d), d)
    im = torch.stack([(x - m) / sd, (d / sd * DIFF_GAIN).clamp(-4, 4)], 2)
    return im, torch.stack([torch.log(dt.clamp(.008, .25) / .0333), cut.float()], -1)

class RubNet(nn.Module):
    """逐格卷積 → GRU → 正在搓的機率、相位、每秒幾個來回"""
    def __init__(s, ch=(12, 24, 32, 48), emb=64, hid=64):
        super().__init__(); s.cfg = dict(ch=ch, emb=emb, hid=hid); a = 2; L = []
        for i, c in enumerate(ch): L += [nn.Conv2d(a, c, 5 if i == 0 else 3, 2, 2 if i == 0 else 1, bias=False), nn.BatchNorm2d(c), nn.ReLU()]; a = c
        s.enc = nn.Sequential(*L); k = SIZE >> len(ch); s.fc = nn.Linear(a * k * k, emb); s.drop = nn.Dropout(.1); s.gru = nn.GRU(emb + 2, hid, batch_first=True); s.head = nn.Linear(hid, 5)
    def forward(s, im, extra, h=None):
        B, T = im.shape[:2]; f = s.enc(im.flatten(0, 1).to(memory_format=torch.channels_last)); f = torch.relu(s.fc(f.reshape(B * T, -1))).view(B, T, -1)
        o, h = s.gru(torch.cat([s.drop(f), extra], -1), h); o = s.head(s.drop(o))
        return dict(rub=o[..., 0], phase=o[..., 1:3], rate=F.softplus(o[..., 3]) * 2, vel=o[..., 4]), h

# 計數規則。真人影像上「正在搓的機率」常偏低，但相位仍跟得很準，所以所以相位照著速度穩定前進（一致程度高）或機率高，有一個成立就算在搓
DEC = dict(on=.70, off=.50, trust=.30, tau=.20, sure=.70, keep=.50, back=.05, gain=.35, minRate=.3)
def decode(p, ph, rate, dt, D=DEC):
    """逐格輸出 → 累計來回數；和 js/rubnet.js 的 PhaseCounter 相同。輸入 [T] 或 [T,B]"""
    p, rate, dt = [np.asarray(v, np.float64) for v in (p, rate, dt)]; ph = np.asarray(ph, np.float64); sn, cs = ph[..., 0], ph[..., 1]
    z = np.zeros(p.shape[1:]); total, phase, u, v, psn, pcs, on = z.copy(), z.copy(), z.copy(), z.copy(), z.copy(), z.copy(), z > 0; out = np.zeros(p.shape)
    for t in range(len(p)):
        w = 2 * math.pi * rate[t] * dt[t]; c, s = np.cos(w), np.sin(w); m = np.hypot(psn, pcs) + .05; ec, es = (pcs * c - psn * s) / m, (psn * c + pcs * s) / m      # 上一格的相位照速度往前推，應該在哪裡
        a = 1 - np.exp(-dt[t] / D['tau']); u = u + (cs[t] * ec + sn[t] * es - u) * a; v = v + (sn[t] * ec - cs[t] * es - v) * a; psn, pcs = sn[t], cs[t]
        q = np.clip(p[t], .0067, .9933); score = np.hypot(u, v) + D['trust'] * np.log(q / (1 - q)) / 5
        th = np.arctan2(sn[t], cs[t]) / (2 * math.pi); r = np.where(rate[t] > D['minRate'], rate[t], 0); adv = r * dt[t]; e = th - (phase + adv); e = e - np.floor(e + .5)
        run = np.maximum(0, adv + D['gain'] * np.minimum(1, np.hypot(sn[t], cs[t])) * e); start = ~on & ((score > D['on']) | (p[t] > D['sure']))
        step = np.where(on, run, np.where(start, r * D['back'], 0)); phase = np.where(on, phase + run, np.where(start, th, phase)); on = (on & ((score >= D['off']) | (p[t] >= D['keep']))) | start; total = total + step; out[t] = total
    return out

class HandsNet(nn.Module):
    """整個畫面 → 合掌的手在哪裡、多大。每 8 像素一格：分數、中心偏移 x y、log(長邊/畫面長邊)"""
    def __init__(s, ch=(10, 20, 32, 40, 40, 40)):
        super().__init__(); s.cfg = dict(ch=ch); a = 3; L = []
        for i, c in enumerate(ch): st = 2 if i < 3 else 1; L += [nn.Conv2d(a, c, 5 if i == 0 else 3, st, 2 if i == 0 else 1, bias=False), nn.BatchNorm2d(c), nn.ReLU()]; a = c
        s.enc = nn.Sequential(*L); s.head = nn.Conv2d(a, 4, 1)
    def forward(s, x): return s.head(s.enc(x))
