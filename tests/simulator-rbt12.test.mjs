import test from 'node:test';
import assert from 'node:assert/strict';
import {buildRbt12Schedule,buildJanSepRbt12Schedule,section22RevenueHistory,reconcileSection22Extraction,RBT12_SCHEDULE_VERSION} from '../public/simulator-rbt12.js';
import {section22,section22Year2025} from './fixtures/section22.ts';

const months2025=Array.from({length:12},(_,index)=>`2025-${String(index+1).padStart(2,'0')}`);
test('23 receitas explícitas do quadro 2.2 compõem 12 RBT12 móveis distintas, sem usar o escalar do PA',()=>{
 const source=section22Year2025(),copy=structuredClone(source),schedule=buildRbt12Schedule(source,months2025);
 assert.equal(schedule.version,RBT12_SCHEDULE_VERSION);assert.equal(schedule.sourceSection,'2.2');assert.equal(schedule.complete,true);
 assert.deepEqual(schedule.rows.map(row=>row.rbt12Cents),[7800000,9000000,10200000,11400000,12600000,13800000,15000000,16200000,17400000,18600000,19800000,21000000]);
 assert.equal(schedule.rows[0].startMonth,'2024-01');assert.equal(schedule.rows[0].endMonth,'2024-12');
 assert.equal(schedule.rows[11].startMonth,'2024-12');assert.equal(schedule.rows[11].endMonth,'2025-11');
 assert.ok(schedule.rows.every(row=>row.status==='CONFIRMED'&&row.window.length===12&&row.missingMonths.length===0));
 assert.equal(schedule.rows[0].window[0].period,'01/2024');assert.deepEqual(source,copy);
 assert.notEqual(schedule.rows[0].window[0],source.priorRevenues[0]);
});
test('Cada mercado entra no mês correto; a receita do próprio PA e campos do quadro 2.1 não completam a janela',()=>{
 const source=section22Year2025();source.priorRevenues[0].externalCents=12345;source.priorRevenues[0].totalCents+=12345;
 source.reportedRbt12Section21=99999999999;source.paRevenueCents=999999999;
 const schedule=buildRbt12Schedule(source,['2025-01','2025-02','2026-01']);
 assert.equal(schedule.rows[0].rbt12Cents,7812345);assert.equal(schedule.rows[1].rbt12Cents,9000000);
 assert.equal(schedule.rows[2].rbt12Cents,19800000);assert.deepEqual(schedule.rows[2].missingMonths,['2025-12']);
 assert.equal(schedule.complete,false);
});
test('Competência ausente gera estimativa parcial sem zero, média ou RBT12 fixa',()=>{
 const source=section22Year2025();source.priorRevenues.splice(1,1);
 const schedule=buildRbt12Schedule(source,['2025-01','2025-12']);
 assert.equal(schedule.complete,false);assert.equal(schedule.rows[0].status,'PARTIAL');assert.equal(schedule.rows[0].rbt12Cents,7600000);
 assert.deepEqual(schedule.rows[0].missingMonths,['2024-02']);assert.equal(schedule.rows[0].window.length,11);
 assert.equal(schedule.rows[1].status,'CONFIRMED');assert.equal(schedule.rows[1].rbt12Cents,21000000);
});
test('Zero explicitamente informado é válido em todas as janelas',()=>{
 const source=section22Year2025();for(const row of source.priorRevenues){row.internalCents=0;row.externalCents=0;row.totalCents=0;}
 const schedule=buildRbt12Schedule(source,months2025);
 assert.equal(schedule.complete,true);assert.ok(schedule.rows.every(row=>row.rbt12Cents===0));
});
test('Extrato legado sem histórico adicional fornece somente suas competências conhecidas',()=>{
 const source=section22();delete source.priorRevenues;
 const schedule=buildRbt12Schedule(source,['2026-07','2026-08']);
 assert.deepEqual(schedule.rows[0].missingMonths,['2025-07']);assert.equal(schedule.rows[0].rbt12Cents,13750000);
 assert.equal(schedule.rows[1].rbt12Cents,15000000);assert.equal(schedule.rows[1].status,'CONFIRMED');
});
test('Meses inválidos, duplicados, valores inexatos e histórico conflitante são rejeitados',()=>{
 for(const sourceMonths of [[],['2025-13'],['2025-01','2025-01'],['01/2025'],[null]])
  assert.throws(()=>buildRbt12Schedule(section22Year2025(),sourceMonths),TypeError);
 for(const change of [
  source=>source.sourceSection='2.1',source=>source.priorRevenues=null,
  source=>source.priorRevenues[0].internalCents=.5,
  source=>source.priorRevenues[0].totalCents++,
  source=>source.priorRevenues[0].totalCents=Infinity,
  source=>source.priorRevenues.push({...source.priorRevenues.at(-1),month:'2025-12',period:'12/2025'}),
  source=>source.priorRevenues.reverse(),
 ]){const source=section22Year2025();change(source);assert.throws(()=>section22RevenueHistory(source),TypeError);}
 const source=section22Year2025();for(const row of source.priorRevenues){row.internalCents=100000000000000;row.totalCents=row.internalCents;}
 assert.throws(()=>buildRbt12Schedule(source,['2025-01']),/limite/);
});

