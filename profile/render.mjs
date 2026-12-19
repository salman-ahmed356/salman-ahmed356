// Draws every profile card as an animated SVG (light + dark) into profile/cards/
// and writes README.md. Edit profile/config.json, not this file, to change your details.
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import path from 'node:path';
import sharp from 'sharp';
import subsetFont from 'subset-font';
import * as icons from 'simple-icons';

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(dir);
const require = createRequire(import.meta.url);
const config = JSON.parse(await readFile(path.join(dir, 'config.json'), 'utf8'));

// ---------- colours ----------
const THEMES = {
  light: {
    card: '#FBF3EC', border: '#EAD3CC', text: '#1E0B0C', muted: '#7A5E5A',
    sq: ['#F1E2DD', '#F7C6BF', '#F08A80', '#E1141A', '#9A0B10'],
  },
  dark: {
    card: '#140A0B', border: '#2E1A1C', text: '#FBF3EC', muted: '#A98F8B',
    sq: ['#24100F', '#5A0D12', '#9A1218', '#E1141A', '#FF5A5E'],
  },
};
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const rgbHex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
// t = 0 is the empty square, t = 1 the fullest one; in between is blended across the five stops.
function ramp(theme, t) {
  const stops = theme.sq.map(hexRgb);
  const x = Math.min(Math.max(t, 0), 1) * (stops.length - 1);
  const i = Math.min(Math.floor(x), stops.length - 2);
  const f = x - i;
  return rgbHex(stops[i].map((v, k) => v + (stops[i + 1][k] - v) * f));
}

