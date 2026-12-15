import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {writeBatchStatus,runScheduledStaleRefresh,historyChanges,buildMarkdown,batchFailureAnnotation,previousFailedBatch} from '../scheduled-stale-refresh.mjs';
import {persistQuote,quoteHash} from '../validate-and-merge.mjs';
import {batchHistoryOptions,committedHistory} from '../lib/history-refresh.mjs';
import {compareIndependent} from '../lib/independent-prices.mjs';
const bar=date=>({date,open:100,high:101,low:99,close:100,volume:123});
const quote=(ticker,dates)=>({ticker,timeframe:'1d',ohlcv:dates.map(bar),barCount:dates.length,lastBarDate:dates.at(-1),source_tags:['GoogleFinance:GOOGLEFINANCE']});
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'daily-audit-'));t.after(()=>{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));assert.ok(path.basename(root).startsWith('daily-audit-'));fs.rmSync(root,{recursive:true,force:true});});const write=(rel,obj)=>{fs.mkdirSync(path.dirname(path.join(root,rel)),{recursive:true});fs.writeFileSync(path.join(root,rel),JSON.stringify(obj));};write('config/timeframes.json',{timeframes:{'1d':{enabled:true},'1w':{enabled:true,aggregateFrom:'1d'},'1mo':{enabled:true,aggregateFrom:'1d'}}});return {root,write};}
const policy={quarantined:{'CRD:NTYSE':{reason:'identity quarantine'}}};
test('fresh data with an internal hole is fetched once per ticker, then aggregates are restored',async t=>{
  const {root,write}=fixture(t),ticker='AAPL:NASDAQ',before=quote(ticker,['2026-11-10','2026-11-12']);
  write('data/index.json',{entries:['1d','1w','1mo'].map(timeframe=>({ticker,timeframe}))});write('data/AAPL-NASDAQ/1d.json',before);
  const calls=[];const after=quote(ticker,['2026-11-10','2026-11-11','2026-11-12','2026-11-13']);
  const result=await runScheduledStaleRefresh({root,policy,pipeline:async args=>{calls.push(args);for(const tf of ['1d','1w','1mo'])write(`data/AAPL-NASDAQ/${tf}.json`,after);return {quote:after};}});
  assert.deepEqual(calls,[{ticker,timeframe:'1d',force:true,fullHistory:true}]);assert.equal(result.totals.historicalAdded,1);assert.equal(result.totals.newBars,1);assert.equal(result.totals.restoredFiles,2);assert.equal(result.complete,true);
  assert.deepEqual(result.series[0].historical_added_dates,['2026-11-11']);
});
test('a missing daily file is attempted, quarantines excluded, failures visible and batch not committable',async t=>{
  const {root,write}=fixture(t);write('data/index.json',{entries:[{ticker:'AAPL:NASDAQ',timeframe:'1d'},{ticker:'CRD:NTYSE',timeframe:'1d'},{ticker:'TSLA:NASDAQ',timeframe:'1mo'}]});
  const calls=[];const result=await runScheduledStaleRefresh({root,policy,pipeline:async args=>{calls.push(args.ticker);if(args.ticker==='AAPL:NASDAQ')throw Error('Independent price coverage incomplete');const q=quote(args.ticker,['2026-11-12']);for(const tf of ['1d','1w','1mo'])write(`data/TSLA-NASDAQ/${tf}.json`,q);return {quote:q};}});
  assert.deepEqual(calls,['AAPL:NASDAQ','TSLA:NASDAQ']);assert.equal(result.complete,false);assert.equal(result.totals.failed,1);assert.equal(result.totals.checked,1);assert.equal(result.totals.excluded,1);assert.equal(result.totals.restoredFiles,3);assert.match(buildMarkdown(result),/커밋하지 않습니다/);
});

