import {calculateDifal} from './difal.ts';
import {calculateAnticipation} from './icms-anticipation.ts';
import {jobCollection} from './mongo-storage.ts';
import {COMPONENT_FIELDS, exactCents, exactSignedCents, financialReportingStatus, PURCHASE_MODE, SALES_MODE} from './purchase-domain.ts';
import {PURCHASE_SELECTION_VERSION, selectPurchaseLine} from './purchase-selection.ts';
import {need} from './security.ts';
import {scope, type Doc} from './store.ts';

type Row = Record<string, any>;
const lineFields = ['serviceDate','quantity','natureCode','rawNatureCode','issExemptRental','description','documentSpecies',
  'operation','natureOperation','operationVersion','recipientUf','balanceCents',...COMPONENT_FIELDS];

// The reconciler has already normalized document and checked its kind. Missing
// documents must never be merged, even when every other field is identical.
function identity(row: Row): string | number {
  return row.document || row.index;
}

/** Keep only first-row references for sorting. Accumulate totals for the requested page alone. */
function selectPage(rows: Row[], grouped: boolean, start: number, size: number, matches: (row: Row)=>boolean) {
  const page: Row[] = [];
  if (!grouped) {
    let total=0;
    for (const row of rows) {
      if (!matches(row)) continue;
      if (total>=start && page.length<size) page.push(row);
      total++;
    }
    return {page,total};
  }
  const seen = new Set<string>();
  for (const row of rows) {
    if (!matches(row) || (row.document && seen.has(row.document))) continue;
    if (row.document) seen.add(row.document);
    page.push(row);
  }
  const total=page.length;
  if (start>=total) return {page:[],total};
  page.sort((a,b)=>a.document===b.document ? a.index-b.index : a.document<b.document ? -1 : 1);
  return {page:page.slice(start,start+size),total};
}

