"""Train Apex Edit's depth model: tracker picture points over 81 frames -> 3D body shape (camera space).

Training data: CMU clips copied onto the mannequin (export-landmarks.ts), filmed by random tripod
cameras, with picture noise shaped like the tracker's. The proof clips' movers are never used.

  python3 train.py LM_TRAIN_DIR NOISE_JSON OUT.bin [--steps 20000] [--val LM_TEST_DIR]
"""
import json, math, os, sys, time
import numpy as np
import torch
import torch.nn as nn

J = [0, 7, 8, 11, 12, 13, 14, 15, 16, 19, 20, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32]  # tracker points used
NJ = len(J)
MIRROR = {0: 0, 7: 8, 8: 7, 11: 12, 12: 11, 13: 14, 14: 13, 15: 16, 16: 15, 19: 20, 20: 19, 23: 24, 24: 23, 25: 26, 26: 25, 27: 28, 28: 27, 29: 30, 30: 29, 31: 32, 32: 31}
MIR = [J.index(MIRROR[j]) for j in J]
LH, RH, LS, RS = J.index(23), J.index(24), J.index(11), J.index(12)
DIL = [int(x) for x in os.environ.get('APEX_DIL', '3,9,27').split(',')]
RF = 1 + 2 * (1 + sum(DIL))  # frames seen per output
PAD = RF // 2


def load(d):
    out = []
    for f in sorted(os.listdir(d)):
        if f.endswith(".f32"):
            a = np.fromfile(os.path.join(d, f), np.float32).reshape(-1, 33, 3)[:, J]
            if len(a) >= 30:
                out.append(a)
    return out


def film(seq, rng, noise_std, noise=True):
    """seq: (T, NJ, 3) mannequin space. Returns input (T, NJ*2) and target (T, NJ*3)."""
    hips = (seq[:, LH] + seq[:, RH]) / 2
    c = hips.mean(0)
    for _ in range(20):
        th = rng.uniform(0, 2 * math.pi); d = rng.uniform(2.5, 7.0); h = rng.uniform(0.6, 1.8)
        eye = np.array([c[0] + d * math.sin(th), h, c[2] + d * math.cos(th)])
        tgt = np.array([c[0], 0.95 + rng.normal(0, 0.12), c[2]])
        fwd = tgt - eye; fwd /= np.linalg.norm(fwd)
        right = np.cross(fwd, [0, 1, 0]); right /= np.linalg.norm(right); down = np.cross(fwd, right)
        R = np.stack([right, down, fwd])
        P = (seq - eye) @ R.T
        if P[..., 2].min() > 0.6:
            break
    else:
        return None
    x = P[..., :2] / P[..., 2:3]
    hip2 = (x[:, LH] + x[:, RH]) / 2; sh2 = (x[:, LS] + x[:, RS]) / 2
    torso2 = np.median(np.linalg.norm(sh2 - hip2, axis=1))
    if noise:
        T = len(seq); k = rng.uniform(0.4, 1.2)
        e = rng.normal(0, 1, (T, NJ, 2)); rho = 0.85
        for t in range(1, T):
            e[t] = rho * e[t - 1] + math.sqrt(1 - rho * rho) * e[t]
        x = x + e * (noise_std[None, :, None] * k * torso2)
        bad = rng.random((T, NJ)) < 0.01
        x[bad] += rng.normal(0, 0.3 * torso2, (bad.sum(), 2))
    hip2 = (x[:, LH] + x[:, RH]) / 2
    inp = (x - hip2[:, None]) / torso2
    hip3 = (P[:, LH] + P[:, RH]) / 2; sh3 = (P[:, LS] + P[:, RS]) / 2
    torso3 = np.median(np.linalg.norm(sh3 - hip3, axis=1))
    out = (P - hip3[:, None]) / torso3
    return inp.reshape(len(seq), -1).astype(np.float32), out.reshape(len(seq), -1).astype(np.float32)


class TCN(nn.Module):
    def __init__(self, C=256, drop=0.2):
        super().__init__()
        self.inp = nn.Conv1d(NJ * 2, C, 3, dilation=1, bias=False); self.bn0 = nn.BatchNorm1d(C)
        self.dil = DIL
        self.c3 = nn.ModuleList([nn.Conv1d(C, C, 3, dilation=d, bias=False) for d in self.dil])
        self.b3 = nn.ModuleList([nn.BatchNorm1d(C) for _ in self.dil])
        self.c1 = nn.ModuleList([nn.Conv1d(C, C, 1, bias=False) for _ in self.dil])
        self.b1 = nn.ModuleList([nn.BatchNorm1d(C) for _ in self.dil])
        self.out = nn.Conv1d(C, NJ * 3, 1)
        self.drop = nn.Dropout(drop)

    def forward(self, x):  # x: (B, NJ*2, T) -> (B, NJ*3, T - 80)
        x = self.drop(torch.relu(self.bn0(self.inp(x))))
        for d, c3, b3, c1, b1 in zip(self.dil, self.c3, self.b3, self.c1, self.b1):
            res = x[:, :, d:-d]
            y = self.drop(torch.relu(b3(c3(x))))
            x = res + self.drop(torch.relu(b1(c1(y))))
        return self.out(x)


