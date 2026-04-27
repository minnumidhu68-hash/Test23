import { Resvg } from "@resvg/resvg-js";
import type { MatchPrediction, DailySlate } from "./predictions";
import type { StoredPick } from "./picksStore";

export type ResultOutcome = "won" | "lost" | "void";

// We render using DejaVu Sans, which is installed system-wide on the Linux
// host (in /usr/share/fonts/truetype/dejavu). resvg-js loads it via
// loadSystemFonts: true. Custom TTFs via fontFiles/fontDirs do not work
// reliably in this version of resvg-js.
const FONT_FAMILY = "DejaVu Sans";

// ── XML escape helpers ──────────────────────────────────────────────────────
function xml(str: string): string {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

// Approximate width of Inter at a given font size (px). Used for word-wrapping.
function approxWidth(text: string, fontSize: number, bold = false): number {
  const factor = bold ? 0.58 : 0.54;
  return text.length * fontSize * factor;
}

function wrapLines(text: string, maxWidth: number, fontSize: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const candidate = cur ? `${cur} ${w}` : w;
    if (approxWidth(candidate, fontSize) <= maxWidth) {
      cur = candidate;
    } else {
      if (cur) lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

// ── Market label / explanation (compact for image) ──────────────────────────
function marketLabel(p: MatchPrediction): string {
  const m = p.market;
  const pick = p.pick.trim();
  if (m === "Match Winner") return `Match Winner: ${pick}`;
  if (m === "Double Chance") return `Double Chance: ${pick}`;
  if (m === "Both Teams to Score") return `Both Teams to Score: Yes`;
  if (m === "Total Goals") return `Total Goals: ${pick}`;
  if (m === "Total Corners") return `Total Corners: ${pick}`;
  if (m === "Total Yellow Cards") return `Yellow Cards: ${pick}`;
  if (m === "Total Fouls") return `Total Fouls: ${pick}`;
  if (m === "Total Shots on Target") return `Shots on Target: ${pick}`;
  return `${m}: ${pick}`;
}

function formatKickoffShort(iso: string, fallback: string): string {
  if (!iso) return fallback;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return fallback;
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const yy = d.getUTCFullYear();
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mn = String(d.getUTCMinutes()).padStart(2, "0");
  return `${dd}.${mm}.${yy} (${hh}:${mn} UTC)`;
}

// ── SVG building blocks ─────────────────────────────────────────────────────
const COLORS = {
  bg: "#0f172a",
  card: "#1e293b",
  cardAlt: "#172033",
  border: "#334155",
  accent: "#22c55e",
  accentDim: "#16a34a",
  vip: "#f59e0b",
  vipDim: "#d97706",
  text: "#f8fafc",
  textDim: "#cbd5e1",
  textMuted: "#94a3b8",
  oddsBg: "#0b1220",
  pillBg: "#0b1220",
};

interface CardLayout {
  width: number;
  height: number;
  svg: string;
}

function pickBlock(
  p: MatchPrediction,
  x: number,
  y: number,
  width: number,
  index: number | null,
  accent: string,
): { svg: string; height: number } {
  const padX = 24;
  const padY = 18;
  const innerW = width - padX * 2;

  const league = clip(`Football. ${p.country}. ${p.league}`, 60);
  const kickoff = formatKickoffShort(p.kickoffIso, p.kickoff);
  const home = clip(p.homeTeam, 24);
  const away = clip(p.awayTeam, 24);
  const market = marketLabel(p);
  const odds = p.odds.toFixed(2);
  const conf = `${p.confidence}% confidence`;
  const notes = p.formNotes ? wrapLines(p.formNotes, innerW - 12, 18).slice(0, 4) : [];

  let curY = padY;
  const lines: string[] = [];

  // League header
  lines.push(
    `<text x="${padX}" y="${curY + 16}" font-family="${FONT_FAMILY}" font-weight="700" font-size="20" fill="${COLORS.text}">${xml(league)}</text>`,
  );
  curY += 26;

  // Kickoff
  lines.push(
    `<text x="${padX}" y="${curY + 16}" font-family="${FONT_FAMILY}" font-size="16" fill="${COLORS.textMuted}">📅 ${xml(kickoff)}</text>`,
  );
  curY += 32;

  // Divider
  lines.push(
    `<line x1="${padX}" y1="${curY}" x2="${padX + innerW}" y2="${curY}" stroke="${COLORS.border}" stroke-width="1"/>`,
  );
  curY += 18;

  // Teams row
  const teamsY = curY + 22;
  lines.push(
    `<text x="${padX}" y="${teamsY}" font-family="${FONT_FAMILY}" font-weight="700" font-size="22" fill="${COLORS.text}">${xml(home)}</text>`,
  );
  lines.push(
    `<text x="${padX + innerW / 2}" y="${teamsY}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="20" fill="${COLORS.textDim}">VS</text>`,
  );
  lines.push(
    `<text x="${padX + innerW}" y="${teamsY}" text-anchor="end" font-family="${FONT_FAMILY}" font-weight="700" font-size="22" fill="${COLORS.text}">${xml(away)}</text>`,
  );
  curY += 38;

  // Divider
  lines.push(
    `<line x1="${padX}" y1="${curY}" x2="${padX + innerW}" y2="${curY}" stroke="${COLORS.border}" stroke-width="1"/>`,
  );
  curY += 18;

  // Market pill (left) + Odds chip (right)
  const oddsW = 110;
  const oddsH = 44;
  const oddsX = padX + innerW - oddsW;
  const oddsY = curY;
  lines.push(
    `<rect x="${oddsX}" y="${oddsY}" width="${oddsW}" height="${oddsH}" rx="8" ry="8" fill="${accent}"/>`,
    `<text x="${oddsX + oddsW / 2}" y="${oddsY + 18}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="11" fill="#0a0f1d" opacity="0.9">ODDS</text>`,
    `<text x="${oddsX + oddsW / 2}" y="${oddsY + 36}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="18" fill="#0a0f1d">@ ${odds}</text>`,
  );

  const marketLines = wrapLines(market, innerW - oddsW - 24, 18);
  let marketTextY = curY + 14;
  for (const l of marketLines.slice(0, 2)) {
    lines.push(
      `<text x="${padX}" y="${marketTextY}" font-family="${FONT_FAMILY}" font-weight="700" font-size="18" fill="${COLORS.text}">${xml(l)}</text>`,
    );
    marketTextY += 22;
  }
  // Confidence small line under market
  lines.push(
    `<text x="${padX}" y="${marketTextY}" font-family="${FONT_FAMILY}" font-size="14" fill="${COLORS.accent}">🎯 ${xml(conf)}</text>`,
  );
  curY += Math.max(oddsH, marketLines.length * 22 + 18) + 8;

  // Form notes
  if (notes.length > 0) {
    curY += 8;
    lines.push(
      `<line x1="${padX}" y1="${curY}" x2="${padX + innerW}" y2="${curY}" stroke="${COLORS.border}" stroke-width="1"/>`,
    );
    curY += 14;
    for (const n of notes) {
      lines.push(
        `<text x="${padX}" y="${curY + 14}" font-family="${FONT_FAMILY}" font-style="italic" font-size="14" fill="${COLORS.textDim}">${xml(n)}</text>`,
      );
      curY += 20;
    }
  }

  curY += padY;
  const blockHeight = curY;

  // Index badge (top-left corner) if provided
  let indexBadge = "";
  if (index !== null) {
    const bx = x + width - 44;
    const by = y + 12;
    indexBadge = [
      `<rect x="${bx}" y="${by}" width="32" height="32" rx="16" ry="16" fill="${accent}"/>`,
      `<text x="${bx + 16}" y="${by + 22}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="16" fill="#0a0f1d">${index}</text>`,
    ].join("");
  }

  const svg = [
    `<g transform="translate(${x},${y})">`,
    `<rect x="0" y="0" width="${width}" height="${blockHeight}" rx="14" ry="14" fill="${COLORS.card}" stroke="${COLORS.border}" stroke-width="1"/>`,
    ...lines,
    `</g>`,
    indexBadge ? `<g>${indexBadge}</g>` : "",
  ].join("");

  return { svg, height: blockHeight };
}

function buildCardSvg(opts: {
  title: string;
  subtitle: string;
  badge: string;
  badgeColor: string;
  picks: MatchPrediction[];
  showIndex: boolean;
  combinedOdds?: number;
  footer: string;
}): CardLayout {
  const width = 720;
  const padding = 24;
  const headerHeight = 130;
  const footerHeight = 70;
  const gap = 14;

  // First pass: estimate heights by building each pick offscreen at curY=0
  // (we'll rebuild during the render pass with real coords).
  let curY = padding + headerHeight;
  const renders: { svg: string; height: number }[] = [];
  opts.picks.forEach((p, i) => {
    const idx = opts.showIndex ? i + 1 : null;
    const r = pickBlock(p, padding, curY, width - padding * 2, idx, opts.badgeColor);
    renders.push(r);
    curY += r.height + gap;
  });
  const totalHeight = curY - gap + footerHeight + padding;

  // Header
  const headerY = padding;
  const header = [
    // Title
    `<text x="${padding}" y="${headerY + 30}" font-family="${FONT_FAMILY}" font-weight="700" font-size="28" fill="${COLORS.text}">${xml(opts.title)}</text>`,
    // Subtitle
    `<text x="${padding}" y="${headerY + 58}" font-family="${FONT_FAMILY}" font-size="16" fill="${COLORS.textMuted}">${xml(opts.subtitle)}</text>`,
    // Badge (top right)
    (() => {
      const bw = 130;
      const bh = 36;
      const bx = width - padding - bw;
      const by = headerY + 8;
      return [
        `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="8" ry="8" fill="${opts.badgeColor}"/>`,
        `<text x="${bx + bw / 2}" y="${by + 24}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="16" fill="#0a0f1d">${xml(opts.badge)}</text>`,
      ].join("");
    })(),
    // Combined odds chip if accumulator
    opts.combinedOdds && opts.picks.length > 1
      ? (() => {
          const cw = 240;
          const ch = 44;
          const cx = padding;
          const cy = headerY + 76;
          return [
            `<rect x="${cx}" y="${cy}" width="${cw}" height="${ch}" rx="8" ry="8" fill="${COLORS.oddsBg}" stroke="${opts.badgeColor}" stroke-width="1"/>`,
            `<text x="${cx + 12}" y="${cy + 28}" font-family="${FONT_FAMILY}" font-weight="700" font-size="18" fill="${opts.badgeColor}">Combined Odds: @ ${opts.combinedOdds.toFixed(2)}</text>`,
          ].join("");
        })()
      : "",
  ].join("");

  // Footer
  const footerY = totalHeight - footerHeight - 8;
  const footer = [
    `<line x1="${padding}" y1="${footerY}" x2="${width - padding}" y2="${footerY}" stroke="${COLORS.border}" stroke-width="1"/>`,
    `<text x="${width / 2}" y="${footerY + 28}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="14" fill="${COLORS.textMuted}">${xml(opts.footer)}</text>`,
    `<text x="${width / 2}" y="${footerY + 50}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="14" fill="${COLORS.textDim}">@Edgeprediction_bot</text>`,
  ].join("");

  const svg = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${totalHeight}" viewBox="0 0 ${width} ${totalHeight}">`,
    `<defs>`,
    `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">`,
    `<stop offset="0%" stop-color="#0b1220"/>`,
    `<stop offset="100%" stop-color="#0f172a"/>`,
    `</linearGradient>`,
    `</defs>`,
    `<rect width="${width}" height="${totalHeight}" fill="url(#bg)"/>`,
    header,
    ...renders.map((r) => r.svg),
    footer,
    `</svg>`,
  ].join("");

  return { width, height: totalHeight, svg };
}

async function rasterize(svg: string): Promise<Buffer> {
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: 720 },
    background: "#0f172a",
    font: {
      defaultFontFamily: FONT_FAMILY,
      loadSystemFonts: true,
    },
  });
  return resvg.render().asPng();
}

