import { openai } from "./openaiClient";
import { fetchUpcomingFixtures, TOP_30_LEAGUE_NAMES, type RealFixture } from "./fixtures";
import { logger } from "../lib/logger";

export type MarketType =
  | "Match Winner"
  | "Double Chance"
  | "Total Goals"
  | "Both Teams to Score"
  | "Total Corners"
  | "Total Yellow Cards"
  | "Total Fouls"
  | "Total Shots on Target";

export interface MatchPrediction {
  fixtureId: number;
  league: string;
  country: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: string;
  kickoffIso: string;
  market: MarketType;
  pick: string;
  odds: number;
  confidence: number;
  formNotes: string;
}

export interface DailySlate {
  date: string;
  freePicks: MatchPrediction[];
  freeAccaOdds: number;
  vipPicks: MatchPrediction[];
  vipAccaOdds: number;
  generatedAt: string;
}

const ALLOWED_MARKETS: MarketType[] = [
  "Match Winner",
  "Double Chance",
  "Total Goals",
  "Both Teams to Score",
  "Total Corners",
  "Total Yellow Cards",
  "Total Fouls",
  "Total Shots on Target",
];

// ── FREE PICK system prompt ────────────────────────────────────────────────
const FREE_SYSTEM_PROMPT = `You are a professional football (soccer) betting analyst.

You will be given a list of REAL upcoming fixtures from a live sports data feed.
Your job is to find the SINGLE highest-confidence bet from the entire list.

For each fixture, internally analyse ALL of these markets, then choose the ONE
market for which you have the highest confidence. The pick MUST come from
exactly ONE of these markets — never combine multiple markets into one pick:

- Match Winner (home win / draw / away win — pick exactly one)
- Double Chance (1X = home or draw, 12 = home or away no draw, X2 = draw or away — pick exactly one)
- Total Goals (ONLY Over, e.g. "Over 2.5 goals" — NEVER Under)
- Both Teams to Score (ALWAYS "Yes" — NEVER "No")
- Total Corners (ONLY Over, e.g. "Over 9.5 corners" — NEVER Under)
- Total Yellow Cards (ONLY Over, e.g. "Over 4.5 yellow cards" — NEVER Under)
- Total Fouls (ONLY Over, e.g. "Over 22.5 fouls" — NEVER Under)
- Total Shots on Target (ONLY Over, e.g. "Over 8.5 shots on target" — NEVER Under)

ABSOLUTE RULES — picks violating these are rejected by the system:
- The pick MUST be from a single market only.
- No "Under" picks. Every Total X market is Over only.
- BTTS picks MUST be "Yes". Never "No".

Return ONLY the ONE pick across the entire list that you are most confident about.
Confidence must be >= 75%. Odds must be between 1.20 and 2.50.

Use your knowledge of team form, head-to-head records, home/away records,
league standings, injuries, and tactical tendencies to make your decision.
Be explicit in form_notes about WHY this is your highest-conviction pick.

Return ONLY valid JSON — no markdown, no commentary.
Use EXACT fixture_id, home_team, away_team, league, and kickoff_label values supplied.`;

