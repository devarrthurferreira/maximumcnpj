/** Display only: reads captured annual or per-competence results without running the tax engine. */
import {resolveRegimeSelection,requiresSimplesReference} from './regime-selection.js';
import {assertCompleteAnalysisPeriod} from './analysis-period.js';
import {RBT12_SCHEDULE_VERSIONS} from './simulator-rbt12.js';
export const CALENDAR_VERSION = 'DRE_CALENDAR_V2';
export const MONTH_NAMES = Object.freeze(['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro']);
export const DRE_ROWS = Object.freeze([['services','Receita de serviços'],['sales','Receita de vendas utilizada'],['revenue','Receita total utilizada'],['das','− DAS'],['cbsDebit','− Débito de CBS'],['ibsDebit','− Débito de IBS'],['icmsNet','− ICMS líquido fora do DAS'],['iss','− ISS fora do DAS'],['difal','− DIFAL sobre vendas (10%)'],['icmsAnticipation','− Antecipação de ICMS'],['netRevenue','Receita após deduções tributárias'],['cmvSimple','− Compras do Simples'],['cmvRegular','− Compras fora do Simples'],['cmv','CMV total'],['cbsGenerated','+ Crédito de CBS gerado nas compras'],['ibsGenerated','+ Crédito de IBS gerado nas compras'],['cbsUsed','+ Crédito CBS utilizado'],['ibsUsed','+ Crédito IBS utilizado'],['grossProfit','Lucro bruto'],['salaries','− Salários e pró-labore'],['benefits','− Benefícios'],['payroll','− Encargos adicionais'],['personnel','Pessoal e encargos'],['administrative','− Outras despesas'],['rent','− Aluguel'],['cards','− Taxas de cartão'],['ebitda','Resultado operacional (EBITDA)'],['financialResult','Despesas/Receitas financeiras'],['preTax','Resultado antes de IRPJ/CSLL'],['irpj','− IRPJ e adicional'],['csll','− CSLL'],['netProfit','Resultado líquido']]);
/** The saved method, not the date range or version alone, selects the provision rule. */
export function hasJanSepIncomeTax(result) {
  return result?.incomeTaxAssessment?.method==='JAN_SEP_CUMULATIVE_PROVISION';
}
/** Saved results predating a tax contract must never gain a fabricated zero row. */
export function dreRows(result) {
  const present = key => result?.regimes?.some(regime => regime.dre && Object.hasOwn(regime.dre, key));
  const optional = ['difal','icmsAnticipation','ebitda','financialResult'];
  const generatedCredits = result?.version?.includes('generated-credits');
  const rows = DRE_ROWS.filter(([key]) => {
    if (key === 'cbsGenerated' || key === 'ibsGenerated') return generatedCredits;
    return !optional.includes(key) || present(key);
  });
  return result?.outgoingDifalDisabled?rows.map(([key,label])=>[key,key==='difal'?'− DIFAL de saída — desativado':label]):rows;
}
export function buildMonthlyDre(result, year, reference=null, reportPeriod=null) {
  if (!Number.isInteger(year) || year<2000 || year>2100 || !Array.isArray(result?.regimes)) throw new Error('Calendário da DRE inválido.');
  const selection=result.regimeSelection===undefined?null:resolveRegimeSelection(result.regimeSelection),hasSimples=requiresSimplesReference(selection??undefined);
  const missingRbt12=hasSimples&&result.rbt12Source==='NOT_PROVIDED';
  const regimes=selection?result.regimes.filter(regime=>selection.selected.includes(regime.id)):result.regimes;
  const actual=result.method==='REPORT_MONTHS_V1';
  const quarterlyProjection=!actual&&result.incomeTaxAssessment?.version==='INCOME_TAX_ASSESSMENT_V2'&&result.incomeTaxAssessment.basis==='UNIFORM_PROJECTION';
  if(quarterlyProjection&&result.incomeTaxAssessment.scenarioYear!==year)throw new Error('O calendário deve usar o ano do cenário de IRPJ/CSLL.');
  const analysisPeriod=actual&&result.analysisPeriod?.version==='JAN_SEP_V1'?structuredClone(assertCompleteAnalysisPeriod(result.analysisPeriod,result.monthlyResults)):null;
  const months=(analysisPeriod?analysisPeriod.includedMonths.map(sourceMonth=>Number(sourceMonth.slice(5))):MONTH_NAMES.map((_,index)=>index+1)).map(number=>({number,label:MONTH_NAMES[number-1],period:`${year}-${String(number).padStart(2,'0')}`}));
  let rbt12Schedule=null;
  if (hasSimples && actual && result.rbt12Schedule!=null) {
    const schedule=result.rbt12Schedule;
    if(!RBT12_SCHEDULE_VERSIONS.includes(schedule.version)||schedule.source!=='SIMPLES_SECTION_22'||schedule.sourceSection!=='2.2'||!Array.isArray(schedule.rows)||
      new Set(schedule.rows.map(row=>row.sourceMonth)).size!==schedule.rows.length||schedule.rows.some(row=>
        !/^\d{4}-(0[1-9]|1[0-2])$/.test(row.sourceMonth)||!['CONFIRMED','MISSING_MONTHS'].includes(row.status)||
        (row.status==='CONFIRMED'?(!Number.isSafeInteger(row.rbt12Cents)||row.rbt12Cents<0):row.rbt12Cents!==null)))throw new Error('A RBT12 mensal salva possui uma referência inválida.');
    rbt12Schedule=structuredClone(schedule);
  }
  const manual=reference?.source==='MANUAL'&&reference?.confirmed===true&&Number.isSafeInteger(reference?.rbt12Cents)&&reference.rbt12Cents>=0&&reference.rbt12Cents<=100_000_000_000_000;
  const rbt12=!hasSimples||missingRbt12?null:manual ? {source:'MANUAL',rbt12Cents:reference.rbt12Cents} : reference?.sourceSection==='2.2'&&reference?.parserVersion==='SIMPLES_SECTION_22_V2' ? {
    sourceSection:'2.2',parserVersion:reference.parserVersion,id:reference.id||reference.extractionId,
    pa:reference.pa,rbt12Cents:reference.rbt12Cents,basis:reference.rbt12Basis
  }:null;
  const rows = dreRows({...result,regimes});
  return {version:analysisPeriod?'DRE_CALENDAR_V4':actual?'DRE_CALENDAR_V3':rows.some(([key])=>['difal','icmsAnticipation'].includes(key)) ? CALENDAR_VERSION : 'DRE_CALENDAR_V1',year,unit:'BRL',method:!hasSimples?(actual?'REPORT_MONTHS_NO_RBT12':'AVERAGE_X12_NO_RBT12'):missingRbt12?(actual?'REPORT_MONTHS_WITHOUT_RBT12':'AVERAGE_X12_WITHOUT_RBT12'):actual?(rbt12Schedule?'REPORT_MONTHS_ROLLING_RBT12':'REPORT_MONTHS_FIXED_RBT12'):manual?'AVERAGE_X12_FIXED_MANUAL_RBT12':'AVERAGE_X12_FIXED_STATEMENT_RBT12',
    ...(selection?{regimeSelection:selection}:{}),
    ...(missingRbt12?{rbt12Source:'NOT_PROVIDED'}:{}),
    ...(analysisPeriod?{analysisPeriod}:{}),
    reportPeriod,rbt12Reference:rbt12,...(rbt12Schedule?{rbt12Schedule}:{}),months:months.map(month=>{
      if(!actual)return month;
      const sourceMonth=result.monthlyResults.find(row=>row.month===month.number)?.sourceMonth||null;
      const scheduled=rbt12Schedule?.rows.find(row=>row.sourceMonth===sourceMonth);
      return {...month,sourceMonth,...(rbt12Schedule?{rbt12Cents:scheduled?.status==='CONFIRMED'?scheduled.rbt12Cents:null}:missingRbt12?{rbt12Cents:null}:{})};
    }),
    rounding:hasJanSepIncomeTax(result)?
      'IRPJ e CSLL são arredondados em centavos por componente acumulado de janeiro a setembro. Cada competência registra a diferença entre a provisão atual e a anterior.':
      `${result.incomeTaxAssessment?.version==='INCOME_TAX_ASSESSMENT_V2'?'IRPJ e CSLL são arredondados por componente trimestral; as células mensais mostram os movimentos da provisão. Demais valores':'Valores'} completos preservados. Exibição com duas casas; somas de células exibidas podem diferir por centavos do ${analysisPeriod?'consolidado de janeiro a setembro':'total anual'}.`,
    regimes:regimes.map(regime=>({id:regime.id,name:regime.name,available:regime.available,
      rows:rows.map(([key,label])=>{
        const annual=regime.available?regime.dre[key]:null;
        if(annual!==null&&(!Number.isFinite(annual)))throw new Error('A DRE possui um valor não confirmado.');
        return {key,label,annual,months:months.map(month=>{
          if(result.method!=='REPORT_MONTHS_V1'){
            if(annual===null)return null;
            if(quarterlyProjection&&['presumed','actual'].includes(regime.id)&&['irpj','csll','netProfit'].includes(key)){
              const frame=result.incomeTaxAssessment.monthlyAssessments?.[month.period]?.regimes?.[regime.id];
              if(!frame?.available||!frame.movement)return null;
              const irpj=frame.movement.irpjTotalCents===0?0:-frame.movement.irpjTotalCents/100,csll=frame.movement.csllCents===0?0:-frame.movement.csllCents/100;
              return key==='irpj'?irpj:key==='csll'?csll:regime.dre.preTax/12+irpj+csll;
            }
            return annual/12;
          }
          const entry=result.monthlyResults.find(row=>row.month===month.number)?.result.regimes.find(row=>row.id===regime.id);
          return entry?.available?entry.dre[key]:null;
        })};
      })}))};
}