test('conferência compartilhada concilia todas as receitas com janela e RBT12 do PA sem somar23meses',()=>{
 const source=section22Year2025(),before=structuredClone(source),checked=reconcileSection22Extraction(source);
 assert.equal(checked.priorRevenues.length,23);assert.equal(checked.rbt12Window.length,12);
 assert.equal(checked.rbt12Cents,21000000);assert.equal(checked.rbt12Cents,checked.rbt12Window.reduce((sum,row)=>sum+row.totalCents,0));
 assert.notEqual(checked.rbt12Cents,checked.priorRevenues.reduce((sum,row)=>sum+row.totalCents,0));
 assert.deepEqual(source,before);assert.notEqual(checked.priorRevenues[0],source.priorRevenues[0]);assert.notEqual(checked.rbt12Window[0],source.rbt12Window[0]);
 for(const total of [0,12345629]){
  const legacy=section22(total);delete legacy.priorRevenues;delete legacy.rbt12CalculatedCents;delete legacy.rbt12Reconciled;
  assert.equal(reconcileSection22Extraction(legacy).rbt12Cents,total);
 }
});
test('conferência não confirma valores multiplicados por12/100, somas de todo histórico ou janela deslocada',()=>{
 for(const change of [
  source=>source.rbt12Cents*=100,source=>source.rbt12Cents*=12,
  source=>source.rbt12Cents=source.priorRevenues.reduce((sum,row)=>sum+row.totalCents,0),
  source=>source.rbt12Window=source.priorRevenues.slice(0,12),
  source=>source.rbt12Window=source.rbt12Window.map((row,index)=>index?row:{...row,totalCents:row.totalCents*100}),
  source=>source.rbt12Basis.totalCents++,source=>source.rbt12Basis.internalCents++,
  source=>source.rbt12CalculatedCents*=100,source=>source.rbt12Reconciled=false,
  source=>source.rbt12Window.pop(),source=>source.rbt12Basis.startMonth='2024-01',
 ]){const source=section22Year2025();change(source);assert.throws(()=>reconcileSection22Extraction(source),TypeError);}
});

test('MaximumCNPJ gera somente nove RBT12 de janeiro a setembro, com janela móvel de doze meses',()=>{
  const source=section22Year2025(),schedule=buildJanSepRbt12Schedule(source,2025);
  assert.equal(schedule.rows.length,9);
  assert.deepEqual(schedule.rows.map(row=>row.sourceMonth),months2025.slice(0,9));
  assert.deepEqual(schedule.rows.map(row=>row.rbt12Cents),[7800000,9000000,10200000,11400000,12600000,13800000,15000000,16200000,17400000]);
  assert.equal(schedule.rows[0].startMonth,'2024-01');
  assert.equal(schedule.rows[8].endMonth,'2025-08');
  assert.equal(schedule.rows[8].window.length,12);
  assert.deepEqual(source.priorRevenues.map(row=>row.month).slice(0,2),['2024-01','2024-02']);
  assert.throws(()=>buildJanSepRbt12Schedule(source,2025.5),TypeError);
});