test('a second pass queries only failed series and a bound complete failure report can be reused', async t => {
  const {root,write}=fixture(t);
  const tickers=['AAPL:NASDAQ','CRM:NYSE','TSLA:NASDAQ'];
  write('data/index.json',{entries:tickers.map(ticker=>({ticker,timeframe:'1d'}))});
  const calls=[];
  const result=await runScheduledStaleRefresh({root,policy,retryFailed:true,pipeline:async ({ticker})=>{
    calls.push(ticker);
    if(ticker==='CRM:NYSE')throw Error('Independent price coverage incomplete');
    const q=quote(ticker,['2026-11-12']);
    for(const tf of ['1d','1w','1mo'])write(`data/${ticker.replace(':','-')}/${tf}.json`,q);
    return {quote:q};
  }});
  assert.deepEqual(calls,[...tickers,'CRM:NYSE']);
  assert.equal(result.totals.checked,2);
  assert.equal(result.retried_series,1);
  assert.equal(result.complete,false);
  const sha='a'.repeat(40);
  write('report.json',{...result,run_id:'123',source_sha:sha});
  assert.equal(previousFailedBatch(path.join(root,'report.json'),'123',sha).retried_series,1);
  assert.equal(previousFailedBatch(path.join(root,'report.json'),'124',sha),null);
  result.series.find(row=>row.status==='failed').reason='Independent price/basis disagreement: CRM:NYSE 2026-11-27';
  write('report.json',{...result,run_id:'123',source_sha:sha});
  assert.equal(previousFailedBatch(path.join(root,'report.json'),'123',sha),null);
});

