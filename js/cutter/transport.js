// Transports: WebUSB (real hardware) and a simulator (dry runs / UI testing).
import { USB_FILTERS, machineByPid, isAsfDevice, MACHINES } from './machines.js';
import { ETX, ESC } from './gpgl.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

class ByteQueue {
  constructor() { this.buf = []; this.waiters = []; }
  push(bytes) { for (const b of bytes) this.buf.push(b); this.waiters.splice(0).forEach(w => w()); }
  clear() { this.buf.length = 0; }
  // resolve with bytes up to and including ETX (ETX stripped), or null on timeout
  async readFrame(timeout) {
    const end = performance.now() + timeout;
    for (;;) {
      const i = this.buf.indexOf(ETX);
      if (i >= 0) { const f = this.buf.splice(0, i + 1); f.pop(); return new TextDecoder().decode(new Uint8Array(f)); }
      const left = end - performance.now();
      if (left <= 0) return null;
      await new Promise(r => { const t = setTimeout(r, left); this.waiters.push(() => { clearTimeout(t); r(); }); });
    }
  }
}

export class WebUSBTransport {
  static supported() { return typeof navigator !== 'undefined' && !!navigator.usb; }

  constructor(onLog) { this.log = onLog || (() => {}); this.q = new ByteQueue(); this.device = null; this.machine = null; }

  async connect(existing) {
    const device = existing || await navigator.usb.requestDevice({ filters: USB_FILTERS });
    await device.open();
    if (device.configuration === null) await device.selectConfiguration(1);
    // find interface with bulk in + out
    let iface = null, epIn = null, epOut = null;
    for (const intf of device.configuration.interfaces) {
      for (const alt of intf.alternates) {
        const i = alt.endpoints.find(e => e.direction === 'in' && e.type === 'bulk');
        const o = alt.endpoints.find(e => e.direction === 'out' && e.type === 'bulk');
        if (i && o) { iface = intf; epIn = i.endpointNumber; epOut = o.endpointNumber; break; }
      }
      if (iface) break;
    }
    if (!iface) throw new Error('No bulk interface found on this device');
    try {
      await device.claimInterface(iface.interfaceNumber);
    } catch (e) {
      throw new Error('Could not claim the cutter’s USB interface. Another driver or app is using it. ' +
        'Windows: install the WinUSB driver for the cutter with Zadig. Linux: unload usblp (sudo rmmod usblp) and add a udev rule. ' +
        'Close Silhouette Studio. (' + e.message + ')');
    }
    this.device = device; this.iface = iface.interfaceNumber; this.epIn = epIn; this.epOut = epOut;
    this.machine = machineByPid(device.vendorId, device.productId);
    this.viaAsf = isAsfDevice(device.vendorId, device.productId);
    this.reading = true;
    this._readLoop();
    this.log(`USB connected: ${device.productName || 'cutter'} (${hex(device.vendorId)}:${hex(device.productId)})`, 'sys');
    return this.machine;
  }

  async _readLoop() {
    while (this.reading && this.device) {
      try {
        const r = await this.device.transferIn(this.epIn, 64);
        if (r.data && r.data.byteLength) this.q.push(new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength));
      } catch (e) {
        if (!this.reading) break;
        if (e.name === 'NetworkError' || e.name === 'NotFoundError') { this.log('USB disconnected', 'err'); this.reading = false; this.device = null; break; }
        await sleep(50);
      }
    }
  }

  async write(bytes) {
    if (!this.device) throw new Error('Not connected');
    let off = 0;
    while (off < bytes.length) {
      const chunk = bytes.subarray(off, off + 4096);
      const r = await this.device.transferOut(this.epOut, chunk);
      if (r.status !== 'ok') throw new Error('USB write failed: ' + r.status);
      off += r.bytesWritten || chunk.length;
    }
  }

  read(timeout = 2000) { return this.q.readFrame(timeout); }
  flush() { this.q.clear(); }

  async close() {
    this.reading = false;
    try { await this.device?.releaseInterface(this.iface); } catch {}
    try { await this.device?.close(); } catch {}
    this.device = null;
  }
  get connected() { return !!this.device; }
}

