# 訓練「合掌的手在哪裡」：python tools/rub/train_det.py --data '/w/data/a/train-*.jsonl' --out /w/runs/d1
import argparse, json, math, os, glob, random, time
import numpy as np, torch, torch.nn.functional as F
from common import *
A = argparse.ArgumentParser(); A.add_argument('--data', nargs='+', required=True); A.add_argument('--tune', default='/w/data/a/tune-*.jsonl'); A.add_argument('--out', required=True); A.add_argument('--iters', type=int, default=20000); A.add_argument('--bs', type=int, default=128); A.add_argument('--bg', default='/w/bg'); A.add_argument('--hagrid', default='/w/data/hagrid'); A = A.parse_args(); os.makedirs(A.out, exist_ok=True); dev = 'cuda'
def frames(p):
    X, Y = [], []
    for f in sorted(glob.glob(p)):
        b = np.memmap(f[:-6] + '.bin', np.uint8, 'r')
        for l in open(f):
            try: h = json.loads(l)
            except ValueError: continue
            at = h['at'] + h['n'] * h['N'] ** 2; k = h['spec']['kind']
            for d in h['dl']:
                W, H = d['W'], d['H']; n = W * H * 3
                if at + n > len(b): break
                q = np.zeros((192, 192, 3), np.uint8); q[:H, :W] = b[at:at + n].reshape(H, W, 3); at += n; X.append(q); g = H / 192
                state = 1 if d['both'] and d['box'] else -1 if k in ('clap', 'enter') or (k == 'rub' and not d['both']) else 0
                Y.append([state] + ([d['box'][0] * g, d['box'][1] * g, max(d['box'][2:]) * g] if d['box'] else [0, 0, 0]) + [W / 192, H / 192])
    return torch.from_numpy(np.stack(X)), torch.tensor(Y)
P = [frames(p) for p in A.data]; X, Y = torch.cat([p[0] for p in P]), torch.cat([p[1] for p in P]); Xt, Yt = frames(A.tune); print(X.shape, Xt.shape, flush=True); X, Y = X.to(dev), Y.to(dev)
# 沒有手的背景照片：每批有四分之一是它的隨機裁切，避免把背景的東西當成手
import cv2
N0 = len(X); Z = []
for f in sorted(glob.glob(A.bg + '/*.jpg')):
    im = cv2.imread(f)
    if im is None: continue
    im = im[..., ::-1]; h, w = im.shape[:2]; k = 288 / min(h, w); im = cv2.resize(im, None, fx=k, fy=k, interpolation=cv2.INTER_AREA) if k < 1 else im; h, w = im.shape[:2]
    for _ in range(12):
        s = int(min(h, w) * random.uniform(.45, 1)); a, b = random.randint(0, h - s), random.randint(0, w - s); Z.append(cv2.resize(im[a:a + s, b:b + s], (192, 192), interpolation=cv2.INTER_AREA))
