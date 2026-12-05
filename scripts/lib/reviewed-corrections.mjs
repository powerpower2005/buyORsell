import {integrityPolicy, fingerprint} from './universe-integrity.mjs';

function observationError(message, barDate, details) {
  return Object.assign(new Error(message), {barDate, details});
}
/** Exact evidence-backed corrections only. New price bases must be reviewed again. */
export function applyReviewedCorrections(bars,symbol,policy=integrityPolicy(),range={}) {
  const applicable=policy.providerCorrections.filter(c=>c.symbol===symbol);
  const applied=[];
  const corrected=bars.map(bar=>{
    const correction=applicable.find(c=>c.before.date===bar.date);
    if(!correction) return bar;
    if(fingerprint(bar)===fingerprint(correction.after)) return bar;
    if(fingerprint(bar)!==fingerprint(correction.before)) {
      throw observationError(`Reviewed correction no longer matches provider: ${symbol} ${bar.date}`,bar.date,['snapshot']);
    }
    applied.push(correction.id); return {...correction.after};
  });
  const start=range.start?.toISOString().slice(0,10)??bars[0]?.date,end=range.end?.toISOString().slice(0,10)??bars.at(-1)?.date;
  for(const addition of policy.providerAdditions??[]){
    if(addition.symbol!==symbol||addition.bar.date<start||addition.bar.date>end)continue;
    const current=corrected.find(b=>b.date===addition.bar.date);
    if(current){
      if(fingerprint(current)===fingerprint(addition.bar))continue;
      if(!(addition.reviewedObservations??[]).some(observed=>fingerprint(observed)===fingerprint(current))) {
        const fields=['open','high','low','close','volume'].filter(field=>current[field]!==addition.bar[field]);
        throw observationError(`Reviewed addition changed: ${symbol} ${addition.bar.date}`,addition.bar.date,['fields',...fields]);
      }
      corrected[corrected.indexOf(current)]={...addition.bar};
      applied.push(addition.id);
      continue;
    }
    const rejected=addition.anchors.filter(anchor=>{
      const actual=corrected.find(b=>b.date===anchor.date);
      const accepted=[anchor,...(addition.reviewedAnchors??[]).filter(b=>b.date===anchor.date)];
      return !actual||!accepted.some(b=>fingerprint(b)===fingerprint(actual));
    });
    if(rejected.length) {
      throw observationError(`Reviewed addition requires unchanged full-history anchors: ${symbol} ${addition.bar.date}`,addition.bar.date,
        ['anchors',...rejected.map(anchor=>anchor.date)]);
    }
    corrected.push({...addition.bar});applied.push(addition.id);
  }
  corrected.sort((a,b)=>a.date.localeCompare(b.date));
  return {bars:corrected,applied};
}
