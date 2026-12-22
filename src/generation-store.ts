import { normalizeUf } from './difal.ts';
import { randomUUID } from 'node:crypto';
import { collection, scope, audit } from './store.ts';
import {jobDatabase} from './mongo-storage.ts';
import type { Doc } from './store.ts';
import { AppError, need, text, integer, escapeRegex } from './security.ts';
import { VERSION, FISCAL_MAX_ROWS } from './domain.ts';
import { write } from './lookup-db.ts';
import type { LookupActor } from './lookup-db.ts';
import { createLookup,validateExpectedPayloadBytes } from './lookup-jobs.ts';
import { PURCHASE_MODE, SALES_MODE } from './purchase-domain.ts';
import { assertGenerationNotDeleted, generationDeletion, reserveGenerationDeletion, reserveDeletedLookups } from './generation-deletion.ts';
import { parseDifalPolicy } from '../public/simulator-engine.js';
import type { DifalPolicy } from '../public/simulator-engine.js';

const PAGE_SIZE = 20;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const JOB_PROJECTION = {
  _id: 1, clientId: 1, mode: 1, generationId: 1, status: 1, fileName: 1,
  expectedRows: 1, lineFormat: 1, uploaded: 1, received: 1, summary: 1, purchaseInput: 1, finalization: 1,
  resultSummary: 1, createdAt: 1, updatedAt: 1, completedAt: 1, nextPollMs: 1,
  calculationVersion: 1, reportPeriod: 1, difalVersion: 1, anticipationVersion: 1, operationVersion: 1, issuerUf: 1
};
const REPORT_TYPES = ['PURCHASES', 'SALES'] as const;
type ReportType = typeof REPORT_TYPES[number];
type GenerationCompany = {clientId: string; code: string | null; name: string; purchaseJobId: string | null; purchaseJobIds: string[];
  salesJobId: string | null; salesJobIds: string[]; difalPolicy?: DifalPolicy};

function companyDifalPolicies(value: unknown, clientIds: string[]) {
  need(Array.isArray(value) && value.length <= clientIds.length, 'Informe as opções de DIFAL somente para as empresas selecionadas.');
  const policies = new Map<string, DifalPolicy>();
  for (const entry of value) {
    need(entry && typeof entry === 'object' && !Array.isArray(entry) &&
      Object.keys(entry).length === 2 && Object.hasOwn(entry, 'clientId') && Object.hasOwn(entry, 'difalPolicy'),
    'Informe a empresa e as opções de DIFAL, sem campos adicionais.');
    const clientId = uuid(entry.clientId);
    need(clientIds.includes(clientId) && !policies.has(clientId), 'As opções de DIFAL devem corresponder a uma única empresa selecionada.');
    need(!Object.hasOwn(entry.difalPolicy||{},'outgoingChoice'),'Escolha gerar o DIFAL de saída na análise ou no simulador da empresa.');
    try { policies.set(clientId, parseDifalPolicy(entry.difalPolicy)); }
    catch (error) { throw new AppError(400, 'VALIDATION', error instanceof Error ? error.message : 'Opções de DIFAL inválidas.'); }
  }
  return policies;
}

function requiredReports(value: unknown, legacy = false): ReportType[] {
  if (value === undefined) return legacy ? ['PURCHASES'] : [...REPORT_TYPES];
  need(Array.isArray(value) && value.length >= 1 && value.length <= 2 &&
    value.every(type => REPORT_TYPES.includes(type)) && new Set(value).size === value.length,
  'Selecione compras, vendas ou ambos.');
  return REPORT_TYPES.filter(type => value.includes(type));
}

