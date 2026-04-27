import { logger } from "../lib/logger";
import { promises as fs } from "fs";
import path from "path";

export interface RealFixture {
  id: number;
  league: string;
  leagueCode: string;
  country: string;
  homeTeam: string;
  awayTeam: string;
  kickoffIso: string;
  kickoffLabel: string;
}

interface ApiFootballFixture {
  fixture: {
    id: number;
    date: string;
    status: { short: string };
  };
  league: { id: number; name: string; country: string };
  teams: {
    home: { name: string };
    away: { name: string };
  };
}

interface ApiFootballResponse {
  results: number;
  errors: unknown;
  response: ApiFootballFixture[];
}

const NOT_STARTED_STATUSES = new Set(["NS", "TBD"]);
const FINISHED_STATUSES = new Set(["FT", "AET", "PEN"]);

// Top 30 league names (used to prioritise fixtures in the prediction pool)
export const TOP_30_LEAGUE_NAMES = new Set([
  "UEFA Champions League",
  "UEFA Europa League",
  "UEFA Europa Conference League",
  "Premier League",
  "Championship",
  "League One",
  "Ligue 1",
  "Bundesliga",
  "2. Bundesliga",
  "Serie A",
  "Serie B",
  "La Liga",
  "Segunda División",
  "Primeira Liga",
  "Eredivisie",
  "Pro League",
  "Super League",
  "Süper Lig",
  "J1 League",
  "MLS",
  "Liga Profesional",
  "Série A",
  "Premiership",
  "Primera A",
  "Saudi Pro League",
  "Indian Super League",
  "Superliga",
  "Eliteserien",
  "Allsvenskan",
]);

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function nextDates(days: number): string[] {
  const out: string[] = [];
  const base = new Date();
  for (let i = 0; i < days; i += 1) {
    const d = new Date(base.getTime() + i * 86400000);
    out.push(isoDate(d));
  }
  return out;
}

function relativeKickoff(iso: string): string {
  const kickoff = new Date(iso);
  const now = new Date();
  const sameDay = kickoff.toDateString() === now.toDateString();
  const tomorrow = new Date(now.getTime() + 86400000);
  const isTomorrow = kickoff.toDateString() === tomorrow.toDateString();
  const time = kickoff.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
  if (sameDay) return `today, ${time} UTC kick-off`;
  if (isTomorrow) return `tomorrow, ${time} UTC kick-off`;
  const day = kickoff.toLocaleDateString("en-GB", {
    weekday: "long",
    timeZone: "UTC",
  });
  return `${day} ${time} UTC`;
}

function slugifyLeague(name: string): string {
  return name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
}

// ---------------------------------------------------------------------------
// Disk-based fixture cache — persists across requests so the API is only
// called ONCE per day regardless of how many users request the slate.
// ---------------------------------------------------------------------------
const DATA_DIR = path.join(process.cwd(), ".bot-data");
const FIXTURE_CACHE_FILE = path.join(DATA_DIR, "fixtures.json");

interface FixtureDiskCache {
  fetchedAt: string;
  fixtures: RealFixture[];
}

async function loadFixtureCache(): Promise<FixtureDiskCache | null> {
  try {
    const raw = await fs.readFile(FIXTURE_CACHE_FILE, "utf8");
    return JSON.parse(raw) as FixtureDiskCache;
  } catch {
    return null;
  }
}

async function saveFixtureCache(fixtures: RealFixture[]): Promise<void> {
  try {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const cache: FixtureDiskCache = { fetchedAt: new Date().toISOString(), fixtures };
    await fs.writeFile(FIXTURE_CACHE_FILE, JSON.stringify(cache, null, 2));
  } catch (err) {
    logger.warn({ err }, "Failed to save fixture cache");
  }
}

// In-memory cache layer on top of the disk cache
let memFixtures: { date: string; fixtures: RealFixture[] } | null = null;

export function invalidateFixtureCache(): void {
  memFixtures = null;
}

// Filter out fixtures whose kickoff has already passed. Used everywhere we
// might be tempted to serve a stale cache so we never predict on yesterday's
// (already-played) matches.
function onlyFuture(fixtures: RealFixture[]): RealFixture[] {
  const now = Date.now();
  return fixtures.filter((f) => {
    const t = new Date(f.kickoffIso).getTime();
    return Number.isFinite(t) && t > now;
  });
}