// ---------- helpers ----------
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const r2 = (n) => Math.round(n * 100) / 100;
const CHAR_W = 0.6; // JetBrains Mono advance width, in em
function wrap(text, maxChars) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && (line + ' ' + word).length > maxChars) { lines.push(line); line = word; } else line = line ? line + ' ' + word : word;
  }
  if (line) lines.push(line);
  return lines;
}
const clip = (text, maxChars) => (text.length <= maxChars ? text : text.slice(0, Math.max(1, maxChars - 1)).trimEnd() + '…');
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = (iso) => { const d = new Date(iso + 'T00:00:00Z'); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`; };
const fmtNum = (n) => n.toLocaleString('en-US');
const delay = (s) => `style="animation-delay:${r2(s)}s"`;

// ---------- font ----------
const fontDir = path.join(path.dirname(require.resolve('@fontsource/jetbrains-mono/package.json')), 'files');
const fontFiles = {
  400: await readFile(path.join(fontDir, 'jetbrains-mono-latin-400-normal.woff2')),
  700: await readFile(path.join(fontDir, 'jetbrains-mono-latin-700-normal.woff2')),
};
async function fontCss(body) {
  // Only the characters this card shows go into the embedded font.
  const texts = [...body.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].map((m) => unesc(m[1].replace(/<[^>]+>/g, '')));
  const chars = [...new Set(texts.join('') + ' ')].join('');
  let css = '';
  for (const [weight, buf] of Object.entries(fontFiles)) {
    const sub = await subsetFont(buf, chars, { targetFormat: 'woff2' });
    css += `@font-face{font-family:'JBM';font-weight:${weight};src:url(data:font/woff2;base64,${sub.toString('base64')}) format('woff2')}`;
  }
  return css;
}

// ---------- icons ----------
const LINE_ICONS = {
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  linkedin: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 10.5v6"/><circle cx="8" cy="7.5" r=".6"/><path d="M12 16.5v-6M12 13.2a2.8 2.8 0 0 1 5.6 0v3.3"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 6l8.5 7 8.5-7"/>',
};
function icon(slug, x, y, size, color) {
  const key = 'si' + slug.charAt(0).toUpperCase() + slug.slice(1);
  const s = size / 24;
  const si = icons[key];
  if (si) return `<path transform="translate(${r2(x)} ${r2(y)}) scale(${r2(s)})" fill="${color}" d="${si.path}"/>`;
  const line = LINE_ICONS[slug] || LINE_ICONS.globe;
  return `<g transform="translate(${r2(x)} ${r2(y)}) scale(${r2(s)})" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${line}</g>`;
}
function iconTitle(slug) {
  const si = icons['si' + slug.charAt(0).toUpperCase() + slug.slice(1)];
  const short = { jsonwebtokens: 'JWT', socketdotio: 'Socket.io', tailwindcss: 'Tailwind', nodedotjs: 'Node.js', amazonwebservices: 'AWS' };
  return short[slug] || si?.title || slug;
}

// ---------- card frame + animation ----------
// Every card loops: build, hold, clear, build again. Each animated piece uses the same period,
// so its delay sets both when it appears and when it clears, and the whole card ripples.
function animCss(T, extra = '') {
  return `
.t{font-family:'JBM',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.p,.f,.d,.fl{transform-box:fill-box;transform-origin:center;animation-duration:${T}s;animation-iteration-count:infinite;animation-fill-mode:both;animation-timing-function:cubic-bezier(.2,.8,.2,1)}
.p{animation-name:pop}.f{animation-name:fade}.d{animation-name:drop}.fl{animation-name:flip}
@keyframes pop{0%{opacity:0;transform:scale(.2)}4%{opacity:1;transform:scale(1)}88%{opacity:1;transform:scale(1)}93%,100%{opacity:0;transform:scale(.2)}}
@keyframes fade{0%{opacity:0}4%{opacity:1}88%{opacity:1}93%,100%{opacity:0}}
@keyframes drop{0%{opacity:0;transform:translateY(-70px)}5%{opacity:1;transform:translateY(0)}88%{opacity:1;transform:translateY(0)}93%,100%{opacity:0;transform:translateY(0)}}
@keyframes flip{0%{opacity:0;transform:scaleX(0)}5%{opacity:1;transform:scaleX(1)}88%{opacity:1;transform:scaleX(1)}93%,100%{opacity:0;transform:scaleX(0)}}
${extra}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}`;
}
async function card({ w, h, th, body, T = 12, css = '', sample = false, label = '' }) {
  const top = label ? `<text class="t" x="28" y="40" font-size="15" fill="${th.muted}">${esc(label)}</text>` : '';
  const badge = sample
    ? `<g><rect x="${w - 132}" y="20" width="108" height="26" rx="6" fill="none" stroke="${th.border}"/><text class="t" x="${w - 78}" y="38" font-size="13" text-anchor="middle" fill="${th.muted}">Sample data</text></g>`
    : '';
  const inner = `${top}${badge}${body}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img">
<style>${await fontCss(inner)}${animCss(T, css)}</style>
<rect x=".5" y=".5" width="${w - 1}" height="${h - 1}" rx="14" fill="${th.card}" stroke="${th.border}"/>
${inner}
</svg>`;
}

// ---------- 5x7 pixel font for the name ----------
const GLYPHS = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'], B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'], D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'], F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01111'], H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'], J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'], L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'], N: ['10001', '10001', '11001', '10101', '10011', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'], P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'], R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'], T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'], V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '10101', '01010'], X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'], Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

// ---------- data ----------
function sampleData() {
  const rand = rng(7);
  const calendar = [];
  const end = new Date();
  for (let i = 364; i >= 0; i--) {
    const d = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - i));
    const r = rand();
    calendar.push({ date: d.toISOString().slice(0, 10), count: r < 0.55 ? 0 : Math.ceil((r - 0.5) * 14) });
  }
  return { sample: true, commits: 420, prs: 12, issues: 6, stars: 9, repos: 8, followers: 10, languages: { Python: 60, JavaScript: 30, CSS: 10 }, calendar };
}
const dataFile = path.join(dir, 'data', 'github.json');
const data = existsSync(dataFile) ? JSON.parse(await readFile(dataFile, 'utf8')) : sampleData();
const isSample = !!data.sample;

const cal = [...data.calendar].sort((a, b) => (a.date < b.date ? -1 : 1));
const totalContrib = cal.reduce((s, d) => s + d.count, 0);
const activeDays = cal.filter((d) => d.count > 0).length;
function streaks() {
  let best = { len: 0, start: null, end: null };
  let run = 0, runStart = null;
  for (const d of cal) {
    if (d.count > 0) {
      if (!run) runStart = d.date;
      run++;
      if (run > best.len) best = { len: run, start: runStart, end: d.date };
    } else run = 0;
  }
  // Current streak: today may not have a contribution yet, so a streak that ended yesterday still counts.
  let i = cal.length - 1;
  if (i >= 0 && cal[i].count === 0) i--;
  let cur = 0;
  const curEnd = cal[i]?.date;
  while (i >= 0 && cal[i].count > 0) { cur++; i--; }
  return { best, cur: { len: cur, start: cur ? cal[i + 1].date : null, end: cur ? curEnd : null } };
}
const streak = streaks();
const METRICS = {
  commits: { label: 'commits', value: data.commits },
  contributions: { label: 'contributions', sub: 'last year', value: totalContrib },
  activeDays: { label: 'active days', sub: 'last year', value: activeDays },
  repos: { label: 'repos', value: data.repos },
  prs: { label: 'pull requests', value: data.prs },
  issues: { label: 'issues', value: data.issues },
  stars: { label: 'stars', value: data.stars },
  followers: { label: 'followers', value: data.followers },
};

// ---------- cards ----------
async function avatarPixels(N) {
  const file = ['avatar.png', 'avatar.jpg', 'avatar.jpeg'].map((f) => path.join(dir, f)).find(existsSync);
  if (!file) return null;
  const { data: px } = await sharp(file).resize(N, N, { fit: 'cover', position: 'attention', kernel: 'lanczos3' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const cells = [];
  for (let i = 0; i < N * N; i++) {
    const [r, g, b, a] = [px[i * 4], px[i * 4 + 1], px[i * 4 + 2], px[i * 4 + 3]];
    cells.push({ fg: a >= 128, lum: 0.299 * r + 0.587 * g + 0.114 * b });
  }
  // Stretch contrast using only the person, so the background can't flatten the face.
  const lums = cells.filter((c) => c.fg).map((c) => c.lum).sort((a, b) => a - b);
  const lo = lums[Math.floor(lums.length * 0.03)] ?? 0;
  const hi = lums[Math.floor(lums.length * 0.97)] ?? 255;
  for (const c of cells) c.t = Math.min(Math.max((c.lum - lo) / Math.max(hi - lo, 1), 0), 1);
  return cells;
}

async function headerCard(th, mode) {
  const W = 1280, H = 420;
  let body = '';
  // Face: 40x40 squares in 7 shades. Light mode: dark pixels get the deep reds. Dark mode: bright pixels do.
  const N = 40, cell = 9, sq = 7.6, fx = 34, fy = 30;
  body += `<defs><pattern id="e" x="${fx}" y="${fy}" width="${cell}" height="${cell}" patternUnits="userSpaceOnUse"><rect width="${sq}" height="${sq}" rx="1.6" fill="${th.sq[0]}"/></pattern></defs>`;
  body += `<rect x="${fx}" y="${fy}" width="${N * cell}" height="${N * cell}" fill="url(#e)"/>`;
  const face = await avatarPixels(N);
  if (face) {
    const rand = rng(11);
    face.forEach((c, i) => {
      if (!c.fg) return;
      const x = i % N, y = Math.floor(i / N);
      // Light mode starts its shades higher and leans darker, or skin fades into the empty squares.
      const v = mode === 'light' ? Math.pow(1 - c.t, 0.8) : c.t;
      const level = Math.min(6, Math.floor(v * 7)); // 0..6 -> 7 shades
      const base = mode === 'light' ? 0.3 : 0.18;
      const fill = ramp(th, base + (level / 6) * (1 - base));
      body += `<rect class="p" x="${r2(fx + x * cell)}" y="${r2(fy + y * cell)}" width="${sq}" height="${sq}" rx="1.6" fill="${fill}" ${delay((x + y) * 0.03 + rand() * 0.25)}/>`;
    });
  }
  // Name: a 5x7 pixel font on a grid that starts as a random contribution graph.
  const name = config.headerName.toUpperCase().slice(0, 8);
  const cols = name.length * 6 - 1 + 4, rows = 11;
  const gx = 440, gy = 34, gw = W - gx - 36;
  const step = Math.min(Math.floor(gw / cols), 24), s = step - 4;
  const on = new Set();
  [...name].forEach((ch, k) => (GLYPHS[ch] || GLYPHS[' ']).forEach((row, ry) => [...row].forEach((b, rx) => b === '1' && on.add(`${2 + k * 6 + rx},${2 + ry}`))));
  const rand = rng(23);
  let noise = '', lit = '', clipRects = '';
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const px = gx + x * step, py = gy + y * step;
    if (on.has(`${x},${y}`)) {
      lit += `<rect class="p" x="${px}" y="${py}" width="${s}" height="${s}" rx="3" fill="${th.sq[4]}" ${delay(0.9 + x * 0.06 + y * 0.01)}/>`;
      clipRects += `<rect x="${px}" y="${py}" width="${s}" height="${s}" rx="3"/>`;
      noise += `<rect x="${px}" y="${py}" width="${s}" height="${s}" rx="3" fill="${th.sq[0]}"/>`;
    } else {
      const r = rand();
      const lv = r < 0.55 ? 0 : r < 0.84 ? 1 : r < 0.97 ? 2 : 3;
      noise += `<rect x="${px}" y="${py}" width="${s}" height="${s}" rx="3" fill="${th.sq[lv]}"/>`;
    }
  }
  const T = 12, glow = mode === 'light' ? '#FFFFFF' : '#FFE3E1';
  body += `<g class="dim">${noise}</g>${lit}`;
  body += `<defs><clipPath id="nm">${clipRects}</clipPath><linearGradient id="sw" x1="0" x2="1"><stop offset="0" stop-color="${glow}" stop-opacity="0"/><stop offset=".5" stop-color="${glow}" stop-opacity=".75"/><stop offset="1" stop-color="${glow}" stop-opacity="0"/></linearGradient></defs>`;
  body += `<g clip-path="url(#nm)"><rect class="sw" x="${gx - 220}" y="${gy}" width="200" height="${rows * step}" fill="url(#sw)"/></g>`;
  // Role, location and handle.
  const ty = gy + rows * step + 44;
  // Break after each sentence when the role is two short ones; otherwise wrap to width.
  const maxRole = Math.floor(gw / (22 * CHAR_W));
  const sentences = config.role.match(/[^.]+\.?/g).map((s) => s.trim());
  const roleLines = sentences.length === 2 && sentences.every((s) => s.length <= maxRole) ? sentences : wrap(config.role, maxRole);
  roleLines.forEach((l, i) => (body += `<text class="t f" x="${gx}" y="${ty + i * 32}" font-size="22" fill="${th.text}" ${delay(2.4 + i * 0.15)}>${esc(l)}</text>`));
  const meta = [config.location, `github.com/${config.username}`].filter(Boolean).join('  ·  ');
  body += `<text class="t f" x="${gx}" y="${ty + roleLines.length * 32 + 8}" font-size="17" fill="${th.muted}" ${delay(2.8)}>${esc(meta)}</text>`;
  const css = `.dim{opacity:.4;animation:dim ${T}s linear infinite both}
@keyframes dim{0%,6%{opacity:1}22%,88%{opacity:.4}94%,100%{opacity:1}}
.sw{animation:sweep ${T}s ease-in-out infinite both}
@keyframes sweep{0%,26%{transform:translateX(0)}44%,100%{transform:translateX(${gw + 420}px)}}`;
  return card({ w: W, h: H, th, body, T, css });
}

async function aboutCard(th) {
  const W = 1280, items = config.about, rowH = 58, top = 96;
  const H = top + items.length * rowH + 14;
  let body = `<text class="t" x="28" y="44" font-size="16" fill="${th.muted}"><tspan fill="${th.sq[3]}">$</tspan> git log --graph --oneline</text>`;
  const lx = 50, fs = 20, cw = fs * CHAR_W;
  const y0 = top + 4, yN = top + (items.length - 1) * rowH + 4;
  const len = yN - y0;
  body += `<line class="ln" x1="${lx}" y1="${y0}" x2="${lx}" y2="${yN}" stroke="${th.sq[3]}" stroke-width="3" stroke-linecap="round"/>`;
  items.forEach((it, i) => {
    const y = top + i * rowH;
    const hash = createHash('sha1').update(it.message).digest('hex').slice(0, 7);
    const d = 0.3 + i * 0.55;
    const dateX = W - 36, dateStart = dateX - it.date.length * cw;
    let x = lx + 34;
    let row = `<rect class="p" x="${lx - 9}" y="${y - 5}" width="18" height="18" rx="4" fill="${i === 0 ? th.sq[4] : th.sq[3]}" ${delay(d)}/>`;
    let line = `<tspan fill="${th.sq[3]}">${hash}</tspan> `;
    x += 8 * cw;
    if (i === 0) { line += `<tspan fill="${th.sq[4]}" font-weight="700">(HEAD -&gt; main)</tspan> `; x += 15 * cw; }
    const maxChars = Math.floor((dateStart - 24 - x) / cw);
    line += `<tspan fill="${th.text}">${esc(clip(it.message, maxChars))}</tspan>`;
    row += `<text class="t f" x="${lx + 34}" y="${y + 10}" font-size="${fs}" ${delay(d + 0.1)}>${line}</text>`;
    row += `<text class="t f" x="${dateX}" y="${y + 10}" font-size="${fs}" text-anchor="end" fill="${th.muted}" ${delay(d + 0.2)}>${esc(it.date)}</text>`;
    body += row;
  });
  const T = 12;
  const css = `.ln{stroke-dasharray:${len};animation:draw ${T}s linear infinite both}
@keyframes draw{0%,2%{stroke-dashoffset:${len}}${r2(((0.3 + (items.length - 1) * 0.55) / T) * 100)}%{stroke-dashoffset:0}88%{stroke-dashoffset:0}93%,100%{stroke-dashoffset:${len}}}`;
  return card({ w: W, h: H, th, body, T, css });
}

async function stackCard(th) {
  const W = 1280, per = 8, gap = 16, pad = 40;
  const tw = (W - pad * 2 - gap * (per - 1)) / per, thh = 118;
  const rows = Math.ceil(config.stack.length / per);
  const H = 70 + rows * thh + (rows - 1) * gap + 34;
  let body = `<text class="t" x="28" y="44" font-size="16" fill="${th.muted}"><tspan fill="${th.sq[3]}">$</tspan> ls ~/stack</text>`;
  config.stack.forEach((slug, i) => {
    const x = pad + (i % per) * (tw + gap), y = 70 + Math.floor(i / per) * (thh + gap);
    body += `<g class="fl" ${delay(0.2 + i * 0.12)}><rect x="${r2(x)}" y="${y}" width="${r2(tw)}" height="${thh}" rx="10" fill="${th.sq[0]}"/>`;
    body += icon(slug, x + tw / 2 - 22, y + 18, 44, th.text);
    body += `<text class="t" x="${r2(x + tw / 2)}" y="${y + thh - 18}" font-size="16" text-anchor="middle" fill="${th.text}">${esc(iconTitle(slug))}</text></g>`;
  });
  return card({ w: W, h: H, th, body, T: 12 });
}

async function statsCard(th) {
  const W = 630, H = 400;
  const metrics = config.stats.map((k) => METRICS[k]).filter(Boolean);
  const max = Math.max(...metrics.map((m) => m.value), 1);
  const maxBlocks = 10, bh = 16, bg = 4, base = 318;
  const slot = (W - 60) / metrics.length, tw = Math.min(84, slot - 30);
  let body = `<text class="t" x="28" y="44" font-size="16" fill="${th.muted}"><tspan fill="${th.sq[3]}">$</tspan> git stats</text>`;
  metrics.forEach((m, k) => {
    const cx = 30 + slot * k + slot / 2;
    // Log scale, so a 6 still shows next to a 400.
    const n = m.value > 0 ? Math.max(1, Math.round((Math.log10(m.value + 1) / Math.log10(max + 1)) * maxBlocks)) : 0;
    for (let j = 0; j < n; j++) {
      const y = base - (j + 1) * (bh + bg) + bg;
      body += `<rect class="d" x="${r2(cx - tw / 2)}" y="${y}" width="${r2(tw)}" height="${bh}" rx="3" fill="${ramp(th, 0.35 + (j / (maxBlocks - 1)) * 0.65)}" ${delay(0.3 + k * 0.3 + j * 0.08)}/>`;
    }
    const topY = base - n * (bh + bg) - 12;
    body += `<text class="t f" x="${r2(cx)}" y="${topY}" font-size="26" font-weight="700" text-anchor="middle" fill="${th.text}" ${delay(0.4 + k * 0.3 + n * 0.08)}>${fmtNum(m.value)}</text>`;
    body += `<line x1="${r2(cx - tw / 2 - 8)}" y1="${base + 6}" x2="${r2(cx + tw / 2 + 8)}" y2="${base + 6}" stroke="${th.border}" stroke-width="2"/>`;
    body += `<text class="t" x="${r2(cx)}" y="${base + 34}" font-size="15" text-anchor="middle" fill="${th.text}">${esc(m.label)}</text>`;
    if (m.sub) body += `<text class="t" x="${r2(cx)}" y="${base + 54}" font-size="13" text-anchor="middle" fill="${th.muted}">${esc(m.sub)}</text>`;
  });
  return card({ w: W, h: H, th, body, T: 12, sample: isSample });
}

function languageShares() {
  const skip = new Set(config.excludeLanguages || []);
  const entries = Object.entries(data.languages).filter(([k]) => !skip.has(k)).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((s, e) => s + e[1], 0) || 1;
  let list = entries.map(([name, size]) => ({ name, pct: (size / total) * 100 }));
  const main = list.filter((l, i) => i < 4 && l.pct >= 1);
  const rest = list.filter((l) => !main.includes(l)).reduce((s, l) => s + l.pct, 0);
  if (rest > 0) main.push({ name: 'Other', pct: rest });
  // Largest remainder, so the squares always add up to exactly 100.
  main.forEach((l) => (l.sq = Math.floor(l.pct)));
  let left = 100 - main.reduce((s, l) => s + l.sq, 0);
  [...main].sort((a, b) => (b.pct % 1) - (a.pct % 1)).forEach((l) => { if (left > 0) { l.sq++; left--; } });
  return main.filter((l) => l.sq > 0);
}

async function languagesCard(th) {
  const W = 630, H = 400, langs = languageShares();
  const shades = [1, 0.74, 0.5, 0.32, 0.2];
  let body = `<text class="t" x="28" y="44" font-size="16" fill="${th.muted}"><tspan fill="${th.sq[3]}">$</tspan> languages --by-size</text>`;
  const gx = 36, gy = 76, step = 27, s = 23;
  const cells = [];
  langs.forEach((l, i) => { for (let k = 0; k < l.sq; k++) cells.push(ramp(th, shades[i] ?? 0.2)); });
  cells.forEach((fill, i) => {
    const x = gx + (i % 10) * step, y = gy + Math.floor(i / 10) * step;
    body += `<rect x="${x}" y="${y}" width="${s}" height="${s}" rx="4" fill="${th.sq[0]}"/>`;
    body += `<rect class="p" x="${x}" y="${y}" width="${s}" height="${s}" rx="4" fill="${fill}" ${delay(0.2 + i * 0.025)}/>`;
  });
  const lx = 340;
  langs.forEach((l, i) => {
    const y = 108 + i * 46;
    body += `<g class="f" ${delay(0.4 + i * 0.3)}><rect x="${lx}" y="${y - 15}" width="18" height="18" rx="4" fill="${ramp(th, shades[i] ?? 0.2)}"/>`;
    body += `<text class="t" x="${lx + 30}" y="${y}" font-size="18" fill="${th.text}">${esc(clip(l.name, 12))}</text>`;
    body += `<text class="t" x="${W - 36}" y="${y}" font-size="18" font-weight="700" text-anchor="end" fill="${th.text}">${l.sq}%</text></g>`;
  });
  body += `<text class="t" x="${lx}" y="${gy + 10 * step - 4}" font-size="13" fill="${th.muted}">1 square = 1% of my code</text>`;
  return card({ w: W, h: H, th, body, T: 12, sample: isSample });
}

async function streakCard(th) {
  const W = 1280, H = 300, step = 17, s = 14, gx = 40, gy = 86;
  let body = `<text class="t" x="28" y="44" font-size="16" fill="${th.muted}"><tspan fill="${th.sq[3]}">$</tspan> git log --since="1 year ago"</text>`;
  const nz = cal.filter((d) => d.count > 0).map((d) => d.count).sort((a, b) => a - b);
  const q = (p) => nz[Math.floor((nz.length - 1) * p)] ?? 1;
  const level = (c) => (c <= 0 ? 0 : c <= q(0.25) ? 1 : c <= q(0.5) ? 2 : c <= q(0.75) ? 3 : 4);
  const offset = cal.length ? new Date(cal[0].date + 'T00:00:00Z').getUTCDay() : 0;
  const pos = new Map();
  let lastMonth = -1;
  cal.forEach((d, i) => {
    const col = Math.floor((i + offset) / 7), row = (i + offset) % 7;
    const x = gx + col * step, y = gy + row * step;
    pos.set(d.date, [x, y]);
    const m = new Date(d.date + 'T00:00:00Z').getUTCMonth();
    if (m !== lastMonth && row <= 1 && col < 52) { body += `<text class="t" x="${x}" y="${gy - 10}" font-size="13" fill="${th.muted}">${MONTHS[m]}</text>`; lastMonth = m; }
    body += `<rect class="p" x="${x}" y="${y}" width="${s}" height="${s}" rx="3" fill="${th.sq[level(d.count)]}" ${delay(0.1 + col * 0.03)}/>`;
  });
  // The longest streak lights up one day at a time.
  const best = streak.best;
  if (best.len) {
    const days = cal.filter((d) => d.date >= best.start && d.date <= best.end);
    const each = Math.min(0.35, 1.6 / days.length);
    const hl = th.text;
    days.forEach((d, i) => {
      const [x, y] = pos.get(d.date);
      body += `<rect class="p" x="${x - 1.5}" y="${y - 1.5}" width="${s + 3}" height="${s + 3}" rx="4" fill="${th.sq[4]}" stroke="${hl}" stroke-width="2" ${delay(2 + i * each)}/>`;
    });
  }
  // Legend.
  const ly = gy + 7 * step + 24;
  body += `<text class="t" x="${gx}" y="${ly + 11}" font-size="13" fill="${th.muted}">less</text>`;
  th.sq.forEach((c, i) => (body += `<rect x="${gx + 42 + i * step}" y="${ly}" width="${s}" height="${s}" rx="3" fill="${c}"/>`));
  body += `<text class="t" x="${gx + 50 + 5 * step}" y="${ly + 11}" font-size="13" fill="${th.muted}">more</text>`;
  body += `<rect x="${gx + 110 + 5 * step}" y="${ly - 1.5}" width="${s + 3}" height="${s + 3}" rx="4" fill="${th.sq[4]}" stroke="${th.text}" stroke-width="2"/><text class="t" x="${gx + 136 + 5 * step}" y="${ly + 11}" font-size="13" fill="${th.muted}">longest streak</text>`;
  // Numbers.
  const sx = 1000;
  const range = (a, b) => (a ? (a === b ? fmtDate(a) : `${fmtDate(a)} – ${fmtDate(b)}`) : 'no streak yet');
  const items = [
    [fmtNum(totalContrib), 'contributions', cal.length ? `${fmtDate(cal[0].date)} – ${fmtDate(cal.at(-1).date)}` : ''],
    [`${streak.cur.len} day${streak.cur.len === 1 ? '' : 's'}`, 'current streak', range(streak.cur.start, streak.cur.end)],
    [`${best.len} day${best.len === 1 ? '' : 's'}`, 'longest streak', range(best.start, best.end)],
  ];
  items.forEach(([big, lbl, sub], i) => {
    const y = 94 + i * 70;
    body += `<g class="f" ${delay(0.6 + i * 0.4)}><text class="t" x="${sx}" y="${y}" font-size="26" font-weight="700" fill="${i === 2 ? th.sq[4] : th.text}">${esc(big)}</text>`;
    body += `<text class="t" x="${sx}" y="${y + 22}" font-size="14" fill="${th.muted}">${esc(lbl)}  ·  ${esc(sub)}</text></g>`;
  });
  return card({ w: W, h: H, th, body, T: 13, sample: isSample });
}

async function projectsHeadCard(th) {
  const W = 1280, H = 104;
  let body = `<text class="t" x="28" y="44" font-size="16" fill="${th.muted}"><tspan fill="${th.sq[3]}">$</tspan> ls ~/projects</text>`;
  body += `<text class="t f" x="28" y="80" font-size="26" font-weight="700" fill="${th.text}" ${delay(0.2)}>Things I've built</text>`;
  for (let i = 0; i < 24; i++) body += `<rect class="p" x="${W - 40 - (24 - i) * 20}" y="58" width="16" height="16" rx="3" fill="${ramp(th, 0.15 + (i / 23) * 0.85)}" ${delay(0.3 + i * 0.05)}/>`;
  return card({ w: W, h: H, th, body, T: 12 });
}