test('equivalent verified data only updates the hash-bound index entry', t => {
  const {root,write}=fixture(t);
  const ticker='AAPL:NASDAQ',timeframe='1d',rel='data/AAPL-NASDAQ/1d.json';
  const stored=JSON.parse(fs.readFileSync(new URL('../../data/AAPL-NASDAQ/1d.json',import.meta.url),'utf8'));
  const status='data/.meta/AAPL-NASDAQ/1d.status.json';
  write(rel,stored);
  write(status,{status:'ready',ticker,timeframe,updatedAt:stored.fetchedAt});
  const stamp='2026-12-03T04:00:00.000Z';
  const verified={...stored,fetchedAt:stamp};
  persistQuote({ticker,timeframe,rel,quote:verified,compact:true,root});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,rel),'utf8')),stored);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,status),'utf8')).updatedAt,stored.fetchedAt);
  const entry=JSON.parse(fs.readFileSync(path.join(root,'data/index.json'),'utf8')).entries[0];
  assert.equal(entry.fetchedAt,stamp);
  assert.equal(entry.quoteSha256,quoteHash(stored));
});
test('empty and mismatched provider responses require a fresh, fully verified batch request', async t => {
  const {root,write}=fixture(t),ticker='NVDA:NASDAQ';
  write('data/index.json',{entries:[{ticker,timeframe:'1d'}]});
  const failures=['GOOGLEFINANCE returned no parseable OHLCV rows', 'Independent price/basis disagreement: NVDA:NASDAQ 2024-10-15'];
  const args=[];
  const result=await runScheduledStaleRefresh({root,policy,pipeline:async options=>{
    args.push(options);
    if (failures.length) throw new Error(failures.shift());
    const verified=quote(ticker,['2026-11-16']);
    for(const tf of ['1d','1w','1mo']) write(`data/NVDA-NASDAQ/${tf}.json`,verified);
    return {quote:verified};
  }});
  assert.deepEqual(args, Array.from({length:3},()=>({ticker,timeframe:'1d',force:true,fullHistory:true})));
  assert.equal(result.series[0].attempts,3);
  assert.equal(result.complete,true);
});
test('persistent independent price disagreement leaves the batch uncommittable after the retry limit', async t => {
  const {root,write}=fixture(t),ticker='NVDA:NASDAQ';
  write('data/index.json',{entries:[{ticker,timeframe:'1d'}]});
  const before=quote(ticker,['2026-11-13']);
  write('data/NVDA-NASDAQ/1d.json',before);
  const result=await runScheduledStaleRefresh({root,policy,pipeline:async()=>{
    throw new Error('Independent price/basis disagreement: NVDA:NASDAQ 2024-10-15');
  }});
  assert.equal(result.series[0].attempts,3);
  assert.equal(result.totals.checked,0);
  assert.equal(result.complete,false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'data/NVDA-NASDAQ/1d.json'),'utf8')),before);
});
test('independently confirmed missing dates retry and persistent gaps are reported without publishing', async t => {
  const {root,write}=fixture(t),ticker='AAPL:NASDAQ';
  const stored=quote(ticker,['2026-11-25']);
  const incoming=quote(ticker,['2026-11-25','2026-12-02']);
  const reference=quote(ticker,['2026-11-25','2026-11-27','2026-11-30','2026-12-02']);
  write('data/index.json',{entries:[{ticker,timeframe:'1d'}]});
  write('data/AAPL-NASDAQ/1d.json',stored);
  let requests=0;
  const result=await runScheduledStaleRefresh({root,policy,pipeline:async()=>{
    requests++;
    compareIndependent(ticker,incoming.ohlcv,reference.ohlcv,{independentPriceTolerance:0,independentExceptions:[]});
  }});
  assert.equal(requests,3);
  assert.equal(result.complete,false);
  assert.equal(result.series[0].attempts,3);
  assert.equal(result.series[0].error_date,'2026-11-27');
  assert.deepEqual(result.series[0].missing_dates,['2026-11-27','2026-11-30']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'data/AAPL-NASDAQ/1d.json'),'utf8')),stored);
});
test('non-trading dates are not invented and revisions are distinguished from added dates',()=>{
  const before=quote('AAPL:NASDAQ',['2026-11-06','2026-11-09']),after=structuredClone(before);after.ohlcv[1].volume++;
  assert.deepEqual(historyChanges(before,after),{historical_added_dates:[],new_dates:[],revised_dates:['2026-11-09']});
});
test('failure annotations retain only structured values when GitHub masks braces', () => {
  const message = batchFailureAnnotation({series: [
    {ticker: 'NDX:INDEXNASDAQ', status: 'failed', reason: 'Invalid OHLC price bounds', error_date: '2023-07-25'},
    {ticker: '010120:KRX', status: 'failed', reason: 'Independent price/basis disagreement: 010120:KRX 2026-12-04',
      error_date: '2026-12-04', attempts: 3, details: ['price', 'close', 160600, 155700, 'yahoo']},
    {ticker: '<@other>', status: 'failed', reason: 'unrecognized raw error', error_date: 'raw error',
      details: ['price', 'close', 'arbitrary value', 99, 'yahoo']},
    {ticker: 'AAPL:NASDAQ', status: 'verified'},
  ]});
  const masked = message.replace(/[{}]/g, '***');
  assert.deepEqual(JSON.parse(masked), [
    ['NDX:INDEXNASDAQ', 'ohlc_bounds', '2023-07-25', null, null],
    ['010120:KRX', 'price_mismatch', '2026-12-04', 3, ['price', 'close', 160600, 155700, 'yahoo']],
    [null, 'collection_or_validation', null, null, null],
  ]);
});
test('batch range covers the full retention window and every already-retained split basis',()=>{
  const now=new Date('2026-11-16'),config={sheetsLookbackDays:1500};
  const empty=batchHistoryOptions(null,config,now);assert.equal((Date.parse(empty.end)-Date.parse(empty.start))/86400000,1500);
  assert.deepEqual(batchHistoryOptions(quote('AAPL:NASDAQ',['2026-11-12']),config,now),empty);
  assert.equal(batchHistoryOptions(quote('PLTR:NASDAQ',['2022-10-04','2026-11-12']),config,now).start,'2022-10-04');
});
test('committed recovery metadata survives missing-file restoration, mismatched identities fail',()=>{
  const original={...quote('SOXX:NASDAQ',['2026-11-12']),data_recovery:{id:'reviewed-v2'},fetchedAt:'2026-11-13T00:00:00Z'};
  assert.deepEqual(committedHistory('root','data/SOXX-NASDAQ/1d.json','SOXX:NASDAQ','1d',()=>JSON.stringify(original)),original);
  assert.throws(()=>committedHistory('root','file','AAPL:NASDAQ','1d',()=>JSON.stringify(original)),/identity/);
  assert.throws(()=>committedHistory('root','file','SOXX:NASDAQ','1d',()=>{throw Error('missing');}),/no readable/);
});