print('背景裁切', len(Z), flush=True); X = torch.cat([X, torch.from_numpy(np.stack(Z)).to(dev)]); Y = torch.cat([Y, torch.tensor([[0., 0, 0, 0, 1, 1]], device=dev).expand(len(Z), 6)])
net = HandsNet().to(dev); opt = torch.optim.AdamW(net.parameters(), 3e-3, weight_decay=.02); sch = torch.optim.lr_scheduler.OneCycleLR(opt, 3e-3, A.iters, pct_start=.05)
G = DET // 8; cy, cx = torch.meshgrid((torch.arange(G, device=dev) + .5) / G, (torch.arange(G, device=dev) + .5) / G, indexing='ij')
def norm(x): return (x / 255 - .5) * 4
def batch():
    i = torch.randint(N0, (A.bs,), device=dev); i[:A.bs // 4] = torch.randint(N0, len(X), (A.bs // 4,), device=dev); x = X[i].permute(0, 3, 1, 2).float(); y = Y[i]; B = A.bs; r = lambda lo, hi, *s: torch.rand(B, *s, device=dev) * (hi - lo) + lo
    s = torch.exp(r(-.7, .35)); sx = s * torch.exp(r(-.08, .08)); sy = s; fl = torch.where(torch.rand(B, device=dev) < .5, -1., 1.)     # 取樣範圍 = s 倍畫面
    has = (y[:, 0] != 0).float(); ox = torch.where(has > 0, y[:, 1] + r(-.42, .42) * s, r(.2, .8)); oy = torch.where(has > 0, y[:, 2] + r(-.42, .42) * s, r(.2, .8))
    ox = (ox).clamp(.1, .9); oy = oy.clamp(.1, .9); g = (torch.arange(DET, device=dev) + .5) / DET - .5
    gx = ox[:, None, None] + g[None, None] * (sx * fl)[:, None, None]; gy = oy[:, None, None] + g[None, :, None] * sy[:, None, None]
    grid = torch.stack([(gx * 2 - 1).expand(B, DET, DET), (gy * 2 - 1).expand(B, DET, DET)], -1); x = F.grid_sample(x, grid, align_corners=False)
    bx = (y[:, 1] - ox) / (sx * fl) + .5; by = (y[:, 2] - oy) / sy + .5; bs = y[:, 3] / s
    m = x.mean((1, 2, 3), keepdim=True); x = 255 * ((x / 255).clamp(0, 1) + 1e-4) ** torch.exp(r(-.5, .5, 1, 1, 1)); x = (x - 128) * r(.6, 1.3, 1, 1, 1) + 128 + r(-35, 35, 1, 1, 1); x = x * torch.exp(r(-.16, .16, 3, 1, 1)); gr = x.mean(1, keepdim=True); c = r(.0, 1.4, 1, 1, 1); x = gr + (x - gr) * c
    k = (torch.rand(B, 1, 1, 1, device=dev) < .3).float(); x = k * F.avg_pool2d(x, 3, 1, 1) + (1 - k) * x; x = x + torch.randn_like(x) * r(0, 10, 1, 1, 1)
    st = y[:, 0].clone(); out = (bx < .02) | (bx > .98) | (by < .02) | (by > .98); st[(st == 1) & out] = -1
    return norm(x.clamp(0, 255)), st, bx, by, bs
def loss(o, st, bx, by, bs):
    d = torch.sqrt((cx[None] - bx[:, None, None]) ** 2 + (cy[None] - by[:, None, None]) ** 2) / bs.clamp(.05)[:, None, None]
    pos = (st == 1)[:, None, None] & ((d < .28) | (d == d.amin((1, 2), keepdim=True))); ign = ((st == 1)[:, None, None] & (d < .75) & ~pos) | (st == -1)[:, None, None]
    p = o[:, 0]; ce = F.binary_cross_entropy_with_logits(p, pos.float(), reduction='none'); pt = torch.where(pos, torch.sigmoid(p), 1 - torch.sigmoid(p)); f = ((1 - pt) ** 2 * ce * (~ign)).sum() / (pos.sum() + 8)
    q = pos.float(); n = q.sum() + 1; l = (F.smooth_l1_loss(o[:, 1], (bx[:, None, None] - cx) * 8, reduction='none') + F.smooth_l1_loss(o[:, 2], (by[:, None, None] - cy) * 8, reduction='none') + 2 * F.smooth_l1_loss(o[:, 3], torch.log(bs.clamp(.02))[:, None, None].expand_as(p), reduction='none')) * q
    return f + l.sum() / n
def best(x):
    o = net(norm(x)); B, _, h, w = o.shape; k = o[:, 0].flatten(1).argmax(1); g = o.flatten(2)[torch.arange(B), :, k]; return torch.sigmoid(g[:, 0]), ((k % w) + .5) / w + g[:, 1] / 8, (torch.div(k, w, rounding_mode='floor') + .5) / h + g[:, 2] / 8, torch.exp(g[:, 3])
@torch.no_grad()
def evaluate():
    net.eval(); x = F.interpolate(Xt.permute(0, 3, 1, 2).float().to(dev), DET, mode='area'); P, bx, by, bs = [torch.cat(z).cpu() for z in zip(*[best(q) for q in x.split(256)])]; y = Yt; pos, neg = y[:, 0] == 1, y[:, 0] == 0; e = torch.hypot(bx - y[:, 1], by - y[:, 2]) / y[:, 3]; R = {}
    for th in (.3, .5, .7): R[f'找到@{th}'] = round(((P > th) & (e < .35))[pos].float().mean().item(), 3); R[f'誤報@{th}'] = round((P > th)[neg].float().mean().item(), 3)
    R['中心誤差'] = round(e[pos].median().item(), 3); R['大小比'] = round(torch.exp((torch.log(bs) - torch.log(y[:, 3].clamp(.01)))[pos].abs().median()).item(), 3)
    if os.path.isdir(A.hagrid):      # 真人照片（只評估，不訓練）
        import cv2
        for t in ('holy', 'other'):
            I = []
            for f in sorted(glob.glob(f'{A.hagrid}/{t}_*.jpg')): im = cv2.imread(f)[..., ::-1]; k = DET / max(im.shape[:2]); im = cv2.resize(im, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)[:DET, :DET]; q = np.zeros((DET, DET, 3), np.uint8); q[:im.shape[0], :im.shape[1]] = im; I.append(q)
            p = best(torch.from_numpy(np.stack(I)).permute(0, 3, 1, 2).float().to(dev))[0]; R[f'真人{t}'] = [round((p > th).float().mean().item(), 3) for th in (.3, .5, .7)]
    net.train(); return R
t0 = time.time()
for it in range(1, A.iters + 1):
    b = batch()
    with torch.autocast('cuda', torch.bfloat16): o = net(b[0])
    l = loss(o.float(), *b[1:]); opt.zero_grad(); l.backward(); opt.step(); sch.step()
    if it % 2000 == 0: print(it, round(l.item(), 3), f'{time.time() - t0:.0f}s', json.dumps(evaluate(), ensure_ascii=False), flush=True); torch.save({'sd': net.state_dict(), 'cfg': net.cfg}, A.out + '/last.pt')
