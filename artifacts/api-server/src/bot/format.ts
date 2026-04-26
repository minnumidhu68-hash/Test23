import type { MatchPrediction, DailySlate } from "./predictions";

function escape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Format ISO timestamp → "25.04.2026 (05:30 pm)"
function formatKickoff(iso: string): string {
  try {
    const d = new Date(iso);
    const day = String(d.getUTCDate()).padStart(2, "0");
    const month = String(d.getUTCMonth() + 1).padStart(2, "0");
    const year = d.getUTCFullYear();
    let hours = d.getUTCHours();
    const minutes = String(d.getUTCMinutes()).padStart(2, "0");
    const ampm = hours >= 12 ? "pm" : "am";
    hours = hours % 12 || 12;
    return `${day}.${month}.${year} (${String(hours).padStart(2, "0")}:${minutes} ${ampm})`;
  } catch {
    return iso;
  }
}

// Derive short market notation from market + pick text
function marketCode(
  market: string,
  pick: string,
  homeTeam: string,
  awayTeam: string,
): string {
  const p = pick.toLowerCase();
  switch (market) {
    case "Match Winner": {
      if (p.includes("draw") || p === "x") return "1X2. X  (Draw)";
      const awayLower = awayTeam.toLowerCase();
      if (
        p.includes("away") ||
        p.includes(awayLower) ||
        p.startsWith(awayLower.split(" ")[0])
      )
        return "1X2. W2  (Away Win)";
      return "1X2. W1  (Home Win)";
    }
    case "Total Goals":
      return `Goals. ${pick}`;
    case "Both Teams to Score":
      return "BTTS. Yes";
    case "Total Corners":
      return `Corners. ${pick}`;
    case "Total Yellow Cards":
      return `Yellow Cards. ${pick}`;
    case "Total Fouls":
      return `Fouls. ${pick}`;
    case "Total Shots on Target":
      return `Shots on Target. ${pick}`;
    default:
      return `${market}. ${pick}`;
  }
}

function numberEmoji(n: number): string {
  const map: Record<number, string> = {
    1: "1️⃣",
    2: "2️⃣",
    3: "3️⃣",
    4: "4️⃣",
    5: "5️⃣",
    6: "6️⃣",
    7: "7️⃣",
    8: "8️⃣",
  };
  return map[n] ?? `${n}.`;
}

const LINE = "──────────────────────";

// Single pick card in the picture style
function pickCard(p: MatchPrediction, index?: number): string {
  const indexPrefix = index !== undefined ? `${numberEmoji(index)} ` : "";
  const code = marketCode(p.market, p.pick, p.homeTeam, p.awayTeam);
  const kickoffStr = p.kickoffIso ? formatKickoff(p.kickoffIso) : escape(p.kickoff);

  return [
    `${indexPrefix}⚽ <b>Football. ${escape(p.country)}. ${escape(p.league)}</b>`,
    `📅 ${kickoffStr}`,
    LINE,
    `     <b>${escape(p.homeTeam)}</b>   VS   <b>${escape(p.awayTeam)}</b>`,
    LINE,
    `📊 <b>${escape(code)}</b>`,
    `💰 Odds: <b>@ ${p.odds.toFixed(2)}</b>`,
    `🎯 Confidence: <b>${p.confidence}%</b>`,
    LINE,
    `📝 <i>${escape(p.formNotes)}</i>`,
    LINE,
    `Status: ✅ <b>Active</b>`,
  ].join("\n");
}

export function formatFreeSlate(slate: DailySlate): string {
  if (slate.freePicks.length === 0) {
    return [
      `🆓 <b>FREE PICK — ${slate.date}</b>`,
      ``,
      `⏳ No qualifying fixtures found right now.`,
      `Please try again later or tap 🔄 Refresh (admin only).`,
    ].join("\n");
  }

  const pick = slate.freePicks[0];

  return [
    `🆓 <b>FREE PICK OF THE DAY</b>`,
    ``,
    pickCard(pick),
    ``,
    `━━━━━━━━━━━━━━━━━━━━`,
    `💎 Unlock <b>4 VIP picks</b> daily — tap 💎 VIP Slip!`,
    `⚠️ <i>18+ | Bet responsibly | For entertainment only</i>`,
    `🤖 <b>@Edgeprediction_bot</b>`,
  ].join("\n");
}

export function formatVipSlate(slate: DailySlate): string {
  if (slate.vipPicks.length === 0) {
    return [
      `💎 <b>VIP SLIP — ${slate.date}</b>`,
      ``,
      `⏳ No qualifying fixtures found right now.`,
      `Ask the owner to tap 🔄 Refresh.`,
    ].join("\n");
  }

  const legs = slate.vipPicks.length;
  const acca = slate.vipAccaOdds.toFixed(2);

  const header = [
    `💎 <b>VIP ${legs}-LEG ACCUMULATOR</b>`,
    `💰 <b>Combined Odds: @ ${acca}</b>`,
    ``,
  ].join("\n");

  const body = slate.vipPicks
    .map((p, i) => pickCard(p, i + 1))
    .join("\n\n");

  const footer = [
    ``,
    `━━━━━━━━━━━━━━━━━━━━`,
    `📌 Place each pick individually or as a combined accumulator.`,
    `⚠️ <i>18+ | Bet responsibly | For entertainment only</i>`,
    `🤖 <b>@Edgeprediction_bot</b>`,
  ].join("\n");

  return `${header}${body}${footer}`;
}

export function formatPaywall(): string {
  return [
    `💎 <b>VIP — DAILY ACCUMULATOR</b>`,
    ``,
    `━━━━━━━━━━━━━━━━━━━━`,
    ``,
    `🔒 <b>What you get with VIP:</b>`,
    ``,
    `✅ 4 deeply analysed picks every day`,
    `✅ All top leagues — UCL, PL, Bundesliga & more`,
    `✅ AI confidence scores & form analysis`,
    `✅ Auto-settled results with win/loss tracking`,
    ``,
    `━━━━━━━━━━━━━━━━━━━━`,
    ``,
    `<b>Choose your plan:</b>`,
    `📅 <b>Weekly</b>  —  ₹199  /  7 days`,
    `🗓️ <b>Monthly</b>  —  ₹599  /  30 days`,
    ``,
    `👇 Tap a plan to get the UPI QR code.`,
    `After paying, send your <b>12-digit UTR</b> here`,
    `and the owner will unlock VIP within minutes.`,
  ].join("\n");
}