// --- Web Bluetooth -----------------------------------------------------------------------
// Cameo 4/5 and Portrait 3/4 carry the same GP-GL byte stream over a vendor GATT service.
// Characteristic roles + handshake as used by inkscape-silhouette (BLETransport.py) / bob-takuya/cameo-cut.
const BLE = {
  SERVICE: 'e2088282-4fde-42f9-bb22-6ec3c7ed8f91',
  WRITE:   '6d92661d-f429-4d67-929b-28e7a9780912',
  READ:    '8dcf199a-30e7-4bd4-beb6-beb57dca866c',
  CONTROL: '61490654-b5b4-458c-a867-9e15bc1471e0',
  CHUNK: 20,
};
// advertised names look like "CAMEO 5", "CAMEO 5 PLUS", "Portrait4-xxxx"
const BLE_NAMES = [
  [/cameo ?5 ?alpha ?plus/i, 'cameo5a'], [/cameo ?5 ?alpha/i, 'cameo5a'], [/cameo ?5 ?plus/i, 'cameo5plus'],
  [/cameo ?5/i, 'cameo5'], [/cameo ?pro ?mark ?2|mk ?ii/i, 'cameopromk2'], [/cameo ?4/i, 'cameo4'],
  [/portrait ?4/i, 'portrait4'], [/portrait ?3/i, 'portrait3'],
];

export class WebBluetoothTransport {
  static supported() { return typeof navigator !== 'undefined' && !!navigator.bluetooth; }

  constructor(onLog) { this.log = onLog || (() => {}); this.q = new ByteQueue(); this.device = null; this.machine = null; this.chain = Promise.resolve(); }

  async connect() {
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [BLE.SERVICE] }, { namePrefix: 'CAMEO' }, { namePrefix: 'Cameo' },
                { namePrefix: 'Portrait' }, { namePrefix: 'PORTRAIT' }, { namePrefix: 'Silhouette' }],
      optionalServices: [BLE.SERVICE],
    });
    this.log(`Bluetooth: connecting to ${device.name || 'cutter'}…`, 'sys');
    device.addEventListener('gattserverdisconnected', () => {
      if (this.device) this.log('Bluetooth disconnected', 'err');
      this.device = null; this.onDisconnect?.();
    });
    const server = await device.gatt.connect();
    let svc;
    try { svc = await server.getPrimaryService(BLE.SERVICE); }
    catch { server.disconnect(); throw new Error(`${device.name || 'This device'} doesn’t expose the Silhouette cutter service. Is it a Cameo 4/5 or Portrait 3/4?`); }
    const [w, r, c] = await Promise.all([BLE.WRITE, BLE.READ, BLE.CONTROL].map(u => svc.getCharacteristic(u)));
    // CONTROL carries movement events ("1"/"0"); replies to queries arrive on READ. Keep them separate.
    await c.startNotifications().catch(() => {});
    r.addEventListener('characteristicvaluechanged', e => {
      const v = e.target.value; this.q.push(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    });
    await r.startNotifications();
    const init = new Uint8Array([ESC, 0x04]);
    for (const ch of [c, r, w]) { try { await ch.writeValueWithResponse(init); } catch {} }
    await sleep(1000);
    this.q.clear();
    this.device = device; this.w = w;
    const hit = BLE_NAMES.find(([re]) => re.test(device.name || ''));
    this.machine = hit ? MACHINES.find(m => m.id === hit[1]) : null;
    this.log(`Bluetooth connected: ${device.name || 'cutter'}`, 'sys');
    return this.machine;
  }

  // writes are serialised: 20-byte ATT payloads, each acknowledged
  write(bytes) {
    const job = this.chain.then(async () => {
      if (!this.device) throw new Error('Not connected');
      for (let o = 0; o < bytes.length; o += BLE.CHUNK) await this.w.writeValueWithResponse(bytes.subarray(o, o + BLE.CHUNK));
    });
    this.chain = job.catch(() => {});
    return job;
  }
  read(timeout = 2000) { return this.q.readFrame(timeout); }
  flush() { this.q.clear(); }
  async close() { const d = this.device; this.device = null; try { d?.gatt.disconnect(); } catch {} }
  get connected() { return !!this.device; }
}

