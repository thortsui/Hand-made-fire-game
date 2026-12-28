# 逐段看誤差、調計數規則：python tools/rub/evalrub.py <rub.pt> <資料 jsonl 樣式> [grid]
import itertools, json, sys
import numpy as np, torch
from common import *
dev = 'cuda' if torch.cuda.is_available() else 'cpu'
def load(f): q = torch.load(f, map_location=dev); n = RubNet(**q['cfg']).to(dev); n.load_state_dict(q['sd']); return n.eval()
@torch.no_grad()
def predict(net, h):
    lab = h['lab']; roi = follow(lab[:, 5:9], None, 0); roi[0, 3] = 1; x = crop(torch.from_numpy(np.array(h['img'])).to(dev).float(), torch.from_numpy(roi).to(dev))[None]
    dt = np.diff(lab[:, 0], prepend=lab[0, 0] - .033).astype(np.float32); im, ex = prepare(x, torch.from_numpy(roi[None, :, 3]).to(dev), torch.from_numpy(dt[None]).to(dev)); o, _ = net(im, ex)
    return torch.sigmoid(o['rub'][0]).cpu().numpy(), o['phase'][0].cpu().numpy(), o['rate'][0].cpu().numpy(), dt
def group(h): s = h['spec']; return h['kind'] if h['kind'] != 'rub' else ('正面' if abs(s['tilt']) < 36 else '朝上') + ('慢' if s['hz'] < 2 else '')
def errors(items, out, D): return np.array([(decode(*o, D)[-1] - (h['lab'][-1, 1] - h['lab'][0, 1])) * 10 / (h['lab'][-1, 0] - h['lab'][0, 0]) for h, o in zip(items, out)])
if __name__ == '__main__':
    net = load(sys.argv[1]); C = Clips(sys.argv[2]).items; O = [predict(net, h) for h in C]; g = np.array([group(h) for h in C]); e = errors(C, O, DEC)
    for k in sorted(set(g)): v = np.abs(e[g == k]); print(k, len(v), '平均', round(v.mean(), 2), '二下內', round((v <= 2).mean(), 2))
    if 'grid' in sys.argv:
        R = []
        for on, off, back, gain in itertools.product((.35, .45, .55, .7), (.15, .25, .35, .45), (.05, .1, .2), (.2, .35)):
            if off >= on: continue
            E = np.abs(errors(C, O, dict(on=on, off=off, back=back, gain=gain, minRate=.3))); rub = np.array([h['kind'] == 'rub' and h['spec']['hz'] >= 1.8 for h in C]); neg = np.array([h['kind'] != 'rub' for h in C]); R.append((np.minimum(E[rub], 10).mean() + np.minimum(E[neg], 10).mean(), (E[rub] <= 2).mean(), (E[neg] <= 2).mean(), on, off, back, gain))
        for r in sorted(R)[:6]: print(np.round(r, 3))
    else:
        for i in np.argsort(-np.abs(e))[:45]:
            s = C[i]['spec']; b = C[i]['lab'][:, 7:9].max() * C[i]['v']['size'] * 720; print(g[i], round(e[i], 1), '真', round(float(C[i]['lab'][-1, 1] - C[i]['lab'][0, 1]), 1), {k: round(s[k], 3) for k in ('hz', 'amp', 'dist', 'fps', 'tilt', 'yaw', 'light', 'noise', 'soft', 'shutter', 'share', 'shiftHz', 'shiftAmp', 'rock', 'common', 'ampVary')}, '手px', round(float(b)), 'p', round(float(O[i][0].mean()), 2))
