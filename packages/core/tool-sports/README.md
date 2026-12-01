# @phoenix-ai/dsh-tool-sports

English | [中文](README.zh.md)

Native chat-only sports tools for Kira: sports_chat_catalog, sports_chat_discover, sports_chat_games, sports_chat_mlb_pitchers, sports_chat_odds, and sports_chat_ticket. Sports questions use the existing conversation, not a menu. The assistant receives attributed data and declarative sports_game_card or sports_ticket_card blocks to show inside validated generative-ui fences.

### Portafolio deportivo simulado (sin apuestas)

La herramienta `sports_chat_portfolio_plan` exige dos eventos centrales seleccionados por Kira tras investigación bilateral. Verifica sus cuotas ESPN por evento, horario, mercado y operador, y devuelve una simulación de **30% + 30% en individuales, 15% en doble y 25% sin apostar**. El operador debe ser único, la observación tener menos de quince minutos y los identificadores no pueden repetirse.

`fullTicketPercent` permite asignar entre cero y diez puntos del presupuesto, tomados de la reserva, a una combinada de cinco o seis eventos **solo si todas las cuotas se verifican**. Si falta una cotización central, no se compromete dinero simulado. Los cuatro escenarios de aciertos centrales no incluyen pagos hipotéticos de la combinada larga; el retorno de ganar todos se presenta por separado.

Es un cálculo de retornos condicionales, no una predicción: no valida probabilidades, EV, independencia, lesiones ni reglas de liquidación. El resultado nunca coloca una apuesta y el presupuesto es hipotético.

## ESPN Core / historial de cuotas

Manual de las 14 rutas, movimiento, históricos y procedimientos de Kira: [ESPN_HISTORICOS.md](ESPN_HISTORICOS.md). El recuperador por fecha usa sports_chat_espn_historical_odds y nunca mezcla cuotas antiguas con apuestas vigentes.

## Provider access

ESPN Site/Core and MLB Stats are queried as publicly reachable read-only sources without needing an API key or a PHOENIX_SPORTS_ESPN_ALLOWED setting. Operators may opt out using PHOENIX_SPORTS_ESPN_DISABLED=1 or PHOENIX_SPORTS_MLB_DISABLED=1; public access does not grant a license to reuse data. THE_ODDS_API_KEY selects the existing `api.the-odds-api.com` v4 adapter, with its own quota and license. Separately, `THEODDSAPI_API_KEY` selects the optional `api.theoddsapi.com` adapter, which publishes a free NBA/MLB moneyline tier (registration and a key still required); **these are independent services, credentials and JSON schemas**. If both keys are present the original v4 adapter takes priority; without either, PHOENIX tries published ESPN moneylines. The free adapter uses a fixed HTTPS host, a server-only `x-api-key` header, a bounded response and a 90-second per-account cache. No provider key is written into the URL or a rendered card. If missing, ESPN Core/Site moneyline quotes are read when available, but no absent prices or missing markets are fabricated. PHOENIX_SPORTS_ESPN_IMAGES_ALLOWED=1 is an additional opt-in after media rights review. Credentials stay in the host environment and never appear in tool output. Only fixed hosts can be queried.

### Prioridad de cuotas en el boleto investigado (ESPN primero)

`sports_chat_ticket_evidence_priced_auto` consulta ESPN Site/Core primero, reconcilia las cinco/seis selecciones por evento, equipo, fecha, mercado y casa, e intenta la búsqueda ESPN por ID para las faltantes. Si ESPN cubre el boleto, el flujo **no inicia OddsHarvester ni consume cuotas de The Odds API, TheOddsAPI, TheRundown o SportsGameOdds**. Los adaptadores externos son respaldo para selecciones que siguen sin precio tras la comprobación ESPN; `PHOENIX_SPORTS_OPTIONAL_ODDS_FALLBACK=0` los deshabilita en este flujo. Un `quotesProvider` inyectado por el llamador es una elección explícita y sigue siendo válido.

Los precios ESPN observados en una lectura reciente, con casa, mercado y evento verificados, son elegibles aunque `updatedAt` esté ausente; no equivalen a aceptación por la casa. El ticket cotizado es una decisión **final de investigación**, no una apuesta colocada ni una estimación de probabilidad calibrada. La falta de confirmación de porteros, lesiones o quintetos permanece visible por selección; los fallos de respaldos opcionales no pueden anular una cotización ESPN válida.

### Recuperación dirigida de expedientes NBA/NHL

El ticket `sports_chat_ticket_evidence_priced_auto` inicia la consulta de cuotas ESPN **en paralelo** con la lectura especializada y devuelve `researchFixtures` con deporte, liga, ID ESPN, rivales, fecha y hora verificadas. Un expediente NBA seleccionado tiene un presupuesto máximo de 35 segundos (frente a los 18 anteriores), y NHL se reevalúa también cuando el primer pase está parcial. Las búsquedas de lesiones ESPN y porteros oficiales NHL se lanzan junto al resto de las consultas; una respuesta deportiva no publicada NO se convierte en una confirmación falsa.

Si falta evidencia crítica, Kira puede llamar `sports_chat_ticket_dossier_recheck(fixtures=[...])` con **solo las patas incompletas copiadas de `researchFixtures`**, sin repetir discovery ni cuotas. Esta lectura tiene presupuesto de 45 segundos por partido, se ejecuta en paralelo, y devuelve `checklist`, `injuryAudit`, `nhlStarterAudit`, URLs de los endpoints, `pendingSteps` y un diagnóstico por evento. Una fuente fallida es distinta de un titular todavía no anunciado. Re-evaluar la selección si cambian los lesionados o porteros; no describir una cuota observada como apuesta aceptada ni pronóstico calibrado.

