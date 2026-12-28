# 真人影片的快速檢查（只檢查，不訓練）：python tools/rub/realcheck.py <清單.json> <逐格紀錄.json> <影像根目錄> <rub.pt…>
# 清單和逐格紀錄是 tests/rub3d/run.mjs frames 的輸入和輸出；手部區域直接用紀錄裡的，所以只看動作模型
import json, sys
import numpy as np, torch, cv2
from common import *
from evalrub import load, dev
def clips(lst, log, root):
    R = []
    for a, b in zip(json.load(open(lst, encoding='utf-8')), json.load(open(log, encoding='utf-8'))):
        X, cut, t, last = [], [], [], None
        for f, l in zip(a['files'], b['log']):
            r = a.get('box') or l[3]
            if not r: continue
            im = cv2.imread(f.replace('/x', root, 1))[..., ::-1].astype(np.float32); H = im.shape[0]; x, y, s = [v * H for v in r]; k = 128 / s
            g = cv2.warpAffine(im @ np.array([.3, .59, .11], np.float32), np.float32([[k, 0, 64 - x * k], [0, k, 64 - y * k]]), (128, 128), flags=cv2.INTER_AREA if k < 1 else cv2.INTER_LINEAR)
            if k < .6: q = max(1, int(round(1 / k))); im2 = cv2.blur(im @ np.array([.3, .59, .11], np.float32), (q, q)); g = cv2.warpAffine(im2, np.float32([[k, 0, 64 - x * k], [0, k, 64 - y * k]]), (128, 128))
            X.append(g.reshape(64, 2, 64, 2).mean((1, 3))); cut.append(float(r != last)); t.append(l[0]); last = r
        i0 = next((i for i, v in enumerate(t) if v >= a['start']), 0); R.append(dict(name=a['name'], x=torch.tensor(np.stack(X)), cut=torch.tensor(cut), t=np.array(t, np.float32), i0=i0, truth=a['truth'] * (t[-1] - t[i0]) / max(.1, b['log'][-1][0] - a['start'])))
    return R
@torch.no_grad()
def check(net, R, D=DEC):
    out = []
    for r in R:
        dt = np.diff(r['t'], prepend=r['t'][0] - .033).astype(np.float32); im, ex = prepare(r['x'][None].to(dev), r['cut'][None].to(dev), torch.from_numpy(dt[None]).to(dev)); o, _ = net(im, ex); i = r['i0']
        p, ph, ra = torch.sigmoid(o['rub'][0]).cpu().numpy(), o['phase'][0].cpu().numpy(), o['rate'][0].cpu().numpy(); c = decode(p, ph, ra, dt, D); f = decode(np.ones_like(p), ph, ra, dt, D); out.append((r['name'], round(r['truth'], 1), round(float(c[-1] - c[i]), 1), round(float(f[-1] - f[i]), 1), round(float(p[i:].mean()), 2)))
    return out
if __name__ == '__main__':
    R = clips(*sys.argv[1:4])
    for m in sys.argv[4:]:
        print(m)
        for z in check(load(m), R): print('  ', *z)
