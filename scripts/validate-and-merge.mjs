#!/usr/bin/env node

import fs from "fs";
import path from "path";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "url";
import { fetchQuote, tickerToSlug } from "./fetch-quote.mjs";
import {
  assertBarsMatchTimeframe,
  dropLeadingWrongCadence,
} from "./lib/bar-cadence.mjs";
import {
  aggregateWeekly,
  aggregateMonthly,
  buildAggregatedQuote,
} from "./lib/aggregate-ohlcv.mjs";
import { historyRefreshOptions, batchHistoryOptions, committedHistory, assertHistoryCoverage } from "./lib/history-refresh.mjs";
import { assertStoredQuote, assertCollectible } from './lib/universe-integrity.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function loadJson(rel, root = ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, rel), "utf8"));
}

function writeJson(rel, data, root = ROOT) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, JSON.stringify(data, null, 2) + "\n");
}

function barsEqual(a, b) {
  return (
    a.date === b.date &&
    a.open === b.open &&
    a.high === b.high &&
    a.low === b.low &&
    a.close === b.close &&
    a.volume === b.volume
  );
}

export function mergeOhlcv(existing, incoming) {
  const byDate = new Map(existing.map((b) => [b.date, b]));
  let changed = 0;
  for (const bar of incoming) {
    const prev = byDate.get(bar.date);
    if (!prev || !barsEqual(prev, bar)) {
      byDate.set(bar.date, bar);
      changed++;
    }
  }
  const ohlcv = [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, b]) => b);
  return { ohlcv, changedBars: changed, hasDiff: changed > 0 };
}