async function projectCard(th, p, k) {
  const W = 630, H = 232;
  const isRepo = p.url.includes('github.com');
  let body = `<text class="t f" x="30" y="56" font-size="23" font-weight="700" fill="${th.text}" ${delay(0.2)}>${esc(clip(p.name, 34))}</text>`;
  body += `<text class="t" x="${W - 30}" y="56" font-size="14" text-anchor="end" fill="${th.muted}">${isRepo ? 'repo' : 'portfolio'} ↗</text>`;
  wrap(p.description, 52).slice(0, 3).forEach((l, i) => (body += `<text class="t f" x="30" y="${96 + i * 26}" font-size="17" fill="${th.muted}" ${delay(0.4 + i * 0.1)}>${esc(l)}</text>`));
  const by = 186;
  body += `<rect class="p" x="30" y="${by - 13}" width="14" height="14" rx="3" fill="${th.sq[4]}" ${delay(0.7)}/>`;
  body += `<text class="t" x="52" y="${by}" font-size="15" fill="${th.text}">${esc(p.language)}</text>`;
  let x = 52 + p.language.length * 15 * CHAR_W + 22;
  (p.tags || []).forEach((t, i) => {
    const w = t.length * 14 * CHAR_W + 20;
    if (x + w > W - 24) return;
    body += `<g class="p" ${delay(0.8 + i * 0.12)}><rect x="${r2(x)}" y="${by - 19}" width="${r2(w)}" height="26" rx="6" fill="${th.sq[0]}"/><text class="t" x="${r2(x + w / 2)}" y="${by - 1}" font-size="14" text-anchor="middle" fill="${th.text}">${esc(t)}</text></g>`;
    x += w + 10;
  });
  return card({ w: W, h: H, th, body, T: 12 + k * 0.5 });
}