function validateRecord(generation: Doc) {
  try { generation.requiredReports = requiredReports(generation.requiredReports, true); }
  catch { need(false, 'Tipos de relatório inconsistentes.', 409, 'GENERATION_INCONSISTENT'); }
  need(Array.isArray(generation.companies) && generation.companies.length >= 1 && generation.companies.length <= 50 &&
    generation.companies.every((company: any) => company && typeof company === 'object' && UUID.test(company.clientId)) &&
    new Set(generation.companies.map((company: GenerationCompany) => company.clientId)).size === generation.companies.length,
  'Geração com empresas inconsistentes.', 409, 'GENERATION_INCONSISTENT');
  const linkedIds: string[] = [];
  for (const company of generation.companies as GenerationCompany[]) {
    if (Object.hasOwn(company, 'difalPolicy')) {
      try { company.difalPolicy = parseDifalPolicy(company.difalPolicy); }
      catch { need(false, 'Geração com opções de DIFAL inconsistentes.', 409, 'GENERATION_INCONSISTENT'); }
    }
    // v0.7 generations only persisted purchase slots.
    if (company.salesJobId === undefined && company.salesJobIds === undefined) {
      company.salesJobId = null;
      company.salesJobIds = [];
    }
    for (const type of REPORT_TYPES) {
      const id = type === 'PURCHASES' ? company.purchaseJobId : company.salesJobId;
      const ids = type === 'PURCHASES' ? company.purchaseJobIds : company.salesJobIds;
      need(Array.isArray(ids) && ids.every(value => typeof value === 'string' && UUID.test(value)) && new Set(ids).size === ids.length &&
        (id === null || (typeof id === 'string' && UUID.test(id) && ids.includes(id))),
      'Geração com vínculos inconsistentes.', 409, 'GENERATION_INCONSISTENT');
      linkedIds.push(...ids);
      need(!id || generation.requiredReports.includes(type), 'Relatório vinculado fora dos tipos desta geração.', 409, 'GENERATION_INCONSISTENT');
    }
  }
  need(new Set(linkedIds).size === linkedIds.length, 'Relatório vinculado mais de uma vez.', 409, 'GENERATION_INCONSISTENT');
  return generation;
}

function reportStatus(job: {status?: string} | null | undefined) {
  return !job || ['CANCELLED', 'INVALID'].includes(job.status || '') ? 'MISSING' : job.status === 'COMPLETED' ? 'COMPLETED' : 'IN_PROGRESS';
}

function uuid(value: unknown) {
  const id = text(value, 36);
  need(UUID.test(id), 'Identificador inválido.');
  return id;
}

async function generations() {
  return collection('generations');
}

async function record(id: string) {
  need(!await generationDeletion(uuid(id)), 'Geração não encontrada.', 404, 'NOT_FOUND');
  const generation = await (await generations()).findOne(scope({_id: uuid(id)}));
  need(generation, 'Geração não encontrada.', 404, 'NOT_FOUND');
  return validateRecord(generation);
}

async function hydrate(records: Doc[]) {
  records.forEach(validateRecord);
  const ids = records.flatMap(g => g.companies.flatMap((c: GenerationCompany) => [c.purchaseJobId, c.salesJobId]).filter(Boolean));
  const jobs = ids.length ? await (await collection('lookupJobs')).find(scope({_id: {$in: ids}})).project(JOB_PROJECTION).toArray() : [];
  const byId = new Map(jobs.map(job => [job._id, job]));
  return records.map(generation => {
    const companies = generation.companies.map((company: GenerationCompany) => {
      const purchase = company.purchaseJobId ? byId.get(company.purchaseJobId) : null;
      need(!company.purchaseJobId || (purchase && purchase.clientId === company.clientId && purchase.generationId === generation._id && purchase.mode === PURCHASE_MODE),
        'O relatório vinculado não corresponde à empresa desta geração.', 409, 'GENERATION_INCONSISTENT');
      const sales = company.salesJobId ? byId.get(company.salesJobId) : null;
      need(!company.salesJobId || (sales && sales.clientId === company.clientId && sales.generationId === generation._id && sales.mode === SALES_MODE),
        'O relatório vinculado não corresponde à empresa desta geração.', 409, 'GENERATION_INCONSISTENT');
      const statuses = (generation.requiredReports as ReportType[]).map(type => reportStatus(type === 'PURCHASES' ? purchase : sales));
      const status = statuses.every(value => value === 'COMPLETED') ? 'COMPLETED' : statuses.includes('MISSING') ? 'MISSING' : 'IN_PROGRESS';
      return {...company, purchase: purchase || null, sales: sales || null, status};
    });
    const completedCount = companies.filter((company: any) => company.status === 'COMPLETED').length;
    const missingCount = companies.filter((company: any) => company.status === 'MISSING').length;
    const inProgressCount = companies.length - completedCount - missingCount;
    const status = completedCount === companies.length ? 'COMPLETED' : missingCount ? 'MISSING' : 'IN_PROGRESS';
    return {_id: generation._id, createdBy: generation.createdBy, createdAt: generation.createdAt, updatedAt: generation.updatedAt,
      version: generation.version, companies, status, companyCount: companies.length, completedCount, missingCount, inProgressCount, requiredReports: generation.requiredReports, salesAvailable: true};
  });
}