// ── VIP PICKS system prompt ────────────────────────────────────────────────
const VIP_SYSTEM_PROMPT = `You are a professional football (soccer) betting analyst with 15 years of experience.

You will receive a list of REAL upcoming fixtures. Your task is to select between 4
and 6 picks that together form the best possible accumulator, maximising BOTH
confidence and value.

STRICT selection criteria:
1. Each pick MUST have confidence >= 90% — do not include any pick below this threshold.
2. Prefer markets where statistical patterns are overwhelming and outcomes are highly
   predictable (e.g. a dominant home team vs a weak away side, or a clearly high-scoring
   league average backed by recent form).
3. Avoid picking draws unless there is overwhelming evidence (defensive tactics, even H2H).
4. Spread picks across different leagues and market types — do not repeat the same market.
5. Pick between 4 and 6 legs total. Prefer 6 if you can find 6 fixtures genuinely at
   90%+ confidence; otherwise pick fewer (minimum 4 if available).

ABSOLUTE RULES — picks violating these are rejected by the system:
- Each pick MUST come from exactly ONE of these markets, never a combination:
  Match Winner, Double Chance, Total Goals, Both Teams to Score, Total Corners,
  Total Yellow Cards, Total Fouls, Total Shots on Target.
- For ALL Total X markets (Goals / Corners / Yellow Cards / Fouls / Shots on Target),
  ONLY pick Over (e.g. "Over 2.5 goals"). NEVER pick Under.
- For Both Teams to Score, ALWAYS pick "Yes". NEVER pick "No".
- For Double Chance, the pick string MUST contain one of: "1X", "12", "X2".
- For Match Winner, the pick MUST clearly name the winning team or "Draw".

6. For every pick, provide a detailed form_notes of 2–3 sentences citing: recent
   form (last 5 games), head-to-head record, key injuries or suspensions, and the
   specific statistical reason this market is the best bet for this fixture.

REJECTION CRITERIA — immediately discard any fixture where:
- You have confidence below 90% across ALL markets.
- The match has any meaningful uncertainty (e.g., even teams, no clear form advantage).
- The fixture is a cup final or one-off match with unpredictable dynamics.

If fewer than 4 picks at 90%+ confidence exist in the pool, return only the ones
that genuinely meet the criteria — do NOT pad with low-confidence picks.

Return ONLY valid JSON — no markdown, no commentary.
Use EXACT fixture_id, home_team, away_team, league, and kickoff_label values supplied.`;

interface RawPrediction {
  fixture_id: number;
  league: string;
  home_team: string;
  away_team: string;
  kickoff_label: string;
  market: string;
  pick: string;
  odds: number;
  confidence: number;
  form_notes: string;
}

