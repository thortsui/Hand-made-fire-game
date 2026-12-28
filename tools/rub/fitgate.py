# 調整計數規則：python tools/rub/fitgate.py <rub.pt> <調參資料> [真人清單.json 逐格紀錄.json 影像根目錄]
import sys, itertools
from common import *; from evalrub import load, predict, group; from realcheck import clips, dev
net = load(sys.argv[1]); C = Clips(sys.argv[2]).items; O = [predict(net, h) for h in C]; true = [h['lab'][-1, 1] - h['lab'][0, 1] for h in C]; sec = [h['lab'][-1, 0] - h['lab'][0, 0] for h in C]; G = [group(h) for h in C]; i0 = [0] * len(C)
if len(sys.argv) > 3:
    for r in clips(*sys.argv[3:6]):
        dt = np.diff(r['t'], prepend=r['t'][0] - .033).astype(np.float32); im, ex = prepare(r['x'][None].to(dev), r['cut'][None].to(dev), torch.from_numpy(dt[None]).to(dev))
        with torch.no_grad(): o, _ = net(im, ex)
        O.append((torch.sigmoid(o['rub'][0]).cpu().numpy(), o['phase'][0].cpu().numpy(), o['rate'][0].cpu().numpy(), dt)); true.append(r['truth']); sec.append(r['t'][-1] - r['t'][r['i0']]); G.append('真人 ' + r['name']); i0.append(r['i0'])
T = max(len(o[0]) for o in O); B = len(O); last = np.array([len(o[0]) - 1 for o in O]); pad = lambda k: np.stack([np.concatenate([o[k], np.zeros((T - len(o[k]),) + o[k].shape[1:])]) for o in O], 1); P, H, R, D = [pad(k) for k in range(4)]; true, sec, G, i0 = map(np.array, (true, sec, G, i0)); ix = np.arange(B)
def err(d): c = decode(P, H, R, D, d); return (c[last, ix] - np.where(i0 > 0, c[i0, ix], 0) - true) * 10 / sec
real = np.array([g.startswith('真人') for g in G]); pos = np.array([g in ('正面', '朝上') for g in G]); neg = ~real & ~np.array([g.startswith(('正面', '朝上')) for g in G])
def J(e): a = np.minimum(np.abs(e), 10); return a[pos].mean() + 1.5 * a[neg].mean() + (.6 * a[real].mean() if real.any() else 0)
Q = []
for on, gap, trust, tau, back, sure in itertools.product((.55, .65, .75), (.1, .25), (.15, .3, .45), (.2, .3), (.05, .1, .2), (.55, .7, .85)):
    d = dict(on=on, off=on - gap, trust=trust, tau=tau, back=back, sure=sure, keep=sure - .2, gain=.35, minRate=.3); e = err(d); Q.append((J(e), d, e))
Q.sort(key=lambda z: z[0])
for j, d, e in Q[:6]: print(round(j, 3), d, '搓', round((abs(e[pos]) <= 2).mean(), 3), '負', round((abs(e[neg]) <= 2).mean(), 3))
e = Q[0][2]
for g in sorted(set(G)): v = e[G == g]; print('>>', g, len(v), '平均', round(np.abs(v).mean(), 2), '偏', round(v.mean(), 2), '二下內', round((np.abs(v) <= 2).mean(), 2))
