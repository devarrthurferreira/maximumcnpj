import {collection,scope,closeDatabase} from '../src/store.ts';
import {cleanupSavedVersions,previewSavedVersions} from '../src/simulation-retention-admin.ts';

try{
  const administrator=await(await collection('users')).findOne(scope({role:'admin',active:true}),{projection:{_id:1,role:1,name:1,email:1}});
  if(!administrator)throw new Error('Nenhum administrador ativo neste workspace.');
  const preview=await previewSavedVersions(administrator as any);
  if(!process.argv.includes('--apply')){
    console.log(JSON.stringify({mode:'PREVIEW',...preview,preservedRevisions:await(await collection('analysisRevisions')).countDocuments(scope()),
      apply:'npm run cleanup:versions -- --apply'}));
  }else{
    const result=await cleanupSavedVersions(administrator as any,{confirmed:true,token:preview.token});
    console.log(JSON.stringify(result));if(result.failed.length)process.exitCode=1;
  }
}catch(error:any){console.error(error?.code||'RETENTION_FAILED');process.exitCode=1;}
finally{await closeDatabase();}