export async function getGeneration(id: string) {
  return (await hydrate([await record(id)]))[0];
}

const portugueseLetters: Record<string, string> = {
  a: '[aáàâãä]', c: '[cç]', e: '[eéêèë]', i: '[iíìîï]',
  o: '[oóòôõö]', u: '[uúùûü]', n: '[nñ]'
};

export async function generationHistory(page: number, search = '') {
  const c = await generations();
  const filter: Record<string, unknown> = {deletionStartedAt: {$exists: false}};
  let matchesCompany: ((company: GenerationCompany) => boolean) | undefined;
  if (search.trim()) {
    const term = text(search, 100).normalize('NFC');
    need(!term.includes('\0'), 'Termo de pesquisa inválido.');
    const folded = term.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const pattern = new RegExp(Array.from(folded || term, char => portugueseLetters[char] || escapeRegex(char)).join(''), 'i');
    const catalogFields: Record<string, RegExp>[] = [{name: pattern}, {code: pattern}];
    const document = term.replace(/[.\/\s-]/g, '');
    if (/^[A-Z0-9]{1,14}$/i.test(document)) catalogFields.push({cnpj: new RegExp(document, 'i')});
    // Older generations store only the company ID, name and code. Resolve CNPJs
    // and current names in the same workspace, including inactive companies.
    const clients = await (await collection('clients')).distinct('_id', scope({$or: catalogFields}));
    const clientIds = new Set(clients);
    filter.$or = [{'companies.clientId': {$in: clients}}, {'companies.name': pattern}, {'companies.code': pattern}];
    matchesCompany = company => clientIds.has(company.clientId) || pattern.test(company.name) || pattern.test(company.code ?? '');
  }
  const query = scope(filter);
  const [records, total] = await Promise.all([
    c.find(query).sort({createdAt: -1, _id: -1}).skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).toArray(),
    c.countDocuments(query)
  ]);
  const items = await hydrate(records);
  if (!matchesCompany) return {items, total, page, pageSize: PAGE_SIZE};
  const matches = matchesCompany;
  return {items: items.map(item => ({...item,
    matchingClientIds: item.companies.filter(matches).map((company: GenerationCompany) => company.clientId)
  })), total, page, pageSize: PAGE_SIZE};
}

export async function createGeneration(actor: LookupActor, input: any) {
  write(actor);
  need(input && typeof input === 'object' && !Array.isArray(input) &&
    Object.keys(input).every(key => ['generationId', 'clientIds', 'requiredReports', 'companyDifalPolicies'].includes(key)),
  'Informe os dados da geração, sem campos adicionais.');
  const id = uuid(input.generationId), reports = requiredReports(input.requiredReports);
  await assertGenerationNotDeleted(id);
  need(Array.isArray(input.clientIds) && input.clientIds.length >= 1 && input.clientIds.length <= 50, 'Selecione de 1 a 50 empresas.');
  const clientIds = input.clientIds.map(uuid) as string[];
  need(new Set(clientIds).size === clientIds.length, 'A mesma empresa não pode ser selecionada duas vezes.');
  const policies = Object.hasOwn(input, 'companyDifalPolicies') ? companyDifalPolicies(input.companyDifalPolicies, clientIds) : new Map<string, DifalPolicy>();
  const c = await generations();
  const sameInput = (old: Doc) => {
    validateRecord(old);
    need(old.createdBy === actor._id && old.requiredReports.join(',') === reports.join(',') && old.companies.length === clientIds.length &&
      old.companies.every((company: GenerationCompany) => clientIds.includes(company.clientId) &&
        JSON.stringify(company.difalPolicy) === JSON.stringify(policies.get(company.clientId))),
      'Identificador já utilizado por outra geração.', 409, 'GENERATION_EXISTS');
  };
  const existing = await c.findOne(scope({_id: id}));
  if (existing) { sameInput(existing); return getGeneration(id); }
  const clients = await (await collection('clients')).find(scope({_id: {$in: clientIds}, active: true})).project({_id: 1, code: 1, name: 1}).toArray();
  need(clients.length === clientIds.length, 'Selecione somente empresas ativas deste ambiente.');
  const companyById = new Map(clients.map(client => [client._id, client]));
  const now = new Date();
  const generation = {_id: id, ...scope(), createdBy: actor._id, createdAt: now, updatedAt: now, version: VERSION, requiredReports: reports,
    companies: clientIds.map(clientId => {
      const client = companyById.get(clientId)!;
      return {clientId, code: client.code || null, name: client.name, purchaseJobId: null, purchaseJobIds: [], salesJobId: null, salesJobIds: [],
        ...(policies.has(clientId) ? {difalPolicy: policies.get(clientId)!} : {})};
    })};
  try { await c.insertOne(generation); }
  catch (error: any) {
    if (error.code !== 11000) throw error;
    const concurrent = await c.findOne(scope({_id: id}));
    need(concurrent, 'Identificador de geração indisponível.', 409, 'GENERATION_EXISTS');
    sameInput(concurrent);
    return getGeneration(id);
  }
  try { await assertGenerationNotDeleted(id); }
  catch (error) { await c.deleteOne(scope({_id: id})); throw error; }
  await audit(actor._id, 'generation.create', id);
  return getGeneration(id);
}