async function linkCard(th, l, k) {
  const W = 300, H = 90;
  let body = `<rect class="p" x="20" y="21" width="48" height="48" rx="10" fill="${th.sq[0]}" ${delay(0.2 + k * 0.15)}/>`;
  body += `<g class="f" ${delay(0.35 + k * 0.15)}>${icon(l.icon, 30, 31, 28, th.text)}</g>`;
  body += `<text class="t" x="84" y="52" font-size="20" font-weight="700" fill="${th.text}">${esc(l.label)}</text>`;
  body += `<text class="t" x="${W - 22}" y="52" font-size="18" text-anchor="end" fill="${th.sq[3]}">↗</text>`;
  return card({ w: W, h: H, th, body, T: 12 });
}

async function footerCard(th) {
  const W = 1280, H = 212, n = 40, step = 25, s = 20, bx = 40, by = 92;
  let body = `<text class="t f" x="40" y="62" font-size="20" fill="${th.text}" ${delay(0.2)}><tspan fill="${th.sq[3]}">$</tspan> git push origin main</text>`;
  for (let i = 0; i < n; i++) {
    body += `<rect x="${bx + i * step}" y="${by}" width="${s}" height="${s}" rx="4" fill="${th.sq[0]}"/>`;
    body += `<rect class="p" x="${bx + i * step}" y="${by}" width="${s}" height="${s}" rx="4" fill="${ramp(th, 0.3 + (i / (n - 1)) * 0.7)}" ${delay(0.8 + i * 0.05)}/>`;
  }
  body += `<text class="t f" x="${bx + n * step + 12}" y="${by + 16}" font-size="18" font-weight="700" fill="${th.text}" ${delay(2.8)}>100%</text>`;
  body += `<text class="t f" x="40" y="166" font-size="20" fill="${th.text}" ${delay(3.1)}>Everything up-to-date</text>`;
  body += `<text class="t" x="${W - 36}" y="166" font-size="14" text-anchor="end" fill="${th.muted}">cards redraw daily · GitHub Actions</text>`;
  return card({ w: W, h: H, th, body, T: 12 });
}