/** Group and line views use the same reconciled snapshot and provider data as CSV. */
export async function packedPage(job:Doc, rows:Row[], status:string, page:number, pageSize:number, grouped:boolean, view:any) {
  const sales=job.mode===SALES_MODE, mode=sales?SALES_MODE:PURCHASE_MODE;
  const tax=sales?'difal':'anticipation', origin=view[tax+'Origin']||'UNAVAILABLE', summary=view[tax];
  const selection=view.purchaseSelection;
  const lookups=await jobCollection('lookupItems',job);
  // NAO_OPTANTE includes unconfirmed CNPJs and non-consultable documents,
  // except for CPFs on sales. Only these three filters need a lookup before paging.
  const filter=status==='NAO_CONFIRMADO'?status:status==='OPTANTE'||status==='NAO_OPTANTE'?'OPTANTE':null;
  const filtered=new Set<string>();
  if (filter) {
    const matches=lookups.find(scope({jobId:job._id,status:filter})).project({_id:0,cnpj:1}).maxTimeMS(20000);
    for await (const item of matches) filtered.add(item.cnpj);
  }
  const selected=selectPage(rows,grouped,(page-1)*pageSize,pageSize,row=>{
    if (status==='ALL') return true;
    if (status==='NON_CNPJ') return !row.valid;
    if (status==='CPF') return !row.valid && row.documentKind==='CPF';
    if (status==='NAO_OPTANTE') return row.valid ? !filtered.has(row.cnpj) : !sales || row.documentKind!=='CPF';
    return row.valid && filtered.has(row.cnpj);
  });
  const cnpjs=[...new Set(selected.page.filter(row=>row.valid).map(row=>row.cnpj))];
  const byCnpj=new Map<string,Row>(), details=new Map<string,Row>();
  if (cnpjs.length) {
    const cursor=lookups.find(scope({jobId:job._id,cnpj:{$in:cnpjs}}))
      .project({_id:0,cnpj:1,status:1,reason:1,checkedAt:1,source:1,stateId:1}).maxTimeMS(20000);
    for await (const item of cursor) byCnpj.set(item.cnpj,item);
    need(byCnpj.size===cnpjs.length,'Snapshot de CNPJ incompleto.',409,'RESULT_COUNT');
    const ids=grouped?[...byCnpj.values()].map(item=>item.stateId).filter(Boolean):[];
    if (ids.length) {
      const states=await jobCollection('cnpjStates',job);
      const records=states.find(scope({_id:{$in:ids},cnpj:{$in:cnpjs}})).project({
        cnpj:1,name:1,tradeName:1,uf:1,status:1,mei:1,reason:1,optionDate:1,exclusionDate:1,registryStatus:1,source:1
      }).maxTimeMS(20000);
      for await (const {_id,...data} of records) {
        const item=byCnpj.get(data.cnpj);
        if (item && item.stateId===_id && item.status===data.status) details.set(data.cnpj,data);
      }
      need(details.size===ids.length,'Estado de origem ausente ou divergente.',409,'RESULT_COUNT');
    }
  }

  function estimate(row:Row) {
    if (origin==='IMPORTED') return row[tax]??null;
    if (origin!=='DERIVED_FROM_SNAPSHOT'||!summary) return null;
    const input={document:row.document,totalCents:row.totalCents,natureCode:row.natureCode,
      recipientUf:row.recipientUf,description:row.description,documentSpecies:row.documentSpecies,issuerUf:summary.issuerUf};
    return sales?calculateDifal(input,summary.version):calculateAnticipation(input,summary.version);
  }

  const groups=new Map<string|number,Row>();
  const items:Row[]=selected.page.map(row=>{
    const lookup=byCnpj.get(row.cnpj), sourceStatus=row.valid?lookup!.status:'NON_CNPJ';
    const result:Row={
      index:row.index,document:row.document,documentKind:row.documentKind,cnpj:row.cnpj,valid:row.valid,
      name:row.name,submittedName:row.name,kind:row.kind,status:sourceStatus,
      reportingStatus:financialReportingStatus({valid:row.valid,documentKind:row.documentKind,status:sourceStatus},mode),
      reason:row.valid?lookup!.reason:row.documentKind,source:row.valid?lookup!.source:'Não consultado',
      ...(lookup?.checkedAt!==undefined?{checkedAt:lookup.checkedAt}:{}),[tax+'Origin']:origin,
      totalCents:grouped?0:row.totalCents,occurrences:grouped?0:1
    };
    if (grouped) {
      groups.set(identity(row),result);
      result._id=row.valid?row.cnpj:row.document?'NON_CNPJ:'+row.documentKind+':'+row.document:'MISSING:'+row.index;
      result.operations=[];
      result.balanceCents=0;
      result[tax]=origin==='IMPORTED'||(origin==='DERIVED_FROM_SNAPSHOT'&&summary)
        ?{baseCents:0,amountCents:0,eligibleLines:0,pendingLines:0}:null;
      if (details.has(row.cnpj)) result.details=details.get(row.cnpj);
    } else {
      result._id=job._id+':'+row.index;
      result.jobId=job._id;
      for (const key of lineFields) if (Object.hasOwn(row,key)) result[key]=row[key];
      result[tax]=estimate(row);
    }
    if (!sales) {
      const selectedLine=selectPurchaseLine({natureCode:row.natureCode,totalCents:row.totalCents},!!selection?.available);
      result.purchaseSelection={version:PURCHASE_SELECTION_VERSION,origin:selection?.origin||'UNAVAILABLE',...selectedLine};
      if (grouped && selection?.available) Object.assign(result.purchaseSelection,{eligible:false,consideredCents:0,selectedLines:0});
    }
    return result;
  });

  // Round taxes per original row. Summarizing a single merged invoice amount
  // would yield different cents for repeated documents.
  if (groups.size) for (const row of rows) {
    const item=groups.get(identity(row));
    if (!item) continue;
    item.occurrences++;
    item.totalCents=exactCents(item.totalCents+row.totalCents);
    item.balanceCents=exactSignedCents(item.balanceCents+(row.balanceCents??row.totalCents));
    const operation=row.operation??'OUTRAS';
    if (!item.operations.includes(operation)) item.operations.push(operation);
    item.operation=item.operations.length===1?operation:'MISTAS';
    const totals=item[tax];
    if (totals) {
      const line=estimate(row);
      if (!line) item[tax]=null;
      else {
        totals.baseCents=exactCents(totals.baseCents+line.baseCents);
        totals.amountCents=exactCents(totals.amountCents+line.amountCents);
        totals.eligibleLines+=Number(line.eligible);
        totals.pendingLines+=Number(line.reason==='MISSING_ISSUER_UF'||line.reason==='MISSING_RECIPIENT_UF');
      }
    }
    if (!sales && selection?.available) {
      const group=item.purchaseSelection;
      const line=selectPurchaseLine({natureCode:row.natureCode,totalCents:row.totalCents});
      group.consideredCents=exactCents(group.consideredCents+line.consideredCents!);
      group.selectedLines+=line.selectedLines!;
      group.eligible=group.selectedLines>0;
      if (group.operation!==line.operation) {group.operation='MISTAS';group.reason='MIXED_OPERATIONS';}
    }
  }
  for (const item of items) {
    item.reportingCents=sales?exactSignedCents(item.balanceCents??item.totalCents):exactCents(item.totalCents);
    if (!sales) {
      item.consideredCents=item.purchaseSelection.consideredCents;
      item.selectedLines=item.purchaseSelection.selectedLines;
    }
  }
  return {items,total:selected.total,page,pageSize};
}