/** Serializes attachments without requiring MongoDB replica-set transactions. */
export async function withGeneration<T>(id: string, action: (generation: Doc, owner: string) => Promise<T>, leaseMs = 120_000): Promise<T> {
  return withGenerationLease(id, action, false, leaseMs);
}

async function withGenerationLease<T>(id: string, action: (generation: Doc, owner: string) => Promise<T>, deleting = false, leaseMs = 120_000): Promise<T> {
  const c = await generations(), owner = randomUUID(), now = new Date();
  if (!deleting) await record(id);
  const generation = await c.findOneAndUpdate(scope({_id: id, $or: [{leaseUntil: {$exists: false}}, {leaseUntil: {$lt: now}}]}),
    {$set: {leaseOwner: owner, leaseUntil: new Date(Date.now() + leaseMs)}}, {returnDocument: 'after'});
  need(generation, 'Geração ocupada. Tente novamente em instantes.', 409, 'GENERATION_BUSY');
  try {
    if (!deleting) await assertGenerationNotDeleted(id);
    return await action(validateRecord(generation), owner);
  }
  finally { await c.updateOne(scope({_id: id, leaseOwner: owner}), {$unset: {leaseOwner: '', leaseUntil: ''}}); }
}

/** Claim every writer lease before changing data; uploads/finalization may upsert rows. */
async function withDeletionJobs<T>(generationId: string, ids: string[], action: () => Promise<T>): Promise<T> {
  const jobs = await collection('lookupJobs'), owner = randomUUID(), held: string[] = [];
  try {
    for (const id of ids) {
      const present = await jobs.findOne(scope({_id: id}));
      if (!present) continue; // A retry can follow a partially completed purge.
      need(present.generationId === generationId && [PURCHASE_MODE, SALES_MODE].includes(present.mode),
        'Relatório vinculado a outra origem. A exclusão foi bloqueada.', 409, 'GENERATION_INCONSISTENT');
      const locked = await jobs.findOneAndUpdate(scope({_id: id, generationId,
        $or: [{leaseUntil: {$exists: false}}, {leaseUntil: {$lt: new Date()}}]}),
      {$set: {leaseOwner: owner, leaseUntil: new Date(Date.now() + 120000)}}, {returnDocument: 'after'});
      need(locked, 'Há um relatório sendo enviado ou consultado. Aguarde a operação terminar e tente excluir novamente.',
        409, 'GENERATION_BUSY');
      held.push(id);
    }
    return await action();
  } finally {
    if (held.length) await jobs.updateMany(scope({_id: {$in: held}, leaseOwner: owner}), {$unset: {leaseOwner: '', leaseUntil: ''}});
  }
}

