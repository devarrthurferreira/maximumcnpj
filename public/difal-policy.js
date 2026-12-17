import {upgradeDifalPolicy,outgoingDifalRegimes} from './simulator-engine.js';

const regimes=[['pure','Simples puro'],['hybrid','Simples híbrido']];

/** Selection only. Source estimates and immutable historical results are never changed here. */
export function difalDirectionSelection(policy,direction) {
  if(!['entry','exit'].includes(direction))throw new TypeError('Direção do DIFAL inválida.');
  if(policy===undefined)return null;
  const current=upgradeDifalPolicy(policy);
  if(direction==='exit'&&current.outgoingChoice!==undefined){
    const regimeIds=[...outgoingDifalRegimes(current)];
    const regimeNames=regimeIds.map(id=>id==='presumed'?'Lucro Presumido':'Lucro Real');
    return {direction,enabled:regimeIds.length>0,regimeIds,regimeNames,label:regimeNames.join(' e ')};
  }
  const selected=regimes.filter(([id])=>{
    return current.enabled[id]&&current.operations[id][direction];
  });
  return {direction,enabled:selected.length>0,regimeIds:selected.map(([id])=>id),
    regimeNames:selected.map(([,name])=>name),label:selected.map(([,name])=>name).join(' e ')};
}