### Auditoría forense de favoritos y cuota

El resultado del ticket de 15-nov-2026 fue **3/5**, con derrotas de Nashville y Vegas. Ver [PREGAME_POSTMORTEM_2026-11-15.md](PREGAME_POSTMORTEM_2026-11-15.md) para separar estrictamente fuentes prepartido y resultados posteriores. El motor ya compara la **estimación histórica exploratoria** por pata con `100/cuota`: brechas de cinco o más puntos generan `alternativeReviewRequired`, `exploratoryVsBreakEvenGapPct` y revisión de otras candidatas, sin calcular EV ficticio. Un favorito que requiera al menos 80% también activa comparación por precio. Son **umbrales operativos heurísticos** que deben validarse con varios meses de pronósticos `as-of` y backtesting antes de tratarlos como señal predictiva.

Para NHL, el último 10 no reemplaza la ventana reciente: si el rival ganó al menos 2 de 3 a pesar de no superar 4 de sus últimos 10, se marca `uncertain` y una alerta de repunte para evaluar porteros, alineaciones y oposición. Esta regla no demuestra que el favorito pierda ni que el rival sea mejor; evita que una racha agregada o un precio corto oculten factores de revisión. La marca no modifica la cuota ESPN autenticada ni convierte recomendaciones en apuestas aprobadas.

### Integridad de datos NHL — auditoría 16-nov-2026

[Auditoría NHL de endpoints, cobertura, riesgos y pruebas](NHL_DATA_SOURCE_AUDIT_2026-11-16.md). El motor NHL ahora consulta tiros y goles oficiales por partido (NHL Stats REST `team/summary`), diferencia REG/OT/SO, prioriza histories de ambos porteros de manera alterna, computa SV% reciente a partir de saves/SA observados y evita el uso retrospectivo de partidos futuros. El ticket especializado expone `nhlGoalieFormAudit` y `nhlTeamShotsAudit` por selección; el handoff A–Q añade datos de lesiones ESPN fechadas como **parciales**, no bajas oficiales definitivas. Un 404/204 del boxscore pregame significa «no publicado». El probe de GitHub toma un partido futuro y registra las fuentes reales.

Estos datos son complementarios, no xG/GSAx 5v5 ni modelo calibrado. MoneyPuck publica exportaciones de xG bajo términos gratuitos para usos no comerciales; una integración persistente requiere validar licencia y atribución antes de habilitarla. Porteros probables y líneas no pueden promoverse a confirmados sin evidencia explícita previa al partido. Se consulta también `api-web.nhle.com/v1/club-stats/{TEAM}/{SEASON}/2`: los principales anotadores de ambos clubes se identifican por ID NHL y se priorizan para leer sus game-logs; su condición de jugador titular sigue sin estar demostrada.

## NBA research (source-derived, not calibrated)

`sports_chat_nba_research` reads recent NBA final scoreboards once per date (shared across the slate), computes actual wins, average margins and approximate hours since the previous game, and records archive coverage. `sports_chat_ticket_research_auto` now rejects NBA candidates that have insufficient completed-game evidence. These are descriptive trends **not** win-probability estimates or edge calculations. Official NBA injury reports, roster validation, advanced efficiency metrics and true calibrated model-based predictions remain separate integration requirements; unverified NBA player leaders are temporarily hidden.

## Keyless multi-sport sources (optional)

The three no-key GitHub projects have DIFFERENT roles. They are **not three interchangeable sources of live lines**:

