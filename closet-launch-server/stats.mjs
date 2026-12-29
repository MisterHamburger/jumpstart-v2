// Shows Closet Launch visits and applications by source. Uses this computer's Netlify login.
//   node closet-launch-server/stats.mjs        last 30 days
//   node closet-launch-server/stats.mjs 7      last 7 days
import { execFileSync } from 'node:child_process';
const SITE = '290c4430-3b76-42c7-a647-07609c7972d0', FORM = '6b333fd2f0b0a0bcbc6f8066', LAUNCH = '2026-12-29T06:00:00Z';
const days = +process.argv[2] || 30;
const netlify = (...a) => execFileSync('npx', ['netlify', ...a], { encoding: 'utf8', maxBuffer: 1e9, env: { ...process.env, NETLIFY_SITE_ID: SITE } });
const central = d => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
const since = central(Date.now() - (days - 1) * 864e5);
const add = (o, k, f) => { (o[k] ??= { visits: 0, applications: 0 })[f]++; };
const byDay = {}, bySource = {};

for (const { key } of JSON.parse(netlify('blobs:list', 'visits', '--json')).blobs) {
  const [day, source] = key.split('/');
  if (day < since || source === 'test') continue;
  add(byDay, day, 'visits'); add(bySource, source, 'visits');
}
// Same rules the page uses to name a visit's source.
const name = from => {
  const p = Object.fromEntries((from || '').split(' ').filter(s => s.includes('=')).map(s => s.split('=')));
  let s = p.ref || p.utm_source || (p.gclid && 'google-ads') || (p.fbclid && 'facebook-instagram');
  if (!s) try { s = new URL(from).hostname.replace(/^www\./, ''); } catch { s = 'direct'; }
  return s.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 40) || 'direct';
};
for (let page = 1; ; page++) {
  const rows = JSON.parse(netlify('api', 'listFormSubmissions', '--data', JSON.stringify({ form_id: FORM, per_page: 100, page })));
  for (const r of rows) {
    const day = central(r.created_at), source = name(r.data['came-from']);
    if (r.created_at < LAUNCH || day < since || source === 'test') continue;
    add(byDay, day, 'applications'); add(bySource, source, 'applications');
  }
  if (rows.length < 100) break;
}
const show = (title, o, sort) => { console.log(`\n${title}`); Object.keys(o).length ? console.table(Object.fromEntries(Object.entries(o).sort(sort))) : console.log('  Nothing yet'); };
const sum = f => Object.values(byDay).reduce((n, d) => n + d[f], 0);
console.log(`Last ${days} days: ${sum('visits')} visits, ${sum('applications')} applications`);
show('Where they came from', bySource, (a, b) => b[1].visits - a[1].visits);
show('By day', byDay, (a, b) => a[0] < b[0] ? 1 : -1);
