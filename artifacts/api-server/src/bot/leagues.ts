import { fetchUpcomingFixtures, TOP_30_LEAGUE_NAMES } from "./fixtures";

let cache: { at: number; text: string } | null = null;
const CACHE_MS = 30 * 60 * 1000;

const STATIC_TOP_30 = [
  "UEFA Champions League (Europe)",
  "UEFA Europa League (Europe)",
  "UEFA Europa Conference League (Europe)",
  "Premier League (England)",
  "Championship (England)",
  "League One (England)",
  "Ligue 1 (France)",
  "Bundesliga (Germany)",
  "2. Bundesliga (Germany)",
  "Serie A (Italy)",
  "Serie B (Italy)",
  "La Liga (Spain)",
  "Segunda División (Spain)",
  "Primeira Liga (Portugal)",
  "Eredivisie (Netherlands)",
  "Pro League (Belgium)",
  "Super League (Greece)",
  "Süper Lig (Turkey)",
  "Premier League (Russia)",
  "J1 League (Japan)",
  "MLS (USA)",
  "Liga Profesional (Argentina)",
  "Série A (Brazil)",
  "Premiership (Scotland)",
  "Primera A (Colombia)",
  "Saudi Pro League (Saudi Arabia)",
  "Indian Super League (India)",
  "Superliga (Denmark)",
  "Eliteserien (Norway)",
  "Allsvenskan (Sweden)",
];

export async function leagueList(): Promise<string> {
  if (cache && Date.now() - cache.at < CACHE_MS) {
    return cache.text;
  }

  const fixtures = await fetchUpcomingFixtures(3);
  const seen = new Map<string, { league: string; country: string }>();
  for (const f of fixtures) {
    const key = `${f.league}|${f.country}`;
    if (!seen.has(key)) seen.set(key, { league: f.league, country: f.country });
  }

  const top: { league: string; country: string }[] = [];
  const rest: { league: string; country: string }[] = [];
  for (const entry of seen.values()) {
    if (TOP_30_LEAGUE_NAMES.has(entry.league)) {
      top.push(entry);
    } else {
      rest.push(entry);
    }
  }
  top.sort((a, b) => a.league.localeCompare(b.league));
  rest.sort((a, b) => a.league.localeCompare(b.league));

  const combined = [...top, ...rest].slice(0, 30);

  let text: string;
  if (combined.length > 0) {
    text = combined
      .map((s, i) => `${i + 1}. ${s.league} (${s.country})`)
      .join("\n");
  } else {
    text = STATIC_TOP_30.map((l, i) => `${i + 1}. ${l}`).join("\n");
  }

  cache = { at: Date.now(), text };
  return text;
}