// ---------- write everything ----------
const outDir = path.join(dir, 'cards');
await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });
const written = [];
async function emit(name, make) {
  for (const mode of ['light', 'dark']) {
    const svg = await make(THEMES[mode], mode);
    await writeFile(path.join(outDir, `${name}-${mode}.svg`), svg);
    written.push([`${name}-${mode}.svg`, svg.length]);
  }
}
await emit('header', headerCard);
await emit('about', aboutCard);
await emit('stack', stackCard);
await emit('stats', statsCard);
await emit('languages', languagesCard);
await emit('streak', streakCard);
await emit('projects', projectsHeadCard);
for (const [k, p] of config.projects.slice(0, 4).entries()) await emit(`project-${k + 1}`, (th) => projectCard(th, p, k));
for (const [k, l] of config.links.slice(0, 4).entries()) await emit(`link-${k + 1}`, (th) => linkCard(th, l, k));
await emit('footer', footerCard);

// ---------- README ----------
// The daily workflow publishes the cards to the "output" branch, so it never
// commits to main (and never shows up as a contributor). README.md on main
// points at that branch, and its text only changes when config.json changes:
// the stats, languages and streak alt texts are deliberately free of numbers.
const CARDS_URL = `https://raw.githubusercontent.com/${config.username}/${config.username}/output/profile/cards/`;
let cardBase = CARDS_URL;
function pic(name, alt, width, href) {
  const img = `<picture><source media="(prefers-color-scheme: dark)" srcset="${cardBase}${name}-dark.svg"><img src="${cardBase}${name}-light.svg" width="${width}" alt="${esc(alt)}"></picture>`;
  return href ? `<a href="${esc(href)}">${img}</a>` : img;
}
const metricsAlt = config.stats.map((k) => METRICS[k]).filter(Boolean).map((m) => m.label).join(', ');
const makeReadme = () => `<!-- Generated by profile/render.mjs. Edit profile/config.json, not this file. -->
<div align="center">

${pic('header', `${config.fullName || config.headerName}: ${config.role}`, '100%')}

${pic('about', config.about.map((a) => `${a.date}: ${a.message}`).join('. '), '100%')}

${pic('stack', `Stack: ${config.stack.map(iconTitle).join(', ')}`, '100%')}

${pic('stats', `GitHub stats: ${metricsAlt}`, '49%')} ${pic('languages', 'Languages I write, by share of code', '49%')}

${pic('streak', 'Contributions over the last year, with current and longest streak', '100%')}

${pic('projects', 'Projects', '100%')}

${config.projects.slice(0, 4).map((p, k) => pic(`project-${k + 1}`, `${p.name}: ${p.description}`, '49%', p.url)).reduce((acc, cur, i) => acc + cur + (i % 2 === 1 ? '\n\n' : ' '), '').trim()}

${config.links.slice(0, 4).map((l, k) => pic(`link-${k + 1}`, l.label, '23%', l.url)).join(' ')}

${pic('footer', 'git push origin main: Everything up-to-date', '100%')}

</div>
`;
const readme = makeReadme();
await writeFile(path.join(root, 'README.md'), readme);
cardBase = 'profile/cards/'; // the local preview uses the freshly drawn files
const localReadme = makeReadme();

