import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {assertQuoteIntegrity,barsHash,crossSymbolMatches,integrityPolicy} from '../lib/universe-integrity.mjs';
import {applyReviewedCorrections} from '../lib/reviewed-corrections.mjs';
import {compareIndependent,parseIndependent,parseNaver,verifyIndependent} from '../lib/independent-prices.mjs';
import {assertFetchedBars} from '../lib/quote-quality.mjs';
const bar=(date,c=100)=>({date,open:c,high:c+1,low:c-1,close:c,volume:100});
const quote=(ticker,bars)=>({ticker,timeframe:'1d',resolvedSymbol:ticker.split(':').reverse().join(':'),ohlcv:bars,barCount:bars.length,lastBarDate:bars.at(-1).date});
const policy={quarantined:{'CRD:NTYSE':{reason:'foreign data'}},reviewedMoves:[],maxUnreviewedCloseChange:.4,providerCorrections:[],providerAdditions:[],nonTradingDates:[],independentExceptions:[],independentPriceTolerance:.02};
test('foreign OHLCV collisions and wrong identities fail before persistence',()=>{
  const bars=[bar('2026-11-10')],q=quote('AAPL:NASDAQ',bars),other=quote('000660:KRX',bars);
  assert.equal(crossSymbolMatches(q,[other]).length,1);
  assert.throws(()=>assertQuoteIntegrity(q,[other],policy),/collision/);
  assert.throws(()=>assertQuoteIntegrity(quote('CRD:NTYSE',bars),[],policy),/Quarantined/);
  assert.throws(()=>assertQuoteIntegrity({...q,resolvedSymbol:'NYSE:AAPL'},[],policy),/Resolved/);
});
test('split-like jumps block, genuine reviewed moves require the exact two bars',()=>{
  const bars=[bar('2026-11-10'),bar('2026-11-11',300)],q=quote('AAPL:NASDAQ',bars);
  assert.throws(()=>assertQuoteIntegrity(q,[],policy),/discontinuity/);
  const reviewed={...policy,reviewedMoves:[{ticker:q.ticker,sha256:barsHash(bars)}]};
  assert.doesNotThrow(()=>assertQuoteIntegrity(q,[],reviewed));
  q.ohlcv[1].volume++;assert.throws(()=>assertQuoteIntegrity(q,[],reviewed),/discontinuity/);
});
test('exact reviewed fixes are idempotent and reject a changed adjustment basis',()=>{
  const before=bar('2024-03-07',300),after=bar('2024-03-07',100),p={...policy,providerCorrections:[{id:'fix',symbol:'NASDAQ:SOXX',before,after}]};
  assert.deepEqual(applyReviewedCorrections([before],'NASDAQ:SOXX',p).bars,[after]);
  assert.deepEqual(applyReviewedCorrections([after],'NASDAQ:SOXX',p).applied,[]);
  assert.throws(()=>applyReviewedCorrections([bar(before.date,50)],'NASDAQ:SOXX',p),/no longer matches/);
});
test('NVDA repeated prior-session prices are corrected only for the exact observed row', () => {
  const complete={date:'2024-10-15',open:137.87,high:138.57,low:128.74,close:131.6,volume:377831021};
  const repeated={date:complete.date,open:136.47,high:139.6,low:136.3,close:138.07,volume:8137379};
  const symbol='NASDAQ:NVDA';
  const independent={...complete,volume:377831000};
  assert.throws(() => compareIndependent('NVDA:NASDAQ',[repeated],[independent]), /price\/basis disagreement/);
  const corrected=applyReviewedCorrections([repeated],symbol);
  assert.deepEqual(corrected,{bars:[complete],applied:['nvda-nasdaq-2024-10-15-repeated-prior-session']});
  assert.equal(compareIndependent('NVDA:NASDAQ',corrected.bars,[independent]).checked,1);
  assert.deepEqual(applyReviewedCorrections([complete],symbol),{bars:[complete],applied:[]});
  assert.throws(() => applyReviewedCorrections([{...repeated,volume:repeated.volume+1}],symbol), /no longer matches/);
});
test('October 15 repeats match the reviewed partial volumes only and preserve the verified full sessions',()=>{
  for(const [symbol,partial,volume,open,high,low,close] of [
    ['NYSE:BE',11890,4116070,10.38,10.69,10.15,10.46],
    ['NYSE:CRM',16811,3850782,293.46,293.58,288,288.35],
    ['NASDAQ:HOOD',229684,16466537,27.14,27.33,25.91,26.80],
    ['NASDAQ:TSLA',1875459,62988787,220.01,224.26,217.12,219.57],
  ]){
    const date='2024-10-15';
    const before=integrityPolicy().providerCorrections.find(rule=>rule.symbol===symbol && rule.before.date===date).before;
    assert.equal(before.volume,partial);
    const after={date,open,high,low,close,volume};
    const apply=bar=>applyReviewedCorrections([bar],symbol);
    assert.deepEqual(apply(before).bars,[after]);
    assert.deepEqual(apply(after),{bars:[after],applied:[]});
    for(const bar of [{...before,volume:partial+1},{...before,open:before.open+1},{...after,volume:volume-1}])
      assert.throws(()=>apply(bar),/no longer matches/);
  }
});
test('AAPL full-session Google volume passes and the reviewed incomplete bar is corrected',()=>{
  const ticker='NASDAQ:AAPL';
  const complete={date:'2024-10-15',open:233.61,high:237.49,low:232.37,close:233.85,volume:64751367};
  const partial={date:complete.date,open:228.7,high:231.73,low:228.6,close:231.3,volume:954380};
  assert.deepEqual(applyReviewedCorrections([complete],ticker),{bars:[complete],applied:[]});
  assert.deepEqual(applyReviewedCorrections([partial],ticker),{
    bars:[complete],applied:['universe-v1-AAPL-NASDAQ-2024-10-15'],
  });
  assert.throws(()=>applyReviewedCorrections([{...complete,volume:complete.volume+1}],ticker),/no longer matches/);
});
test('reviewed NDX and MU rows keep the stored independently verified history', () => {
  const corrections = [
    {
      ticker: 'NDX:INDEXNASDAQ',
      before: {date:'2024-12-09',open:21622.25,high:21609.99,low:21400.77,close:21440.82,volume:0},
      after: {date:'2024-12-09',open:21573.76,high:21609.99,low:21400.77,close:21440.82,volume:0},
      id: 'ndx-indexnasdaq-2024-12-09-open-outside-range',
    },
    {
      ticker: 'MU:NASDAQ',
      before: {date:'2024-10-15',open:107.81,high:108.71,low:106.8,close:108.34,volume:387803},
      after: {date:'2024-10-15',open:107.86,high:109.49,low:102.71,close:104.32,volume:23419132},
      id: 'mu-nasdaq-2024-10-15-repeated-prior-session',
    },
  ];
  for (const {ticker, before, after, id} of corrections) {
    const symbol = ticker.split(':').reverse().join(':');
    assert.deepEqual(applyReviewedCorrections([before],symbol), {bars:[after],applied:[id]});
    assert.deepEqual(applyReviewedCorrections([after],symbol), {bars:[after],applied:[]});
    assert.doesNotThrow(() => assertQuoteIntegrity(quote(ticker,[after])));
    assert.throws(() => applyReviewedCorrections([{...before,open:before.open+1}],symbol), /no longer matches/);
  }
});
test('December audit reconciles only the four exact NDX opening errors', () => {
  // The published quote has a rolling retention window. Keep the audited inputs here.
  const apply=bar=>applyReviewedCorrections([bar],'INDEXNASDAQ:NDX');
  for (const [date,previousClose,open,high,low,close] of [
    ['2022-11-09',11059.50,10971.43,11012.66,10790.35,10797.55],
    ['2022-12-22',11235.88,11099.36,11114.23,10784.02,10956.14],
    ['2023-02-13',12304.92,12356.50,12522.78,12313.45,12502.31],
    ['2024-01-24',17404.21,17562.32,17665.26,17481.97,17499.30],
  ]) {
    const bar={date,open,high,low,close,volume:0};
    const raw={...bar,open:previousClose};
    assert.throws(() => assertFetchedBars([raw]), /Invalid OHLC/);
    assert.deepEqual(apply(raw).bars,[bar]);
    assert.deepEqual(apply(bar).applied,[]);
    assert.throws(() => apply({...raw,close:raw.close+1}),/no longer matches/);
  }
});
test('NDX 2023-07-25 correction matches only the observed prior-close opening error', () => {
  const raw = {date:'2023-07-25',open:15448.02,high:15622.69,low:15482.04,close:15561.42,volume:0};
  const stored = JSON.parse(fs.readFileSync(new URL('../../data/NDX-INDEXNASDAQ/1d.json', import.meta.url)));
  const expected = stored.ohlcv.find(bar => bar.date === raw.date);
  const yahoo = {date:raw.date,open:15483.0595703125,high:15622.6904296875,low:15482.0400390625,close:15561.419921875,volume:3812470000};
  assert.throws(() => assertFetchedBars([raw]), {message:'Invalid OHLC price bounds',barDate:raw.date});
  const corrected = applyReviewedCorrections([raw], stored.resolvedSymbol);
  assert.deepEqual(corrected, {bars:[expected],applied:['ndx-indexnasdaq-2023-07-25-open-outside-range']});
  assert.doesNotThrow(() => assertFetchedBars(corrected.bars));
  assert.equal(compareIndependent(stored.ticker, corrected.bars, [yahoo]).checked, 1);
  assert.deepEqual(applyReviewedCorrections([expected], stored.resolvedSymbol), {bars:[expected],applied:[]});
  assert.throws(() => applyReviewedCorrections([{...raw,open:15449}], stored.resolvedSymbol), /no longer matches/);
});
test('missing-session insertion requires current neighbor evidence and respects request bounds',()=>{
  const a=bar('2026-11-09'),b=bar('2026-11-10'),c=bar('2026-11-11'),p={...policy,providerAdditions:[{symbol:'KRX:010120',id:'missing',bar:b,anchors:[a,c]}]};
  assert.deepEqual(applyReviewedCorrections([a,c],'KRX:010120',p).bars,[a,b,c]);
  assert.throws(()=>applyReviewedCorrections([{...a,close:100.5},c],'KRX:010120',p),/anchors/);
  assert.deepEqual(applyReviewedCorrections([c],'KRX:010120',p).bars,[c]);
});
test('October 2024 NDX gap requires verified neighbors after exact correction', () => {
  const stored = JSON.parse(fs.readFileSync(new URL('../../data/NDX-INDEXNASDAQ/1d.json',import.meta.url)));
  const [p,q,r] = stored.ohlcv.filter(b=>b.date>='2024-10-28' && b.date<='2024-10-30');
  const raw = {...p,open:20442.77,high:20484.31,low:20083.56,close:20352.02};
  const apply = bars=>applyReviewedCorrections(bars,stored.resolvedSymbol);
  assert.deepEqual(apply([raw,r]).bars,[p,q,r]);
  assert.deepEqual(apply([p,q,r]).applied,[]);
  assert.throws(()=>apply([{...raw,low:20084},r]),/no longer matches/);
  assert.throws(()=>apply([raw,{...r,high:20560}]),/anchors/);
});
test('retain the verified NDX session only with matching neighboring bars', () => {
  const stored = JSON.parse(fs.readFileSync(new URL('../../data/NDX-INDEXNASDAQ/1d.json',import.meta.url)));
  const dates = ['2025-09-24', '2025-09-25', '2025-09-26'];
  const [previous, session, next] = dates.map(date => stored.ohlcv.find(bar => bar.date === date));
  const result = applyReviewedCorrections([previous,next],stored.resolvedSymbol);
  assert.deepEqual(result.bars,[previous,session,next]);
  assert.deepEqual(result.applied,['ndx-indexnasdaq-2025-09-25-retain-verified-session']);
  assert.deepEqual(applyReviewedCorrections([previous,session,next],stored.resolvedSymbol).applied,[]);
  assert.throws(() => applyReviewedCorrections([{...previous,open:previous.open+1},next],stored.resolvedSymbol), /anchors/);
});
test('each early-close bar accepts only the reviewed observations and neighboring bars', () => {
  const additions = integrityPolicy().providerAdditions.filter(rule => rule.id.endsWith('2026-11-27-early-close'));
  assert.deepEqual(additions.map(rule => rule.symbol), [
    'NASDAQ:AAPL', 'NYSE:BE', 'NYSE:CRM', 'NASDAQ:INTC', 'NASDAQ:LITE', 'NASDAQ:TSLA', 'NYSE:VRT',
  ]);
  for (const {symbol, id, bar: session, anchors: [previous, next], reviewedAnchors, reviewedObservations} of additions) {
    const expected = [previous, session, next];
    assert.deepEqual(applyReviewedCorrections([previous, next], symbol), {bars: expected, applied: [id]});
    assert.deepEqual(applyReviewedCorrections(expected, symbol), {bars: expected, applied: []});
    assert.throws(() => applyReviewedCorrections([previous, {...next, volume: next.volume + 1}], symbol), /requires unchanged full-history anchors/);
    for(const observation of reviewedObservations??[]) {
      assert.deepEqual(applyReviewedCorrections([previous, observation, next], symbol), {bars: expected, applied: [id]});
      assert.throws(() => applyReviewedCorrections([previous, {...observation, volume: observation.volume + 10}, next], symbol), /Reviewed addition changed/);
    }
    for(const anchor of reviewedAnchors??[]) {
      assert.deepEqual(applyReviewedCorrections([previous, anchor], symbol), {bars: [previous, session, anchor], applied: [id]});
    }
  }
});
test('December 24 recovery requires both reviewed neighbors and still checks the independent session', () => {
  const additions = integrityPolicy().providerAdditions.filter(rule => rule.bar.date==='2026-12-24');
  assert.deepEqual(additions.map(rule => rule.symbol), [
    'NYSE:GLW','NASDAQ:HOOD','NASDAQ:MU','NASDAQ:PLTR','NASDAQ:TSLA','NYSE:VRT',
  ]);
  for (const {symbol,id,bar:session,anchors:[prev,next]} of additions) {
    const ticker=symbol.split(':').reverse().join(':');
    const apply=bars=>applyReviewedCorrections(bars,symbol);
    assert.equal(prev.date,'2026-12-23');
    assert.equal(next.date,'2026-12-28');
    const full=[prev,session,next];
    assert.throws(()=>compareIndependent(ticker,[prev,next],full),/Missing trading dates/);
    assert.deepEqual(apply([prev,next]),{bars:full,applied:[id]});
    assert.deepEqual(apply(full),{bars:full,applied:[]});
    assert.equal(compareIndependent(ticker,apply([prev,next]).bars,full).checked,3);
    assert.throws(()=>compareIndependent(ticker,full,[prev,next]),/coverage incomplete/);
    assert.throws(()=>apply([{...prev,volume:prev.volume+1},next]),/anchors/);
    assert.throws(()=>apply([prev,{...next,open:next.open+1}]),/anchors/);
    assert.throws(()=>apply([prev,{...session,volume:session.volume+1},next]),/addition changed/);
    assert.deepEqual(apply([prev]).bars,[prev]);
  }
});
test('December opening corrections require exact Google snapshots and retain the verified price', () => {
  for (const [symbol,date,observed,verified] of [
    ['INDEXNASDAQ:NDX','2026-12-15',25951.63,26196.82],
    ['NYSE:GLW','2026-12-18',109.99,110],
  ]) {
    const rule=integrityPolicy().providerCorrections.find(r=>r.symbol===symbol && r.before.date===date);
    assert.equal(rule.before.open,observed);
    assert.deepEqual(rule.after,{...rule.before,open:verified});
    const apply=bar=>applyReviewedCorrections([bar],symbol);
    assert.deepEqual(apply(rule.before),{bars:[rule.after],applied:[rule.id]});
    assert.deepEqual(apply(rule.after),{bars:[rule.after],applied:[]});
    assert.throws(()=>apply({...rule.before,volume:rule.before.volume+1}),/no longer matches/);
    assert.throws(()=>apply({...rule.before,open:observed+1}),/no longer matches/);
  }
});
test('independent checks reject hidden basis changes and missing trading sessions, excluding documented suspensions',()=>{
  const a=bar('2026-11-09'),b=bar('2026-11-10'),c=bar('2026-11-11');
  assert.throws(()=>compareIndependent('AAPL:NASDAQ',[bar(a.date,200)],[a],policy),/basis disagreement/);
  assert.throws(()=>compareIndependent('AAPL:NASDAQ',[a,c],[a,b,c],policy),/Missing trading/);
  assert.equal(compareIndependent('AAPL:NASDAQ',[a,c],[a,b,c],{...policy,nonTradingDates:[{ticker:'AAPL:NASDAQ',date:b.date}]}).checked,2);
});
test('independent missing or malformed prices are reported, never used to rewrite history',()=>{
  const bars=Array.from({length:100},(_,i)=>bar(new Date(Date.UTC(2026,0,i+1)).toISOString().slice(0,10)));
  const ref=structuredClone(bars);ref[0].close=1000;
  assert.throws(()=>compareIndependent('AAPL:NASDAQ',bars,ref,policy),/coverage incomplete/);
  ref[1].open=null;assert.throws(()=>compareIndependent('AAPL:NASDAQ',bars,ref,policy),/coverage incomplete/);
  assert.throws(()=>parseIndependent({chart:{result:[{meta:{symbol:'OTHER'},timestamp:[1]}]}},'AAPL'),/identity/);
});
test('malformed Korean reference uses identified Naver data and blocks any remaining gap',async()=>{
  const b=bar('2026-11-10'),yahoo={chart:{result:[{meta:{symbol:'000660.KS'},timestamp:[Date.parse(b.date)/1000],indicators:{quote:[{open:[100],high:[101],low:[99],close:[1000],volume:[100]}]}}]}};
  const xml='<chartdata symbol="000660"><item data="20261110|100|101|99|100|100" /></chartdata>';
  let calls=0;const fetchImpl=async url=>{calls++;return url.includes('yahoo.com')?{ok:true,json:async()=>yahoo}:{ok:true,text:async()=>xml};};
  const result=await verifyIndependent('000660:KRX',[b],{policy,fetchImpl});assert.equal(calls,2);assert.equal(result.checked,1);assert.deepEqual(result.domestic_fallback_dates,[b.date]);assert.ok(result.source_tags.includes('Validation:fchart.stock.naver.com'));
  assert.throws(()=>parseNaver(xml,'005930'),/identity/);
  await assert.rejects(verifyIndependent('000660:KRX',[b],{policy,fetchImpl:async url=>url.includes('yahoo.com')?{ok:true,json:async()=>yahoo}:{ok:true,text:async()=>xml.replace('|100|101|99|100|','|100|101|99|1000|')}}),/coverage|No usable/);
});
test('independent network failures fail closed instead of silently blessing a quote',async()=>{
  await assert.rejects(verifyIndependent('AAPL:NASDAQ',[bar('2026-11-10')],{policy,fetchImpl:async()=>({ok:false,status:429})}),/unavailable/);
});
test('all committed corrections retain evidence and SOXX split-day prices stay in the surrounding basis',()=>{
  const p=integrityPolicy();assert.ok(p.providerCorrections.length>=15);
  for(const correction of p.providerCorrections){assert.ok(correction.sources.length);assert.ok(correction.reason);assert.equal(correction.before.date,correction.after.date);}
  const q=JSON.parse(fs.readFileSync(new URL('../../data/SOXX-NASDAQ/1d.json',import.meta.url)));
  assert.equal(q.ohlcv.find(b=>b.date==='2024-03-07').close,79.25);
  assert.equal(q.data_recovery.id,'universe-history-2026-11-16-v1');
});