function addUtcDays(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Drop bars outside the timeframe lookback / optional maxBars retention cap. */
export function windowBars(bars, timeframe) {
  if (!bars.length) return bars;
  const timeframes = loadJson("config/timeframes.json").timeframes;
  const cfg = timeframes[timeframe] ?? {};
  let out = bars;

  if (cfg.sheetsLookbackDays != null) {
    const last = bars.at(-1).date;
    const cutoff = addUtcDays(last, -cfg.sheetsLookbackDays);
    out = out.filter((b) => b.date >= cutoff);
  }

  if (cfg.maxBars != null && out.length > cfg.maxBars) {
    out = out.slice(-cfg.maxBars);
  }

  return out;
}

/** Drop leading weekly stretch first, then apply lookback / maxBars. */
export function sanitizeBars(bars, timeframe) {
  let out = dropLeadingWrongCadence(bars, timeframe);
  out = windowBars(out, timeframe);
  return out;
}

import { tradingDayLag, usesTradingDayFreshness } from "./lib/freshness.mjs";

export function validateFreshness(quoteFile, policy, timeframe = quoteFile.timeframe) {
  if (!policy?.freshness?.maxAgeHours) {
    throw new Error("data-policy.json: freshness.maxAgeHours is required");
  }
  if (policy.freshness.minBarCount == null) {
    throw new Error("data-policy.json: freshness.minBarCount is required");
  }
  if (policy.freshness.maxTradingDayLag == null) {
    throw new Error("data-policy.json: freshness.maxTradingDayLag is required");
  }

  const tfFreshness = policy.freshnessByTimeframe?.[timeframe];
  const minBars = tfFreshness?.minBarCount ?? policy.freshness.minBarCount;
  if (quoteFile.barCount < minBars) {
    return { status: "stale", reason: "minBarCount" };
  }

  if (usesTradingDayFreshness(timeframe, policy.freshnessByTimeframe)) {
    const lag = tradingDayLag(quoteFile.lastBarDate);
    if (lag > policy.freshness.maxTradingDayLag) {
      return {
        status: "stale",
        reason: `lastBarDate ${lag} trading day(s) behind`,
      };
    }
    return { status: "fresh", reason: "ok" };
  }

  const tfPolicy = policy.freshnessByTimeframe?.[timeframe];
  const maxAgeHours = tfPolicy?.maxAgeHours ?? policy.freshness.maxAgeHours;
  const ageMs = Date.now() - new Date(quoteFile.fetchedAt).getTime();
  if (ageMs > maxAgeHours * 3600 * 1000) {
    return { status: "stale", reason: "maxAgeHours exceeded" };
  }

  return { status: "fresh", reason: "ok" };
}

function quotePath(ticker, timeframe) {
  return `data/${tickerToSlug(ticker)}/${timeframe}.json`;
}

function statusPath(ticker, timeframe) {
  return `data/.meta/${tickerToSlug(ticker)}/${timeframe}.status.json`;
}

function updateIndex(entry, root = ROOT) {
  const indexPath = "data/index.json";
  let index = { schemaVersion: 1, updatedAt: new Date().toISOString(), entries: [] };
  if (fs.existsSync(path.join(root, indexPath))) {
    index = loadJson(indexPath, root);
  }
  index.entries = index.entries.filter(
    (e) => !(e.ticker === entry.ticker && e.timeframe === entry.timeframe),
  );
  index.entries.push(entry);
  index.updatedAt = new Date().toISOString();
  writeJson(indexPath, index, root);
}

function timeframeConfig(timeframe) {
  const timeframes = loadJson("config/timeframes.json").timeframes;
  return timeframes[timeframe] ?? {};
}

/** Stop walking further into the past once we have at least this many bars. */
function targetBarCount(tfConfig) {
  return tfConfig.backfillTargetBars ?? tfConfig.maxBars ?? null;
}

function backfillChunkDays(tfConfig) {
  return tfConfig.backfillChunkDays ?? 10;
}

/**
 * After the first fetch, walk backward in chunkDays (default 10) windows
 * and merge until we reach backfillTargetBars / maxBars, or a chunk adds nothing.
 * This does not cap stored history — newer tip bars may grow the series past target.
 */
export async function backfillPastBars({
  ticker,
  timeframe,
  ohlcv,
  resolvedSymbol,
}) {
  const tfConfig = timeframeConfig(timeframe);
  const target = targetBarCount(tfConfig);
  const chunkDays = backfillChunkDays(tfConfig);
  if (target == null || chunkDays <= 0) {
    return { ohlcv, rounds: 0, addedBars: 0, stoppedReason: "disabled" };
  }
  if (ohlcv.length >= target) {
    return { ohlcv, rounds: 0, addedBars: 0, stoppedReason: "already_at_target" };
  }

  const candidates = [ticker.split(':').reverse().join(':')];

  let current = ohlcv;
  let rounds = 0;
  let addedBars = 0;
  let emptyStreak = 0;
  const maxRounds = Math.ceil((target * 3) / Math.max(1, chunkDays)) + 5;
  const maxEmptyStreak = 12;
  let stoppedReason = "target_reached";
  // Cursor walks further into the past even when a chunk is empty (holidays / N/A).
  let cursorEnd = addUtcDays(current[0].date, -1);

  while (current.length < target && rounds < maxRounds) {
    rounds += 1;
    const endIso = cursorEnd;
    const startIso = addUtcDays(endIso, -(chunkDays - 1));
    if (endIso < "1990-01-01") {
      stoppedReason = "cursor_floor";
      break;
    }
    console.log(
      `[backfill] ${ticker} ${timeframe} round ${rounds}: ${startIso}..${endIso} (have ${current.length}/${target})`,
    );

    let chunk;
    try {
      chunk = await fetchQuote(ticker, timeframe, {
        start: startIso,
        end: endIso,
        symbolCandidates: candidates,
      });
    } catch (e) {
      if(!String(e?.message).includes('no parseable OHLCV rows')) throw e;
      console.warn(
        `[backfill] chunk empty/fail, step back: ${e instanceof Error ? e.message : e}`,
      );
      emptyStreak += 1;
      cursorEnd = addUtcDays(startIso, -1);
      if (emptyStreak >= maxEmptyStreak) {
        stoppedReason = "empty_streak";
        break;
      }
      continue;
    }

    let incoming = dropLeadingWrongCadence(chunk.ohlcv, timeframe);
    if (!incoming.length) {
      emptyStreak += 1;
      cursorEnd = addUtcDays(startIso, -1);
      if (emptyStreak >= maxEmptyStreak) {
        stoppedReason = "empty_streak";
        break;
      }
      continue;
    }

    const before = current.length;
    const m = mergeOhlcv(current, incoming);
    current = sanitizeBars(m.ohlcv, timeframe);
    const gained = current.length - before;
    cursorEnd = addUtcDays(current[0].date, -1);
    if (gained <= 0) {
      emptyStreak += 1;
      if (emptyStreak >= maxEmptyStreak) {
        stoppedReason = "no_new_bars";
        break;
      }
      continue;
    }
    emptyStreak = 0;
    addedBars += gained;
  }

  if (rounds >= maxRounds && current.length < target) {
    stoppedReason = "max_rounds";
  }

  console.log(
    `[backfill] ${ticker} ${timeframe} done: ${current.length}/${target} bars (+${addedBars} in ${rounds} rounds, ${stoppedReason})`,
  );
  return { ohlcv: current, rounds, addedBars, stoppedReason };
}

export const quoteHash = quote => createHash('sha256').update(JSON.stringify(quote)).digest('hex');

function comparableQuote({ fetchedAt, integrity_verification, ...quote }) {
  if (integrity_verification == null) return {...quote, integrity_verification};
  const { checked, verified_at, ...evidence } = integrity_verification;
  return {...quote, integrity_verification: evidence};
}

export function persistQuote({ ticker, timeframe, rel, quote, compact = false, root = ROOT }) {
  assertStoredQuote(quote);
  const stored = compact && fs.existsSync(path.join(root, rel)) ? loadJson(rel, root) : null;
  const same = stored && isDeepStrictEqual(comparableQuote(stored), comparableQuote(quote));
  const stateFile = statusPath(ticker, timeframe);
  const state = same && fs.existsSync(path.join(root, stateFile)) ? loadJson(stateFile, root) : null;
  if (!same) writeJson(rel, quote, root);
  if (!same || state?.status !== "ready" || state.ticker !== ticker || state.timeframe !== timeframe) {
    writeJson(stateFile, {
      status: "ready",
      updatedAt: new Date().toISOString(),
      ticker,
      timeframe,
    }, root);
  }
  updateIndex({
    ticker,
    timeframe,
    path: rel,
    fetchedAt: quote.fetchedAt,
    lastBarDate: quote.lastBarDate,
    barCount: quote.barCount,
    ...(same && {quoteSha256: quoteHash(stored)}),
  }, root);
}

/**
 * Derive enabled aggregate timeframes (e.g. 1w from 1d) and persist them.
 * @returns {{ timeframe: string, barCount: number }[]}
 */
export function persistAggregatesFromDaily(dailyQuote, {compact = false} = {}) {
  if (!dailyQuote?.ohlcv?.length || dailyQuote.timeframe !== "1d") return [];

  const timeframes = loadJson("config/timeframes.json").timeframes;
  const derived = [];

  for (const [tf, cfg] of Object.entries(timeframes)) {
    if (!cfg?.enabled) continue;
    if (cfg.aggregateFrom !== "1d") continue;

    let bars;
    if (cfg.aggregateRule === "ohlcv_weekly") {
      bars = aggregateWeekly(dailyQuote.ohlcv);
    } else if (cfg.aggregateRule === "ohlcv_monthly") {
      bars = aggregateMonthly(dailyQuote.ohlcv);
    } else {
      continue;
    }

    bars = sanitizeBars(bars, tf);
    if (!bars.length) {
      console.warn(`[aggregate] ${dailyQuote.ticker} ${tf}: no bars after sanitize`);
      continue;
    }

    const quote = buildAggregatedQuote(dailyQuote, bars, tf, cfg);
    const rel = quotePath(dailyQuote.ticker, tf);
    persistQuote({
      ticker: dailyQuote.ticker,
      timeframe: tf,
      rel,
      quote,
      compact,
    });
    console.log(
      `[aggregate] ${dailyQuote.ticker} ${tf}: ${quote.barCount} bars → ${rel}`,
    );
    derived.push({ timeframe: tf, barCount: quote.barCount });
  }

  return derived;
}

function withDailyAggregates(timeframe, result, compact = false) {
  if (timeframe === "1d" && result?.quote?.ohlcv?.length) {
    result.derived = persistAggregatesFromDaily(result.quote, {compact});
  }
  return result;
}

export async function runFetchPipeline({ ticker, timeframe, force = false, fullHistory = false }) {
  assertCollectible(ticker);
  const policy = loadJson("config/data-policy.json");
  const tfConfig = timeframeConfig(timeframe);

  // Aggregated TFs (1w/1mo): refresh source (1d) then derive — no Google fetch.
  if (tfConfig.aggregateFrom && !tfConfig.googleWindow) {
    const sourceTf = tfConfig.aggregateFrom;
    const sourceResult = await runFetchPipeline({
      ticker,
      timeframe: sourceTf,
      force,
      fullHistory,
    });
    const dailyQuote = sourceResult.quote;
    if (!dailyQuote?.ohlcv?.length) {
      throw new Error(
        `Cannot aggregate ${timeframe}: missing ${sourceTf} data for ${ticker}`,
      );
    }
    const derived = persistAggregatesFromDaily(dailyQuote);
    const hit = derived.find((d) => d.timeframe === timeframe);
    const rel = quotePath(ticker, timeframe);
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) {
      throw new Error(
        `Aggregate ${timeframe} failed for ${ticker}` +
          (hit ? "" : " (rule not enabled?)"),
      );
    }
    const quote = loadJson(rel);
    return {
      action: "aggregated",
      reason: `from ${sourceTf}`,
      quote,
      source: sourceResult,
      barsChanged: true,
    };
  }
  const target = targetBarCount(tfConfig);
  const rel = quotePath(ticker, timeframe);
  const full = path.join(ROOT, rel);
  let existing = null;
  if(fullHistory&&!fs.existsSync(full))existing=committedHistory(ROOT,rel,ticker,timeframe);
  if (fs.existsSync(full)) {
    existing = JSON.parse(fs.readFileSync(full, "utf8"));
    if (!force) {
      assertStoredQuote(existing);
      const indexFile = "data/index.json";
      const entry = fs.existsSync(path.join(ROOT, indexFile)) ?
        loadJson(indexFile).entries.find(e => e.ticker === ticker && e.timeframe === timeframe) : undefined;
      const verified = entry?.quoteSha256 === quoteHash(existing) && Date.parse(entry.fetchedAt) > Date.parse(existing.fetchedAt)
        ? {...existing, fetchedAt: entry.fetchedAt} : existing;
      const v = validateFreshness(verified, policy, timeframe);
      if (v.status === "fresh") {
        const cleaned = sanitizeBars(existing.ohlcv, timeframe);
        const wasCleaned = cleaned.length !== existing.ohlcv.length;
        let quote = verified;
        if (wasCleaned) {
          assertBarsMatchTimeframe(cleaned, timeframe, `stored ${ticker} ${timeframe}`);
          quote = {
            ...verified,
            ohlcv: cleaned,
            barCount: cleaned.length,
            lastBarDate: cleaned.at(-1).date,
          };
          persistQuote({ ticker, timeframe, rel, quote });
        }

        if (target == null || quote.ohlcv.length >= target) {
          return withDailyAggregates(timeframe, {
            action: wasCleaned ? "cleaned" : "skipped",
            reason: wasCleaned
              ? "trimmed polluted history"
              : "already fresh",
            quote,
          });
        }

        // Fresh tip, but history shorter than target — walk backward in chunks.
        writeJson(statusPath(ticker, timeframe), {
          status: "running",
          startedAt: new Date().toISOString(),
          ticker,
          timeframe,
        });
        const filled = await backfillPastBars({
          ticker,
          timeframe,
          ohlcv: quote.ohlcv,
          resolvedSymbol: quote.resolvedSymbol,
        });
        if (filled.addedBars <= 0) {
          writeJson(statusPath(ticker, timeframe), {
            status: "ready",
            updatedAt: new Date().toISOString(),
            ticker,
            timeframe,
          });
          return withDailyAggregates(timeframe, {
            action: wasCleaned ? "cleaned" : "skipped",
            reason: wasCleaned
              ? `trimmed polluted history; backfill ${filled.stoppedReason}`
              : `already fresh; backfill ${filled.stoppedReason}`,
            quote,
            backfill: filled,
          });
        }
        assertBarsMatchTimeframe(
          filled.ohlcv,
          timeframe,
          `backfill ${ticker} ${timeframe}`,
        );
        const merged = {
          ...quote,
          ohlcv: filled.ohlcv,
          barCount: filled.ohlcv.length,
          lastBarDate: filled.ohlcv.at(-1).date,
        };
        persistQuote({ ticker, timeframe, rel, quote: merged });
        return withDailyAggregates(timeframe, {
          action: "backfilled",
          reason: filled.stoppedReason,
          quote: merged,
          backfill: filled,
          barsChanged: true,
        });
      }
    }
  }

  if (!fullHistory) writeJson(statusPath(ticker, timeframe), {
    status: "running",
    startedAt: new Date().toISOString(),
    ticker,
    timeframe,
  });

  const refreshRange = fullHistory ? batchHistoryOptions(existing, tfConfig) : historyRefreshOptions(existing, tfConfig);
  const incoming = await fetchQuote(ticker, timeframe, refreshRange);
  if (existing?.ohlcv?.length) assertHistoryCoverage(existing.ohlcv, incoming.ohlcv, refreshRange);
  // Drop weekly leading stretch from the fetch itself before merge/assert.
  incoming.ohlcv = dropLeadingWrongCadence(incoming.ohlcv, timeframe);
  assertBarsMatchTimeframe(
    incoming.ohlcv,
    timeframe,
    `GOOGLEFINANCE ${ticker} ${timeframe}`,
  );

  let ohlcv = incoming.ohlcv;
  let barsChanged = !existing?.ohlcv?.length;

  if (existing?.ohlcv?.length) {
    const m = mergeOhlcv(existing.ohlcv, incoming.ohlcv);
    ohlcv = m.ohlcv;
    barsChanged = m.hasDiff;
  }

  const beforeSanitize = ohlcv.length;
  ohlcv = sanitizeBars(ohlcv, timeframe);
  if (ohlcv.length !== beforeSanitize) barsChanged = true;

  if (!ohlcv.length) {
    throw new Error(`No bars left after sanitize for ${ticker} ${timeframe}`);
  }

  assertBarsMatchTimeframe(ohlcv, timeframe, `sanitized ${ticker} ${timeframe}`);

  // After first fetch, extend history backward in 10-day chunks until backfill target.
  const filled = await backfillPastBars({
    ticker,
    timeframe,
    ohlcv,
    resolvedSymbol: incoming.resolvedSymbol || existing?.resolvedSymbol,
  });
  if (filled.addedBars > 0) {
    ohlcv = filled.ohlcv;
    barsChanged = true;
    assertBarsMatchTimeframe(ohlcv, timeframe, `backfill ${ticker} ${timeframe}`);
  }

  // The batch can store this new verification time in the index when the quote is equivalent.
  const merged = {
    ...(existing || {}),
    ...incoming,
    ohlcv,
    barCount: ohlcv.length,
    lastBarDate: ohlcv.at(-1).date,
    fetchedAt: incoming.fetchedAt,
  };

  persistQuote({ ticker, timeframe, rel, quote: merged, compact: fullHistory });

  return withDailyAggregates(timeframe, {
    action: "committed",
    quote: merged,
    barsChanged,
    backfill: {
      rounds: filled.rounds,
      addedBars: filled.addedBars,
      stoppedReason: filled.stoppedReason,
    },
  }, fullHistory);
}

async function main() {
  const ticker = process.env.TICKER || process.argv[2];
  const timeframe = process.env.TIMEFRAME || process.argv[3] || "1d";
  const force = process.env.FORCE === "true";

  if (!ticker) {
    console.error("Usage: validate-and-merge.mjs TICKER [timeframe]");
    process.exit(1);
  }

  const result = await runFetchPipeline({ ticker, timeframe, force });
  // Slim CLI/CI output — omit full OHLCV arrays.
  const slim = {
    action: result.action,
    reason: result.reason,
    barsChanged: result.barsChanged,
    ticker: result.quote?.ticker,
    timeframe: result.quote?.timeframe,
    lastBarDate: result.quote?.lastBarDate,
    barCount: result.quote?.barCount,
    fetchedAt: result.quote?.fetchedAt,
    source: result.quote?.source,
    resolvedSymbol: result.quote?.resolvedSymbol,
    derived: result.derived,
    backfill: result.backfill
      ? {
          rounds: result.backfill.rounds,
          addedBars: result.backfill.addedBars,
          stoppedReason: result.backfill.stoppedReason,
        }
      : undefined,
  };
  console.log(JSON.stringify(slim, null, 2));
}

if (process.argv[1]?.includes("validate-and-merge")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
