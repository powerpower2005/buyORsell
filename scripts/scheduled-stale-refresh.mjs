#!/usr/bin/env node
/** Every batch audits complete daily history, even when the latest bar is fresh. */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {runFetchPipeline} from './validate-and-merge.mjs';
import {integrityPolicy} from './lib/universe-integrity.mjs';
const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const fields=['open','high','low','close','volume'];
const batchVersion='2.4.0';
const retryable = /^(GOOGLEFINANCE returned no parseable OHLCV rows$|Independent price\/basis disagreement: |Missing trading dates confirmed by independent provider: |Full-history refresh missing \d+ stored dates; explicit data repair required$)/;
export function historyChanges(before,after) {
  const old=new Map((before?.ohlcv??[]).map(b=>[b.date,b]));
  const added=after.ohlcv.filter(b=>!old.has(b.date)).map(b=>b.date);
  return {
    historical_added_dates:before?added.filter(d=>d<=before.lastBarDate):[],
    new_dates:before?added.filter(d=>d>before.lastBarDate):[],
    revised_dates:after.ohlcv.filter(b=>old.has(b.date)&&fields.some(k=>old.get(b.date)[k]!==b[k])).map(b=>b.date),
  };
}
function safeReason(error){return /^(Invalid |Independent |No usable independent price coverage$|Reviewed |Missing |Cross-symbol |Unreviewed |Resolved |Quote |Full-history |GOOGLEFINANCE returned|Quarantined |Unsupported |No bars)/.test(error.message)?error.message:'Collection or validation failed; no batch data committed';}

function attemptEvidence(error, attempt, before) {
  const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const date = validDate(error.barDate) ? error.barDate : null;
  const prices = bar => bar && date && bar.date === date
    ? Object.fromEntries(fields.map(key => [key,Number.isFinite(bar[key]) ? bar[key] : null])) : null;
  const gaps = Array.isArray(error.referenceGaps) ? error.referenceGaps
    .filter(g => validDate(g?.date) && ['absent','invalid'].includes(g.kind))
    .map(({date,kind})=>({date,kind})) : [];
  const comparison = annotationDetails(error.details);
  const source_tags = [];
  if (error.primaryBar || gaps.length) source_tags.push('GoogleFinance:GOOGLEFINANCE','GoogleSheets:sheets.googleapis.com');
  if (gaps.length || comparison?.[4]==='yahoo') source_tags.push('Validation:query1.finance.yahoo.com');
  if (comparison?.[4]==='naver') source_tags.push('Validation:fchart.stock.naver.com');
  return {
    source_tags, attempt, at:new Date().toISOString(), date,
    code: failureCodes.find(([match]) => match.test(error.message))?.[1] ?? 'collection_or_validation',
    primary:prices(error.primaryBar), stored:prices(before?.ohlcv?.find(b=>b.date===date)),
    previous_close:Number.isFinite(error.previousClose) ? error.previousClose : null,
    comparison, reference_gaps:gaps,
  };
}

// A daily write can succeed before a derived timeframe fails. Undo just
// this attempt, including catalog changes, before any retry or publication.
function snapshotSeries(root, ticker, tfs) {
  const slug = ticker.replaceAll(':','-');
  if (!/^[A-Za-z0-9.^_-]+$/.test(slug) || slug==='..' || slug==='.') throw new Error('Invalid series slug');
  const paths = ['data/index.json', ...tfs.flatMap(tf=>[
    'data/'+slug+'/'+tf+'.json','data/.meta/'+slug+'/'+tf+'.status.json',
  ])];
  const saved = paths.map(rel=>{
    const file=path.join(root,rel);
    return [file,fs.existsSync(file) ? fs.readFileSync(file) : null];
  });
  return () => {
    for (const [file,content] of saved) {
      if (content===null) fs.rmSync(file,{force:true});
      else fs.writeFileSync(file,content);
    }
  };
}

async function refreshDaily(pipeline, row, before, restore) {
  for (let attempt = 1; ; attempt++) {
    row.attempts = attempt;
    try {
      return await pipeline({ticker:row.ticker,timeframe:'1d',force:true,fullHistory:true});
    } catch (error) {
      restore();
      (row.failed_attempts ??= []).push(attemptEvidence(error, attempt + (row.first_pass_attempts ?? 0), before));
      // Each attempt refetches the entire range in a newly allocated sheet and independently verifies it.
      if (attempt === 3 || !retryable.test(error.message)) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** (attempt - 1)));
    }
  }
}