async function fetchOneDay(
  date: string,
  apiKey: string,
): Promise<{ fixtures: ApiFootballFixture[]; limitHit: boolean }> {
  const url = `https://v3.football.api-sports.io/fixtures?date=${date}`;
  const res = await fetch(url, { headers: { "x-apisports-key": apiKey } });
  if (!res.ok) {
    logger.warn({ status: res.status, date }, "API-Football fixtures request failed");
    return { fixtures: [], limitHit: false };
  }
  const json = (await res.json()) as ApiFootballResponse;

  // Check for daily request limit error
  const errObj = json.errors as Record<string, string> | null;
  if (errObj && typeof errObj === "object" && errObj["requests"]) {
    logger.error({ error: errObj["requests"] }, "API-Football daily request limit reached");
    return { fixtures: [], limitHit: true };
  }

  return { fixtures: json.response ?? [], limitHit: false };
}

export async function fetchUpcomingFixtures(
  daysAhead = 3,
): Promise<RealFixture[]> {
  const today = isoDate(new Date());

  // 1. In-memory cache (valid for today). Always re-filter for future kickoffs
  // so we don't serve fixtures that have just kicked off or finished.
  if (memFixtures && memFixtures.date === today) {
    const future = onlyFuture(memFixtures.fixtures);
    if (future.length > 0) {
      logger.info({ count: future.length }, "Serving fixtures from memory cache");
      memFixtures = { date: today, fixtures: future };
      return future;
    }
  }

  // 2. Disk cache (valid for today). Re-filter for future kickoffs.
  const diskCache = await loadFixtureCache();
  if (diskCache && diskCache.fetchedAt.startsWith(today) && diskCache.fixtures.length > 0) {
    const future = onlyFuture(diskCache.fixtures);
    if (future.length > 0) {
      logger.info(
        { count: future.length, fetchedAt: diskCache.fetchedAt },
        "Serving fixtures from disk cache",
      );
      memFixtures = { date: today, fixtures: future };
      return future;
    }
  }

  // 3. Fetch from API
  const apiKey = process.env.API_FOOTBALL_KEY;
  if (!apiKey) {
    logger.error("API_FOOTBALL_KEY missing — cannot fetch real fixtures");
    // Fall back to yesterday's disk cache if API key is missing
    if (diskCache && diskCache.fixtures.length > 0) {
      logger.warn("Using stale fixture cache as API key is missing");
      return diskCache.fixtures;
    }
    return [];
  }

  const dates = nextDates(daysAhead);
  logger.info({ dates }, "Fetching fixtures from API-Football");

  let limitHit = false;
  const allRaw: ApiFootballFixture[] = [];

  for (const d of dates) {
    const result = await fetchOneDay(d, apiKey);
    if (result.limitHit) {
      limitHit = true;
      break;
    }
    allRaw.push(...result.fixtures);
  }

  // If limit was hit and we got nothing, use the most recent disk cache as a
  // fallback — but ONLY the fixtures whose kickoff is still in the future, so
  // we never serve already-played matches.
  if (limitHit && allRaw.length === 0 && diskCache && diskCache.fixtures.length > 0) {
    const future = onlyFuture(diskCache.fixtures);
    if (future.length > 0) {
      logger.warn(
        { cachedCount: future.length },
        "API limit hit — falling back to future fixtures from disk cache",
      );
      memFixtures = { date: today, fixtures: future };
      return future;
    }
  }

  const now = Date.now();
  const out: RealFixture[] = [];
  for (const f of allRaw) {
    if (!NOT_STARTED_STATUSES.has(f.fixture.status.short)) continue;
    const kickoffMs = new Date(f.fixture.date).getTime();
    if (!Number.isFinite(kickoffMs) || kickoffMs <= now) continue;
    out.push({
      id: f.fixture.id,
      league: f.league.name,
      leagueCode: slugifyLeague(f.league.name),
      country: f.league.country,
      homeTeam: f.teams.home.name,
      awayTeam: f.teams.away.name,
      kickoffIso: f.fixture.date,
      kickoffLabel: relativeKickoff(f.fixture.date),
    });
  }

  out.sort(
    (a, b) => new Date(a.kickoffIso).getTime() - new Date(b.kickoffIso).getTime(),
  );

  logger.info({ count: out.length, daysAhead }, "Loaded upcoming fixtures from API-Football");

  if (out.length > 0) {
    await saveFixtureCache(out);
    memFixtures = { date: today, fixtures: out };
  } else if (diskCache && diskCache.fixtures.length > 0) {
    // Got nothing from API but have a stale cache — only use entries that
    // haven't kicked off yet, so we never serve yesterday's matches.
    const future = onlyFuture(diskCache.fixtures);
    if (future.length > 0) {
      logger.warn(
        { cachedCount: future.length },
        "API returned 0 fixtures — using future entries from stale disk cache",
      );
      memFixtures = { date: today, fixtures: future };
      return future;
    }
    logger.warn("API returned 0 fixtures and disk cache has no future fixtures");
  }

  return out;
}

