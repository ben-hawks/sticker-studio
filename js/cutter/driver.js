// Executes job plans against a transport (WebUSB or simulator).
import { ESC, ESCAPES, encodeCommands, chunkCommands, cmd } from './gpgl.js';
import { PLOTTER_STATUS, TOOLS } from './machines.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

export class CancelledError extends Error { constructor() { super('Job cancelled'); this.name = 'CancelledError'; } }

export class Cutter {
  constructor(transport, log) {
    this.t = transport; this.log = log || (() => {});
    this.busy = false; this.cancelFlag = false;
    this._lock = Promise.resolve(); this._held = false;
  }
  get machine() { return this.t.machine; }

  // One conversation with the cutter at a time: replies have no IDs, so overlapping queries
  // (e.g. a background status poll during a job) can steal each other's answers.
  async exclusive(fn) {
    const prev = this._lock; let release;
    this._lock = new Promise(r => { release = r; });
    await prev;
    this._held = true;
    try { return await fn(); } finally { this._held = false; release(); }
  }
  get locked() { return this._held; }

  async esc(b, quiet) {
    if (!quiet) this.log(`→ ESC 0x${b.toString(16).padStart(2, '0')}`, 'tx');
    await this.t.write(new Uint8Array([ESC, b]));
  }
  async send(list, quiet) {
    if (!list.length) return;
    if (!quiet) this.log('→ ' + list.join(' '), 'tx');
    await this.t.write(encodeCommands(list));
  }
  async query(c, timeout = 3000) {
    this.t.flush();
    await this.send([c]);
    const r = await this.t.read(timeout);
    this.log(`← ${r === null ? '(no reply)' : JSON.stringify(r)}`, 'rx');
    return r;
  }
  async escQuery(b, timeout = 2000, quiet = false) {
    this.t.flush();
    await this.esc(b, quiet);
    const r = await this.t.read(timeout);
    if (!quiet) this.log(`← ${r === null ? '(no reply)' : JSON.stringify(r)}`, 'rx');
    return r;
  }

  async status() {
    const r = await this.escQuery(ESCAPES.status, 2000, true);
    if (r === null) return { code: -1, text: 'no reply' };
    const code = parseInt(r.trim(), 10);
    return { code, text: PLOTTER_STATUS[code] || `unknown (${r.trim()})` };
  }
  async sensors() {
    const r = await this.escQuery(ESCAPES.sensors, 1500, true);
    if (r === null) return null;
    const v = parseInt(r.trim(), 10);
    return { raw: v, esMat: !!(v & (1 << 8)), mediaLoaded: !!(v & 2), yHome: !!(v & 8) };
  }
  async tools() {
    const r = await this.escQuery(ESCAPES.toolDetect, 1500, true);
    if (!r) return null;
    return r.split(',').map(s => TOOLS[parseInt(s, 10)] || s.trim());
  }
  async identify() {
    await this.esc(ESCAPES.init);
    await sleep(150);
    const v = await this.query(cmd.version(), 4000);
    return v ? v.trim() : null;
  }

  async waitStatus(ok, { timeout = 60000, onTick, msg } = {}) {
    const end = performance.now() + timeout;
    let last = null;
    for (;;) {
      if (this.cancelFlag) throw new CancelledError();
      const s = await this.status();
      if (ok.includes(s.code)) return s;
      if (s.code === 12) throw new Error('Media jammed');
      if (!last || last.code !== s.code) {
        this.log(`… ${msg || 'waiting'} (cutter: ${s.text})`, 'sys');
        onTick?.(s, msg);
      }
      last = s;
      if (performance.now() > end) throw new Error(`Timed out waiting (${msg || ''}); status: ${s.text}`);
      await sleep(400);
    }
  }

  async cancel() {
    this.cancelFlag = true;
    try { await this.esc(ESCAPES.cancel); } catch {}
  }
  async pause() { await this.esc(ESCAPES.pause); }
  async resume() { await this.esc(ESCAPES.resume); }

  /** Run a plan produced by planJob(). cb: {onStep, onProgress, onStatus, onSheet} */
  async run(steps, cb = {}) {
    if (this.busy) throw new Error('Cutter busy');
    this.busy = true; this.cancelFlag = false;
    try { return await this.exclusive(() => this._run(steps, cb)); } finally { this.busy = false; }
  }

  async _run(steps, cb) {
    const totalCut = steps.filter(s => s.t === 'cut').reduce((a, s) => a + s.c.length, 0) || 1;
    let doneCut = 0;
    try {
      for (const st of steps) {
        if (this.cancelFlag) throw new CancelledError();
        cb.onStep?.(st);
        switch (st.t) {
          case 'esc': await this.esc(st.b); await sleep(200); break;
          case 'query': await this.query(st.c, 4000); break;
          case 'sheet': cb.onSheet?.(st.i, st.n); break;
          case 'cmd': await this.send(st.c); await sleep(100); break;
          case 'wait': await this.waitStatus(st.ok, { timeout: st.timeout, msg: st.msg, onTick: cb.onStatus }); break;
          case 'regmark': {
            await this.send(st.c.slice(0, -1));
            this.t.flush();
            await this.send([st.c[st.c.length - 1]]);
            cb.onStatus?.({ code: 1, text: 'searching for registration marks' }, 'Reading registration marks…');
            // the search result is a single number ("    0" found, "   -1" not found); ignore anything else
            let r = null;
            const end = performance.now() + 45000;
            for (;;) {
              const left = end - performance.now();
              const f = left > 0 ? await this.t.read(left) : null;
              if (f === null || /^\s*-?\d+\s*$/.test(f)) { r = f; break; }
              this.log(`← ${JSON.stringify(f)} (not a mark-search result, ignored)`, 'rx');
            }
            this.log(`← ${r === null ? '(no reply)' : JSON.stringify(r)}`, 'rx');
            if (r === null || r.trim() !== '0') throw new Error('Registration marks not found' + (r ? ` (reply ${r.trim()})` : ' (timeout)') +
              '. Check the marks printed fully, the sheet is aligned and the lighting is not too bright.');
            break;
          }
          case 'cut': {
            for (const chunk of chunkCommands(st.c, 1024)) {
              if (this.cancelFlag) throw new CancelledError();
              await this.send(chunk, true);
              doneCut += chunk.length;
              cb.onProgress?.(doneCut / totalCut);
              await this.waitStatus([0, 1], { timeout: 120000, msg: 'buffer' });
              // let the buffer drain a little: Studio/inkscape wait for ready between 1k chunks
              await this.waitStatus([0], { timeout: 300000, msg: 'cutting' });
            }
            this.log(`→ ${st.c.length} motion commands sent`, 'tx');
            break;
          }
          case 'prompt': if (cb.onPrompt && !(await cb.onPrompt(st.msg))) throw new CancelledError(); break;
        }
      }
    } finally {
      // busy is cleared by run()
    }
  }
}
