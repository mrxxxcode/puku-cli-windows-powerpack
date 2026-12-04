#!/usr/bin/env node
/**
 * Search the live puku-cli bundle for candidate anchors.
 *
 * Usage: node tools/find-anchors.mjs "<needle>" [maxHits]
 *
 * Prints each match with its byte offset, the surrounding context and the
 * line number, so an anchor can be picked precisely. The count of matches is
 * what decides whether a string is usable as a patch anchor (must be
 * exactly 1).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

const needle = process.argv[2];
if (!needle) {
  console.error('usage: node tools/find-anchors.mjs "<needle>" [maxHits]');
  process.exit(2);
}
const maxHits = Number(process.argv[3] || 10);

function locateBundle() {
  const candidates = [];
  const appData = process.env.APPDATA;
  if (appData) {
    candidates.push(
      path.join(appData, 'npm', 'node_modules', '@puku', 'puku-cli', 'dist', 'cli.mjs')
    );
  }
  candidates.push(
    path.join(
      os.homedir(),
      'AppData', 'Roaming', 'npm', 'node_modules', '@puku', 'puku-cli', 'dist', 'cli.mjs'
    )
  );
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  try {
    const out = execSync('npm root -g', { encoding: 'utf8' }).trim();
    const c = path.join(out, '@puku', 'puku-cli', 'dist', 'cli.mjs');
    if (fs.existsSync(c)) return c;
  } catch {}
  return null;
}

const bundle = locateBundle();
if (!bundle) {
  console.error('could not locate the puku-cli bundle');
  process.exit(2);
}

const src = fs.readFileSync(bundle, 'utf8');
const hits = [];
let idx = src.indexOf(needle);
while (idx >= 0 && hits.length < maxHits) {
  hits.push(idx);
  idx = src.indexOf(needle, idx + 1);
}

console.log(`bundle: ${bundle}`);
console.log(`needle: ${JSON.stringify(needle)}`);
console.log(`matches: ${hits.length}${hits.length >= maxHits ? ' (truncated)' : ''}\n`);

// Precompute line-start offsets so we can report line numbers cheaply.
const lineStarts = [0];
for (let i = 0; i < src.length; i++) {
  if (src[i] === '\n') lineStarts.push(i + 1);
}
function lineOf(offset) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

for (const h of hits) {
  const line = lineOf(h);
  console.log(`--- offset ${h}  line ${line} ---`);
  const start = Math.max(0, h - 220);
  const end = Math.min(src.length, h + needle.length + 220);
  console.log(src.slice(start, end));
  console.log('');
}
