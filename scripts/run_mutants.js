'use strict';
/** Run every generated mutant through verifier/verify.js; expect all to FAIL. */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'verification/mutants');
const VER = path.join(ROOT, 'verification');
const manifest = JSON.parse(fs.readFileSync(path.join(OUT, 'manifest.json'), 'utf8'));
const sanitize = s => String(s)
  .replace(/[A-Za-z]:[\\/][^\s"'()]*delivery-18729/g, '<delivery-root>')
  .replace(/\/c\/[^\s"'()]*delivery-18729/g, '<delivery-root>')
  .replace(/[A-Za-z]:[\\/][^\s"'()]*[\\/]WorkBuddy[\\/][^\s"'()]*/g, '<local-path>');
let caught = 0;
const summary = [];
for (const m of manifest) {
  const entry = path.join(OUT, m.entry);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'verifier/verify.js'), entry], { encoding: 'utf8' });
  const text = sanitize('$ node verifier/verify.js ' + path.relative(ROOT, entry).replace(/\\/g, '/') + '\n' +
    (r.stdout || '') + (r.stderr || '') + 'exit code: ' + r.status + '\n');
  fs.writeFileSync(path.join(VER, 'mutation-' + m.id + '.log'), text);
  const lines = (r.stdout || '').split(/\r?\n/);
  const result = lines.find(l => l.startsWith('RESULT ')) || 'RESULT ERROR';
  const line = lines.find(l => l.includes('checks:')) || '';
  const fails = lines.filter(l => l.startsWith('[FAIL] ')).slice(0, 6);
  const ok = result === 'RESULT FAIL';
  if (ok) caught++;
  summary.push({ id: m.id, severity: m.severity, desc: m.desc, result, summary: line, intercepted: ok });
  console.log(m.id + ' [' + m.severity + '] ' + result + ' | ' + line + ' | ' + m.desc);
}
fs.writeFileSync(path.join(VER, 'mutation-summary.json'),
  JSON.stringify({ total: manifest.length, intercepted: caught, results: summary }, null, 2) + '\n');
console.log(caught === manifest.length
  ? 'MUTATION PASS (' + caught + '/' + manifest.length + ' intercepted)'
  : 'MUTATION FAIL (' + caught + '/' + manifest.length + ' intercepted)');
process.exitCode = caught === manifest.length ? 0 : 1;
