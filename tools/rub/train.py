# 訓練搓手模型：python tools/rub/train.py --data '/w/data/a/train-*.jsonl' --out /w/runs/a1 --iters 30000
import argparse, json, math, os, random, threading, queue, time
import numpy as np, torch, torch.nn.functional as F
from common import *
A = argparse.ArgumentParser(); A.add_argument('--data', nargs='+', required=True); A.add_argument('--tune', default='/w/data/a/tune-*.jsonl'); A.add_argument('--out', required=True); A.add_argument('--iters', type=int, default=30000)
A.add_argument('--bs', type=int, default=48); A.add_argument('--T', type=int, default=90); A.add_argument('--lr', type=float, default=2e-3); A.add_argument('--ch', default='12,24,32,48'); A.add_argument('--hid', type=int, default=64); A.add_argument('--init'); A = A.parse_args()
os.makedirs(A.out, exist_ok=True); dev = 'cuda'; torch.manual_seed(1)
tr = Clips(A.data[0]); [tr.items.extend(Clips(d).items) for d in A.data[1:]]; tu = Clips(A.tune); print('訓練', len(tr), '調參', len(tu), flush=True)
# 影像全部放進（共用）顯示記憶體，取樣只傳索引
N0 = tr.items[0]['N']; E = 12; N = N0 - 2 * E; off = np.cumsum([0] + [h['n'] for h in tr.items]); BIG = torch.empty((off[-1], N, N), dtype=torch.uint8, device=dev)
for h, o in zip(tr.items, off): h['off'] = o; BIG[o:o + h['n']] = torch.from_numpy(np.array(h['img'][:, E:-E, E:-E])).to(dev); h['img'] = None; h['lab'][:, 5:7] = (h['lab'][:, 5:7] * N0 - E) / N; h['lab'][:, 7:9] *= N0 / N     # 外緣用不到，裁掉省記憶體
print('影格', off[-1], f'{BIG.numel() / 1e9:.0f} GB', flush=True)
def sample(rng):
    h = tr.items[rng.integers(len(tr))]; n = h['n']; keep = np.arange(n); sp = h['spec']
    if sp['fps'] >= 50 and rng.random() < .5: keep = keep[::2]
    if sp['fps'] >= 19 and rng.random() < .25: keep = keep[::(3 if len(keep) >= 2.5 * h['lab'][-1, 0] * 10 * 1.1 and rng.random() < .4 else 2)]      # 光線暗或裝置慢時只有 10～15 fps
    if rng.random() < .3: keep = keep[rng.random(len(keep)) > rng.uniform(0, .2)]
    a = rng.integers(0, max(1, len(keep) - A.T)); keep = keep[a:a + A.T]
    lab = h['lab'][keep]; img = keep + h['off']; roi = follow(lab[:, 5:9], rng, 1.)
    if rng.random() < .15:   # 重複影格（鏡頭送同一張兩次）
        for i in range(1, len(img)):
            if rng.random() < .12: img[i] = img[i - 1]
    if rng.random() < .08:   # 畫面完全不動（強力降噪、鏡頭卡住）：從某一格起凍結，不算搓動
        k = int(rng.integers(0, max(1, len(img) - 20))) if rng.random() < .6 else 0; img[k:] = img[k]; lab = lab.copy(); lab[k:, 2] = 0
    dt = np.diff(lab[:, 0], prepend=lab[0, 0] - 1 / sp['fps']); dt = dt + rng.normal(0, .002, len(dt))
    m = A.T - len(img)
    if m: pad = lambda x: np.concatenate([x, np.repeat(x[-1:], m, 0)]); img, lab, roi, dt = map(pad, (img, lab, roi, dt))
    w = np.ones(A.T, np.float32); w[len(keep):] = 0; roi[0, 3] = 1
    return img, lab, roi, dt.astype(np.float32), w
