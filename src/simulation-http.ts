import { deleteSimulation, getSimulation, simulationHistory } from './simulation-history.ts';
import {createLegacySimulation} from './analysis-store.ts';
import { need, integer } from './security.ts';
import { rateLimit, workspace, collection, scope } from './store.ts';
import type { LookupActor } from './lookup-db.ts';
import {reprocessSimulations, simulationReprocessingStatus, refreshSimulation} from './simulation-reprocessing.ts';

export async function routeSimulations(actor: LookupActor, method: string, url: URL, input: unknown) {
  const path = url.pathname.replace('/api/v4/simulations', '');
  if (method === 'GET') await rateLimit(`simulation-read:${workspace()}:${actor._id}`, 120, 1);
  if (path === '/reprocess' && method === 'GET') return simulationReprocessingStatus(integer(url.searchParams.get('page') || 1,1,100000));
  if (path === '/reprocess' && method === 'POST') return reprocessSimulations(actor,input);
  if (!path && method === 'GET') return simulationHistory(integer(url.searchParams.get('page') || 1, 1, 100000), {
    clientId: url.searchParams.get('clientId') || undefined,
    search: url.searchParams.get('search') || undefined,
    year: url.searchParams.get('year') || undefined
  });
  if (!path && method === 'POST') return createLegacySimulation(actor, input);
  const refresh = path.match(/^\/([a-f0-9-]{36})\/refresh$/);
  if (refresh && method === 'POST') {
    await rateLimit(`simulation-refresh:${workspace()}:${actor._id}`,30,1);
    return refreshSimulation(actor,refresh[1],input);
  }
  const match = path.match(/^\/([a-f0-9-]{36})$/);
  if (match && method === 'GET') {
    const saved=await getSimulation(match[1]);
    // An older link still uses the existing refresh/fallback flow. Never recalculate on GET.
    if(url.searchParams.get('current')==='1'&&saved.analysisId&&
      await (await collection('analyses')).findOne(scope({_id:saved.analysisId,clientId:saved.clientId,
        activated:true,deletionStartedAt:{$exists:false},'currentSimulation.id':saved._id}),{projection:{_id:1}}))
      return {...saved,verifiedPublicationId:saved._id};
    return saved;
  }
  if (match && method === 'DELETE') return deleteSimulation(actor, match[1]);
  need(false, 'Rota de simulação não encontrada.', 404, 'NOT_FOUND');
}
