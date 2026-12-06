// AudioWorklet output processor (loaded as a separate file so a strict CSP allows it).
class ApexOut extends AudioWorkletProcessor {
  constructor() {
    super();
    this.q = []; this.cur = null; this.off = 0; this.gen = 0; this.playing = false;
    this.pkL = 0; this.pkR = 0; this.sqL = 0; this.sqR = 0; this.cnt = 0; this.under = false; this.firstPos = null; this.firstFrame = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.t === "buf") { if (m.gen === this.gen) this.q.push(m); }
      else if (m.t === "gen") { this.gen = m.gen; this.q = []; this.cur = null; this.off = 0; this.playing = m.playing; this.firstPos = null; }
    };
  }
  process(inputs, outputs) {
    const out = outputs[0];
    const L = out[0], R = out[1] || out[0];
    const N = L.length;
    let i = 0, pos = null;
    while (i < N) {
      if (!this.cur) { this.cur = this.q.shift() || null; this.off = 0; if (!this.cur) break; }
      const c = this.cur;
      if (pos === null) pos = c.pos + this.off * c.rate;
      const take = Math.min(N - i, c.n - this.off);
      L.set(c.l.subarray(this.off, this.off + take), i);
      R.set(c.r.subarray(this.off, this.off + take), i);
      i += take; this.off += take;
      if (this.off >= c.n) this.cur = null;
    }
    if (i < N) { L.fill(0, i); R.fill(0, i); if (this.playing && i === 0) this.under = true; }
    for (let k = 0; k < N; k++) {
      const a = L[k], b = R[k];
      const aa = a < 0 ? -a : a, bb = b < 0 ? -b : b;
      if (aa > this.pkL) this.pkL = aa; if (bb > this.pkR) this.pkR = bb;
      this.sqL += a * a; this.sqR += b * b;
    }
    if (pos !== null && this.firstPos === null) { this.firstPos = pos; this.firstFrame = currentFrame; }
    this.cnt += N;
    if (this.cnt >= 1536) {
      let queued = this.cur ? this.cur.n - this.off : 0;
      for (const b of this.q) queued += b.n;
      this.port.postMessage({ t: "pos", gen: this.gen, pos: this.firstPos, frame: this.firstFrame, queued, at: currentFrame + N,
        pkL: this.pkL, pkR: this.pkR, rmsL: Math.sqrt(this.sqL / this.cnt), rmsR: Math.sqrt(this.sqR / this.cnt), under: this.under });
      this.pkL = this.pkR = this.sqL = this.sqR = 0; this.cnt = 0; this.under = false; this.firstPos = null;
    }
    return true;
  }
}
registerProcessor("apex-out", ApexOut);