// ── Public API ──────────────────────────────────────────────────────────────
export async function renderFreePickImage(slate: DailySlate): Promise<Buffer> {
  if (slate.freePicks.length === 0) {
    return rasterize(
      buildCardSvg({
        title: "FREE PICK OF THE DAY",
        subtitle: slate.date,
        badge: "FREE",
        badgeColor: COLORS.accent,
        picks: [],
        showIndex: false,
        footer: "No qualifying fixtures right now. Try again later.",
      }).svg,
    );
  }
  const { svg } = buildCardSvg({
    title: "FREE PICK OF THE DAY",
    subtitle: slate.date,
    badge: "FREE",
    badgeColor: COLORS.accent,
    picks: [slate.freePicks[0]],
    showIndex: false,
    footer: "Unlock 4 VIP picks daily — tap 💎 VIP Slip!",
  });
  return rasterize(svg);
}

export async function renderVipSlipImage(slate: DailySlate): Promise<Buffer> {
  if (slate.vipPicks.length === 0) {
    return rasterize(
      buildCardSvg({
        title: "VIP ACCUMULATOR",
        subtitle: slate.date,
        badge: "VIP",
        badgeColor: COLORS.vip,
        picks: [],
        showIndex: false,
        footer: "No qualifying fixtures right now. Ask the owner to refresh.",
      }).svg,
    );
  }
  const legs = slate.vipPicks.length;
  const { svg } = buildCardSvg({
    title: `VIP ${legs}-LEG ACCUMULATOR`,
    subtitle: slate.date,
    badge: "VIP",
    badgeColor: COLORS.vip,
    picks: slate.vipPicks,
    showIndex: true,
    combinedOdds: slate.vipAccaOdds,
    footer: "Place each pick individually or as a combined accumulator.",
  });
  return rasterize(svg);
}