async function purgeGenerationReceipt(receipt: Doc, owner?: string) {
  const id = receipt.target, jobIds: string[] = receipt.jobIds;
  need(Array.isArray(jobIds) && jobIds.every(value => typeof value === 'string' && UUID.test(value)),
    'Registro da exclusão inconsistente.', 409, 'GENERATION_INCONSISTENT');
  // Repair reservations before any purge. Failed requests cannot restart writers.
  await reserveDeletedLookups(id, jobIds, receipt.actor, receipt.createdAt);
  const c = await generations();
  if (owner) {
    const removed = await c.deleteOne(scope({_id: id, leaseOwner: owner}));
    need(removed.deletedCount === 1, 'Geração ocupada. Tente excluir novamente.', 409, 'GENERATION_BUSY');
  } else {
    need(!await c.findOne(scope({_id: id})), 'Geração ocupada. Tente excluir novamente.', 409, 'GENERATION_BUSY');
  }
  // The receipt retains only owned IDs, so interrupted purges can safely resume.
  if (jobIds.length) {
    // Headers remain in the control database until every destination is purged.
    // Resolve them directly: deletion receipts intentionally make getJob reject.
    const jobs=await(await collection('lookupJobs')).find(scope({_id:{$in:jobIds},generationId:id})).toArray();
    const destinations=new Set(await Promise.all(jobs.map(job=>jobDatabase(job))));
    for(const db of destinations){
      for (const name of ['lookupStage', 'purchaseLines', 'lookupItems']) {
        await db.collection(name).deleteMany(scope({jobId: {$in: jobIds}}));
      }
    }
    await (await collection('documentDifalEstimates')).deleteMany(scope({'value.jobId': {$in: jobIds}}));
    await (await collection('chunks')).deleteMany(scope({_id: {$regex: '^lookup:(?:' + jobIds.join('|') + '):'}}));
    await (await collection('lookupJobs')).deleteMany(scope({_id: {$in: jobIds}, generationId: id}));
  }
  return {deleted: true, id};
}

/** Delete one generation and its exclusively owned reports, never saved simulations. */
export async function deleteGeneration(actor: LookupActor, value: string) {
  write(actor);
  const id = uuid(value), prior = await generationDeletion(id);
  if (prior) {
    const resume = (owner?: string) => withDeletionJobs(id, prior.jobIds, () => purgeGenerationReceipt(prior, owner));
    if (await (await generations()).findOne(scope({_id: id}))) {
      return withGenerationLease(id, async (_generation, owner) => resume(owner), true);
    }
    return resume();
  }
  return withGeneration(id, async (generation, owner) => {
    const jobs = await collection('lookupJobs');
    const owned = await jobs.find(scope({generationId: id})).project({_id: 1, mode: 1, clientId: 1}).toArray();
    const clients = new Set(generation.companies.map((company: GenerationCompany) => company.clientId));
    need(owned.every(job => clients.has(job.clientId) && [PURCHASE_MODE, SALES_MODE].includes(job.mode)),
      'Geração com relatórios inconsistentes. A exclusão foi bloqueada.', 409, 'GENERATION_INCONSISTENT');
    const linked = generation.companies.flatMap((company: GenerationCompany) => [...company.purchaseJobIds, ...company.salesJobIds]);
    need(!await jobs.findOne(scope({_id: {$in: linked}, generationId: {$ne: id}})),
      'Geração com relatório de outra origem. A exclusão foi bloqueada.', 409, 'GENERATION_INCONSISTENT');
    const jobIds = owned.map(job => job._id).sort();
    return withDeletionJobs(id, jobIds, async () => {
      // Hide only after all leases are held, avoiding a broken partially hydrated history.
      await (await generations()).updateOne(scope({_id: id, leaseOwner: owner}), {$set: {deletionStartedAt: new Date()}});
      try {
        const receipt = await reserveGenerationDeletion(id, jobIds, actor._id);
        return await purgeGenerationReceipt(receipt, owner);
      } catch (error) {
        // Without a durable receipt nothing was purged: restore the visible retry button.
        if (!await generationDeletion(id)) {
          await (await generations()).updateOne(scope({_id: id, leaseOwner: owner}), {$unset: {deletionStartedAt: ''}});
        }
        throw error;
      }
    });
  });
}

export async function attachGenerationPurchase(actor: LookupActor, id: string, input: any) {
  return attachGenerationReport(actor, id, input, 'PURCHASES');
}

