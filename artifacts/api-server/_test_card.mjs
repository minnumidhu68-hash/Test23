import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';

const slate = JSON.parse(await fs.readFile('.bot-data/slate.json','utf-8').catch(() => '{}'));
console.log('slate freePicks:', slate.freePicks?.length, 'vipPicks:', slate.vipPicks?.length);

// Inline a tiny copy of the SVG generator just to render & save
const COLORS = { bg:"#0f172a", card:"#1e293b", border:"#334155", accent:"#22c55e", vip:"#f59e0b", text:"#f8fafc", textDim:"#cbd5e1", textMuted:"#94a3b8" };
const xml = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const p = slate.freePicks?.[0];
if (!p) { console.log('NO PICK'); process.exit(0); }
const W = 720, H = 460;
const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="${COLORS.bg}"/>
  <text x="24" y="50" font-family="Inter" font-weight="700" font-size="28" fill="${COLORS.text}">FREE PICK OF THE DAY</text>
  <text x="24" y="78" font-family="Inter" font-size="16" fill="${COLORS.textMuted}">${xml(slate.date)}</text>
  <rect x="${W - 24 - 130}" y="32" width="130" height="36" rx="8" ry="8" fill="${COLORS.accent}"/>
  <text x="${W - 24 - 65}" y="56" text-anchor="middle" font-family="Inter" font-weight="700" font-size="16" fill="#0a0f1d">FREE</text>
  <rect x="24" y="120" width="${W-48}" height="${H-160}" rx="14" ry="14" fill="${COLORS.card}" stroke="${COLORS.border}"/>
  <text x="48" y="160" font-family="Inter" font-weight="700" font-size="20" fill="${COLORS.text}">Football. ${xml(p.country||'')}. ${xml(p.league)}</text>
  <text x="48" y="190" font-family="Inter" font-size="16" fill="${COLORS.textMuted}">📅 ${xml(p.kickoff)}</text>
  <text x="48" y="240" font-family="Inter" font-weight="700" font-size="22" fill="${COLORS.text}">${xml(p.homeTeam)}</text>
  <text x="${W/2}" y="240" text-anchor="middle" font-family="Inter" font-weight="700" font-size="20" fill="${COLORS.textDim}">VS</text>
  <text x="${W-48}" y="240" text-anchor="end" font-family="Inter" font-weight="700" font-size="22" fill="${COLORS.text}">${xml(p.awayTeam)}</text>
  <text x="48" y="300" font-family="Inter" font-weight="700" font-size="18" fill="${COLORS.text}">${xml(p.market)}: ${xml(p.pick)}</text>
  <rect x="${W-24-110}" y="290" width="110" height="44" rx="8" ry="8" fill="${COLORS.accent}"/>
  <text x="${W-24-55}" y="320" text-anchor="middle" font-family="Inter" font-weight="700" font-size="18" fill="#0a0f1d">@ ${p.odds.toFixed(2)}</text>
  <text x="48" y="360" font-family="Inter" font-size="14" fill="${COLORS.accent}">🎯 ${p.confidence}% confidence</text>
</svg>`;

const r = new Resvg(svg, { fitTo:{mode:'width',value:W}, background:'#0f172a', font:{ fontFiles:['./assets/fonts/Inter-Regular.ttf','./assets/fonts/Inter-Bold.ttf'], defaultFontFamily:'Inter', loadSystemFonts:false }});
const png = r.render().asPng();
await fs.writeFile('/tmp/real-card.png', png);
console.log('PNG bytes:', png.length, '-> /tmp/real-card.png');