// ---------- local preview (not committed) ----------
const preview = `<!doctype html><meta charset="utf-8"><title>Profile preview</title>
<style>body{margin:0;display:flex;gap:24px;padding:24px;background:#888;font:14px system-ui}
.col{width:830px;padding:24px;border-radius:8px}.col img{max-width:100%}.light{background:#fff}.dark{background:#0d1117;color:#e6edf3}
h2{margin:0 0 12px}.md{text-align:center}.md p{margin:0 0 16px}</style>
${['light', 'dark'].map((m) => `<div class="col ${m}"><h2>${m}</h2><div class="md">${localReadme
    .replace(/<!--.*?-->/g, '')
    .replace(/<source[^>]*>/g, '')
    .replace(/-light\.svg/g, `-${m}.svg`)
    .replace(/src="profile\//g, 'src="')
    .split(/\n\n+/).map((p) => `<p>${p}</p>`).join('\n')}</div></div>`).join('\n')}`;
await writeFile(path.join(dir, 'preview.html'), preview);

const kb = written.reduce((s, [, n]) => s + n, 0) / 1024;
console.log(`Rendered ${written.length} cards (${Math.round(kb)} KB) ${isSample ? 'with SAMPLE data' : 'with real data'}. README.md written.`);
for (const [f, n] of written) if (n > 900_000) console.warn(`  ${f} is ${Math.round(n / 1024)} KB, which is large for GitHub.`);
