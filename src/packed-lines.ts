import {Binary} from 'mongodb';
import {deflateSync,inflateSync} from 'node:zlib';
import {jobCollection,PACKED_FORMAT} from './mongo-storage.ts';
import {scope,workspace,type Doc} from './store.ts';
import {need,digest,AppError} from './security.ts';
import {FISCAL_MAX_ROWS} from './domain.ts';
import {COMPONENT_FIELDS,exactCents,exactSignedCents,MAX_LINE_CENTS,SALES_MODE} from './purchase-domain.ts';

export {PACKED_FORMAT};
export const PACKED_THRESHOLD=125_000;
export const PACKED_PART_ROWS=2000;
const MAX_DECODED=8*1024*1024;
const invalid='Blocos financeiros ausentes, corrompidos ou fora de ordem. Emissão bloqueada.';

export function encodeBlock(job:Doc,index:number,count:number,json:string,hash:string):Doc {
  need(Buffer.byteLength(json)<=MAX_DECODED,'Parte financeira acima do limite. Reduza o tamanho da parte.',413,'REPORT_TOO_LARGE');
  return {_id:job._id+':'+index,...scope(),jobId:job._id,index,count,lineFormat:PACKED_FORMAT,
    hash,payload:new Binary(deflateSync(json,{level:3}))};
}

export function decodeBlock(job:Doc,block:Doc,offset:number):Record<string,any>[] {
  need(job.lineFormat===PACKED_FORMAT&&block.lineFormat===PACKED_FORMAT&&block.jobId===job._id&&
    job.workspaceId===workspace()&&block.workspaceId===job.workspaceId&&block.index===offset&&
    block._id===job._id+':'+offset&&Number.isSafeInteger(block.count)&&block.count>0&&block.count<=PACKED_PART_ROWS&&
    offset+block.count<=job.expectedRows&&block.payload instanceof Binary&&block.payload.sub_type===0,
    invalid,409,'RESULT_COUNT');
  let lines;
  try{
    const bytes=block.payload.value();
    const {buffer,engine}=inflateSync(bytes,{info:true,maxOutputLength:MAX_DECODED}) as unknown as {buffer:Buffer;engine:{bytesWritten:number}};
    const json=buffer.toString('utf8');
    need(engine.bytesWritten===bytes.byteLength&&digest(json)===block.hash,invalid,409,'RESULT_COUNT');
    lines=JSON.parse(json);
  }catch{throw new AppError(409,'RESULT_COUNT',invalid);}
  need(Array.isArray(lines)&&lines.length===block.count,invalid,409,'RESULT_COUNT');
  for(let i=0;i<lines.length;i++){
    const row=lines[i];
    need(row&&typeof row==='object'&&!Array.isArray(row)&&!('index' in row||'workspaceId' in row||'jobId' in row||'_id' in row),invalid,409,'RESULT_COUNT');
    row.index=offset+i;
  }
  return lines;
}

/** Keep reads on the original database. The same sequence check is used on copies and exports. */
export async function* packedBlocks(job:Doc){
  need(Number.isSafeInteger(job.expectedRows)&&job.expectedRows>0&&job.expectedRows<=FISCAL_MAX_ROWS&&
    Number.isSafeInteger(job.packedChunks)&&job.packedChunks>0&&job.packedChunks<=job.expectedRows,invalid,409,'RESULT_COUNT');
  const cursor=(await jobCollection('purchaseLines',job)).find(scope({jobId:job._id})).sort({index:1}).batchSize(32);
  let offset=0,chunks=0;
  for await(const block of cursor){
    const rows=decodeBlock(job,block,offset);
    offset+=rows.length;chunks++;
    yield {block,rows};
  }
  need(offset===job.expectedRows&&chunks===job.packedChunks,invalid,409,'RESULT_COUNT');
}

export async function readPackedRows(job:Doc){
  const result:Record<string,any>[]=[];
  // Deduplicate common text and immutable tax evidence across blocks. Keep the pool bounded.
  const texts=new Map<string,string>(),taxes=new Map<string,unknown>();
  const tax=job.mode===SALES_MODE?'difal':'anticipation';
  const fields=['name','document','cnpj','description','serviceDate','rawNatureCode','natureCode','operationVersion','documentSpecies'];
  for await(const {rows} of packedBlocks(job)){
    for(const row of rows){
      for(const key of fields){
        const value=row[key];
        if(typeof value!=='string'||!value)continue;
        const shared=texts.get(value);
        if(shared!==undefined)row[key]=shared;
        else if(texts.size<4096)texts.set(value,value);
      }
      if(row[tax]){
        const key=JSON.stringify(row[tax]),shared=taxes.get(key);
        if(shared)row[tax]=shared;
        else if(taxes.size<4096)taxes.set(key,row[tax]);
      }
      result.push(row);
    }
  }
  return result;
}

/** Equivalent to the document grouping over ordinary purchaseLines. Missing IDs never merge. */
export function packedGroups(rows:Record<string,any>[],sales:boolean){
  const groups=new Map<string,Record<string,any>>();
  for(const row of rows){
    const id=row.valid?row.cnpj:row.document?'NON_CNPJ:'+row.documentKind+':'+row.document:'MISSING:'+row.index;
    let group=groups.get(id);
    if(!group){
      group={_id:id,valid:row.valid,name:row.name,documentKind:row.documentKind,lines:0,totalCents:0,
        balanceCents:0,servicesTotalCents:0,grossCents:0,discountCents:0,accessoryCents:0,freightCents:0,abatementCents:0};
      groups.set(id,group);
    }
    need(COMPONENT_FIELDS.every(k=>Number.isSafeInteger(row[k])&&row[k]>=0&&row[k]<=MAX_LINE_CENTS)&&
      Number.isSafeInteger(row.totalCents)&&row.totalCents>=0&&row.totalCents<=MAX_LINE_CENTS&&
      row.grossCents-row.discountCents+row.freightCents-row.abatementCents===row.totalCents&&
      (!sales||row.balanceCents===(row.operation==='DEVOLUCAO'?-row.totalCents:row.totalCents)),
      'Componentes financeiros divergentes do relatório.',409,'PURCHASE_TOTAL');
    group.lines++;
    for(const key of COMPONENT_FIELDS)group[key]=exactCents(group[key]+row[key]);
    group.totalCents=exactCents(group.totalCents+row.totalCents);
    group.balanceCents=exactSignedCents(group.balanceCents+(row.balanceCents??row.totalCents));
    if(sales&&row.operation==='SERVICO')group.servicesTotalCents=exactCents(group.servicesTotalCents+row.totalCents);
  }
  return Array.from(groups.values());
}

export function packedOperations(rows:Record<string,any>[]){
  const ops=new Map<string,{_id:string;lines:number;totalCents:number;balanceCents:number}>();
  for(const row of rows){
    const key=row.operation??'OUTRAS',op=ops.get(key)??{_id:key,lines:0,totalCents:0,balanceCents:0};
    op.lines++;op.totalCents=exactCents(op.totalCents+row.totalCents);
    op.balanceCents=exactSignedCents(op.balanceCents+(row.balanceCents??row.totalCents));ops.set(key,op);
  }
  return Array.from(ops.values()).sort((a,b)=>a._id.localeCompare(b._id));
}