// ── Result card (settled pick) ──────────────────────────────────────────────
function outcomeStyle(outcome: ResultOutcome): {
  label: string;
  color: string;
  emoji: string;
} {
  if (outcome === "won")
    return { label: "WON", color: COLORS.accent, emoji: "✅" };
  if (outcome === "lost")
    return { label: "LOST", color: "#ef4444", emoji: "❌" };
  return { label: "VOID", color: COLORS.textMuted, emoji: "➖" };
}

export async function renderResultCard(
  pick: StoredPick,
  outcome: ResultOutcome,
  summary: string,
): Promise<Buffer> {
  const width = 720;
  const padding = 24;
  const innerW = width - padding * 2;
  const style = outcomeStyle(outcome);
  const bundleLabel = pick.bundle === "vip" ? "VIP" : "FREE";
  const bundleColor = pick.bundle === "vip" ? COLORS.vip : COLORS.accent;

  const league = clip(`Football. ${pick.league}`, 60);
  const home = clip(pick.homeTeam, 24);
  const away = clip(pick.awayTeam, 24);
  const market = clip(`${pick.market}: ${pick.pick}`, 60);
  const summaryLines = wrapLines(summary, innerW - 32, 18).slice(0, 4);

  const headerH = 130;
  const teamsBlockH = 90;
  const marketBlockH = 70;
  const summaryBlockH = 30 + summaryLines.length * 22 + 20;
  const footerH = 70;
  const totalHeight =
    padding + headerH + teamsBlockH + marketBlockH + summaryBlockH + footerH + padding;

  let curY = padding;

  // Header: title + outcome badge
  const titleY = curY + 30;
  const subtitleY = curY + 58;
  const header: string[] = [
    `<text x="${padding}" y="${titleY}" font-family="${FONT_FAMILY}" font-weight="700" font-size="28" fill="${COLORS.text}">RESULT ${style.emoji}</text>`,
    `<text x="${padding}" y="${subtitleY}" font-family="${FONT_FAMILY}" font-size="16" fill="${COLORS.textMuted}">${xml(pick.date)}  •  ${xml(league)}</text>`,
  ];
  // Outcome badge (top right)
  const obW = 150;
  const obH = 44;
  const obX = width - padding - obW;
  const obY = curY + 8;
  header.push(
    `<rect x="${obX}" y="${obY}" width="${obW}" height="${obH}" rx="10" ry="10" fill="${style.color}"/>`,
    `<text x="${obX + obW / 2}" y="${obY + 30}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="22" fill="#0a0f1d">${style.label}</text>`,
  );
  // Bundle pill below subtitle
  const bpW = 80;
  const bpH = 28;
  const bpX = padding;
  const bpY = curY + 76;
  header.push(
    `<rect x="${bpX}" y="${bpY}" width="${bpW}" height="${bpH}" rx="6" ry="6" fill="${bundleColor}"/>`,
    `<text x="${bpX + bpW / 2}" y="${bpY + 19}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="14" fill="#0a0f1d">${bundleLabel}</text>`,
  );
  curY += headerH;

  // Teams block (card)
  const tCardY = curY;
  const tCardH = teamsBlockH - 12;
  const teamsRowY = tCardY + tCardH / 2 + 8;
  const teamsBlock: string[] = [
    `<rect x="${padding}" y="${tCardY}" width="${innerW}" height="${tCardH}" rx="14" ry="14" fill="${COLORS.card}" stroke="${COLORS.border}" stroke-width="1"/>`,
    `<text x="${padding + 20}" y="${teamsRowY}" font-family="${FONT_FAMILY}" font-weight="700" font-size="22" fill="${COLORS.text}">${xml(home)}</text>`,
    `<text x="${padding + innerW / 2}" y="${teamsRowY}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="20" fill="${COLORS.textDim}">VS</text>`,
    `<text x="${padding + innerW - 20}" y="${teamsRowY}" text-anchor="end" font-family="${FONT_FAMILY}" font-weight="700" font-size="22" fill="${COLORS.text}">${xml(away)}</text>`,
  ];
  curY += teamsBlockH;

  // Market block (card) with odds chip
  const mCardY = curY;
  const mCardH = marketBlockH - 12;
  const oddsW = 120;
  const oddsH = 44;
  const oddsX = padding + innerW - oddsW - 16;
  const oddsY = mCardY + (mCardH - oddsH) / 2;
  const marketBlock: string[] = [
    `<rect x="${padding}" y="${mCardY}" width="${innerW}" height="${mCardH}" rx="14" ry="14" fill="${COLORS.cardAlt}" stroke="${COLORS.border}" stroke-width="1"/>`,
    `<text x="${padding + 20}" y="${mCardY + mCardH / 2 + 6}" font-family="${FONT_FAMILY}" font-weight="700" font-size="18" fill="${COLORS.text}">${xml(market)}</text>`,
    `<rect x="${oddsX}" y="${oddsY}" width="${oddsW}" height="${oddsH}" rx="8" ry="8" fill="${style.color}"/>`,
    `<text x="${oddsX + oddsW / 2}" y="${oddsY + 18}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="11" fill="#0a0f1d" opacity="0.9">ODDS</text>`,
    `<text x="${oddsX + oddsW / 2}" y="${oddsY + 36}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="18" fill="#0a0f1d">@ ${pick.odds.toFixed(2)}</text>`,
  ];
  curY += marketBlockH;

  // Summary block (final score / stats)
  const sCardY = curY;
  const sCardH = summaryBlockH - 12;
  const summaryHeader = `Final: ${style.emoji} ${style.label}`;
  const summaryEntries: string[] = [
    `<rect x="${padding}" y="${sCardY}" width="${innerW}" height="${sCardH}" rx="14" ry="14" fill="${COLORS.card}" stroke="${style.color}" stroke-width="1"/>`,
    `<text x="${padding + 20}" y="${sCardY + 28}" font-family="${FONT_FAMILY}" font-weight="700" font-size="16" fill="${style.color}">${xml(summaryHeader)}</text>`,
  ];
  let sLineY = sCardY + 52;
  for (const line of summaryLines) {
    summaryEntries.push(
      `<text x="${padding + 20}" y="${sLineY}" font-family="${FONT_FAMILY}" font-size="15" fill="${COLORS.textDim}">${xml(line)}</text>`,
    );
    sLineY += 22;
  }
  curY += summaryBlockH;

  // Footer
  const footerY = totalHeight - footerH - 8;
  const footer: string[] = [
    `<line x1="${padding}" y1="${footerY}" x2="${width - padding}" y2="${footerY}" stroke="${COLORS.border}" stroke-width="1"/>`,
    `<text x="${width / 2}" y="${footerY + 28}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="14" fill="${COLORS.textMuted}">Settled pick from FootyOracle — Tactical Edge</text>`,
    `<text x="${width / 2}" y="${footerY + 50}" text-anchor="middle" font-family="${FONT_FAMILY}" font-weight="700" font-size="14" fill="${COLORS.textDim}">@Edgeprediction_bot</text>`,
  ];

  const svg = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${totalHeight}" viewBox="0 0 ${width} ${totalHeight}">`,
    `<defs>`,
    `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">`,
    `<stop offset="0%" stop-color="#0b1220"/>`,
    `<stop offset="100%" stop-color="#0f172a"/>`,
    `</linearGradient>`,
    `</defs>`,
    `<rect width="${width}" height="${totalHeight}" fill="url(#bg)"/>`,
    ...header,
    ...teamsBlock,
    ...marketBlock,
    ...summaryEntries,
    ...footer,
    `</svg>`,
  ].join("");

  return rasterize(svg);
}
