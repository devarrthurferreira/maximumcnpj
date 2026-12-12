import {RBT12_SCHEDULE_VERSION,REPORT_RBT12_VERSION} from './simulator-rbt12.js';

/** Only describe saved references. Never fill gaps or re-evaluate a tax bracket in the view. */
const supportsManagerialRbt12=schedule=>[RBT12_SCHEDULE_VERSION,REPORT_RBT12_VERSION].includes(schedule?.version);

export function rbt12Method(row) {
  if(row.status==='PARTIAL')return `Soma parcial de ${row.window?.length??0} de ${row.months} meses, sem anualizar`;
  if(row.status==='CURRENT_MONTH')return 'Receita do próprio mês, sem anualizar';
  if(row.status!=='CONFIRMED')return 'Sem base disponível';
  if(row.method==='STARTUP_FIRST_MONTH')return 'Início de atividade · receita do próprio mês × 12';
  if(row.method==='STARTUP_AVERAGE')return `Início de atividade · soma ÷ ${row.months} × 12`;
  if(row.method==='STARTUP_FIRST_BAND')return 'Início de atividade · primeira faixa do anexo';
  return 'Soma das 12 receitas mensais da janela';
}

export function managerialRbt12(schedule,sourceMonth=null) {
  if(!supportsManagerialRbt12(schedule)||!Array.isArray(schedule.rows))return null;
  const rows=schedule.rows.filter(row=>!sourceMonth||row.sourceMonth===sourceMonth);
  const sales=schedule.source==='REPORT_SALES';
  if(!rows.length||(!sales&&rows.every(row=>row.status==='CONFIRMED')))return null;
  const current=rows.some(row=>row.status==='CURRENT_MONTH');
  const origin=sales?'Relatórios de vendas':current?'Extrato PGDAS-D e relatórios de vendas':'Extrato PGDAS-D';
  const notice=['Simples Nacional · referência gerencial.'];
  if(sales)notice.push('A base vem dos relatórios de vendas.');
  if(rows.some(row=>row.status==='PARTIAL'))notice.push('Nos meses com histórico parcial, o cálculo soma apenas as receitas disponíveis, sem anualizar.');
  if(current)notice.push('Sem histórico anterior, o cálculo usa a receita do próprio mês no relatório de vendas, sem anualizar.');
  if(rows.some(row=>row.status==='MISSING_MONTHS'))notice.push('Competências sem base permanecem pendentes.');
  notice.push('Confira a RBT12 no PGDAS-D antes do uso fiscal.');
  return {rows,origin,notice:notice.join(' ')};
}

export function dreManagerialRbt12(presentation,sourceMonth=null) {
  return presentation?.regimes?.some(regime=>['pure','hybrid'].includes(regime.id))
    ?managerialRbt12(presentation.rbt12Schedule,sourceMonth):null;
}

export function dreRbt12Coverage(presentation){
  if(!presentation?.regimes?.some(regime=>['pure','hybrid'].includes(regime.id)))return '';
  return dreManagerialRbt12(presentation)?' O Simples usa as referências gerenciais de cada competência.':' A RBT12 do Simples mantém sua referência própria de 12 meses.';
}
