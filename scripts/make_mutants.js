'use strict';
/** Generate 6 single-point P0/P1 mutants of the reference solution. */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'solution/miniprogram');
const OUT = path.join(ROOT, 'verification/mutants');

const mutants = [
  { id: 'mP0A', severity: 'P0', file: 'services/bookingService.js',
    find: 'for (let attempt = 0; attempt < 3; attempt++) {',
    repl: 'for (let attempt = 0; attempt < 1; attempt++) {',
    desc: 'remove CAS retry on SLOT_CONFLICT' },
  { id: 'mP0B', severity: 'P0', file: 'services/bookingService.js',
    find: "      try { yield step('book', 'passUnfreeze', () => gateway.passUnfreeze({ passId, bookingId, at })); }\n      catch (_) { /* best-effort compensation; local state still rolls back */ }",
    repl: '      /* mutant: passUnfreeze compensation removed */',
    desc: 'remove passUnfreeze compensation on slot contention/SLOT_FULL' },
  { id: 'mP1A', severity: 'P1', file: 'services/bookingService.js',
    find: "      if (reserved) {\n        try { yield step('book', 'slotRelease', () => gateway.slotRelease({ storeId, slotId, bookingId, at })); }\n        catch (_) { /* best-effort compensation; local state still rolls back */ }\n      }",
    repl: '      /* mutant: slotRelease compensation removed */',
    desc: 'remove slotRelease compensation on bookingCreate failure' },
  { id: 'mP1B', severity: 'P1', file: 'services/bookingService.js',
    find: '    if (out && typeof out.then === \'function\') {\n      return out.then(v => advance(gen.next(v)), e => advance(gen.throw(e)));',
    repl: '    if (false && out && typeof out.then === \'function\') {\n      return out.then(v => advance(gen.next(v)), e => advance(gen.throw(e)));',
    desc: 'disable Promise gateway driver branch' },
  { id: 'mP1C', severity: 'P1', file: 'services/bookingService.js',
    find: '    if (at < Date.parse(slot.startsAt) - 900000) throw err(\'TOO_EARLY\');',
    repl: '    /* mutant: redeem window guard removed */',
    desc: 'remove TOO_EARLY redeem window check' },
  { id: 'mP1D', severity: 'P1', file: 'services/bookingService.js',
    find: '    if (pass.frozenUses > 0) throw err(\'PASS_HAS_ACTIVE_HOLDS\');',
    repl: '    /* mutant: active holds guard removed */',
    desc: 'remove PASS_HAS_ACTIVE_HOLDS refund guard' }
];

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const a = path.join(src, ent.name), b = path.join(dst, ent.name);
    if (ent.isDirectory()) copyDir(a, b);
    else fs.writeFileSync(b, fs.readFileSync(a));
  }
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const manifest = [];
for (const m of mutants) {
  const dst = path.join(OUT, m.id);
  copyDir(SRC, path.join(dst, 'miniprogram'));
  const target = path.join(dst, 'miniprogram', m.file);
  const src = fs.readFileSync(target, 'utf8');
  if (!src.includes(m.find)) throw new Error('anchor not found for ' + m.id);
  fs.writeFileSync(target, src.replace(m.find, m.repl), 'utf8');
  manifest.push({ ...m, entry: m.id + '/miniprogram/services/bookingService.js' });
}
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('MUTANTS MADE count=' + manifest.length);
