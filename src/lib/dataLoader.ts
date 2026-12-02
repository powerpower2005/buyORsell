import type {
  IndexFile,
  IndexEntry,
  QuoteFile,
  StatusFile,
  Timeframe,
} from "./types";

import {
  indexDataPath,
  quoteDataPath,
  rawUrl,
  statusDataPath,
} from "./githubRaw";

import { DataNotFoundError, FetchError } from "./errors";

import { validateFreshness } from "./validation";

async function fetchJsonStrict<T>(
  path: string,
  label: string,
  cacheBust = false,
): Promise<T> {
  let res: Response;
  const url = cacheBust
    ? `${rawUrl(path)}?t=${Date.now()}`
    : rawUrl(path);
  try {
    res = await fetch(url, { cache: "no-store" });
  } catch {
    throw new FetchError(`Network error loading ${label}: ${path}`);
  }
  if (res.status === 404) {
    throw new DataNotFoundError(label, path);
  }
  if (!res.ok) {
    throw new FetchError(`HTTP ${res.status} loading ${label}: ${path}`);
  }
  return (await res.json()) as T;
}

async function fetchLocalJson<T>(
  path: string,
  label: string,
): Promise<T | null> {
  let res: Response;
  try {
    res = await fetch(path);
  } catch {
    return null;
  }
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new FetchError(`HTTP ${res.status} loading local ${label}: ${path}`);
  }
  return (await res.json()) as T;
}

export async function loadQuote(
  ticker: string,
  timeframe: Timeframe,
  options?: { remote?: boolean; indexEntry?: IndexEntry },
): Promise<QuoteFile> {
  const entryPromise = options?.indexEntry ? Promise.resolve(options.indexEntry) :
    loadIndex(options).then(index => index.entries.find(item => item.ticker === ticker && item.timeframe === timeframe))
      .catch(() => undefined);
  const remoteQuote = () => fetchJsonStrict<QuoteFile>(quoteDataPath(ticker, timeframe),
    `quote ${ticker} ${timeframe}`, options?.remote);
  const quotePromise = !options?.remote && import.meta.env.DEV
    ? fetchLocalJson<QuoteFile>(`/data/${ticker.replace(/:/g, "-")}/${timeframe}.json`, "quote")
        .then(local => local ?? remoteQuote())
    : remoteQuote();
  const [quote, entry] = await Promise.all([quotePromise, entryPromise]);
  if (!entry?.quoteSha256 || entry.ticker !== quote.ticker || entry.timeframe !== quote.timeframe ||
      !(Date.parse(entry.fetchedAt) > Date.parse(quote.fetchedAt)) || !globalThis.crypto?.subtle) return quote;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(quote)));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return hash === entry.quoteSha256 ? { ...quote, fetchedAt: entry.fetchedAt } : quote;
}

export async function loadStatus(
  ticker: string,
  timeframe: Timeframe,
  cacheBust = false,
): Promise<StatusFile> {
  const path = statusDataPath(ticker, timeframe);
  return fetchJsonStrict<StatusFile>(
    path,
    `status ${ticker} ${timeframe}`,
    cacheBust,
  );
}

export async function loadIndex(options?: { remote?: boolean }): Promise<IndexFile> {
  if (!options?.remote && import.meta.env.DEV) {
    const local = await fetchLocalJson<IndexFile>("/data/index.json", "index");
    if (local) return local;
  }

  return fetchJsonStrict<IndexFile>(
    indexDataPath(),
    "data index",
    options?.remote,
  );
}

export function isFresh(quote: QuoteFile, timeframe: Timeframe): boolean {
  return validateFreshness(quote, timeframe).status === "fresh";
}

export function getIndexEntry(
  index: IndexFile,
  ticker: string,
  timeframe: Timeframe,
) {
  const entry = index.entries.find(
    (e) => e.ticker === ticker && e.timeframe === timeframe,
  );
  if (!entry) {
    throw new DataNotFoundError(
      `index entry ${ticker} ${timeframe}`,
      indexDataPath(),
    );
  }
  return entry;
}

/** Unique tickers from index.json for a timeframe, newest fetch first. */
export function tickersForTimeframe(
  index: IndexFile,
  timeframe: Timeframe,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const sorted = [...index.entries]
    .filter((e) => e.timeframe === timeframe)
    .sort((a, b) => b.fetchedAt.localeCompare(a.fetchedAt));
  for (const e of sorted) {
    if (seen.has(e.ticker)) continue;
    seen.add(e.ticker);
    out.push(e.ticker);
  }
  return out;
}

const TF_ORDER: Timeframe[] = ["1d", "1w", "1mo"];

/** Timeframes present in index.json for a ticker (stable 1d → 1w → 1mo order). */
export function timeframesForTicker(
  index: IndexFile,
  ticker: string,
): Timeframe[] {
  const present = new Set(
    index.entries
      .filter((e) => e.ticker === ticker)
      .map((e) => e.timeframe as Timeframe),
  );
  return TF_ORDER.filter((tf) => present.has(tf));
}