export async function runScheduledStaleRefresh({root=ROOT,pipeline=runFetchPipeline,policy=integrityPolicy(root),retryFailed=false}={}) {
  const index=read(path.join(root,'data/index.json'));
  if(!Array.isArray(index.entries)||!index.entries.length)throw new Error('Missing or empty data index');
  const tickers=[...new Set(index.entries.map(e=>e.ticker))].sort();
  const timeframes=read(path.join(root,'config/timeframes.json')).timeframes;
  const tfs=['1d',...Object.entries(timeframes).filter(([,c])=>c.enabled&&c.aggregateFrom==='1d').map(([tf])=>tf)];
  const report={version:batchVersion,mode:'full-history-batch',ranAt:new Date().toISOString(),source_tags:[],totals:{scanned:0,checked:0,failed:0,excluded:0,restoredFiles:0,historicalAdded:0,newBars:0,revisedBars:0},series:[]};
  const retry = [];
  async function check(row, before) {
    const slug=row.ticker.replaceAll(':','-');
    const firstPassAttempts = row.first_pass_attempts;
    const restore = snapshotSeries(root,row.ticker,tfs);
    try {
      const {quote}=await refreshDaily(pipeline,row,before,restore);
      if(!quote?.ohlcv?.length)throw new Error('Missing verified daily result');
      const remaining=tfs.filter(tf=>!fs.existsSync(path.join(root,'data',slug,`${tf}.json`)));
      if(remaining.length)throw new Error('Missing regenerated files: '+remaining.join(', '));
      Object.assign(row,{status:'verified',before_count:before?.barCount??0,after_count:quote.barCount,lastBarDate:quote.lastBarDate,...historyChanges(before,quote),source_tags:quote.source_tags??[],integrity_verification:quote.integrity_verification??null});
    } catch (error) {
      restore();
      row.status = 'failed';
      row.reason = safeReason(error);
      row.details = annotationDetails(error.details);
      if (Array.isArray(error.missingDates)) row.missing_dates = error.missingDates;
      row.error_date = error.barDate ?? row.reason.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
    }
    if (firstPassAttempts) row.attempts += firstPassAttempts;
    console.log(JSON.stringify({ticker:row.ticker,status:row.status,historicalAdded:row.historical_added_dates?.length,revised:row.revised_dates?.length,reason:row.reason}));
  }
  for(const ticker of tickers){
    if(policy.quarantined[ticker]){report.totals.excluded++;report.series.push({ticker,status:'excluded',reason:policy.quarantined[ticker].reason});continue;}
    const slug=ticker.replaceAll(':','-'),file=path.join(root,'data',slug,'1d.json');
    const row={ticker,status:'checking',missing_files_before:tfs.filter(tf=>!fs.existsSync(path.join(root,'data',slug,`${tf}.json`)))};
    let before;
    try {
      before=fs.existsSync(file)?read(file):null;
    } catch (error) {
      report.series.push({...row,status:'failed',reason:safeReason(error)});
      continue;
    }
    await check(row,before);
    if (retryFailed && row.status==='failed') retry.push({row,before});
    report.series.push(row);
  }
  for (const {row,before} of retry) {
    row.first_pass_attempts = row.attempts;
    delete row.reason;
    delete row.details;
    delete row.error_date;
    delete row.missing_dates;
    await check(row,before);
  }
  for (const row of report.series) {
    if (row.status==='excluded') continue;
    report.totals.scanned++;
    for (const attempt of row.failed_attempts ?? []) report.source_tags.push(...attempt.source_tags);
    if (row.status==='failed') { report.totals.failed++; continue; }
    report.totals.checked++;report.totals.restoredFiles+=row.missing_files_before.length;
    report.totals.historicalAdded+=row.historical_added_dates.length;report.totals.newBars+=row.new_dates.length;report.totals.revisedBars+=row.revised_dates.length;
    report.source_tags.push(...row.source_tags);
  }
  report.failed_series_retry_complete=retryFailed;
  report.retried_series=retry.length;
  report.source_tags=[...new Set(report.source_tags)];
  report.complete=report.totals.scanned>0&&report.totals.failed===0;
  return report;
}

const failureCodes = [
  [/^Independent price\/basis disagreement:/, 'price_mismatch'],
  [/^Invalid OHLC price bounds$/, 'ohlc_bounds'],
  [/^Independent price coverage incomplete$|^No usable independent price coverage$/, 'reference_coverage'],
  [/^Independent price verification unavailable/, 'reference_unavailable'],
  [/^GOOGLEFINANCE returned no (?:parseable OHLCV rows|bars)/, 'empty_provider'],
  [/^Missing trading dates confirmed|^Full-history.*missing/i, 'missing_dates'],
  [/^Reviewed addition requires unchanged full-history anchors:/, 'changed_anchors'],
  [/^Reviewed addition changed:/, 'changed_recovery_bar'],
  [/^Reviewed correction no longer matches provider/, 'changed_observation'],
];

function annotationDetails(details) {
  if (!Array.isArray(details)) return null;
  const [kind,...values] = details;
  if (kind === 'price') {
    const [field, primary, reference, source] = values;
    if (values.length === 4 && fields.includes(field) && Number.isFinite(primary) && Number.isFinite(reference)
        && ['yahoo','naver'].includes(source)) return [kind,field,primary,reference,source];
  }
  if (kind === 'anchors') return [kind,...values.filter(date=>typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date)).slice(0,2)];
  if (kind === 'fields') return [kind,...fields.filter(field=>values.includes(field))];
  return null;
}

