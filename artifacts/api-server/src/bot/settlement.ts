import { logger } from "../lib/logger";
import {
  fetchFixtureResult,
  fetchFixtureStats,
  type FixtureResult,
  type FixtureStats,
} from "./fixtures";
import {
  listPendingPicks,
  updatePickResult,
  type StoredPick,
} from "./picksStore";

export type SettleOutcome = "won" | "lost" | "void";

interface ParsedPick {
  kind: "1x2" | "btts" | "ou";
  selection?: "home" | "away" | "draw";
  yes?: boolean;
  direction?: "over" | "under";
  threshold?: number;
}

function parsePick(
  market: string,
  pick: string,
  homeTeam: string,
  awayTeam: string,
): ParsedPick | null {
  const lower = pick.toLowerCase();
  if (market === "Match Winner") {
    if (/\bdraw\b/.test(lower)) return { kind: "1x2", selection: "draw" };
    const home = homeTeam.toLowerCase();
    const away = awayTeam.toLowerCase();
    if (home && lower.includes(home)) return { kind: "1x2", selection: "home" };
    if (away && lower.includes(away)) return { kind: "1x2", selection: "away" };
    return null;
  }
  if (market === "Both Teams to Score") {
    if (/\bno\b/.test(lower)) return { kind: "btts", yes: false };
    if (/\byes\b/.test(lower)) return { kind: "btts", yes: true };
    return null;
  }
  const m = lower.match(/(over|under)\s+(\d+(?:\.\d+)?)/);
  if (!m) return null;
  return {
    kind: "ou",
    direction: m[1] as "over" | "under",
    threshold: Number(m[2]),
  };
}

function totalForMarket(
  market: string,
  result: FixtureResult,
  stats: FixtureStats | null,
): number | null {
  switch (market) {
    case "Total Goals":
      if (result.homeGoals == null || result.awayGoals == null) return null;
      return result.homeGoals + result.awayGoals;
    case "Total Corners":
      return stats?.totals.corners ?? null;
    case "Total Yellow Cards":
      return stats?.totals.yellowCards ?? null;
    case "Total Fouls":
      return stats?.totals.fouls ?? null;
    case "Total Shots on Target":
      return stats?.totals.shotsOnTarget ?? null;
    default:
      return null;
  }
}

export interface SettleDecision {
  outcome: SettleOutcome;
  summary: string;
}

export function settlePick(
  pick: StoredPick,
  result: FixtureResult,
  stats: FixtureStats | null,
): SettleDecision | null {
  if (!result.finished) return null;
  const parsed = parsePick(pick.market, pick.pick, pick.homeTeam, pick.awayTeam);
  if (!parsed) return null;

  const score = `${result.homeGoals ?? "?"}–${result.awayGoals ?? "?"}`;

  if (parsed.kind === "1x2") {
    const hg = result.homeGoals;
    const ag = result.awayGoals;
    if (hg == null || ag == null) return null;
    let winner: "home" | "away" | "draw";
    if (hg > ag) winner = "home";
    else if (ag > hg) winner = "away";
    else winner = "draw";
    const won = parsed.selection === winner;
    return {
      outcome: won ? "won" : "lost",
      summary: `Final ${score} (${winner})`,
    };
  }

  if (parsed.kind === "btts") {
    const hg = result.homeGoals;
    const ag = result.awayGoals;
    if (hg == null || ag == null) return null;
    const both = hg > 0 && ag > 0;
    const won = parsed.yes === both;
    return {
      outcome: won ? "won" : "lost",
      summary: `Final ${score}, BTTS ${both ? "Yes" : "No"}`,
    };
  }

  if (parsed.kind === "ou") {
    const total = totalForMarket(pick.market, result, stats);
    if (total == null) return null;
    if (parsed.threshold == null || parsed.direction == null) return null;
    if (total === parsed.threshold) {
      return {
        outcome: "void",
        summary: `Final total ${total} (push at ${parsed.threshold})`,
      };
    }
    const isOver = total > parsed.threshold;
    const won = parsed.direction === "over" ? isOver : !isOver;
    return {
      outcome: won ? "won" : "lost",
      summary: `Final ${score} • total ${total} (line ${parsed.threshold})`,
    };
  }

  return null;
}

const NEEDS_STATS = new Set([
  "Total Corners",
  "Total Yellow Cards",
  "Total Fouls",
  "Total Shots on Target",
]);

export interface SettlementBatchResult {
  checked: number;
  settled: Array<{ pick: StoredPick; outcome: SettleOutcome; summary: string }>;
}

export async function runSettlementOnce(
  notify?: (
    pick: StoredPick,
    outcome: SettleOutcome,
    summary: string,
  ) => Promise<void>,
): Promise<SettlementBatchResult> {
  const pending = await listPendingPicks();
  const now = Date.now();
  // Only check picks whose kickoff was at least 100 minutes ago to avoid burning quota.
  const ripe = pending.filter((p) => {
    const kickoffMs = new Date(p.kickoffIso).getTime();
    return Number.isFinite(kickoffMs) && now - kickoffMs >= 100 * 60 * 1000;
  });

  const byFixture = new Map<number, StoredPick[]>();
  for (const p of ripe) {
    const arr = byFixture.get(p.fixtureId) ?? [];
    arr.push(p);
    byFixture.set(p.fixtureId, arr);
  }

  const settled: SettlementBatchResult["settled"] = [];

  for (const [fixtureId, picks] of byFixture) {
    try {
      const result = await fetchFixtureResult(fixtureId);
      if (!result || !result.finished) continue;
      const needsStats = picks.some((p) => NEEDS_STATS.has(p.market));
      const stats = needsStats ? await fetchFixtureStats(fixtureId) : null;

      for (const pick of picks) {
        const decision = settlePick(pick, result, stats);
        if (!decision) continue;
        const updated = await updatePickResult(
          pick.id,
          decision.outcome,
          decision.summary,
        );
        if (updated) {
          settled.push({
            pick: updated,
            outcome: decision.outcome,
            summary: decision.summary,
          });
          if (notify) {
            try {
              await notify(updated, decision.outcome, decision.summary);
            } catch (err) {
              logger.warn({ err, pickId: pick.id }, "notify hook failed");
            }
          }
        }
      }
    } catch (err) {
      logger.warn({ err, fixtureId }, "Failed to settle fixture");
    }
  }

  return { checked: ripe.length, settled };
}

let timer: NodeJS.Timeout | null = null;

export function startSettlementWorker(
  intervalMs: number,
  notify?: (
    pick: StoredPick,
    outcome: SettleOutcome,
    summary: string,
  ) => Promise<void>,
): void {
  if (timer) return;
  const tick = async () => {
    try {
      const r = await runSettlementOnce(notify);
      if (r.settled.length > 0) {
        logger.info(
          { settled: r.settled.length, checked: r.checked },
          "Settlement tick",
        );
      }
    } catch (err) {
      logger.error({ err }, "Settlement tick failed");
    }
  };
  // first run after 60s so the bot finishes booting
  setTimeout(tick, 60_000);
  timer = setInterval(tick, intervalMs);
}
