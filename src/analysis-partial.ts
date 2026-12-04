import {ACCOUNTING_FIELDS,accountingForYear} from './analysis-contract.ts';
import type {AccountingData} from './analysis-contract.ts';
import {analysisMonthsForYear,isAnalysisMonth,JAN_SEP_POLICY} from '../public/analysis-period.js';
import type {AnalysisPeriod} from '../public/analysis-period.js';
import type {Doc} from './store.ts';

export type MissingSector='fiscal'|'accounting';
export type PartialAnalysis={allowed:boolean;missingSectors:MissingSector[];fiscalDataUsed?:true};
export function accountingOnlyPeriod(data:AccountingData):AnalysisPeriod|null{
  const rows=accountingForYear(data).months.filter(row=>isAnalysisMonth(row.sourceMonth)&&ACCOUNTING_FIELDS.some(key=>row[key]!==null));
  if(!rows.length||rows.some(row=>ACCOUNTING_FIELDS.some(key=>row[key]===null))||new Set(rows.map(row=>row.sourceMonth.slice(0,4))).size!==1)return null;
  const includedMonths=rows.map(row=>row.sourceMonth).sort(),sourceYear=Number(includedMonths[0].slice(0,4)),expectedMonths=analysisMonthsForYear(sourceYear);
  return {version:JAN_SEP_POLICY,sourceYear,startMonth:includedMonths[0],endMonth:includedMonths.at(-1)!,months:includedMonths.length,
    expectedMonths,includedMonths,excludedMonths:[],missingMonths:expectedMonths.filter(month=>!includedMonths.includes(month)),complete:true};
}
export function partialAnalysisAvailability(item:{fiscal:{status:string;data?:{generationId?:string|null}};accounting:{status:string;data:AccountingData}},issues:{sector:string;code?:string}[],options:{fiscalDataUsed?:boolean}={}):PartialAnalysis{
  if(item.accounting.status!=='COMPLETE'&&item.accounting.data.months.some(row=>ACCOUNTING_FIELDS.some(key=>Number.isSafeInteger(row[key])))){
    return {allowed:false,missingSectors:[]};
  }
  const fiscalIssues=issues.filter(issue=>issue.sector==='fiscal');
  if(options.fiscalDataUsed===true&&fiscalIssues.length&&fiscalIssues.every(issue=>['FISCAL_NOT_CONFIRMED','FISCAL_SOURCE_CHANGED'].includes(issue.code||''))){
    // Only the server's checked source can turn missing confirmation into a warning. Invalid source data stays blocking.
    const accountingComplete=item.accounting.status==='COMPLETE'&&!issues.some(issue=>issue.sector==='accounting');
    if(accountingComplete||item.accounting.status!=='COMPLETE')return {allowed:true,
      missingSectors:accountingComplete?['fiscal']:['fiscal','accounting'],fiscalDataUsed:true};
  }
  if(item.fiscal.status==='COMPLETE'&&item.accounting.status!=='COMPLETE'&&!issues.some(issue=>issue.sector==='fiscal'))return {allowed:true,missingSectors:['accounting']};
  if(item.accounting.status==='COMPLETE'&&item.fiscal.status!=='COMPLETE'&&(!item.fiscal.data?.generationId||fiscalIssues.some(issue=>issue.code==='ANALYSIS_GENERATION_UNAVAILABLE'))&&accountingOnlyPeriod(item.accounting.data))return {allowed:true,missingSectors:['fiscal']};
  return {allowed:false,missingSectors:[]};
}
export function partialAnalysisData(missingSectors:MissingSector[],options:{fiscalDataUsed?:boolean}={}){
  if(!missingSectors.length)return null;
  if(options.fiscalDataUsed===true&&missingSectors.includes('fiscal'))return {status:'INCOMPLETE' as const,missingSectors:[...missingSectors],fiscalDataUsed:true as const,
    warning:'DRE gerada com o Fiscal pendente de conferência, após confirmação do usuário. Foram utilizados os documentos e as opções fiscais atuais disponíveis; o setor ainda precisa ser concluído ou reconfirmado.'+
      (missingSectors.includes('accounting')?' O Contábil não foi concluído: suas despesas foram consideradas zero somente nesta simulação e não representam dados confirmados.':'')+
      ' Confira os setores pendentes e gere novamente após a conclusão.'};
  const missing=missingSectors[0]==='fiscal'?'Fiscal':'Contábil';
  return {status:'INCOMPLETE' as const,missingSectors:[...missingSectors],warning:`DRE gerada sem o setor ${missing} concluído, com confirmação do usuário. Os valores desse setor foram considerados zero apenas para esta simulação e não representam dados confirmados. Complete o setor ${missing} e gere novamente.`};
}

// Old DREs may have recorded the pending sector only in the source, warnings or publication evidence.
export const partialSnapshotFields={partialData:1,'source.partialData':1,'source.sourceKind':1,'source.warnings':1,
  'analysisEvidence.missingSectors':1,'analysisEvidence.fiscal.status':1,'result.warnings.code':1};
export function incompleteSnapshot(record:Doc):boolean{
  return record.source?.sourceKind==='ACCOUNTING_ONLY'||[record.partialData,record.source?.partialData].some(
    mark=>mark?.status==='INCOMPLETE'||mark?.missingSectors?.length>0||mark?.fiscalDataUsed===true)||
    record.analysisEvidence?.missingSectors?.length>0||record.analysisEvidence?.fiscal?.status==='PENDING_CONFIRMATION'||
    record.source?.warnings?.some((warning:unknown)=>typeof warning==='string'&&warning.startsWith('Contábil sem valores completos em '))||
    record.result?.warnings?.some((warning:{code?:string})=>['analysis-partial-sectors','partial-fiscal-coverage'].includes(warning?.code??''))===true;
}
