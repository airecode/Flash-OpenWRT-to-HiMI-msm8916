const fs = require('fs');
const src = fs.readFileSync(require('path').join(__dirname, '..', 'files', 'www', 'luci-static', 'resources', 'view', 'smsmm', 'send.js'), 'utf8');
// pull out the three segmentation pieces and expose estimate()
const m = src.match(/var GSM7 =[\s\S]*?\n}\n/g);
const body = src.slice(src.indexOf('var GSM7 ='), src.indexOf('return view.extend'));
const estimate = new Function(body + '; return estimate;')();

const cases = [
  ['', 0, 'GSM-7', 0],
  ['a', 1, 'GSM-7', 1],
  ['a'.repeat(160), 1, 'GSM-7', 160],
  ['a'.repeat(161), 2, 'GSM-7', 161],
  ['a'.repeat(306), 2, 'GSM-7', 306],
  ['a'.repeat(307), 3, 'GSM-7', 307],
  ['é', 1, 'GSM-7', 1],            // é is in the GSM-7 basic set
  ['ж', 1, 'UCS-2', 1],            // Cyrillic forces UCS-2
  ['ж'.repeat(70), 1, 'UCS-2', 70],
  ['ж'.repeat(71), 2, 'UCS-2', 71],
  ['€', 1, 'GSM-7', 2],            // extended set: 2 septets
  ['{'.repeat(80), 1, 'GSM-7', 160], // 80 * 2 septets = 160 -> still one part
  ['{'.repeat(81), 2, 'GSM-7', 162],
];

let bad = 0;
for (const [text, parts, enc, used] of cases) {
  const r = estimate(text);
  const ok = r.parts === parts && r.enc === enc && r.used === used;
  if (!ok) bad++;
  const label = text.length > 12 ? `${text[0]}x${text.length}` : JSON.stringify(text);
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label.padEnd(12)} parts=${r.parts}(exp ${parts}) enc=${r.enc}(exp ${enc}) used=${r.used}(exp ${used})`);
}
console.log(bad ? `\n${bad} failed` : '\nall segmentation cases passed');
process.exit(bad ? 1 : 0);