def batch(clips, rng, noise_std, B=int(os.environ.get("APEX_B", "48")), OUT=64):
    X, Y = [], []
    while len(X) < B:
        s = clips[rng.integers(len(clips))]
        L = OUT + RF - 1
        st = rng.integers(-PAD, max(1, len(s) - L + PAD))
        idx = np.clip(np.arange(st, st + L), 0, len(s) - 1)
        seq = s[idx].copy()
        if rng.random() < 0.5:  # mirror: flip x, swap sides
            seq = seq[:, MIR]; seq[..., 0] *= -1
        r = film(seq, rng, noise_std)
        if r is None:
            continue
        X.append(r[0].T); Y.append(r[1][PAD:PAD + OUT].T)
    return torch.from_numpy(np.stack(X)), torch.from_numpy(np.stack(Y))


def mpjpe(p, y):
    return (p - y).reshape(p.shape[0], NJ, 3, -1).norm(dim=2).mean()


def export(model, path):
    """Fold batch norm into the convolutions and write float32 weights with a JSON header."""
    model.eval(); layers = []
    def fold(conv, bn):
        w = conv.weight.detach().numpy().astype(np.float64)
        g = bn.weight.detach().numpy() / np.sqrt(bn.running_var.numpy() + bn.eps)
        return (w * g[:, None, None]).astype(np.float32), (bn.bias.detach().numpy() - bn.running_mean.numpy() * g).astype(np.float32)
    layers.append(("conv", 1, *fold(model.inp, model.bn0)))
    for d, c3, b3, c1, b1 in zip(model.dil, model.c3, model.b3, model.c1, model.b1):
        layers.append(("conv", d, *fold(c3, b3))); layers.append(("conv", 1, *fold(c1, b1)))
    layers.append(("out", 1, model.out.weight.detach().numpy().astype(np.float32), model.out.bias.detach().numpy().astype(np.float32)))
    head = {"version": 1, "joints": J, "rf": RF, "layers": []}; blobs = []; off = 0
    for kind, dil, w, b in layers:
        head["layers"].append({"kind": kind, "dilation": dil, "shape": list(w.shape), "w": off, "b": off + w.size})
        blobs += [w.ravel(), b.ravel()]; off += w.size + b.size
    hj = json.dumps(head).encode(); hj += b" " * ((4 - len(hj) % 4) % 4)
    with open(path, "wb") as f:
        f.write(len(hj).to_bytes(4, "little")); f.write(hj); f.write(np.concatenate(blobs).astype("<f4").tobytes())


def main():
    lm, noise_path, out = sys.argv[1], sys.argv[2], sys.argv[3]
    steps = int(sys.argv[sys.argv.index("--steps") + 1]) if "--steps" in sys.argv else 20000
    val_dir = sys.argv[sys.argv.index("--val") + 1] if "--val" in sys.argv else None
    torch.set_num_threads(2); torch.manual_seed(0); rng = np.random.default_rng(0)
    noise = np.array(json.load(open(noise_path)))[:, 0][J]
    clips = load(lm); print(len(clips), "clips", sum(len(c) for c in clips), "frames", flush=True)
    val = load(val_dir) if val_dir else []
    model = TCN()
    if "--init" in sys.argv: model.load_state_dict(torch.load(sys.argv[sys.argv.index("--init") + 1]))
    opt = torch.optim.AdamW(model.parameters(), lr=1e-3, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=float(os.environ.get("APEX_LR", "2e-3")), total_steps=steps, pct_start=0.05)
    t0 = time.time(); run = 0.0
    for step in range(1, steps + 1):
        model.train(); X, Y = batch(clips, rng, noise)
        loss = mpjpe(model(X), Y); opt.zero_grad(); loss.backward(); opt.step(); sched.step()
        run = 0.98 * run + 0.02 * loss.item() if step > 1 else loss.item()
        if step % 500 == 0 or step == steps:
            msg = f"step {step} loss {run:.4f} {time.time() - t0:.0f}s"
            if val:
                model.eval(); vr = np.random.default_rng(1); errs = []
                with torch.no_grad():
                    for s in val:
                        r = film(s, vr, noise)
                        if r is None: continue
                        x = np.pad(r[0], ((PAD, PAD), (0, 0)), mode="edge")
                        p = model(torch.from_numpy(x.T[None]))[0].T.numpy().reshape(-1, NJ, 3); y = r[1].reshape(-1, NJ, 3)
                        errs.append(np.linalg.norm(p - y, axis=2).mean())
                msg += f" val {np.mean(errs):.4f}"
            print(msg, flush=True)
            export(model, out); torch.save(model.state_dict(), out + '.pt')


if __name__ == "__main__":
    main()
