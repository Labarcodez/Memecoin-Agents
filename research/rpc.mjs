// Throttled JSON-RPC helper for research scripts (free public endpoints only; one call at a time).
const URLS = ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'];
const GAP_MS = Number(process.env.GAP_MS || 350);
let last = 0, calls = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
export async function rpc(method, params) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const url = URLS[attempt % URLS.length];
    const wait = last + GAP_MS - Date.now(); if (wait > 0) await sleep(wait);
    last = Date.now(); calls++;
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(20000),
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      if (r.status === 429) { await sleep(2000 * (attempt + 1)); continue; }
      const j = await r.json();
      if (j.error) { if (/429|rate|Too many/i.test(j.error.message)) { await sleep(2000 * (attempt + 1)); continue; } throw new Error(method + ': ' + j.error.message); }
      return j.result;
    } catch (e) { if (attempt === 5) throw e; await sleep(1000 * (attempt + 1)); }
  }
}
export const rpcCalls = () => calls;
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58(buf) {
  let n = 0n; for (const x of buf) n = n * 256n + BigInt(x);
  let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const x of buf) { if (x === 0) s = '1' + s; else break; }
  return s;
}
export const u64 = (b, o) => new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(o, true);
export const i64 = (b, o) => new DataView(b.buffer, b.byteOffset, b.byteLength).getBigInt64(o, true);
export const i128 = (b, o) => { const lo = u64(b, o), hi = new DataView(b.buffer, b.byteOffset, b.byteLength).getBigInt64(o + 8, true); return (hi << 64n) + lo; };
export const fromB64 = s => Buffer.from(s, 'base64');
// Borsh reader
export function reader(b, start = 8) {
  let o = start;
  const need = n => { if (o + n > b.length) throw new RangeError('short'); };
  return {
    get off() { return o; },
    pk() { need(32); const s = b58(b.subarray(o, o + 32)); o += 32; return s; },
    u64() { need(8); const v = u64(b, o); o += 8; return v; },
    i64() { need(8); const v = i64(b, o); o += 8; return v; },
    i128() { need(16); const v = i128(b, o); o += 16; return v; },
    u16() { need(2); const v = b[o] | (b[o + 1] << 8); o += 2; return v; },
    u8() { need(1); return b[o++]; },
    bool() { need(1); return b[o++] === 1; },
    str() { need(4); const n = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(o, true); o += 4; need(n); const s = Buffer.from(b.subarray(o, o + n)).toString('utf8'); o += n; return s; },
    vec(f) { need(4); const n = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(o, true); o += 4; const out = []; for (let i = 0; i < n; i++) out.push(f(this)); return out; },
  };
}