export function batchFailureAnnotation(report) {
  // GitHub Actions secret masking can replace braces inside workflow commands.
  const failed = report.series.filter(row => row.status === 'failed').slice(0, 20).map(row => {
    const code = failureCodes.find(([match]) => match.test(row.reason))?.[1] ?? 'collection_or_validation';
    const ticker = /^[A-Z0-9.]+:[A-Z0-9]+$/.test(row.ticker) ? row.ticker : null;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(row.error_date ?? '') ? row.error_date : null;
    const attempts = Number.isSafeInteger(row.attempts) && row.attempts > 0 ? row.attempts : null;
    return [ticker, code, date, attempts, annotationDetails(row.details)];
  });
  return JSON.stringify(failed);
}

export function buildMarkdown(report){
  const esc=v=>String(v??'').replaceAll('|','\\|');
  return ['# 전체 보관 이력 배치 검사','',`- 확인 시각(UTC): ${report.ranAt}`,`- 검사 ${report.totals.scanned}종목 / 통과 ${report.totals.checked} / 실패 ${report.totals.failed} / 격리 제외 ${report.totals.excluded}`,`- 과거 날짜 보충 ${report.totals.historicalAdded} / 신규 봉 ${report.totals.newBars} / 기존 봉 변경 ${report.totals.revisedBars} / 파일 복구 ${report.totals.restoredFiles}`,`- 출처: ${report.source_tags.map(t=>`[${t}]`).join(' ')}`,'',report.complete?'전체 검사 통과 후 최종 데이터 검증·커밋을 진행합니다.':'실패 종목의 변경은 커밋하지 않습니다. 정상 종목과 보류 목록은 최종 검증 후 함께 게시합니다.','','| 종목 | 상태 | 과거 날짜 보충 | 신규 봉 | 변경 봉 | 복구 파일 | 사유 |','| --- | --- | ---: | ---: | ---: | --- | --- |',...report.series.map(r=>`| ${esc(r.ticker)} | ${r.status} | ${r.historical_added_dates?.length??0} | ${r.new_dates?.length??0} | ${r.revised_dates?.length??0} | ${esc(r.missing_files_before?.join(', '))} | ${esc(r.reason)} |`),'','과거 날짜 보충에는 보관 기간의 앞부분 확장도 포함합니다. 휴장일을 평일 달력으로 추정해 채우지 않습니다. 날짜별 결과는 JSON 보고서를 확인하세요.',''].join('\n');
}
export function previousFailedBatch(file, runId, sourceSha) {
  if (!file || !/^\d+$/.test(runId ?? '') || !/^[a-f0-9]{40}$/.test(sourceSha ?? '')) return null;
  try {
    const previous=read(file);
    if (previous.version!==batchVersion || previous.mode!=='full-history-batch' ||
        previous.run_id!==runId || previous.source_sha!==sourceSha ||
        previous.failed_series_retry_complete!==true || previous.complete!==false ||
        !Number.isInteger(previous.totals?.failed) || previous.totals.failed<1 ||
        !Number.isInteger(previous.retried_series) || previous.retried_series<previous.totals.failed ||
        !Array.isArray(previous.series) || previous.series.filter(row=>row.status==='failed').length!==previous.totals.failed ||
        previous.series.some(row=>row.status==='failed' && retryable.test(row.reason))) return null;
    return previous;
  } catch {
    return null;
  }
}

export function writeBatchStatus(root,report) {
  const blocked=report.series.filter(row=>row.status!=='verified').map(row=>row.ticker);
  if (!report.totals.scanned || blocked.length!==report.totals.failed+report.totals.excluded)
    throw new Error('Invalid batch result');
  const file=path.join(root,'data/.meta/batch-status.json');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const status={version:1,run_id:report.run_id,checked_at:report.ranAt,blocked,
    source_tags:[...new Set(['GitHub:powerpower2005/buyORsell',...report.source_tags])]};
  fs.writeFileSync(file,JSON.stringify(status,null,2)+'\n');
}

async function main(){
  const previous=previousFailedBatch(process.env.FAILED_BATCH_REPORT,process.env.FAILED_BATCH_RUN,process.env.FAILED_BATCH_SHA);
  const report=previous ? {...previous,failed_batch_run:previous.run_id} : await runScheduledStaleRefresh({retryFailed:true});
  report.run_id=process.env.GITHUB_RUN_ID;
  report.source_sha=process.env.GITHUB_SHA;
  const out=path.join(ROOT,'artifacts');fs.mkdirSync(out,{recursive:true});
  fs.writeFileSync(path.join(out,'fetch-run-report.json'),JSON.stringify(report,null,2)+'\n');
  const md=buildMarkdown(report);fs.writeFileSync(path.join(out,'fetch-run-report.md'),md);
  if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,md);
  console.log(JSON.stringify(report.totals));
  if (process.env.GITHUB_OUTPUT && !previous) {
    writeBatchStatus(ROOT,report);
    fs.appendFileSync(process.env.GITHUB_OUTPUT,'partial='+(!report.complete)+'\n');
  }
  if (!report.complete) {
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.error('::error title=Quote collection failure v3::' + batchFailureAnnotation(report));
    }
    if (!process.env.GITHUB_OUTPUT || previous) process.exitCode = 1;
  }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{console.error('Full-history batch failed before completion; no data commit permitted');process.exitCode=1;});
