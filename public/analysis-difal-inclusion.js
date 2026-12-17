import {OUTGOING_DIFAL_REGIMES} from './simulator-engine.js';

/** Project the existing two flags into one visible choice without rewriting untouched preferences. */
export function includesEntry(policy,id) {
  return policy?.enabled?.[id]===true&&policy?.operations?.[id]?.entry===true;
}
export function captureEntryInclusions(policy,choices) {
  const next=structuredClone(policy);
  for(const [id,checked] of choices){
    if(!['pure','hybrid'].includes(id)||typeof checked!=='boolean')throw new TypeError('Escolha de entrada inválida.');
    if(checked!==includesEntry(next,id)){next.enabled[id]=checked;next.operations[id].entry=checked;}
  }
  return next;
}

/** A selection is explicit for both the outgoing estimate and its destination regimes. */
export function selectOutgoingDifal(policy,selected) {
  if(!Array.isArray(selected)||selected.some(id=>!OUTGOING_DIFAL_REGIMES.includes(id)))throw new TypeError('Regime de saída inválido.');
  const next=structuredClone(policy);
  next.outgoingChoice=selected.length?'INCLUDE':'EXCLUDE';
  next.outgoingRegimes=OUTGOING_DIFAL_REGIMES.filter(id=>selected.includes(id));
  for(const id of ['pure','hybrid'])next.operations[id].exit=false;
  return next;
}