Q = queue.Queue(32)
def work(k):
    rng = np.random.default_rng(1000 + k)
    while True: Q.put([torch.from_numpy(np.stack(z)) for z in zip(*[sample(rng) for _ in range(A.bs)])])
[threading.Thread(target=work, args=(k,), daemon=True).start() for k in range(6)]

def augment(img, roi):
    B, T = img.shape[:2]; r = lambda lo, hi, *s: torch.rand(B, *s, device=dev) * (hi - lo) + lo; on = lambda p: (torch.rand(B, 1, 1, 1, device=dev) < p).float()
    rot = r(-.22, .22)[:, None].expand(B, T).reshape(-1); x = crop(img.flatten(0, 1).float(), roi.flatten(0, 1), rot, 1).view(B, T, SIZE, SIZE)
    x = 255 * (x.clamp(0, 255) / 255 + 1e-4) ** torch.exp(r(-.5, .5, 1, 1, 1)); x = (x - 128) * r(.5, 1.25, 1, 1, 1) + 128 + r(-45, 45, 1, 1, 1)
    fl = on(.15) * r(0, 6, 1, 1, 1) * torch.sin(torch.arange(T, device=dev)[None, :, None, None] * r(.3, 3, 1, 1, 1)); x = x + fl     # 閃爍、自動曝光
    g = (on(.25) * r(.1, .5, 1, 1, 1))                                                                                          # 降噪造成的殘影
    if g.max() > 0:
        y = [x[:, 0]]
        for t in range(1, T): y.append(x[:, t] * (1 - g[:, 0]) + y[-1] * g[:, 0])
        x = torch.stack(y, 1)
    k = on(.3); x = k * F.avg_pool2d(x, 3, 1, 1) + (1 - k) * x
    k = on(.25) * r(.3, 1.5, 1, 1, 1); x = x + k * (x - F.avg_pool2d(x, 3, 1, 1))                                              # 鏡頭的銳化
    q = F.interpolate(torch.randn(B, 1, 4, 4, device=dev), SIZE, mode='bicubic', align_corners=False); x = x * torch.exp(on(.5) * r(.1, .45, 1, 1, 1) * q)      # 不均勻的光
    k = (on(.12) > 0).expand(B, 1, SIZE, SIZE) & (F.interpolate(torch.randn(B, 1, 5, 5, device=dev), SIZE, mode='bicubic', align_corners=False) > 1.1); x = torch.where(k, r(0, 255, 1, 1, 1).expand_as(x), x)   # 局部遮擋
    x = x + torch.randn_like(x) * on(.6) * r(.5, 7, 1, 1, 1)
    q = on(.3) * r(1, 7, 1, 1, 1) + 1; x = torch.round(x / q) * q
    if random.random() < .15: s = random.randint(4, 14); x[..., :s] = 119                                                       # 手靠近畫面邊緣
    return x.clamp(0, 255)

net = RubNet(tuple(map(int, A.ch.split(','))), hid=A.hid).to(dev)
if A.init: net.load_state_dict(torch.load(A.init)['sd'])
opt = torch.optim.AdamW(net.parameters(), A.lr, weight_decay=.01); sch = torch.optim.lr_scheduler.OneCycleLR(opt, A.lr, A.iters, pct_start=.05)
def losses(img, lab, roi, dt, w, aug=True):
    flip = torch.rand(len(img), device=dev) < .5
    x = augment(img, roi); x = torch.where(flip[:, None, None, None], x.flip(-1), x)
    im, ex = prepare(x, roi[..., 3], dt); o, _ = net(im, ex); ph = lab[..., 1] + flip[:, None] * .5; env = lab[..., 2]; hz = lab[..., 3]
    w = w.clone(); w[:, :4] = 0; a = w * env; warm = torch.arange(w.shape[1], device=dev) >= 10; b = a * warm
    L = lambda v, k: (v * k).sum() / (k.sum() + 1)
    lr = L(F.binary_cross_entropy_with_logits(o['rub'], (env > .5).float(), reduction='none'), w * ((env < .1) | (env > .6)))
    tg = torch.stack([torch.sin(2 * math.pi * ph), torch.cos(2 * math.pi * ph)], -1); lp = L(((o['phase'] - tg) ** 2).sum(-1), b)
    lf = L(F.smooth_l1_loss(o['rate'], hz, reduction='none', beta=.3) / (.7 + hz), b); lv = L(F.smooth_l1_loss(o['vel'], tg[..., 1], reduction='none'), b)
    return lr + lp + 1.5 * lf + .2 * lv, (lr, lp, lf)