test('Histórico ausente torna parciais somente as janelas que dependem dele, sem fabricar meses zerados',()=>{
  const source=section22Year2025();source.priorRevenues.splice(0,1);
  const schedule=buildJanSepRbt12Schedule(source,2025);
  assert.equal(schedule.rows.length,9);assert.equal(schedule.complete,false);
  assert.deepEqual(schedule.rows[0].missingMonths,['2024-01']);
  assert.equal(schedule.rows[0].rbt12Cents,7700000);
  assert.equal(schedule.rows[1].status,'CONFIRMED');
});

const startupRevenue=(month,totalCents,externalCents=0)=>({month,period:`${month.slice(5)}/${month.slice(0,4)}`,
  internalCents:totalCents-externalCents,externalCents,totalCents,usedInRbt12:true});
const startupExtraction=(activityStartDate,pa,priorRevenues,currentRevenue)=>({parserVersion:'SIMPLES_SECTION_22_V2',sourceSection:'2.2',
  activityStartDate,pa,priorRevenues,...(currentRevenue?{currentRevenue}:{})});

test('abertura em agosto conta o mês sem receita e elimina somente a exigência de histórico pré-abertura',()=>{
 const history=Array.from({length:13},(_,index)=>{
  const absolute=2025*12+7+index,month=`${Math.floor(absolute/12)}-${String(absolute%12+1).padStart(2,'0')}`;
  return startupRevenue(month,index*100000);
 });
 const source=startupExtraction('2025-08-12','09/2026',history),before=structuredClone(source);
 const schedule=buildJanSepRbt12Schedule(source,2026);
 assert.equal(schedule.version,RBT12_SCHEDULE_VERSION);assert.equal(schedule.complete,true);
 const january=schedule.rows[0],july=schedule.rows[6],august=schedule.rows[7],september=schedule.rows[8];
 assert.equal(january.rbt12Cents,2400000);assert.equal(january.rawRevenueCents,1000000);assert.equal(january.months,5);
 assert.equal(january.factor,2.4);assert.equal(january.startMonth,'2025-08');assert.equal(january.endMonth,'2025-12');
 assert.equal(january.method,'STARTUP_AVERAGE');assert.equal(january.window[0].totalCents,0);
 assert.equal(july.rbt12Cents,6000000);assert.equal(july.months,11);assert.equal(july.method,'STARTUP_AVERAGE');
 assert.equal(august.rbt12Cents,6600000);assert.equal(august.method,'ROLLING_12');assert.equal(august.months,12);
 assert.equal(september.rbt12Cents,7800000);assert.equal(september.startMonth,'2025-09');
 assert(schedule.rows.every(row=>row.activityStartDate==='2025-08-12'&&row.referenceLagMonths===1));
 assert.deepEqual(source,before);
 const missing=structuredClone(source);missing.priorRevenues=missing.priorRevenues.filter(row=>row.month!=='2025-10');
 const pending=buildRbt12Schedule(missing,['2026-01']).rows[0];
 assert.equal(pending.status,'PARTIAL');assert.equal(pending.rbt12Cents,800000);assert.equal(pending.rawRevenueCents,800000);
 assert.deepEqual(pending.missingMonths,['2025-10']);assert.equal(pending.months,5);
 const unknown=structuredClone(source);delete unknown.activityStartDate;
 assert.equal(buildRbt12Schedule(unknown,['2026-01']).complete,false);
});