export async function attachGenerationSale(actor: LookupActor, id: string, input: any) {
  return attachGenerationReport(actor, id, input, 'SALES');
}

async function attachGenerationReport(actor: LookupActor, id: string, input: any, type: ReportType) {
  write(actor);
  const clientId = uuid(input.clientId), importId = uuid(input.importId);
  need(input.type === undefined || input.type === type, 'Tipo de relatório diferente da rota selecionada.');
  const mode = type === 'PURCHASES' ? PURCHASE_MODE : SALES_MODE;
  const slot = type === 'PURCHASES' ? 'purchaseJobId' : 'salesJobId';
  const historySlot = type === 'PURCHASES' ? 'purchaseJobIds' : 'salesJobIds';
  const conflict = type === 'PURCHASES' ? 'GENERATION_PURCHASE_EXISTS' : 'GENERATION_SALES_EXISTS';
  const fileName = text(input.fileName, 200), expectedRows = integer(input.expectedRows, 1, FISCAL_MAX_ROWS), issuerUf = normalizeUf(input.issuerUf),
    expectedPayloadBytes=validateExpectedPayloadBytes(input.expectedPayloadBytes);
  return withGeneration(id, async (generation, owner) => {
    const company = generation.companies.find((item: GenerationCompany) => item.clientId === clientId) as GenerationCompany | undefined;
    need(company, 'Esta empresa não pertence à geração.', 409, 'GENERATION_CLIENT');
    const jobs = await collection('lookupJobs');
    if (company[slot]) {
      const current = await jobs.findOne(scope({_id: company[slot]}));
      need(current && current.clientId === clientId && current.generationId === id && current.mode === mode,
        'Vínculo do relatório inconsistente.', 409, 'GENERATION_INCONSISTENT');
      if (current._id === importId) {
        need(current.fileName === fileName && current.expectedRows === expectedRows && (input.issuerUf === undefined || (current.issuerUf || '') === issuerUf),
          'O arquivo, a UF do estabelecimento e a quantidade de linhas devem corresponder ao relatório já vinculado.', 409, conflict);
        return {generation: await getGeneration(id), job: current};
      }
      if (current._id !== importId) need(['CANCELLED', 'INVALID'].includes(current.status),
        'Esta empresa já tem um relatório. Retome o existente ou cancele a importação antes de reenviar.', 409, conflict);
    }
    need(!company[historySlot].includes(importId) || company[slot] === importId,
      'Este identificador pertence a um relatório anterior. Inicie uma nova importação.', 409, conflict);
    const lookupInput = {clientId, importId, fileName, expectedRows, expectedUniqueCnpjs:input.expectedUniqueCnpjs, ...(input.issuerUf !== undefined ? {issuerUf} : {}),
      ...(expectedPayloadBytes===undefined?{}:{expectedPayloadBytes})};
    let job: Doc;
    try { job = await createLookup(actor, lookupInput, mode); }
    catch (error: any) {
      if (error.code !== 11000) throw error;
      // A simultaneous request may have inserted the same ID. Revalidate ownership and metadata.
      job = await createLookup(actor, lookupInput, mode);
    }
    const bound = await jobs.updateOne(scope({_id: importId, clientId, mode,
      $or: [{generationId: {$exists: false}}, {generationId: id}]}), {$set: {generationId: id}});
    need(bound.matchedCount === 1, 'O relatório já está vinculado a outra geração.', 409, conflict);
    if (company[slot] !== importId) {
      const updated = await (await generations()).updateOne(scope({_id: id, leaseOwner: owner, leaseUntil: {$gt: new Date()}, 'companies.clientId': clientId}),
        {$set: {[`companies.$.${slot}`]: importId, requiredReports: REPORT_TYPES.filter(report => report === type || generation.requiredReports.includes(report)),
          updatedAt: new Date()}, $addToSet: {[`companies.$.${historySlot}`]: importId}});
      need(updated.matchedCount === 1, 'Geração ocupada. Repita o envio para recuperar o vínculo.', 409, 'GENERATION_BUSY');
      await audit(actor._id, `generation.${type === 'PURCHASES' ? 'purchase' : 'sales'}.attach`, id);
    }
    return {generation: await getGeneration(id), job: {...job, generationId: id}};
  });
}
