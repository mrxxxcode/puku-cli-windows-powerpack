#!/usr/bin/env node
/**
 * tools/check-braces.mjs — brace-balance a source string.
 *
 * Usage: node tools/check-braces.mjs <file>
 *
 * Reports the first unmatched `}` and the final depth. Used while
 * authoring the injected helpers in the bundle patches: a stray brace
 * produces a "SyntaxError: Unexpected token '}'" that points at the
 * whole 10 MB bundle and tells you nothing.
 */
import fs from 'node:fs';

const file = process.argv[2];
if (!file) {
  console.error('usage: node tools/check-braces.mjs <file>');
  process.exit(2);
}

const src = fs.readFileSync(file, 'utf8');

let depth = 0;
let quote = null;
let escaped = false;
let line = 1;

for (let i = 0; i < src.length; i++) {
  const c = src[i];

  if (c === '\n') line++;

  if (quote) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (c === '\\') {
      escaped = true;
      continue;
    }
    if (c === quote) quote = null;
    continue;
  }

  if (c === '"' || c === "'" || c === '`') {
    quote = c;
    continue;
  }

  if (c === '{') depth++;
  if (c === '}') {
    depth--;
    if (depth < 0) {
      console.log(`EXTRA } at line ${line}`);
      console.log(JSON.stringify(src.slice(Math.max(0, i - 160), i + 40)));
      process.exit(1);
    }
  }
}

console.log(`final depth: ${depth}`);
if (depth !== 0) {
  console.log('UNBALANCED');
  process.exit(1);
}