test('primeiro PA até2026 usa somente sua receita e conserva metadados ao reconciliar',()=>{
 const current=startupRevenue('2026-03',12345,2345);
 const source=startupExtraction('2026-03-31','03/2026',[],current);
 const row=buildRbt12Schedule(source,['2026-03']).rows[0];
 assert.equal(row.rbt12Cents,148140);assert.equal(row.rawRevenueCents,12345);assert.equal(row.months,1);
 assert.equal(row.method,'STARTUP_FIRST_MONTH');assert.equal(row.factor,12);assert.equal(row.revenueSourceSection,'2.1');
 Object.assign(source,{rbt12Cents:148140,rbt12CalculatedCents:148140,rbt12Reconciled:true,rbt12Window:[current],
  rbt12Basis:{section:'2.1',months:1,startMonth:'2026-03',endMonth:'2026-03',internalCents:10000,externalCents:2345,
   rawTotalCents:12345,totalCents:148140,annualizationFactor:12,method:'STARTUP_FIRST_MONTH',activityStartDate:'2026-03-31',referenceLagMonths:1}});
 const reconciled=reconcileSection22Extraction(source);
 assert.equal(reconciled.activityStartDate,'2026-03-31');assert.equal(reconciled.currentRevenue.totalCents,12345);
 assert.equal(reconciled.rbt12Basis.rawTotalCents,12345);assert.equal(reconciled.rbt12Cents,148140);
 const missing=startupExtraction('2026-03-31','03/2026',[]);
 assert.equal(buildRbt12Schedule(missing,['2026-03']).rows[0].rbt12Cents,null);
 assert.deepEqual(buildRbt12Schedule(missing,['2026-03']).rows[0].missingMonths,['2026-03']);
 for(const mutate of [s=>s.currentRevenue.month='2026-02',s=>s.currentRevenue.totalCents++,s=>s.rbt12Basis.months=12,
  s=>s.rbt12Basis.annualizationFactor=1,s=>s.rbt12Basis.rawTotalCents++,s=>s.rbt12Window=[]]){
  const invalid=structuredClone(source);mutate(invalid);assert.throws(()=>reconcileSection22Extraction(invalid),TypeError);
 }
});

test('primeiro mês histórico usa receita explícita2.2 e não o RPA de outro mês',()=>{
 const source=startupExtraction('2026-01-17','03/2026',[startupRevenue('2026-01',12000),startupRevenue('2026-02',30000)],startupRevenue('2026-03',999999));
 const rows=buildRbt12Schedule(source,['2026-01','2026-02','2026-03']).rows;
 assert.deepEqual(rows.map(row=>row.rbt12Cents),[144000,144000,252000]);
 assert.equal(rows[0].revenueSourceSection,'2.2');assert.deepEqual(rows[2].window.map(row=>row.month),['2026-01','2026-02']);
});

test('arredonda a proporcionalização final em centavos sem arredondar antes a média mensal',()=>{
 const history=Array.from({length:8},(_,index)=>startupRevenue(`2026-${String(index+1).padStart(2,'0')}`,index===0?1:0));
 const source=startupExtraction('2026-01-01','09/2026',history);
 const rows=buildRbt12Schedule(source,['2026-08','2026-09']).rows;
 assert.deepEqual(rows.map(row=>row.rbt12Cents),[2,2]);assert.deepEqual(rows.map(row=>row.months),[7,8]);
 assert(rows.every(row=>row.rawRevenueCents===1));
});

