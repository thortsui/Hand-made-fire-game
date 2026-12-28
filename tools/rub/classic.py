# 對照方法 B：不用神經網路。左右兩半各自估計「平移＋擴張」，相減後看有沒有週期性，再數折返。
#   python tools/rub/classic.py '/w/data/a/tune-*.jsonl'
import sys, itertools, json
import numpy as np, torch
from multiprocessing import Pool
from common import *
def half_motion(p, q):
    """每半邊解 (u, v, s)：平移與擴張率，單位像素與每像素比例"""
    from scipy.ndimage import gaussian_filter as G
    p, q = G(p, 1.), G(q, 1.); m = (p + q) / 2; iy, ix = np.gradient(m); it = q - p; w = 1 / (1 + (it / 25) ** 2); n = SIZE; out = []
    for a, b in ((n // 5, n // 2), (n // 2, n - n // 5)):
        y, x = np.mgrid[n // 6:n - n // 6, a:b]; s = (slice(n // 6, n - n // 6), slice(a, b)); X, Y = x - (a + b) / 2, y - n / 2; A = np.stack([ix[s], iy[s], (ix[s] * X + iy[s] * Y) / 10], -1).reshape(-1, 3); W = w[s].reshape(-1, 1)
        out.append(np.linalg.solve(A.T @ (A * W) + np.eye(3) * 300, -(A * W).T @ it[s].ravel()))
    return np.concatenate(out)
def feats(h):
    lab = h['lab']; roi = follow(lab[:, 5:9], None, 0); roi[0, 3] = 1; x = crop(torch.from_numpy(np.asarray(h['img'])).float(), torch.from_numpy(roi)).numpy()
    v = np.zeros((len(x), 6))
    for i in range(1, len(x)):
        if roi[i, 3] < .5: v[i] = half_motion(x[i - 1], x[i])
    return v, lab[:, 0], (lab[-1, 1] - lab[0, 1]), h['kind'], h['spec']
def count(f, P):
    v, t, *_ = f; amp0, ratio, per = P; d = v[:, :3] - v[:, 3:]; c = (v[:, :3] + v[:, 3:]); D = np.zeros(3); hist = []; n = 0; dirn = 0; ext = 0; ax = None; val = 0
    for i in range(1, len(v)):
        dt = t[i] - t[i - 1]; hist.append((t[i], d[i], c[i])); 
        while t[i] - hist[0][0] > 1.: hist.pop(0)
        if len(hist) < 6: continue
        E = np.stack([a[1] for a in hist]); C = np.stack([a[2] for a in hist]); w, V = np.linalg.eigh(E.T @ E); a = V[:, -1]; a = -a if ax is not None and a @ ax < 0 else a; ax = a
        val = val * np.exp(-dt / .7) + d[i] @ a; s = E @ a; pos = np.cumsum(s - s.mean()); A = np.ptp(pos); z = pos - pos.mean(); ac = np.correlate(z, z, 'full')[len(z) - 1:] / (z @ z + 1e-9); k = np.argmax(ac < 0) if (ac < 0).any() else 0; best = ac[k:].max() if k else 0
        ok = A > amp0 and (E ** 2).sum() > ratio * (C ** 2).sum() and best > per; th = max(amp0 * .4, .33 * A)
        if dirn == 0: dirn = 1; ext = val
        if dirn * (val - ext) > 0: ext = val
        elif dirn * (ext - val) > th: dirn = -dirn; ext = val; n += ok
    return n / 2
def score(F, P):
    R = {}
    for f in F: e = (count(f, P) - f[2]) * 10 / (f[1][-1] - f[1][0]); s = f[4]; k = f[3] if f[3] != 'rub' else ('正面' if abs(s['tilt']) < 36 else '朝上') + ('慢' if s['hz'] < 2 else ''); R.setdefault(k, []).append(e)
    return R
def work(a): return a[1], score(a[0], a[1])
if __name__ == '__main__':
    torch.set_num_threads(1); C = Clips(sys.argv[1]).items
    with Pool(8) as p:
        F = p.map(feats, C, 8); tune, test = F[::2], F[1::2]
        G = p.map(work, [(tune, P) for P in itertools.product((.3, .6, 1., 1.6), (.3, .7, 1.3), (.0, .15, .3))])
    def J(R): a = np.concatenate([np.abs(v) for k, v in R.items() if k.startswith(('正面', '朝上'))]); b = np.concatenate([np.abs(v) for k, v in R.items() if not k.startswith(('正面', '朝上'))]); return np.mean(np.minimum(a, 15)) + np.mean(np.minimum(b, 15))
    P, _ = min(G, key=lambda g: J(g[1])); print('最佳參數', P); print(json.dumps({k: (len(v), round(float(np.mean(np.abs(v))), 2), round(float(np.mean(np.abs(v) <= 2)), 3)) for k, v in sorted(score(test, P).items())}, ensure_ascii=False))
