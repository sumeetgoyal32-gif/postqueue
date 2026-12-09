// Try PostQueue on your own computer with made-up data. No Cloudflare, Google or Meta account needed.
// Usage: npm run demo      (then open the address it prints; password: demo)
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const DAY = 86400000;
const now = Date.now();
const day0 = new Date(now); day0.setUTCHours(0, 0, 0, 0);
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const hours = [12.5, 14, 15.5, 18, 20.5]; // hours in UTC, so the pattern is the same everywhere
const hot = { 12.5: 0.8, 14: 1.0, 15.5: 1.5, 18: 2.4, 20.5: 1.2 }; // pretend 18:00 UTC works best
const topics = ['Morning routine', 'Budget travel', 'Street food', 'Desk setup', 'Quick recipe', 'Gym tip', 'Book review', 'City walk'];

let sql = `DELETE FROM history; DELETE FROM posts; DELETE FROM channels; DELETE FROM brands;
INSERT INTO brands (id, name, voice, link) VALUES (1, 'Demo brand', 'Friendly and clear, with a strong hook in the first line.', '');
INSERT INTO channels (id, brand_id, platform, external_id, name, tokens, expires_at, per_day) VALUES
 (1, 1, 'youtube', 'manual:demo-yt', 'Demo YouTube channel', '', 4102444800000, 1),
 (2, 1, 'instagram', 'manual:demo-ig', 'demo.reels', '', 4102444800000, 1);\n`;

let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
for (const ch of [1, 2]) {
  for (let i = 1; i <= 36; i++) {
    const h = hours[Math.floor(rnd() * hours.length)];
    const at = day0.getTime() - i * DAY + h * 3600000;
    const views = Math.round((ch === 1 ? 900 : 600) * hot[h] * (0.5 + rnd()));
    const title = `${topics[i % topics.length]} #${i}`;
    sql += `INSERT INTO history (channel_id, external_id, at, views, scheduled, title) VALUES (${ch}, 'demo-${ch}-${i}', ${at}, ${views}, 0, ${q(title)});\n`;
    sql += `INSERT OR REPLACE INTO metrics (channel_id, external_id, likes, comments, url) VALUES (${ch}, 'demo-${ch}-${i}', ${Math.round(views / 18)}, ${Math.round(views / 90)}, '');\n`;
  }
}
// A few upcoming posts, with a deliberate gap on Instagram so the gap warning has something to show.
const plan = [[1, 1, 18], [1, 2, 18], [1, 3, 14], [1, 5, 18], [2, 1, 20.5], [2, 2, 15.5]];
for (const [ch, d, h] of plan) {
  const at = day0.getTime() + d * DAY + h * 3600000;
  sql += `INSERT INTO posts (channel_id, file_name, title, caption, publish_at, status, updated_at) VALUES (${ch}, ${q(`demo-${d}.mp4`)}, ${q(`${topics[d]} (planned)`)}, 'Sample caption', ${at}, 'external', ${now});\n`;
}
mkdirSync('.wrangler', { recursive: true });
writeFileSync('.wrangler/demo-seed.sql', sql);
if (!existsSync('.dev.vars')) writeFileSync('.dev.vars', `APP_PASSWORD=demo\nAPP_SECRET=${randomBytes(32).toString('hex')}\n`);

const run = (args) => spawnSync('npx', ['wrangler', ...args, '--config', 'wrangler.example.toml'], { stdio: 'inherit', shell: process.platform === 'win32' });
for (const file of ['schema.sql', '.wrangler/demo-seed.sql']) {
  if (run(['d1', 'execute', 'postqueue', '--local', `--file=${file}`]).status) process.exit(1);
}
console.log('\nDemo ready. Open the address below and sign in with the password: demo\n');
run(['dev']);