test('2027 aplica primeira faixa em dois meses, média atéPAmenos2 no13º e janela12 a partir14º',()=>{
 const history=Array.from({length:14},(_,index)=>{
  const absolute=2027*12+index,month=`${Math.floor(absolute/12)}-${String(absolute%12+1).padStart(2,'0')}`;
  return startupRevenue(month,(index+1)*10000);
 });
 const source=startupExtraction('2027-01-20','03/2028',history);
 const rows=buildRbt12Schedule(source,['2027-01','2027-02','2027-03','2028-01','2028-02','2028-03']).rows;
 for(const row of rows.slice(0,2)){
  assert.equal(row.method,'STARTUP_FIRST_BAND');assert.equal(row.rbt12Cents,0);assert.equal(row.firstBand,true);
  assert.equal(row.months,0);assert.equal(row.factor,0);assert.equal(row.startMonth,null);assert.equal(row.endMonth,null);assert.deepEqual(row.window,[]);
 }
 assert.equal(rows[2].rbt12Cents,120000);assert.equal(rows[2].months,1);assert.equal(rows[2].endMonth,'2027-01');
 assert.equal(rows[3].method,'STARTUP_AVERAGE');assert.equal(rows[3].months,11);assert.equal(rows[3].rbt12Cents,720000);assert.equal(rows[3].endMonth,'2027-11');
 assert.equal(rows[4].method,'ROLLING_12');assert.equal(rows[4].rbt12Cents,780000);assert.equal(rows[4].endMonth,'2027-12');
 assert.equal(rows[5].rbt12Cents,900000);assert.equal(rows[5].startMonth,'2027-02');assert.equal(rows[5].endMonth,'2028-01');
 assert(rows.every(row=>row.referenceLagMonths===2));
});

test('primeira faixa2027 reconcilia sem preencher receita fictícia e empresa antiga desloca janela legal',()=>{
 const source=startupExtraction('2027-02-01','02/2027',[],startupRevenue('2027-02',50000));
 Object.assign(source,{rbt12Cents:0,rbt12Window:[],rbt12Basis:{section:'2.2',months:0,startMonth:null,endMonth:null,
  internalCents:0,externalCents:0,rawTotalCents:0,totalCents:0,annualizationFactor:0,method:'STARTUP_FIRST_BAND',referenceLagMonths:2}});
 const checked=reconcileSection22Extraction(source);
 assert.equal(checked.currentRevenue.totalCents,50000);assert.equal(checked.rbt12Cents,0);assert.deepEqual(checked.priorRevenues,[]);
 const history=Array.from({length:13},(_,index)=>{
  const absolute=2025*12+11+index,month=`${Math.floor(absolute/12)}-${String(absolute%12+1).padStart(2,'0')}`;
  return startupRevenue(month,(index+1)*100);
 });
 const old=startupExtraction('1999-12-31','01/2027',history);
 const row=buildRbt12Schedule(old,['2027-01']).rows[0];
 assert.equal(row.rbt12Cents,7800);assert.equal(row.startMonth,'2025-12');assert.equal(row.endMonth,'2026-11');assert.equal(row.method,'ROLLING_12');
});

test('data explícita inválida ou conflitante não autoriza proporcionalização nem receita pré-abertura',()=>{
 const source=startupExtraction('2026-01-15','03/2026',[startupRevenue('2026-01',100),startupRevenue('2026-02',200)]);
 for(const activityStartDate of ['2026-02-30','2026-13-01','15/01/2026','2026-04-01'])
  assert.throws(()=>buildRbt12Schedule({...source,activityStartDate},['2026-02']),TypeError);
 assert.throws(()=>buildRbt12Schedule(source,['2025-12']),/anterior ao início/);
 assert.throws(()=>buildRbt12Schedule(source,['2026-02'],{activityStartDate:'2026-01-16'}),/diverge/);
 assert.throws(()=>buildRbt12Schedule({...source,priorRevenues:[startupRevenue('2025-12',1),...source.priorRevenues]},['2026-02']),/receita anterior/);
 const zeroBefore={...source,priorRevenues:[startupRevenue('2025-12',0),...source.priorRevenues]};
 const row=buildRbt12Schedule(zeroBefore,['2026-02']).rows[0];
 assert.equal(row.months,1);assert.equal(row.rbt12Cents,1200);assert.deepEqual(row.window.map(value=>value.month),['2026-01']);
 const unlabelled={...source};delete unlabelled.activityStartDate;
 assert.equal(buildRbt12Schedule(unlabelled,['2026-02']).rows[0].rbt12Cents,100);
 assert.equal(buildRbt12Schedule(unlabelled,['2026-02'],{activityStartDate:'2026-01-15'}).rows[0].rbt12Cents,1200);
});
