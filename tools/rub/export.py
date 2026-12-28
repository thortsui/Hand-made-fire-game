# 把訓練好的兩個網路合成一個模型檔：python tools/rub/export.py <rub.pt> <det.pt> <輸出.bin> [比對用 JSON]
import base64, json, struct, sys
import numpy as np, torch
from common import *
def fuse(c, b):
    g = b.weight / torch.sqrt(b.running_var + b.eps); return c.weight * g[:, None, None, None], b.bias - b.running_mean * g
W = []; at = 0
def put(t):
    global at; a = t.detach().cpu().numpy().astype(np.float16).ravel(); W.append(a); r = [at, a.size]; at += a.size; return r
def convs(enc):
    m = list(enc); o = []
    for i in range(0, len(m), 3): w, b = fuse(m[i], m[i + 1]); c = m[i]; o.append(dict(t='conv', i=c.in_channels, o=c.out_channels, k=c.kernel_size[0], s=c.stride[0], p=c.padding[0], relu=1, w=put(w.permute(0, 2, 3, 1)), b=put(b)))
    return o
def load(C, f): q = torch.load(f, map_location='cpu'); n = C(**q['cfg']); n.load_state_dict(q['sd']); return n.eval()
rub, det = load(RubNet, sys.argv[1]), load(HandsNet, sys.argv[2]); nets = {}
L = convs(rub.enc); k = SIZE >> len(rub.cfg['ch']); c = rub.cfg['ch'][-1]
L.append(dict(t='fc', i=k * k * c, o=rub.cfg['emb'], relu=1, w=put(rub.fc.weight.view(-1, c, k, k).permute(0, 2, 3, 1)), b=put(rub.fc.bias)))
L.append(dict(t='gru', i=rub.cfg['emb'] + 2, o=rub.cfg['hid'], w=put(rub.gru.weight_ih_l0), u=put(rub.gru.weight_hh_l0), b=put(torch.cat([rub.gru.bias_ih_l0, rub.gru.bias_hh_l0]))))
L.append(dict(t='fc', i=rub.cfg['hid'], o=5, relu=0, w=put(rub.head.weight), b=put(rub.head.bias))); nets['rub'] = L
D = convs(det.enc); h = det.head; D.append(dict(t='conv', i=h.in_channels, o=4, k=1, s=1, p=0, relu=0, w=put(h.weight.permute(0, 2, 3, 1)), b=put(h.bias))); nets['find'] = D
head = json.dumps(dict(v=1, nets=nets), separators=(',', ':')).encode(); head += b' ' * (-len(head) % 4)
open(sys.argv[3], 'wb').write(struct.pack('<I', len(head)) + head + np.concatenate(W).tobytes()); print('參數', at, '檔案', 4 + len(head) + at * 2)
if len(sys.argv) > 4:     # 固定輸入的標準答案，給 JS 測試比對（內容是程式產生的圖樣，沒有任何照片）
    T = 24; r = np.random.default_rng(3); yy, xx = np.mgrid[0:128, 0:128] / 128; fr = []
    for t in range(T):
        s = .06 * np.sin(2 * np.pi * 3 * t / 30); g = np.where(xx < .5, 128 + 90 * np.sin(20 * (xx - .5) * (1 + s)) * np.cos(17 * (yy - .5) * (1 + s)), 128 + 90 * np.cos(18 * (xx - .5) * (1 - s)) * np.sin(21 * (yy - .5) * (1 - s)))
        fr.append(np.stack([g, g * .8 + 20, g * .6 + 30], -1).clip(0, 255).astype(np.uint8)[::1])
    fr = np.stack(fr); small = fr[:, ::4, ::4]        # 檔案小一點：測試時放大 4 倍
    big = small.repeat(4, 1).repeat(4, 2); gray = (big @ np.array([.3, .59, .11], np.float32)); x = torch.from_numpy(gray.reshape(T, 64, 2, 64, 2).mean((2, 4))).float()[None]
    dt = torch.tensor([[.0333] + [.0333 + .004 * ((i % 3) - 1) for i in range(1, T)]]); cut = torch.zeros(1, T); cut[0, 0] = 1; cut[0, 12] = 1
    for m in (rub, det):
        for p in m.parameters(): p.data = p.data.half().float()
    with torch.no_grad():
        im, ex = prepare(x, cut, dt); o, _ = rub(im, ex); P = torch.sigmoid(o['rub'][0]); d = det((torch.from_numpy(big[0, :96].copy()).permute(2, 0, 1)[None].float() / 255 - .5) * 4)[0]
    tot = decode(P.numpy(), o['phase'][0].numpy(), o['rate'][0].numpy(), dt[0].numpy()); k = int(d[0].argmax()); w = d.shape[2]
    f = lambda a: [round(float(v), 5) for v in np.asarray(a).ravel()]
    json.dump(dict(T=T, small=base64.b64encode(small.tobytes()).decode(), dt=f(dt), cut=[0, 12], gray0=f(x[0, 0, :2]), input5=f(im[0, 5, :, 30, :8]), p=f(P), phase=f(o['phase'][0]), rate=f(o['rate'][0]), total=f(tot),
        find=dict(score=float(torch.sigmoid(d[0].flatten()[k])), x=(k % w + .5 + float(d[1].flatten()[k])) / 16, y=(k // w + .5 + float(d[2].flatten()[k])) / 16, size=math.exp(float(d[3].flatten()[k])))), open(sys.argv[4], 'w'))