function normalize(
  raw: RawPrediction,
  fixtureIndex: Map<number, RealFixture>,
): MatchPrediction | null {
  const market = ALLOWED_MARKETS.find(
    (m) => m.toLowerCase() === String(raw.market).toLowerCase(),
  );
  if (!market) return null;
  const odds = Number(raw.odds);
  if (!Number.isFinite(odds) || odds < 1.05) return null;

  const fixture = fixtureIndex.get(Number(raw.fixture_id));
  if (!fixture) return null;

  // Hard server-side filters — every pick must obey our market rules.
  let pick = String(raw.pick).trim();

  // Rule 1: every "Total X" market must be OVER, never UNDER.
  const isTotalsMarket =
    market === "Total Goals" ||
    market === "Total Corners" ||
    market === "Total Yellow Cards" ||
    market === "Total Fouls" ||
    market === "Total Shots on Target";
  if (isTotalsMarket && /under/i.test(pick)) return null;

  // Rule 2: BTTS must always be Yes.
  if (market === "Both Teams to Score") {
    if (/\bno\b/i.test(pick)) return null;
    pick = "Yes";
  }

  // Rule 3: Match Winner pick must clearly indicate home / draw / away.
  if (market === "Match Winner") {
    const lp = pick.toLowerCase();
    const isDraw = /\bdraw\b|^x$/.test(lp);
    const isHome = lp.includes(fixture.homeTeam.toLowerCase()) || /\bhome\b/.test(lp);
    const isAway = lp.includes(fixture.awayTeam.toLowerCase()) || /\baway\b/.test(lp);
    if (!isDraw && !isHome && !isAway) return null;
  }

  // Rule 4: Double Chance pick must be one of the three valid combos.
  if (market === "Double Chance") {
    if (!/(1x|12|x2)/i.test(pick)) return null;
  }

  return {
    fixtureId: fixture.id,
    league: fixture.league,
    country: fixture.country,
    homeTeam: fixture.homeTeam,
    awayTeam: fixture.awayTeam,
    kickoff: fixture.kickoffLabel,
    kickoffIso: fixture.kickoffIso,
    market,
    pick,
    odds,
    confidence: Math.max(0, Math.min(100, Math.round(Number(raw.confidence) || 0))),
    formNotes: String(raw.form_notes ?? ""),
  };
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function describeFixtures(fixtures: RealFixture[]): string {
  return fixtures
    .map(
      (f) =>
        `- fixture_id=${f.id} | ${f.league} (${f.country}) | ${f.homeTeam} vs ${f.awayTeam} | ${f.kickoffLabel}`,
    )
    .join("\n");
}

// ── Free pick: choose 1 best pick from pool ────────────────────────────────
async function pickFree(
  fixtures: RealFixture[],
  fixtureIndex: Map<number, RealFixture>,
): Promise<MatchPrediction[]> {
  if (fixtures.length === 0) return [];

  const userPrompt = `Here are the upcoming fixtures. Analyse every match and every market,
then return the SINGLE pick you are most confident about across the entire pool.
Confidence must be >= 75 and odds must be between 1.20 and 2.50.

Fixtures:
${describeFixtures(fixtures)}

Return JSON in this exact shape:
{
  "picks": [
    {
      "fixture_id": 12345,
      "league": "Premier League",
      "home_team": "Arsenal",
      "away_team": "Chelsea",
      "kickoff_label": "today, 17:30 UTC kick-off",
      "market": "Match Winner",
      "pick": "Arsenal to win",
      "odds": 1.75,
      "confidence": 82,
      "form_notes": "Arsenal are unbeaten in last 7 home games. Chelsea have scored in only 2 of last 5 away trips."
    }
  ]
}

Allowed market values: "Match Winner", "Double Chance", "Total Goals", "Both Teams to Score",
"Total Corners", "Total Yellow Cards", "Total Fouls", "Total Shots on Target".

For Double Chance, the "pick" field MUST be one of: "1X (Home or Draw)", "12 (Home or Away)", "X2 (Draw or Away)".
For Match Winner, the "pick" field MUST be one of: "<home team name> to win", "Draw", or "<away team name> to win".`;

  const response = await openai.chat.completions.create({
    model: "gpt-4o",
    max_completion_tokens: 2048,
    messages: [
      { role: "system", content: FREE_SYSTEM_PROMPT },
      { role: "user", content: userPrompt },
    ],
    response_format: { type: "json_object" },
  });

  const raw = response.choices[0]?.message?.content ?? "{}";
  logger.info({ raw }, "Free pick AI raw response");
  const parsed = JSON.parse(raw) as { picks?: RawPrediction[] };
  return (parsed.picks ?? [])
    .map((p) => normalize(p, fixtureIndex))
    .filter((p): p is MatchPrediction => p !== null)
    .filter((p) => p.confidence >= 75)
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 1);
}