test('batch keeps dated evidence for absent and malformed references even after recovery',async t=>{
  const {root,write}=fixture(t),ticker='AAPL:NASDAQ';
  const q=quote(ticker,['2026-11-10','2026-11-11','2026-11-12']);
  write('data/index.json',{entries:[{ticker,timeframe:'1d'}]});
  for(const tf of ['1d','1w','1mo'])write('data/AAPL-NASDAQ/'+tf+'.json',q);
  let calls=0;
  const report=await runScheduledStaleRefresh({root,policy,retryFailed:true,pipeline:async()=>{
    if(!calls++) compareIndependent(ticker,q.ohlcv,[q.ohlcv[0],{...q.ohlcv[2],close:null}],policy);
    return {quote:q};
  }});
  const row=report.series[0];
  assert.equal(row.status,'verified');
  assert.equal(row.error_date,undefined);
  assert.deepEqual(row.failed_attempts[0].reference_gaps,[{date:'2026-11-11',kind:'absent'},{date:'2026-11-12',kind:'invalid'}]);
  assert.equal(row.failed_attempts[0].stored.close,100);
  assert.ok(report.source_tags.includes("Validation:query1.finance.yahoo.com"));
});
test('failed attempts keep only allowed numeric fields and retain pass numbering',async t=>{
  const {root,write}=fixture(t),ticker='GLW:NYSE';
  write('data/index.json',{entries:[{ticker,timeframe:'1d'}]});
  const report=await runScheduledStaleRefresh({root,policy,retryFailed:true,pipeline:async()=>{
    throw Object.assign(Error('Invalid OHLC price bounds'),{barDate:'2024-10-15',primaryBar:{...bar('2024-10-15'),open:105,secret:'PRIVATE'},previousClose:105,details:['PRIVATE']});
  }});
  const row=report.series[0];
  assert.deepEqual(row.failed_attempts.map(a=>a.attempt),[1,2]);
  assert.equal(row.failed_attempts[0].primary.open,105);
  assert.equal(row.failed_attempts[0].previous_close,105);
  assert.ok(!JSON.stringify(report).includes('PRIVATE'));
});

test('partial publication restores failed daily, aggregates, metadata and index across retries',async t=>{
  const {root,write}=fixture(t), good='AAPL:NASDAQ',bad='TSLA:NASDAQ';
  const entries=[good,bad].map(ticker=>({ticker,timeframe:'1d'}));
  const read=file=>JSON.parse(fs.readFileSync(path.join(root,file)));
  write('data/index.json',{entries});
  write('data/TSLA-NASDAQ/1d.json',{old:true});
  const report=await runScheduledStaleRefresh({root,policy,retryFailed:true,pipeline:async({ticker})=>{
    const q=quote(ticker,['2026-12-11']);
    if(ticker===bad) assert.deepEqual(read('data/TSLA-NASDAQ/1d.json'),{old:true});
    const index=read('data/index.json');
    index.entries.find(x=>x.ticker===ticker).fresh=true;
    write('data/index.json',index);
    for(const tf of ['1d','1w','1mo']) write('data/'+ticker.replace(':','-')+'/'+tf+'.json',q);
    if(ticker===bad){
      write('data/.meta/TSLA-NASDAQ/1d.status.json',{status:'ready'});
      throw Error('Invalid aggregate');
    }
    return {quote:q};
  }});
  writeBatchStatus(root,report);
  assert.deepEqual(read('data/.meta/batch-status.json').blocked,[bad]);
  assert.deepEqual(read('data/index.json').entries,[{...entries[0],fresh:true},entries[1]]);
  assert.deepEqual(read('data/TSLA-NASDAQ/1d.json'),{old:true});
  assert.ok(!fs.existsSync(path.join(root,'data/TSLA-NASDAQ/1w.json')));
  assert.ok(!fs.existsSync(path.join(root,'data/.meta/TSLA-NASDAQ/1d.status.json')));
  assert.equal(read('data/AAPL-NASDAQ/1mo.json').ticker,good);
});
