#!/usr/bin/env node
/**
 * Quote fetcher via Sheets GOOGLEFINANCE "all" (Hedge-style).
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { fetchBarsWithSymbolCandidates } from "./lib/sheets-bars.mjs";
import { assertCollectible, assertQuoteIntegrity, readDailyQuotes, integrityPolicy } from './lib/universe-integrity.mjs';
import { verifyIndependent } from './lib/independent-prices.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function loadJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));
}

export function tickerToSlug(ticker) {
  return ticker.replace(/:/g, "-");
}

function utcDate(y, m, d) {
  return new Date(Date.UTC(y, m - 1, d));
}

function addDays(date, days) {
  const d = new Date(date.getTime());
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

function hashLastBar(bar) {
  const s = JSON.stringify({
    date: bar.date,
    o: bar.open,
    h: bar.high,
    l: bar.low,
    c: bar.close,
    v: bar.volume,
  });
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h.toString(16);
}

function dateRangeForTimeframe(tfConfig) {
  const end = utcDate(
    new Date().getUTCFullYear(),
    new Date().getUTCMonth() + 1,
    new Date().getUTCDate(),
  );
  if (tfConfig.sheetsLookbackDays == null) {
    throw new Error("timeframes.json: sheetsLookbackDays is required for Sheets fetch");
  }
  // Prefer a shorter first-fetch window; history beyond that is filled by backfill chunks.
  const lookbackDays =
    tfConfig.sheetsInitialLookbackDays ?? tfConfig.sheetsLookbackDays;
  const start = addDays(end, -lookbackDays);
  return { start, end };
}

function toUtcDate(value) {
  if (value instanceof Date) return value;
  const s = String(value);
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  return utcDate(y, m, d);
}

/**
 * @param {string} ticker
 * @param {string} [timeframe]
 * @param {{ start?: Date|string, end?: Date|string, symbolCandidates?: string[] }} [options]
 */
export async function fetchQuote(ticker, timeframe = "1d", options = {}) {
  assertCollectible(ticker);
  const timeframes = loadJson("config/timeframes.json").timeframes;
  const tfConfig = timeframes[timeframe];
  if (!tfConfig) throw new Error(`Unknown timeframe: ${timeframe}`);
  if (!tfConfig.googleWindow) {
    throw new Error(`timeframes.json: ${timeframe}.googleWindow is required`);
  }
  if (tfConfig.sheetsLookbackDays == null) {
    throw new Error(`timeframes.json: ${timeframe}.sheetsLookbackDays is required`);
  }

  const sheetsCfg = loadJson("config/sheets.json");
  if(options.auditSingleAttempt) sheetsCfg.poll={...sheetsCfg.poll,attempts:1,fast:{...sheetsCfg.poll.fast,attempts:1},medium:{...sheetsCfg.poll.medium,attempts:1}};
  const candidates =
    options.symbolCandidates?.length > 0
      ? options.symbolCandidates
      : [ticker.split(':').reverse().join(':')];
  if(candidates.some(s=>s!==ticker.split(':').reverse().join(':'))) throw new Error('Cross-exchange fallback requires explicit instrument review');
  const range =
    options.start != null && options.end != null
      ? { start: toUtcDate(options.start), end: toUtcDate(options.end) }
      : dateRangeForTimeframe(tfConfig);
  const { start, end } = range;

  let corrections=[];
  const { symbol, bars } = await fetchBarsWithSymbolCandidates(
    ROOT,
    sheetsCfg,
    candidates,
    start,
    end,
    {...options,onCorrections:ids=>{corrections=ids;}},
  );

  if (!bars.length) {
    throw new Error(`GOOGLEFINANCE returned no bars for ${ticker} (resolved ${symbol})`);
  }

  const ohlcv = bars
    .map((b) => ({
      date: b.date,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume ?? 0,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const last = ohlcv[ohlcv.length - 1];
  const quote = {
    ticker,
    timeframe,
    window: tfConfig.googleWindow,
    schemaVersion: 1,
    intervalSeconds: tfConfig.intervalSeconds,
    source: "google_sheets_googfinance",
    source_tags: ["GoogleFinance:GOOGLEFINANCE", "GoogleSheets:sheets.googleapis.com"],
    collection_version: "3.1.1",
    resolvedSymbol: symbol,
    fetchedAt: new Date().toISOString(),
    lastBarDate: last.date,
    barCount: ohlcv.length,
    checksum: hashLastBar(last),
    ohlcv,
  };
  assertQuoteIntegrity(quote,readDailyQuotes());
  quote.integrity_verification=await verifyIndependent(ticker,ohlcv);
  quote.source_tags.push(...quote.integrity_verification.source_tags);
  if (corrections.length) {
    quote.provider_corrections = corrections;
    const policy = integrityPolicy();
    const applied = [...policy.providerCorrections, ...(policy.providerAdditions ?? [])]
      .filter(rule => corrections.includes(rule.id));
    quote.source_tags.push('YahooFinance:query1.finance.yahoo.com');
    if (applied.some(rule => rule.sources.some(source => source.includes('fchart.stock.naver.com')))) {
      quote.source_tags.push('NaverFinance:fchart.stock.naver.com');
    }
    quote.source_tags = [...new Set([...quote.source_tags, ...applied.flatMap(rule => rule.source_tags ?? [])])];
  }
  return quote;
}

async function main() {
  const ticker = process.argv[2] || process.env.TICKER;
  const tf = process.argv[3] || process.env.TIMEFRAME || "1d";
  if (!ticker) {
    console.error("Usage: fetch-quote.mjs TICKER [timeframe]");
    process.exit(1);
  }
  const data = await fetchQuote(ticker, tf);
  console.log(
    JSON.stringify(
      {
        source: data.source,
        resolvedSymbol: data.resolvedSymbol,
        barCount: data.barCount,
        last: data.ohlcv.at(-1),
      },
      null,
      2,
    ),
  );
}

if (process.argv[1]?.includes("fetch-quote")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