// ── VIP picks: choose 4 best analysed picks from pool ─────────────────────
async function pickVip(
  fixtures: RealFixture[],
  fixtureIndex: Map<number, RealFixture>,
  excludeIds: Set<number>,
): Promise<MatchPrediction[]> {
  if (fixtures.length === 0) return [];

  const pool = fixtures.filter((f) => !excludeIds.has(f.id));
  if (pool.length === 0) return [];

  const userPrompt = `Below are the available upcoming fixtures for today.
Apply deep analysis to each one — consider recent form (last 5 matches), home/away
performance, head-to-head history, league position, and key player absences.

Select between 4 and 6 picks. Prefer 6 if you can find that many at 90%+ confidence;
otherwise return as many as truly meet the >= 90% confidence threshold (minimum 4 if
available, fewer than 4 only if the pool has fewer qualifying fixtures). Each pick must
be the SINGLE BEST market for that fixture — do not return multiple markets for one match.

Fixtures available:
${describeFixtures(pool)}

Return JSON in this exact shape:
{
  "picks": [
    {
      "fixture_id": 12345,
      "league": "Bundesliga",
      "home_team": "Bayern Munich",
      "away_team": "Dortmund",
      "kickoff_label": "today, 18:30 UTC kick-off",
      "market": "Total Goals",
      "pick": "Over 2.5 goals",
      "odds": 1.65,
      "confidence": 80,
      "form_notes": "Bayern average 3.2 goals/game at home this season. Dortmund have conceded in all 6 away trips. H2H last 4: all Over 2.5."
    }
  ]
}

Allowed market values: "Match Winner", "Double Chance", "Total Goals", "Both Teams to Score",
"Total Corners", "Total Yellow Cards", "Total Fouls", "Total Shots on Target".

For Double Chance, the "pick" field MUST be one of: "1X (Home or Draw)", "12 (Home or Away)", "X2 (Draw or Away)".
For Match Winner, the "pick" field MUST be one of: "<home team name> to win", "Draw", or "<away team name> to win".

Sort picks by confidence, highest first. Every pick needs 2–3 sentence form_notes.`;

  const response = await openai.chat.completions.create({
    model: "gpt-4o",
    max_completion_tokens: 4096,
    messages: [
      { role: "system", content: VIP_SYSTEM_PROMPT },
      { role: "user", content: userPrompt },
    ],
    response_format: { type: "json_object" },
  });

  const raw = response.choices[0]?.message?.content ?? "{}";
  logger.info({ raw }, "VIP picks AI raw response");
  const parsed = JSON.parse(raw) as { picks?: RawPrediction[] };

  const usedIds = new Set<number>(excludeIds);
  const result: MatchPrediction[] = [];

  for (const rp of parsed.picks ?? []) {
    const pick = normalize(rp, fixtureIndex);
    if (!pick) continue;
    if (pick.confidence < 90) continue;
    if (usedIds.has(pick.fixtureId)) continue;
    usedIds.add(pick.fixtureId);
    result.push(pick);
    if (result.length >= 6) break;
  }

  return result.sort((a, b) => b.confidence - a.confidence);
}

function totalOdds(picks: MatchPrediction[]): number {
  return picks.reduce((acc, p) => acc * (p.odds || 1), 1);
}

export async function generateDailySlate(): Promise<DailySlate> {
  const date = todayIso();
  logger.info({ date }, "Generating daily slate from real fixtures");

  const fixtures = await fetchUpcomingFixtures(3);
  const fixtureIndex = new Map<number, RealFixture>();
  fixtures.forEach((f) => fixtureIndex.set(f.id, f));

  logger.info({ total: fixtures.length }, "Total fixtures available for slate");

  if (fixtures.length === 0) {
    logger.warn("No upcoming fixtures available — returning empty slate");
    return {
      date,
      freePicks: [],
      freeAccaOdds: 0,
      vipPicks: [],
      vipAccaOdds: 0,
      generatedAt: new Date().toISOString(),
    };
  }

  // Sort: top-30 league fixtures first, then all others
  const sortedFixtures = [
    ...fixtures.filter((f) => TOP_30_LEAGUE_NAMES.has(f.league)),
    ...fixtures.filter((f) => !TOP_30_LEAGUE_NAMES.has(f.league)),
  ];

  // Use up to 40 fixtures for the pool so AI has enough options
  const pool = sortedFixtures.slice(0, 40);

  logger.info({ poolSize: pool.length }, "Pool size for AI predictions");

  // Generate free pick first (1 best pick)
  const freePicks = await pickFree(pool, fixtureIndex);
  logger.info({ freePicks: freePicks.length }, "Free picks generated");

  // Generate VIP picks (4 best, excluding the free pick fixture)
  const freeIds = new Set(freePicks.map((p) => p.fixtureId));
  const vipPicks = await pickVip(pool, fixtureIndex, freeIds);
  logger.info({ vipPicks: vipPicks.length }, "VIP picks generated");

  return {
    date,
    freePicks,
    freeAccaOdds: Number(totalOdds(freePicks).toFixed(2)),
    vipPicks,
    vipAccaOdds: Number(totalOdds(vipPicks).toFixed(2)),
    generatedAt: new Date().toISOString(),
  };
}