// --- Desktop app (direct connection through the OS printer driver) ------------------------------
// Only available when the page is served by the Sticker Studio desktop helper (native/).
export class NativeTransport {
  static async info() {
    if (!/^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname)) return null;
    try {
      const r = await fetch('/api/info', { cache: 'no-store' });
      const j = await r.json();
      return j.app === 'sticker-studio' ? j : null;
    } catch { return null; }
  }
  static async devices() {
    const r = await fetch('/api/devices', { cache: 'no-store' });
    return r.json();
  }

  constructor(onLog) { this.log = onLog || (() => {}); this.q = new ByteQueue(); this.ws = null; this.machine = null; }

  async connect(dev) {
    const ws = new WebSocket(`ws://${location.host}/api/port?id=${encodeURIComponent(dev.id)}`);
    ws.binaryType = 'arraybuffer';
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = () => rej(new Error('Couldn’t open the cutter. Is Silhouette Studio (or another window) using it?'));
    });
    ws.onmessage = e => this.q.push(new Uint8Array(e.data));
    ws.onclose = e => {
      if (this.ws) { this.log(`Cutter connection closed${e.reason ? ': ' + e.reason : ''}`, 'err'); this.ws = null; this.onDisconnect?.(); }
    };
    this.ws = ws;
    this.machine = machineByPid(dev.vid, dev.pid);
    this.viaAsf = isAsfDevice(dev.vid, dev.pid);
    this.log(`Direct USB connected: ${dev.name}`, 'sys');
    return this.machine;
  }
  async write(bytes) {
    if (!this.ws) throw new Error('Not connected');
    this.ws.send(bytes);
    // simple back-pressure: don't let more than 64 KB queue up in the socket
    while (this.ws && this.ws.bufferedAmount > 65536) await sleep(5);
  }
  read(timeout = 2000) { return this.q.readFrame(timeout); }
  flush() { this.q.clear(); }
  async close() { const ws = this.ws; this.ws = null; ws?.close(); }
  get connected() { return !!this.ws && this.ws.readyState === WebSocket.OPEN; }
}

// --- Simulator ---------------------------------------------------------------------------
export class SimTransport {
  constructor(onLog, machineId = 'portrait4', opts = {}) {
    this.log = onLog || (() => {});
    this.q = new ByteQueue();
    this.machine = MACHINES.find(m => m.id === machineId) || MACHINES[0];
    this.busyUntil = 0; this.es = false; this.connectedFlag = false;
    this.speed = opts.speed ?? 50; // simulated SU per ms when cutting
    this.onMotion = opts.onMotion || null;
    this.pos = [0, 0];
  }
  async connect() { this.connectedFlag = true; this.log(`Simulator connected as ${this.machine.name}`, 'sys'); return this.machine; }
  get connected() { return this.connectedFlag; }
  async close() { this.connectedFlag = false; }
  flush() { this.q.clear(); }
  read(timeout = 2000) { return this.q.readFrame(timeout); }

  // replies arrive a little later, like real hardware (exposes reply/query races in tests)
  reply(s) { const b = new TextEncoder().encode(s + '\x03'); setTimeout(() => this.q.push(b), 30); }

  async write(bytes) {
    if (bytes[0] === ESC && bytes.length === 2) {
      const b = bytes[1];
      if (b === 0x04) { this.busyUntil = performance.now() + 1200; return; }
      if (b === 0x05) this.reply(performance.now() < this.busyUntil ? '1' : '0');
      else if (b === 0x11) this.reply(`${this.machine.name.toUpperCase()} V1.05`);
      else if (b === 0x15) this.reply('2,0');
      else if (b === 0x16) this.reply(String(this.es ? (1 << 8) | (1 << 3) : (1 << 3)));
      return;
    }
    const text = new TextDecoder().decode(bytes);
    let work = 0;
    for (const c of text.split('\x03')) {
      if (!c) continue;
      if (c === 'FG') this.reply(`${this.machine.name} V1.05    `);
      else if (c === 'TR1') this.reply(this.es ? '1' : '0');
      else if (c.startsWith('TR0,')) this.es = c.endsWith('1');
      else if (c.startsWith('TB123') || c.startsWith('TB23')) { this.reply('    0'); work += 1500; }
      else if (c.startsWith('AF')) work += 2500;
      else if (c.startsWith('AH')) work += 1500;
      else if (c[0] === 'M' || c[0] === 'D') {
        const [y, x] = c.slice(1).split(',').map(Number);
        const d = Math.hypot(x - this.pos[0], y - this.pos[1]);
        this.pos = [x, y];
        work += d / this.speed;
        if (this.onMotion) this.onMotion(c[0], x / 20, y / 20);
      }
    }
    this.busyUntil = Math.max(this.busyUntil, performance.now()) + work;
    await sleep(Math.min(work, 400));
  }
}

function hex(n) { return '0x' + n.toString(16).padStart(4, '0'); }
