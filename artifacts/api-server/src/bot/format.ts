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

// Detect a numeric over/under threshold from text like "Over 2.5 goals"
function extractThreshold(text: string): string | null {
  const m = text.match(/(\d+(?:\.\d+)?)/);
  return m ? m[1] : null;
}

// Returns { code, explanation } — code is the short label, explanation tells the
// user in plain English what the bet means and how it wins.
function marketCode(
  market: string,
  pick: string,
  homeTeam: string,
  awayTeam: string,
): { code: string; explanation: string } {
  const p = pick.toLowerCase();
  switch (market) {
    case "Match Winner": {
      if (p.includes("draw") || p === "x") {
        return {
          code: "1X2 → X (Draw)",
          explanation: `Bet wins ONLY if the match ends in a draw (90 min + injury time, no extra time).`,
        };
      }
      const awayLower = awayTeam.toLowerCase();
      const awayFirstWord = awayLower.split(" ")[0] ?? "";
      if (
        p.includes("away") ||
        p.includes(awayLower) ||
        (awayFirstWord && p.startsWith(awayFirstWord))
      ) {
        return {
          code: `1X2 → W2 (Away Win)`,
          explanation: `Bet wins ONLY if ${escape(awayTeam)} (the away team) wins the match.`,
        };
      }
      return {
        code: `1X2 → W1 (Home Win)`,
        explanation: `Bet wins ONLY if ${escape(homeTeam)} (the home team) wins the match.`,
      };
    }
    case "Double Chance": {
      // Detect 1X / 12 / X2 from pick text
      if (/x2/i.test(pick) || (/draw/i.test(p) && /away/i.test(p))) {
        return {
          code: `Double Chance → X2 (Draw or ${escape(awayTeam)} win)`,
          explanation: `Bet wins if the match is a DRAW or ${escape(awayTeam)} wins. Loses ONLY if ${escape(homeTeam)} wins.`,
        };
      }
      if (/12/.test(pick) || (/home/i.test(p) && /away/i.test(p))) {
        return {
          code: `Double Chance → 12 (${escape(homeTeam)} or ${escape(awayTeam)} win)`,
          explanation: `Bet wins if EITHER team wins. Loses ONLY if the match ends in a draw.`,
        };
      }
      // default 1X
      return {
        code: `Double Chance → 1X (${escape(homeTeam)} win or Draw)`,
        explanation: `Bet wins if ${escape(homeTeam)} wins OR the match is a draw. Loses ONLY if ${escape(awayTeam)} wins.`,
      };
    }
    case "Total Goals": {
      const thr = extractThreshold(pick);
      const overUnder = /under/i.test(pick) ? "Under" : "Over";
      const expl =
        thr && overUnder === "Over"
          ? `Bet wins if the TOTAL goals scored by both teams combined is ${Number(thr) % 1 === 0.5 ? `at least ${Math.ceil(Number(thr))}` : `more than ${thr}`}.`
          : `Bet wins if the total goals scored by both teams matches the line.`;
      return {
        code: `Goals → ${overUnder} ${thr ?? ""}`.trim(),
        explanation: expl,
      };
    }
    case "Both Teams to Score":
      return {
        code: "BTTS → Yes",
        explanation: `Bet wins if BOTH teams score at least one goal each in the match.`,
      };
    case "Total Corners": {
      const thr = extractThreshold(pick);
      return {
        code: `Corners → Over ${thr ?? ""}`.trim(),
        explanation: thr
          ? `Bet wins if the TOTAL corner kicks (both teams combined) is ${Number(thr) % 1 === 0.5 ? `at least ${Math.ceil(Number(thr))}` : `more than ${thr}`}.`
          : `Bet wins if total corners cross the line.`,
      };
    }
    case "Total Yellow Cards": {
      const thr = extractThreshold(pick);
      return {
        code: `Yellow Cards → Over ${thr ?? ""}`.trim(),
        explanation: thr
          ? `Bet wins if the TOTAL yellow cards shown to BOTH teams combined is ${Number(thr) % 1 === 0.5 ? `at least ${Math.ceil(Number(thr))}` : `more than ${thr}`}.`
          : `Bet wins if total yellow cards cross the line.`,
      };
    }
    case "Total Fouls": {
      const thr = extractThreshold(pick);
      return {
        code: `Fouls → Over ${thr ?? ""}`.trim(),
        explanation: thr
          ? `Bet wins if the TOTAL fouls committed by both teams is ${Number(thr) % 1 === 0.5 ? `at least ${Math.ceil(Number(thr))}` : `more than ${thr}`}.`
          : `Bet wins if total fouls cross the line.`,
      };
    }
    case "Total Shots on Target": {
      const thr = extractThreshold(pick);
      return {
        code: `Shots on Target → Over ${thr ?? ""}`.trim(),
        explanation: thr
          ? `Bet wins if the TOTAL shots on target by both teams combined is ${Number(thr) % 1 === 0.5 ? `at least ${Math.ceil(Number(thr))}` : `more than ${thr}`}.`
          : `Bet wins if total shots on target cross the line.`,
      };
    }
    default:
      return {
        code: `${market} → ${pick}`,
        explanation: pick,
      };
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
  const { code, explanation } = marketCode(p.market, p.pick, p.homeTeam, p.awayTeam);
  const kickoffStr = p.kickoffIso ? formatKickoff(p.kickoffIso) : escape(p.kickoff);

  return [
    `${indexPrefix}⚽ <b>Football. ${escape(p.country)}. ${escape(p.league)}</b>`,
    `📅 ${kickoffStr}`,
    LINE,
    `     <b>${escape(p.homeTeam)}</b>   VS   <b>${escape(p.awayTeam)}</b>`,
    LINE,
    `📊 <b>${code}</b>`,
    `💡 <i>${explanation}</i>`,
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

// Short captions used when the pick is delivered as an image.
// Telegram caps captions at ~1024 chars, so keep these compact.
export function freePickCaption(slate: DailySlate): string {
  if (slate.freePicks.length === 0) {
    return [
      `🆓 <b>FREE PICK — ${slate.date}</b>`,
      ``,
      `⏳ No qualifying fixtures right now. Try again later.`,
    ].join("\n");
  }
  const p = slate.freePicks[0];
  return [
    `🆓 <b>FREE PICK OF THE DAY</b>`,
    `⚽ <b>${escape(p.homeTeam)}</b> vs <b>${escape(p.awayTeam)}</b>`,
    `💰 Odds: <b>@ ${p.odds.toFixed(2)}</b>  |  🎯 ${p.confidence}%`,
    ``,
    `💎 Tap 💎 VIP Slip for the 4-leg accumulator.`,
    `⚠️ <i>18+ | Bet responsibly</i>  |  🤖 @Edgeprediction_bot`,
  ].join("\n");
}

export function vipSlipCaption(slate: DailySlate): string {
  if (slate.vipPicks.length === 0) {
    return [
      `💎 <b>VIP SLIP — ${slate.date}</b>`,
      ``,
      `⏳ No qualifying fixtures right now.`,
    ].join("\n");
  }
  const legs = slate.vipPicks.length;
  return [
    `💎 <b>VIP ${legs}-LEG ACCUMULATOR</b>`,
    `💰 Combined Odds: <b>@ ${slate.vipAccaOdds.toFixed(2)}</b>`,
    ``,
    `📌 Place each leg individually or as one accumulator.`,
    `⚠️ <i>18+ | Bet responsibly</i>  |  🤖 @Edgeprediction_bot`,
  ].join("\n");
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