| Source | Role | Sports | Current price? |
| --- | --- | --- | --- |
| [OddsHarvester](https://github.com/jordantete/OddsHarvester) v0.20.0 (MIT) | Browser scraping of OddsPortal pregame odds and public community opinions; Playwright | 11, depending on site coverage | Possible, **not guaranteed** |
| [sportsbookreview-scraper](https://github.com/flancast90/sportsbookreview-scraper) (MIT) | Historical SportsBookReview closing prices and score outcomes for backtesting | NBA, MLB, NFL, NHL (mostly 2011-2021) | **No** |
| [mlb-odds-scraper](https://github.com/ArnavSaraogi/mlb-odds-scraper) | MLB bookmaker-specific historical prices for backtesting | MLB, published dataset 2021-2025 | **No** |

Running without an API key does NOT mean unlimited calls or redistribution rights. Publisher terms, anti-automation restrictions, site availability, geolocation and rate limits apply. PHOENIX never bypasses authentication, CAPTCHAs or blocks. Always check access rights before enabling scraping. Historical prices never appear as current ticket odds.

### Explicit isolated bootstrap

On a system with Node 22+, Python 3.12+ and Git, run:

```sh
pnpm sports:sources:bootstrap
```

The script installs OddsHarvester **in its own Python environment**, installs its Chromium browser, clones the two public historical-source projects and downloads the MLB history release. It creates `~/.phoenix/sports-sources/phoenix-sports-sources.env`. Review that file and apply its three variables to the PHOENIX host, then restart; the script does not silently modify system settings or run on startup.

- `PHOENIX_SPORTS_KEYLESS_ODDS_ENABLED=1`: explicit operator opt-in.
- `PHOENIX_SPORTS_ODDSHARVESTER_BIN`: absolute path to the installed CLI.
- `PHOENIX_SPORTS_HISTORY_DIR`: absolute path to the downloaded archival JSONs.

The optional CLI has a bounded timeout, fixed arguments (never a user URL), request deduplication, 5-minute cache and 1-hour freshness cutoff. Withdrawn prices are excluded. Without the keyless source, PHOENIX still tries already configured ESPN public moneylines. If both sources fail, no current quote can be claimed.

### Three-source research workflow

- `sports_chat_research`: source-attributed ESPN recent results for every sport/league in the existing catalog, descriptive W/L/D, margin and rest; no fabricated predictive probability.
- `sports_chat_odds_keyless`: current public market observations with bookmaker, period, outcome, capture time and price. The scraper CLI and website must work.
- `sports_chat_historical_odds`: imports both independently collected SportsBookReview historic datasets (MLB gets two); **backtesting only**.
- `sports_chat_community_opinions`: top publicly voted picks from OddsPortal Community, separately labeled **crowd opinion, not a calibrated probability**.
- `sports_chat_ticket_evidence_auto`: preselects exactly 5 or 6 verified upcoming independent matches (or an explicit incomplete draft) using completed historical games across available leagues and a **descriptive score only**, never a fabricated win probability.
- `sports_chat_ticket_evidence_priced_auto`: same research, then quote fresh pregame markets after exact event/date/team matching; computes combined decimal price **only when the same bookmaker offers every leg**. Missing, stale, withdrawn or mismatched prices make the ticket unpriced. No real wager is placed.

For MLB retain `sports_chat_mlb_pitchers` and official MLB Stats API. For football/soccer use 1X2, BTTS, double chance, team form and lineups; tennis needs surface and match fatigue; NBA requires injury and matchup analysis; NFL requires quarterback/roster; NHL requires confirmed goalkeeper. Missing advanced data is explicitly unresolved; this integration **does not implement a validated betting model or guarantee a winning 5/6-leg ticket**.

## ESPN Universal Intelligence — adaptive native chat

The read-only tool **sports_chat_espn_explore** complements, without replacing,
sports_chat_games for scoreboards and sports_chat_odds for verified bookmaker prices.

| View | Required input | ESPN sources | UI |
| --- | --- | --- | --- |
| search | query | ESPN Search v2 | Entities by name with verified ID navigation |
| team | teamId | Site v2 team, roster, schedule, news, stats, record, transactions | Crest, roster with photos, player status, results, headlines |
| player | athleteId | Core v2 profile; Common v3 overview, stats, gamelog, splits | Portrait, KPIs, match logs and situational stats |
| event | eventId | Site v2 summary; Core v2 odds, probabilities and plays | Fixture, final winner flag, leaders, plays and sourced market metadata |
| standings | none | Site standings via /apis/v2 | Team rankings and performance |
| news | none | Site v2 league news | Headline cards with source imagery |
| leaders | none | Common v3 byathlete and Site statistics | Metric and leader sections |

Kira can search by name to discover the real ESPN ID before showing an
individual team/player view. The new **sports_espn_dashboard** has dynamic
metric/list/article sections. Extensibility comes from *data-driven composition*,
not literally infinitely many components. It respects Phoenix's theme and chat width.

Important guards: validated sport, catalogued league and numeric IDs; fixed
allowlisted endpoints and no raw external $ref following; bounded parallel
queries, 4 MB JSON cap, timeout, success/negative TTL cache and capped memory.
Only a final result with an ESPN winner flag can be labelled winner.
An empty HTTP 200, a Core reference to an odds item, a roster entry or
a news headline cannot stand in for verified betting prices, future winners,
confirmed starters or updated injury status. ESPN is unofficial and does
not guarantee coverage, usage limits or redistribution rights.

Run tests:
- node --experimental-strip-types --test packages/core/tool-sports/tests/espn-intelligence.test.mjs
- pnpm exec vitest run packages/client/ui-conversation/tests/sports-rich-ui.client.spec.tsx

Adding a future sport-specific resource should create new validated sections
rather than a separate page or an unbounded set of model-visible tool schemas.

## Universal matchup factors (evidence-first)

Use `sports_chat_matchup_factors` with the **verified ESPN** `sport`, `league`,
`eventId` and `date` (YYYY-MM-DD). No separate screen: the result includes a
`sports_espn_dashboard` chat component plus an auditable JSON factor report.

- Bounded 3–28-day ESPN scoreboard history: last 10 completed games per team,
  wins/losses, scoring for/against, rest, up to five head-to-head results and
  same-stadium samples **only where ESPN identifies the venue**.
- MLB: independently sourced probable pitchers and recent verified pitching
  starts when MLB StatsAPI provides them. First 3, first 5 and first 9 inning
  totals are **simple descriptive scenario baselines**, requiring at least
  three valid team samples per period; not calibrated predictions.
- Existing ESPN context is reused for rosters, news and injury reports.
  Current weather is optionally sourced from Open-Meteo (CC BY 4.0; check\n  commercial API licensing) **only when venue coordinates occur in ESPN**.\n  It remains a forecast, not a quantified causal scoring adjustment.\n  Rotations, current starters, wind/sun causal impact, roof configuration, bullpen fatigue,
  opponent-adjusted metrics and sport-specific advanced factors are explicitly
  marked unverified unless separately supplied by a verified source.
- Bookmaker outcomes must match both teams AND game time and remain current
  before reporting them. Their no-vig shares are pricing context, NOT model
  win probabilities. Never compare a 3- or 5-inning baseline to a full-game
  sportsbook total; period, extra-innings rules and source must agree.
- Never report an expected betting edge, win percentage or guaranteed
  favorite without a separately trained, calibrated and backtested model.
  Missing sources stay missing, rather than becoming zero or a favorable
  indicator. Data and UI are bounded and source-attributed.

Run:
`node --experimental-strip-types --test packages/core/tool-sports/tests/universal-matchup-factors.test.mjs`

## Real sportsbook markets, quotes and tracking (2026-10-29)

Kira's sportsbook workflow separates **researched picks**, **observed current commercial
quotes**, **bookmaker-accepted bets**, and **operator-settled outcomes**. A price is
not placement: do not call a real quoted ticket fictional, but NEVER label a ticket
accepted without independent operator evidence. Tool `sports_chat_ticket` filters
out expired/unattributed quotes, and `sports_chat_ticket_evidence_priced_auto` matches
bookmakers and selected fixtures. The native `sports_ticket_card` has a live
stake input in RD$, potential gross return and **net profit**. This input does not
submit or transfer money. Quotes may be withdrawn, changed or rejected.

Kira can call `sports_chat_bet_rules` for the multi-sport market dictionary
(moneyline, run line -1.5/+2.5, team/full-game totals, first 3/5 innings,
player props, soccer 1X2/Asian handicap/BTTS, NBA quarter totals, NFL passing
yards, hockey puck line and shots, tennis sets/games, golf, MMA, cricket).
This is an **ontology**, not proof that all products are for sale now. An
actual offer requires **bookmaker, event, period, line, player, price and
timestamp** from the authorized source. Same-game parlays and correlated
selections may require bookmaker-provided *combined prices*.

`sports_chat_ticket_track` retrieves ESPN's official scores for a known
date/league and IDs and computes a **provisional** won/lost/push/pending/
unverifiable status for supported game markets. It handles run line, spreads,
moneyline, 1X2, team totals and first 3/5 inning totals; it does NOT infer
player-prop outcomes from team scores and does not handle settled winning
receipts, payouts, Asian quarter-line half-win/half-loss, early cashouts,
rescheduling or provider-specific settlement without operator confirmation.
This is on-demand: continuous background monitoring requires connecting a
persisted-ticket ledger and scheduler. Matching a user-entered folio does
not prove the sportsbook accepted it.

### PRIMARY Dominican bookmaker sources (verified)

- **Juancito Sport official rules**:
  https://www.juancitosport.com.do/reglas/
  Baseball moneyline/run line require losing team to bat fifth inning;
  full-game totals/individual team runs require losing team to bat ninth;
  first 3 inning markets require 3 complete innings; first 5 inning O/U
  requires 5 full innings. Player hit bases: single=1, double=2,
  triple=3, HR=4. Soccer is 90 minutes plus stoppage, not extra time.
  Asian handicap **quarter** lines yield partial wins/refunds/losses.
- **Official Juancito terms**:
  https://www.juancitosport.com.do/banca/terminos/
  Electronic **"Apuesta Confirmada"** acceptance is required (8.4);
  minimum stake RD$100 (7.10); posted maximum parlay winnings
  RD$15,000,000 (4.9). Section 6.6 explicitly prohibits using bots or
  scripts to place bets. **PHOENIX must not automate bookmaker placement
  at Juancito**; a user must place the bet via its authorized UI. Rules,
  limits and available products can change. Do not quote the independent
  `juancitosports.com` promotional site as the official house rules.
- Other domain-specific house rules, **not transitive to Juancito**:
  https://www.appuesta.do/rules
  https://www.facilitobet.com/regla/beisbol
  https://sportsbook.draftkings.com/help/sport-rules/baseball
  https://policies.fanduel.com/SB/NJ/2026-10-15T12-42-58.html
- Dominican authority:
  https://www.casinos.gob.do/juegos-autorizados/banca-de-apuestas-deportivas/

To verify:
`node --experimental-strip-types --test packages/core/tool-sports/tests/sports-bet-settlement.test.mjs`.
These are **outcome checks**, not profit guarantees. Backtests should use
time-held-out samples, real bookmaker prices available before kickoff,
sport-specific metrics, injury/team availability, correlation guards,
and calibration assessments before publishing a quantitative edge.


### Comprehensive odds access and validation by discipline

The `sports_chat_odds_scan` read-only tool examines all eleven OddsHarvester
sport categories in three bounded pages: `offset=0`, `offset=4` and
`offset=8` (each `limit=4`). The returned `unprobed` and
`nextOffset` values prevent a partial scan from being called complete.
Coverage includes soccer, basketball (NBA and WNBA), baseball, American
football, ice hockey, tennis (ATP and WTA), handball, volleyball, rugby
league, rugby union and cricket. A league listed as supported is **not
evidence** that a bookmaker has quoted an event.

`sports_chat_odds` checks explicit league keys and separately queries
available ESPN, OddsHarvester and API feeds. A sport-wide OddsHarvester
result is never relabeled as NBA, WNBA, MLB, NFL, NHL, ATP or WTA without
upstream league evidence. For soccer, the country/league path must match
when league names are ambiguous. Tennis totals use
`total_games_over_under` or `total_sets_over_under`; volleyball uses
`total_points_over_under` or `total_sets_over_under`, rather than the
unsupported generic `over_under` token.

If OddsHarvester exits unsuccessfully, Kira receives a **redacted**
diagnostic including `category`, `exitCode`, `signal`, `killed`
and the useful stderr tail. Categories distinguish missing executable,
Playwright Chromium not installed, timeout, site challenge and other
scraper errors. If rows were read but none are eligible, Kira explains
the exact-market, bookmaker, kickoff and timestamp requirements rather
than silently treating a present executable as a live odds connection.

To verify the orchestration:
`node --experimental-strip-types --test packages/core/tool-sports/tests/sports-odds-coverage.test.mjs`.
Only a genuine quote with source, bookmaker, event, market, period,
price and observed time is evidence of real access. Source installation
and CI success do not prove the user's Windows system can connect to
OddsPortal.

## Daily 4–6-leg research shortlist

When asked to prepare today's ticket, Kira targets five **research candidates** (range four to six) across available NBA, WNBA, MLB, NHL, NFL and Soccer fixtures. `sports_chat_daily_scan` retrieves up to 36 verified future events. `sports_chat_daily_market_shortlist` checks currently observed h2h, spreads and totals from authorized providers for matching league, teams, scheduled kickoff, bookmaker and market line. It rejects stale or incomplete markets and never combines different bookmakers. `sports_chat_ticket` can request six sport keys and multiple market families.

The shortlist is **not a trained prediction or a priced final recommendation**: its `marketNoVigShare` is derived solely from bookmaker prices. Kira must investigate official injury and lineup reports, player and opponent performance, news, context and exact settlement rules before choosing a final market. More advanced props, period-specific lines and Soccer beyond the bounded daily scan require separate authorized coverage. If fewer than four sufficiently supported choices are available, the tool reports the shortage instead of manufacturing quotes or a guaranteed winner. No wagers are placed automatically.

The optional `deep=true` path runs bounded, source-attributed matchup research for up to ten or eleven real priced candidates, compares both sides of the book's market with recent team scoring/allowing averages, and reports whether each selection has descriptive support, is uncertain or is unavailable. It does **not** silently convert that simple statistical comparison into a calibrated win rate or EV. Its output includes the opposite priced outcome when recent form supports it and clearly marks unverified official starters, goalkeeper/pitcher status and injuries.

With an authorized The Odds API v4 key, `sports_chat_event_market_menu` reads additional, genuinely observed event-level bookmaker menus (alternative lines, periods, player props) using the **provider's** event ID, never an ESPN ID. The tool retains player descriptions, periods, line points and bookmaker timestamps, and bounds market count to 12 per request; it cannot guarantee that the house offers any listed market. The daily scout covers 20 selected league endpoints, including eight additional European/South American Soccer competitions; this is not the entire world catalog.

When at least four selections match current same-bookmaker prices, the deep daily tool also returns a native `sports_ticket_card` with each leg's descriptive support or conditional status, exact market/line/price, and explicit unplaced-bet warning. It is not an approved positive-EV parlay.

For a five-leg target, the daily market tool can research a larger **ten-game** reserve (eleven for a six-leg target) and select the most defensible offers instead of stopping at six favorites. Dates are filtered to **America/Santo_Domingo** at kickoff, and explicit, unambiguous ESPN/bookmaker team aliases are accepted. The event-level menu checks the provider's **/events/{eventId}/markets** availability before spending odds credits, keeps the full published market list visible, and diversifies queries among props, periods and alternatives. Discovery errors are visible; unsupported or undated lines are not represented as valid betting quotes.

The daily scout reconciles the target Santo Domingo calendar day against **two adjacent UTC scoreboard partitions**, because local evening events may fall after UTC midnight. Duplicate ESPN IDs are removed and partial source outages remain visible. With `deep=true`, the daily ticket tool also invokes `researchDailySpecialMarkets` for up to five or six same-bookmaker, The Odds API v4 sourced candidates when the authorized key is available. The resulting `specialMarkets` observations preserve the event, athlete, period, quote, and timestamp as **research-only** options (`eligibleForTicket=false`, `estimatedProbability=null`); they are not inserted into the priced 5–6-leg ticket without a market-specific predictive model. If the market catalog is invalid or unavailable, no speculative paid odds requests are made.

The daily shortlist retains up to **two additional real base-market families per selected ESPN event** rather than discarding totals/spreads after a bookmaker-favorite h2h is picked. The `deep=true` research path reuses the same independent game dossier to evaluate all those observed options. `selectDailyResearchedMarkets` then picks the strongest descriptively supported market for each event, prevents duplicate games and mixed bookmakers, and exposes `alternativeMarketsCompared`, `eventChoices` and `marketsReviewed`. Comparing alternatives does not imply a calibrated probability, positive expected value, or a guaranteed winning ticket. Unsupported outcomes remain conditional rather than being represented as approved bets.

Event-level discovery covers additional provider-documented **soccer corners, bookings/cards, shots on target and scorer props; NHL goalie saves and blocked shots; MLB pitcher outs, F5 alternate totals and batter RBIs; NFL quarterback passing and combined rushing/receiving; and basketball steals/blocks/turnovers**. These are only catalog keys: the provider's event-specific `/markets` inventory still gates real quote requests, and no player or period proposition enters the final priced ticket without evidence and a market-specific model.

## Daily price audit and alternate lines

Every deep daily-market review now includes the exact selected outcome's break-even percentage, no-vig bookmaker share, price premium and the operator's overround. These are derived prices, **not predictions**. Expected value and independent win probability remain null unless a market-specific estimate was validated on at least 24 held-out events, matches the fixture/selection/line and precedes kickoff; the automatic daily pipeline does not currently supply such a certified model for spread and total markets. The price filter marks favorites requiring at least 80% success as uncertain without independent calibration, and NHL puck lines remain blocked without confirmed goalie and goal-quality evidence. Different real alternate lines for the same event are researched using one reused ESPN dossier. The native priced research card includes only descriptively supported sides and never implies profitability or an accepted wager.

## Recuperación efectiva de fuentes · 2026-11-08

**Problema reproducido**: ESPN devuelve HTTP 400 al consultar `scoreboard?dates=YYYYMMDD-YYYYMMDD` desde septiembre de 2026. Eso vaciaba historias NBA/WNBA y fútbol y dejaba expedientes sin forma, descanso ni cruces. Kira no debe convertir un error de HTTP en ausencia de partidos.

**Reparación**:
1. Consultar marcador `scoreboard?dates=YYYYMM&limit=500` por cada mes; si la fuente falla o trunca, consultar cada fecha `YYYYMMDD` con concurrencia máxima 4 y dos sondas iniciales, sin repetir el rango roto.
2. Si el calendario mensual/diario no responde, comprobar `teams/{id}/schedule` usando únicamente IDs oficiales provenientes del partido; solo contar encuentros con fecha, ID numérico, estado final y resultado observado.
3. Mantener trazabilidad de meses, días y calendarios consultados; una cobertura parcial se declara explícitamente. Cinco partidos reales por equipo (NFL tres) pueden sostener un expediente *descriptivo*, pero nunca por sí solos una probabilidad calibrada.
4. El generador automático investiga hasta doce ligas activas, incluyendo por.1/ita.1/ned.1/ger.1/fra.1/mex.1/bra.1/arg.1. Fútbol utiliza 56 días de ventana histórica (no 56 consultas cuando ESPN permite filtros por mes).
5. Consultas a jugadores adaptativas: roster completo visible, métricas profundas solo si el endpoint aporta datos o se requiere sondeo controlado; se evitan decenas de gamelogs/splits vacíos y se limita concurrencia a 3.
6. Recuperación secundaria por TheSportsDB, OpenLigaDB, OpenFootball y nflverse. Opcionales con claves almacenadas en el servidor: `PHOENIX_BALLDONTLIE_API_KEY` (NBA/WNBA), `PHOENIX_API_FOOTBALL_KEY`, `PHOENIX_FOOTBALL_DATA_TOKEN`. Kira ejecuta `sports_chat_source_resilience` para auditar resultados reales por partido.
7. No eludir 401/403/429, CAPTCHA, rate limits ni derechos de acceso. Si `PHOENIX_SPORTS_ESPN_DISABLED=1`, el operador debe corregir su propia configuración; no ignorar este opt-out. `THE_ODDS_API_KEY` en HTTP 401 significa credencial no válida o sin acceso; no equiparar odds históricas, análisis editorial o marcador a precios utilizables.

**Pruebas** (Node 24): `node --experimental-strip-types --test packages/core/tool-sports/tests/sports-historical-scoreboard.test.mjs packages/core/tool-sports/tests/evidence-ticket.test.mjs packages/core/tool-sports/tests/sports-direct-stats.test.mjs packages/core/tool-sports/tests/free-sports-source-audit.test.mjs packages/core/tool-sports/tests/nflverse-injury-report.test.mjs`.
Luego `pnpm exec tsc -b tsconfig.host.json --pretty false`. CI contiene esta secuencia para Linux y Windows.

**Chequeo de despliegue**: Después de fusionar, PHOENIX debe actualizarse/reiniciarse para cargar el código y revisar sus variables de entorno. GitHub Actions puede comprobar tipos y pruebas simuladas, pero no garantiza acceso a proveedores externos desde la red donde se ejecuta PHOENIX.

## Model Experience

### Verified sports fixtures and inline cards

#### What the model sees

Kira receives bounded `sports_chat_games` results containing attributed fixture data and declarative `sports_game_card` payloads with local time, teams, source, and optional verified pitcher, lineup, and bullpen information. `sports_chat_odds` may supply real quoted markets; `sports_chat_ticket` only simulates a ticket.

#### Token effect

Each sports request contributes only source-attributed event fields and bounded visual-card payloads to the model context; absent player statistics and prices remain absent rather than becoming synthetic tokens.

#### KV Cache effect

Live fixtures and odds can change between requests, so dynamic tool results may alter the request prefix and reduce KV-cache reuse; stable static tool schemas and instructions remain cacheable.

## Known Limitations and Deferred Work

- ESPN's public endpoints are unofficial and can change or stop responding. Provider terms and image redistribution rights require independent review.
- Favorites are descriptive standings trends, not calibrated win probabilities or promised winners; missing evidence does not justify a pick.
- A bookmaker price can be displayed only when its source supplies it. No bet is placed, and no direct bookmaker transaction is supported.
- First-party sports tools expose validated UI cards automatically; unsupported data and malformed schemas cannot render a card.
- Some disciplines lack player-by-player comparisons, confirmed lineups, or bullpen details. An unavailable value must be shown as unavailable.

### ESPN per-game odds by event ID, date and independent routes

`sports_chat_odds` now defaults to **ESPN only** (`sourcePolicy=espn`),
using Site Scoreboard → same-event Core `$ref` odds → Summary/Pickcenter.
`sourcePolicy=all` is an explicit opt-in to independent bookmakers when
no ESPN `eventId` or `date` is selected. Quoted event IDs from other
providers must never be treated as ESPN event IDs. If no current ESPN
prices can be verified, the tool reports diagnostics rather than silently
substituting another operator's prices. Supported league coverage varies.

Kira can request `sports_chat_odds` with `sportKey`, a verified
`eventId` from `sports_chat_games`, and the local `date`
(`YYYY-MM-DD`). The collector validates the date and event ID, reads
the matching ESPN scoreboard, then attempts the same competition's
ESPN Core odds collection (following a bounded set of ESPN-only
`$ref`s) and the Site API summary/pickcenter if needed. No other
game's odds are substituted for the requested event. Quotes identify
the source route (`scoreboard`, `core` or `summary`), sportsbook,
selection, market, line and dated update. Prices with no verified
timestamp, a stale update or an already-started kickoff cannot become
an advertised **current pregame quote**.

League route examples use `baseball_mlb`, `basketball_nba`,
`basketball_wnba`, `americanfootball_nfl`, `icehockey_nhl`,
`soccer_epl`, `soccer_spain_la_liga`, `soccer_usa_mls`,
`soccer_mexico_ligamx`, `basketball_ncaab` and others in the
allowlist. The ESPN Site and Core endpoints are **unofficial and
subject to breaking changes, coverage gaps and throttling**.
A successful HTTP response is not proof that a sportsbook quoted the
match. Paths are constructed and bounded; untrusted `$ref` hosts
are not fetched. Short in-process caches and request caps reduce load.

Core `items[]` can contain **both** a canonical `$ref` and an inline
moneyline in one object. The collector reads inline market fields first;
when the requested markets are already sourced, it avoids unnecessary
provider follow-up calls. ESPN may also nest current moneylines under
`homeTeamOdds.current.moneyLine` / `awayTeamOdds.current.moneyLine`.
Historical `open.*` values are never promoted into current prices.

For individual sportsbook provider records, line movement and
historical market data, Kira must call `sports_chat_espn_core` with
`mode=odds`, `provider` or `movement` using a real ESPN event ID.
Other Core modes include `ats`, `odds_records`, `futures`,
`probabilities` and `predictor`; the latter are **not** live
prices. Provider IDs are discovered from ESPN's current catalog; do
not hardcode illustrative provider IDs as universal or stable.

Regression test:
`node --experimental-strip-types --test packages/core/tool-sports/tests/espn-odds-multiroute.test.mjs`.
## Daily 4–6-leg research shortlist

When asked to prepare today's ticket, Kira targets five **research candidates** (range four to six) across available NBA, WNBA, MLB, NHL, NFL and Soccer fixtures. `sports_chat_daily_scan` retrieves up to 36 verified future events. `sports_chat_daily_market_shortlist` checks currently observed h2h, spreads and totals from authorized providers for matching league, teams, scheduled kickoff, bookmaker and market line. It rejects stale or incomplete markets and never combines different bookmakers. `sports_chat_ticket` can request six sport keys and multiple market families.

The shortlist is **not a trained prediction or a priced final recommendation**: its `marketNoVigShare` is derived solely from bookmaker prices. Kira must investigate official injury and lineup reports, player and opponent performance, news, context and exact settlement rules before choosing a final market. More advanced props, period-specific lines and Soccer beyond the bounded daily scan require separate authorized coverage. If fewer than four sufficiently supported choices are available, the tool reports the shortage instead of manufacturing quotes or a guaranteed winner. No wagers are placed automatically.

The optional `deep=true` path runs bounded, source-attributed matchup research for up to ten or eleven real priced candidates, compares both sides of the book's market with recent team scoring/allowing averages, and reports whether each selection has descriptive support, is uncertain or is unavailable. It does **not** silently convert that simple statistical comparison into a calibrated win rate or EV. Its output includes the opposite priced outcome when recent form supports it and clearly marks unverified official starters, goalkeeper/pitcher status and injuries.

With an authorized The Odds API v4 key, `sports_chat_event_market_menu` reads additional, genuinely observed event-level bookmaker menus (alternative lines, periods, player props) using the **provider's** event ID, never an ESPN ID. The tool retains player descriptions, periods, line points and bookmaker timestamps, and bounds market count to 12 per request; it cannot guarantee that the house offers any listed market. The daily scout covers 20 selected league endpoints, including eight additional European/South American Soccer competitions; this is not the entire world catalog.

When at least four selections match current same-bookmaker prices, the deep daily tool also returns a native `sports_ticket_card` with each leg's descriptive support or conditional status, exact market/line/price, and explicit unplaced-bet warning. It is not an approved positive-EV parlay.

For a five-leg target, the daily market tool can research a larger **ten-game** reserve (eleven for a six-leg target) and select the most defensible offers instead of stopping at six favorites. Dates are filtered to **America/Santo_Domingo** at kickoff, and explicit, unambiguous ESPN/bookmaker team aliases are accepted. The event-level menu checks the provider's **/events/{eventId}/markets** availability before spending odds credits, keeps the full published market list visible, and diversifies queries among props, periods and alternatives. Discovery errors are visible; unsupported or undated lines are not represented as valid betting quotes.

The daily scout reconciles the target Santo Domingo calendar day against **two adjacent UTC scoreboard partitions**, because local evening events may fall after UTC midnight. Duplicate ESPN IDs are removed and partial source outages remain visible. With `deep=true`, the daily ticket tool also invokes `researchDailySpecialMarkets` for up to five or six same-bookmaker, The Odds API v4 sourced candidates when the authorized key is available. The resulting `specialMarkets` observations preserve the event, athlete, period, quote, and timestamp as **research-only** options (`eligibleForTicket=false`, `estimatedProbability=null`); they are not inserted into the priced 5–6-leg ticket without a market-specific predictive model. If the market catalog is invalid or unavailable, no speculative paid odds requests are made.

The daily shortlist retains up to **two additional real base-market families per selected ESPN event** rather than discarding totals/spreads after a bookmaker-favorite h2h is picked. The `deep=true` research path reuses the same independent game dossier to evaluate all those observed options. `selectDailyResearchedMarkets` then picks the strongest descriptively supported market for each event, prevents duplicate games and mixed bookmakers, and exposes `alternativeMarketsCompared`, `eventChoices` and `marketsReviewed`. Comparing alternatives does not imply a calibrated probability, positive expected value, or a guaranteed winning ticket. Unsupported outcomes remain conditional rather than being represented as approved bets.

Event-level discovery covers additional provider-documented **soccer corners, bookings/cards, shots on target and scorer props; NHL goalie saves and blocked shots; MLB pitcher outs, F5 alternate totals and batter RBIs; NFL quarterback passing and combined rushing/receiving; and basketball steals/blocks/turnovers**. These are only catalog keys: the provider's event-specific `/markets` inventory still gates real quote requests, and no player or period proposition enters the final priced ticket without evidence and a market-specific model.

## Daily price audit and alternate lines

Every deep daily-market review now includes the exact selected outcome's break-even percentage, no-vig bookmaker share, price premium and the operator's overround. These are derived prices, **not predictions**. Expected value and independent win probability remain null unless a market-specific estimate was validated on at least 24 held-out events, matches the fixture/selection/line and precedes kickoff; the automatic daily pipeline does not currently supply such a certified model for spread and total markets. The price filter marks favorites requiring at least 80% success as uncertain without independent calibration, and NHL puck lines remain blocked without confirmed goalie and goal-quality evidence. Different real alternate lines for the same event are researched using one reused ESPN dossier. The native priced research card includes only descriptively supported sides and never implies profitability or an accepted wager.

## Recuperación efectiva de fuentes · 2026-11-08

**Problema reproducido**: ESPN devuelve HTTP 400 al consultar `scoreboard?dates=YYYYMMDD-YYYYMMDD` desde septiembre de 2026. Eso vaciaba historias NBA/WNBA y fútbol y dejaba expedientes sin forma, descanso ni cruces. Kira no debe convertir un error de HTTP en ausencia de partidos.

**Reparación**:
1. Consultar marcador `scoreboard?dates=YYYYMM&limit=500` por cada mes; si la fuente falla o trunca, consultar cada fecha `YYYYMMDD` con concurrencia máxima 4 y dos sondas iniciales, sin repetir el rango roto.
2. Si el calendario mensual/diario no responde, comprobar `teams/{id}/schedule` usando únicamente IDs oficiales provenientes del partido; solo contar encuentros con fecha, ID numérico, estado final y resultado observado.
3. Mantener trazabilidad de meses, días y calendarios consultados; una cobertura parcial se declara explícitamente. Cinco partidos reales por equipo (NFL tres) pueden sostener un expediente *descriptivo*, pero nunca por sí solos una probabilidad calibrada.
4. El generador automático investiga hasta doce ligas activas, incluyendo por.1/ita.1/ned.1/ger.1/fra.1/mex.1/bra.1/arg.1. Fútbol utiliza 56 días de ventana histórica (no 56 consultas cuando ESPN permite filtros por mes).
5. Consultas a jugadores adaptativas: roster completo visible, métricas profundas solo si el endpoint aporta datos o se requiere sondeo controlado; se evitan decenas de gamelogs/splits vacíos y se limita concurrencia a 3.
6. Recuperación secundaria por TheSportsDB, OpenLigaDB, OpenFootball y nflverse. Opcionales con claves almacenadas en el servidor: `PHOENIX_BALLDONTLIE_API_KEY` (NBA/WNBA), `PHOENIX_API_FOOTBALL_KEY`, `PHOENIX_FOOTBALL_DATA_TOKEN`. Kira ejecuta `sports_chat_source_resilience` para auditar resultados reales por partido.
7. No eludir 401/403/429, CAPTCHA, rate limits ni derechos de acceso. Si `PHOENIX_SPORTS_ESPN_DISABLED=1`, el operador debe corregir su propia configuración; no ignorar este opt-out. `THE_ODDS_API_KEY` en HTTP 401 significa credencial no válida o sin acceso; no equiparar odds históricas, análisis editorial o marcador a precios utilizables.

**Pruebas** (Node 24): `node --experimental-strip-types --test packages/core/tool-sports/tests/sports-historical-scoreboard.test.mjs packages/core/tool-sports/tests/evidence-ticket.test.mjs packages/core/tool-sports/tests/sports-direct-stats.test.mjs packages/core/tool-sports/tests/free-sports-source-audit.test.mjs packages/core/tool-sports/tests/nflverse-injury-report.test.mjs`.
Luego `pnpm exec tsc -b tsconfig.host.json --pretty false`. CI contiene esta secuencia para Linux y Windows.

**Chequeo de despliegue**: Después de fusionar, PHOENIX debe actualizarse/reiniciarse para cargar el código y revisar sus variables de entorno. GitHub Actions puede comprobar tipos y pruebas simuladas, pero no garantiza acceso a proveedores externos desde la red donde se ejecuta PHOENIX.