export interface FixtureResult {
  fixtureId: number;
  status: string;
  finished: boolean;
  homeGoals: number | null;
  awayGoals: number | null;
}

export async function fetchFixtureResult(
  fixtureId: number,
): Promise<FixtureResult | null> {
  const apiKey = process.env.API_FOOTBALL_KEY;
  if (!apiKey) return null;
  const url = `https://v3.football.api-sports.io/fixtures?id=${fixtureId}`;
  const res = await fetch(url, { headers: { "x-apisports-key": apiKey } });
  if (!res.ok) {
    logger.warn({ status: res.status, fixtureId }, "Failed to fetch fixture result");
    return null;
  }
  const json = (await res.json()) as ApiFootballResponse & {
    response: Array<
      ApiFootballFixture & { goals: { home: number | null; away: number | null } }
    >;
  };
  const f = (json.response ?? [])[0];
  if (!f) return null;
  const status = f.fixture.status.short;
  return {
    fixtureId,
    status,
    finished: FINISHED_STATUSES.has(status),
    homeGoals: f.goals?.home ?? null,
    awayGoals: f.goals?.away ?? null,
  };
}

export interface FixtureTeamStats {
  shotsOnTarget: number;
  corners: number;
  fouls: number;
  yellowCards: number;
  redCards: number;
}

export interface FixtureStats {
  fixtureId: number;
  home: FixtureTeamStats;
  away: FixtureTeamStats;
  totals: FixtureTeamStats;
}

interface StatsResponseItem {
  team: { id: number; name: string };
  statistics: Array<{ type: string; value: number | string | null }>;
}

interface StatsResponse {
  response: StatsResponseItem[];
}

function statValue(
  items: Array<{ type: string; value: number | string | null }>,
  ...names: string[]
): number {
  for (const name of names) {
    const found = items.find(
      (s) => s.type.toLowerCase() === name.toLowerCase(),
    );
    if (found && found.value != null) {
      const n = Number(String(found.value).replace("%", ""));
      if (Number.isFinite(n)) return n;
    }
  }
  return 0;
}

function teamStats(item: StatsResponseItem | undefined): FixtureTeamStats {
  if (!item) {
    return { shotsOnTarget: 0, corners: 0, fouls: 0, yellowCards: 0, redCards: 0 };
  }
  return {
    shotsOnTarget: statValue(item.statistics, "Shots on Goal"),
    corners: statValue(item.statistics, "Corner Kicks"),
    fouls: statValue(item.statistics, "Fouls"),
    yellowCards: statValue(item.statistics, "Yellow Cards"),
    redCards: statValue(item.statistics, "Red Cards"),
  };
}

export async function fetchFixtureStats(
  fixtureId: number,
): Promise<FixtureStats | null> {
  const apiKey = process.env.API_FOOTBALL_KEY;
  if (!apiKey) return null;
  const url = `https://v3.football.api-sports.io/fixtures/statistics?fixture=${fixtureId}`;
  const res = await fetch(url, { headers: { "x-apisports-key": apiKey } });
  if (!res.ok) {
    logger.warn({ status: res.status, fixtureId }, "Failed to fetch fixture stats");
    return null;
  }
  const json = (await res.json()) as StatsResponse;
  const items = json.response ?? [];
  if (items.length === 0) return null;
  const home = teamStats(items[0]);
  const away = teamStats(items[1]);
  return {
    fixtureId,
    home,
    away,
    totals: {
      shotsOnTarget: home.shotsOnTarget + away.shotsOnTarget,
      corners: home.corners + away.corners,
      fouls: home.fouls + away.fouls,
      yellowCards: home.yellowCards + away.yellowCards,
      redCards: home.redCards + away.redCards,
    },
  };
}
