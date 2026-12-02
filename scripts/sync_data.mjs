#!/usr/bin/env node
// Mirrors the BTC price + MVRV series into data/ so GitHub Pages serves them
// same-origin (works even where raw.githubusercontent.com is blocked).
// Node 20+, no dependencies.
//
// Safety rules (a bad upstream day must never overwrite good history):
//   - response must be ok and valid JSON of the expected shape
//   - every price must be finite and positive, timestamps strictly increasing
//   - the newest timestamp may not go backwards versus the saved file
//   - the series may not shrink by more than 1% versus the saved file
// A failed file keeps its previous copy; the run fails only if every file failed.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const BASE = 'https://raw.githubusercontent.com/0xtrvkc/dynamic-btc-analytics-dashboard/main/';
const DATA_DIR = new URL('../data/', import.meta.url);
const FILES = ['btc_1h_price.json', 'btc_4h_price.json', 'btc_daily_price.json', 'mvrv.json'];

const ts = s => Date.parse(/T|Z|[+-]\d\d:\d\d$/.test(s) ? (s.endsWith('Z') || /[+-]\d\d:\d\d$/.test(s) ? s : s + 'Z') : s + 'T00:00:00Z');

function summarize(name, json) {
  if (name === 'mvrv.json') {
    const arr = json?.mvrv;
    if (!Array.isArray(arr) || !arr.length) throw new Error('mvrv array missing');
    let last = -Infinity;
    for (const p of arr) {
      const x = typeof p.x === 'number' ? p.x : ts(p.x), y = Number(p.y);
      if (!Number.isFinite(x) || !Number.isFinite(y) || y <= 0) throw new Error('bad MVRV point ' + JSON.stringify(p));
      if (x < last) throw new Error('MVRV out of order');
      last = x;
    }
    return { n: arr.length, last };
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('expected timestamp→price object');
  let last = -Infinity, n = 0;
  for (const [k, v] of Object.entries(json)) {
    const t = ts(k), p = Number(v);
    if (!Number.isFinite(t)) throw new Error('bad timestamp ' + k);
    if (!Number.isFinite(p) || p <= 0) throw new Error('bad price at ' + k);
    if (t <= last) throw new Error('timestamps not increasing at ' + k);
    last = t; n++;
  }
  if (n < 2) throw new Error('too few observations');
  return { n, last };
}

async function sync(name) {
  const res = await fetch(BASE + name, { headers: { 'User-Agent': 'btcEmaCrossBacktest data sync' } });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const text = await res.text();
  const fresh = summarize(name, JSON.parse(text));
  const path = new URL(name, DATA_DIR);
  if (existsSync(path)) {
    const oldText = await readFile(path, 'utf8');
    if (oldText === text) return `${name}: unchanged (${fresh.n} rows)`;
    try {
      const old = summarize(name, JSON.parse(oldText));
      if (fresh.last < old.last) throw new Error(`newest timestamp went backwards (${new Date(fresh.last).toISOString()} < ${new Date(old.last).toISOString()})`);
      if (fresh.n < old.n * 0.99) throw new Error(`series shrank ${old.n} → ${fresh.n}`);
    } catch (e) {
      if (/backwards|shrank/.test(e.message)) throw e; // a corrupt saved copy is simply replaced
    }
  }
  await writeFile(path, text);
  return `${name}: updated (${fresh.n} rows, last ${new Date(fresh.last).toISOString()})`;
}

await mkdir(DATA_DIR, { recursive: true });
let failed = 0;
for (const name of FILES) {
  try { console.log(await sync(name)); }
  catch (e) { failed++; console.error(`::warning::${name}: kept previous copy — ${e.message}`); }
}
if (failed === FILES.length) { console.error('::error::every data file failed'); process.exit(1); }
