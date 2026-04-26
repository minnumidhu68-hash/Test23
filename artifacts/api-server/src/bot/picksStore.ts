import { promises as fs } from "node:fs";
import path from "node:path";
import type { MarketType, MatchPrediction } from "./predictions";

const DATA_DIR = path.resolve(process.cwd(), ".bot-data");
const PICKS_FILE = path.join(DATA_DIR, "picks.json");

async function ensureDir(): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
}

export type PickStatus = "pending" | "won" | "lost" | "void";

export interface StoredPick {
  id: string;
  date: string;
  bundle: "free" | "vip";
  fixtureId: number;
  league: string;
  homeTeam: string;
  awayTeam: string;
  kickoffIso: string;
  kickoffLabel: string;
  market: MarketType;
  pick: string;
  odds: number;
  confidence: number;
  status: PickStatus;
  createdAt: number;
  settledAt?: number;
  resultSummary?: string;
}

interface PicksFile {
  picks: StoredPick[];
}

async function load(): Promise<PicksFile> {
  try {
    const raw = await fs.readFile(PICKS_FILE, "utf-8");
    const parsed = JSON.parse(raw) as Partial<PicksFile>;
    return { picks: parsed.picks ?? [] };
  } catch {
    return { picks: [] };
  }
}

async function save(state: PicksFile): Promise<void> {
  await ensureDir();
  await fs.writeFile(PICKS_FILE, JSON.stringify(state, null, 2), "utf-8");
}

function pickId(p: MatchPrediction, bundle: "free" | "vip"): string {
  return `${p.fixtureId}_${bundle}_${p.market.replace(/\s+/g, "")}`;
}

export async function recordSlatePicks(
  date: string,
  bundle: "free" | "vip",
  picks: MatchPrediction[],
): Promise<void> {
  const state = await load();
  const existing = new Set(state.picks.map((p) => p.id));
  for (const p of picks) {
    const id = pickId(p, bundle);
    if (existing.has(id)) continue;
    state.picks.push({
      id,
      date,
      bundle,
      fixtureId: p.fixtureId,
      league: p.league,
      homeTeam: p.homeTeam,
      awayTeam: p.awayTeam,
      kickoffIso: p.kickoffIso,
      kickoffLabel: p.kickoff,
      market: p.market,
      pick: p.pick,
      odds: p.odds,
      confidence: p.confidence,
      status: "pending",
      createdAt: Date.now(),
    });
  }
  await save(state);
}

export async function listPendingPicks(): Promise<StoredPick[]> {
  const state = await load();
  return state.picks.filter((p) => p.status === "pending");
}

export async function listAllPicks(): Promise<StoredPick[]> {
  const state = await load();
  return state.picks;
}

export async function listSettledPicks(limit = 20): Promise<StoredPick[]> {
  const state = await load();
  return state.picks
    .filter((p) => p.status !== "pending")
    .sort((a, b) => (b.settledAt ?? 0) - (a.settledAt ?? 0))
    .slice(0, limit);
}

export async function updatePickResult(
  id: string,
  status: PickStatus,
  resultSummary: string,
): Promise<StoredPick | null> {
  const state = await load();
  const pick = state.picks.find((p) => p.id === id);
  if (!pick) return null;
  pick.status = status;
  pick.resultSummary = resultSummary;
  pick.settledAt = Date.now();
  await save(state);
  return pick;
}

export interface PickStats {
  total: number;
  won: number;
  lost: number;
  voided: number;
  winRate: number;
}

// Remove all pending (unsettled) picks for a given date — used by /refresh
// so stale old-slate picks don't linger after a forced regeneration.
export async function clearPendingPicksForDate(date: string): Promise<void> {
  const state = await load();
  state.picks = state.picks.filter(
    (p) => !(p.date === date && p.status === "pending"),
  );
  await save(state);
}

export async function pickStats(bundle?: "free" | "vip"): Promise<PickStats> {
  const state = await load();
  const settled = state.picks.filter(
    (p) => p.status !== "pending" && (!bundle || p.bundle === bundle),
  );
  const won = settled.filter((p) => p.status === "won").length;
  const lost = settled.filter((p) => p.status === "lost").length;
  const voided = settled.filter((p) => p.status === "void").length;
  const decided = won + lost;
  return {
    total: settled.length,
    won,
    lost,
    voided,
    winRate: decided === 0 ? 0 : Math.round((won / decided) * 100),
  };
}
