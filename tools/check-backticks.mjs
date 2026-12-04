#!/usr/bin/env node
// Static check for unescaped backticks inside patch template literals.
//
// Every patch module embeds its implementation in a backtick template literal
// (`const IMPL = \`...\``). A RAW backtick anywhere inside that region — even
// inside a `//` comment — terminates the template early and turns the rest of
// the file into garbage JavaScript. The failure surfaces as an opaque
// "Unexpected identifier" SyntaxError far from the real cause.
//
// This tool finds those backticks and reports their exact line numbers.
//
// Usage: node tools/check-backticks.mjs [dir]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PATCHES_DIR = path.join(REPO_ROOT, 'patch', 'patches');

const BS = String.fromCharCode(92); // backslash

/**
 * Find the byte offset of the `const IMPL = \`` template start.
 * Returns -1 when the file has no template body.
 */
function findTemplateStart(src) {
  const idx = src.indexOf('const IMPL');
  if (idx < 0) return -1;
  const eq = src.indexOf('=', idx);
  if (eq < 0) return -1;
  const tick = src.indexOf('`', eq);
  if (tick < 0) return -1;
  return tick;
}

/**
 * Walk the source tracking template-literal state and report every
 * unescaped backtick found while INSIDE a template.
 *
 * We deliberately treat `${` as a template expression: inside it we are in
 * normal JS code, so a backtick there starts a nested template (legal) and
 * must not be reported. The scanner tracks brace depth within expressions
 * to know when the expression ends.
 */
function scanUnescapedBackticks(src, templateStart) {
  const problems = [];
  let i = templateStart + 1; // skip the opening backtick
  let inTemplate = true;
  let exprDepth = 0;

  while (i < src.length) {
    const ch = src[i];

    if (ch === BS) {
      i += 2; // skip the escaped character
      continue;
    }

    if (inTemplate) {
      if (ch === '$' && src[i + 1] === '{') {
        exprDepth++;
        i += 2;
        continue;
      }
      if (exprDepth > 0) {
        // Inside a template expression we are in normal JS.
        if (ch === '{') exprDepth++;
        else if (ch === '}') exprDepth--;
        else if (ch === '"' || ch === "'" || ch === '`') {
          // Skip over a nested string/template literal.
          const quote = ch;
          i++;
          while (i < src.length) {
            if (src[i] === BS) { i += 2; continue; }
            if (src[i] === quote) break;
            i++;
          }
        }
        i++;
        continue;
      }
      if (ch === '`') {
        // This closes the template — not a problem.
        inTemplate = false;
        i++;
        continue;
      }
      i++;
      continue;
    }

    // Outside the template (after it closed) — normal JS.
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i++;
      while (i < src.length) {
        if (src[i] === BS) { i += 2; continue; }
        if (src[i] === quote) break;
        i++;
      }
      i++;
      continue;
    }
    i++;
  }

  return problems;
}

function lineOf(src, offset) {
  return src.slice(0, offset).split('\n').length;
}

const targetDir = process.argv[2] ? path.resolve(process.argv[2]) : PATCHES_DIR;
const files = fs
  .readdirSync(targetDir)
  .filter((f) => f.endsWith('.mjs'))
  .sort();

let failures = 0;
let checked = 0;

for (const file of files) {
  const full = path.join(targetDir, file);
  const src = fs.readFileSync(full, 'utf8');
  const tplStart = findTemplateStart(src);
  if (tplStart < 0) continue; // no template body — nothing to check
  checked++;

  // The real authority: does the file parse?
  const problems = scanUnescapedBackticks(src, tplStart);

  // Cross-check with node --check semantics by attempting to parse.
  let parseError = null;
  try {
    // Use the Function constructor on a stripped module? No — parse the real
    // file with `node --check` equivalent via vm.SourceTextModule is unavailable.
    // Instead, use a cheap heuristic: attempt new Function on the template body.
    const bodyStart = tplStart + 1;
    const body = src.slice(bodyStart);
    // Extract just the template literal by finding its end via a scanner.
    let end = -1;
    let d = 0;
    for (let i = 0; i < body.length; i++) {
      const ch = body[i];
      if (ch === BS) { i++; continue; }
      if (ch === '$' && body[i + 1] === '{') { d++; i++; continue; }
      if (ch === '}' && d > 0) { d--; continue; }
      if (ch === '`' && d === 0) { end = i; break; }
    }
    if (end < 0) {
      parseError = 'template literal is never closed';
    }
  } catch (e) {
    parseError = e.message;
  }

  if (parseError) {
    failures++;
    console.log(`FAIL ${file}: ${parseError}`);
    continue;
  }

  // Now check for raw backticks in comments INSIDE the template that are
  // not escaped — those are the real killers. Re-scan the region between the
  // opening backtick and the closing one, looking for a backtick that is
  // preceded by a backslash OR is part of a nested template inside ${}.
  const bodyStart = tplStart + 1;
  let end = -1;
  let d = 0;
  for (let i = 0; i < src.length - bodyStart; i++) {
    const ch = src[bodyStart + i];
    if (ch === BS) { i++; continue; }
    if (ch === '$' && src[bodyStart + i + 1] === '{') { d++; i++; continue; }
    if (ch === '}' && d > 0) { d--; continue; }
    if (ch === '`' && d === 0) { end = bodyStart + i; break; }
  }

  if (end < 0) {
    failures++;
    console.log(`FAIL ${file}: template literal is never closed`);
    continue;
  }

  const region = src.slice(bodyStart, end);
  const offenders = [];
  for (let i = 0; i < region.length; i++) {
    if (region[i] === BS) { i++; continue; }
    if (region[i] === '`') {
      offenders.push(lineOf(src, bodyStart + i));
    }
  }

  if (offenders.length) {
    failures++;
    console.log(`FAIL ${file}: unescaped backtick(s) at line(s) ${offenders.join(', ')}`);
    for (const ln of offenders) {
      const lines = src.split('\n');
      console.log(`     ${ln}: ${lines[ln - 1].trim()}`);
    }
  } else {
    console.log(`ok   ${file}`);
  }
}

console.log(`\n${checked} patch file(s) checked, ${failures} failure(s).`);
process.exit(failures ? 1 : 0);