@torch.no_grad()
def predict(h):
    lab = h['lab']; roi = follow(lab[:, 5:9], None, 0); roi[0, 3] = 1; x = crop(torch.from_numpy(np.asarray(h['img'])).to(dev).float(), torch.from_numpy(roi).to(dev))[None]
    dt = np.diff(lab[:, 0], prepend=lab[0, 0] - .033).astype(np.float32); im, ex = prepare(x, torch.from_numpy(roi[None, :, 3]).to(dev), torch.from_numpy(dt[None]).to(dev)); o, _ = net(im, ex)
    return torch.sigmoid(o['rub'][0]).cpu().numpy(), o['phase'][0].cpu().numpy(), o['rate'][0].cpu().numpy(), dt
def evaluate(save=False):
    net.eval(); R = {}
    for h in tu.items:
        p, ph, r, dt = predict(h); c = decode(p, ph, r, dt)[-1]; lab = h['lab']; sec = lab[-1, 0] - lab[0, 0]; true = lab[-1, 1] - lab[0, 1]
        s = h['spec']; k = h['kind'] if h['kind'] != 'rub' else ('正面' if abs(s['tilt']) < 36 else '朝上') + ('慢' if s['hz'] < 2 else ''); R.setdefault(k, []).append((c - true) * 10 / sec)
    net.train(); return {k: (len(v), round(float(np.mean(np.abs(v))), 2), round(float(np.mean(v)), 2), round(float(np.mean(np.abs(v) <= 2)), 3), round(float(np.quantile(np.abs(v), .9)), 1)) for k, v in sorted(R.items())}
t0 = time.time(); run = np.zeros(3); beat = [time.time()]; first = 1; full = A.out + '/full.pt'
if os.path.exists(full): q = torch.load(full, weights_only=False); net.load_state_dict(q['sd']); opt.load_state_dict(q['opt']); sch.load_state_dict(q['sch']); first = q['it'] + 1; print('接續', first, flush=True)
def watch():      # GPU 偶爾會卡住不回應：3 分鐘沒進度就結束，由外層重新啟動、從存檔接續
    while True:
        time.sleep(10)
        if time.time() - beat[0] > 180: print('卡住，結束', flush=True); os._exit(3)
threading.Thread(target=watch, daemon=True).start()
for it in range(first, A.iters + 1):
    beat[0] = time.time()
    b = [z.to(dev, non_blocking=True) for z in Q.get()]; b[0] = BIG[b[0].flatten()].view(A.bs, A.T, N, N)
    with torch.autocast('cuda', torch.bfloat16): loss, parts = losses(*b)
    opt.zero_grad(); loss.backward(); torch.nn.utils.clip_grad_norm_(net.parameters(), 1.); opt.step(); sch.step(); run += [float(z.detach()) for z in parts] if it % 10 == 0 else 0
    if it % 1000 == 0: print(it, (run / 100).round(4), f'{time.time() - t0:.0f}s', flush=True); run[:] = 0; torch.save({'sd': net.state_dict(), 'opt': opt.state_dict(), 'sch': sch.state_dict(), 'it': it}, full)
    if it % 5000 == 0 or it == A.iters: print(json.dumps(evaluate(), ensure_ascii=False), flush=True); torch.save({'sd': net.state_dict(), 'cfg': net.cfg}, A.out + '/last.pt')
