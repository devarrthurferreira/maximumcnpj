import test from 'node:test';
import assert from 'node:assert/strict';
import {DRE_FUNCTION_SECONDS,DRE_REQUEST_MS,DRE_LEASE_MS,requestTimeoutMs} from '../public/dre-request-timing.js';
import { readFileSync, existsSync } from 'node:fs';
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const config = JSON.parse(read('vercel.json'));
const pkg = JSON.parse(read('package.json'));
test('OCR recebe orçamento próprio sem ampliar as demais funções',()=>{
 assert.equal(config.functions['api/simples.py'].maxDuration,300);
 assert.equal(config.functions['api/index.ts'].maxDuration,300);
 assert.equal(config.functions['api/reports.py'].maxDuration,300);
 assert.match(read('api/simples.py'),/convert_statement_pdf\(content, section_only=True, timeout_seconds=180\)/);
});
test('Vercel usa Other e saída estática',()=>{assert.equal(config.framework,null);assert.equal(config.outputDirectory,'public');assert.equal(config.buildCommand,'npm run build');assert.equal(pkg.engines.node,'>=22.16.0 <23');assert.equal(config.builds,undefined);});
test('Build instala o lockfile com as ferramentas de desenvolvimento mesmo em produção', () => {
  assert.equal(config.installCommand, 'npm ci --include=dev');
  const lock = JSON.parse(read('package-lock.json'));
  assert.deepEqual(lock.packages[''].dependencies, pkg.dependencies);
  assert.deepEqual(lock.packages[''].devDependencies, pkg.devDependencies);
  assert.equal(lock.packages['node_modules/typescript'].version, pkg.devDependencies.typescript);
  assert.equal(lock.packages['node_modules/typescript'].dev, true);
});
test('DRE e OCR têm rotas dedicadas antes da função Node principal',()=>{
 assert.deepEqual(Object.keys(config.functions),['api/index.ts','api/dre.ts','api/reports.py','api/simples.py']);
 assert.deepEqual(config.rewrites,[
   {source:'/api/reports',destination:'/api/reports'},{source:'/api/simples',destination:'/api/simples'},
   {source:'/api/v4/analyses/:id([a-f0-9-]{36})',destination:'/api/dre'},
   {source:'/api/v4/analyses/:id([a-f0-9-]{36})/:operation(generate|prepare-dre|fiscal)',destination:'/api/dre'},
   {source:'/api/v4/analyses/:id([a-f0-9-]{36})/fiscal/import',destination:'/api/dre'},
   {source:'/api/v4/analyses/outgoing-difal/:operation(check|generate)',destination:'/api/dre'},
   {source:'/api/v4/analyses/cleanup-versions',destination:'/api/dre'},
   {source:'/api/v4/simulations',destination:'/api/dre'},
   {source:'/api/v4/simulations/:id([a-f0-9-]{36})/refresh',destination:'/api/dre'},
   {source:'/api/v4/simulations/reprocess',destination:'/api/dre'},
   {source:'/api/:path*',destination:'/api'}]);
 assert.equal(read('api/dre.ts'),read('api/index.ts'));
 assert.match(read('api/index.ts'),/from ['"]\.\.\/src\/server\.ts['"]/);assert.doesNotMatch(read('api/index.ts'),/public\/|document\.|window\./);assert.match(read('api/reports.py'),/authenticate/);assert.match(read('api/simples.py'),/authenticate/);const pyproject=read('pyproject.toml');assert.match(pyproject,/opencv-python-headless==5\.0\.0\.93/);assert.match(pyproject,/exclude-dependencies\s*=\s*\["opencv-python"\]/);assert.equal(existsSync(new URL('../requirements.txt',import.meta.url)),false);assert.match(read('public/reports.html'),/reports-ui\.js/);});
test('HTML novo e legado são scripts de navegador; favicon estático',()=>{assert.match(read('public/index.html'),/<script type="module" src="\/lookup-ui\.js(?:\?v=[\d.]+)?"><\/script>/);assert.match(read('public/legacy.html'),/<script type="module" src="\/app\.js"><\/script>/);assert.match(read('public/index.html'),/href="\/favicon\.svg"/);assert.deepEqual(config.redirects,[{source:'/favicon.ico',destination:'/favicon.svg',permanent:false}]);});
test('Headers protegem HTML e API não é cacheada',()=>{const h=new Map(config.headers.find(v=>v.source==='/(.*)').headers.map(v=>[v.key,v.value]));assert.equal(h.get('X-Maximum-Deployment'),'static-api-v1');assert.match(h.get('Content-Security-Policy'),/script-src 'self'/);assert.match(h.get('Content-Security-Policy'),/frame-ancestors 'none'/);assert.ok(config.headers.find(v=>v.source==='/api/:path*').headers.some(v=>v.key==='Cache-Control'&&v.value==='no-store'));});
test('Versão e diagnóstico sem dependências Google',()=>{assert.ok(read('src/domain.ts').includes(`VERSION = '${pkg.version}'`));assert.equal(pkg.scripts['test:deployment'],'node --test tests/deployment.test.mjs');assert.equal(pkg.scripts.smoke,'node scripts/smoke-deployment.mjs');assert.equal(pkg.dependencies['google-auth-library'],undefined);assert.equal(pkg.dependencies['@vercel/blob'],'2.8.0');assert.match(read('scripts/assets.mjs'),/lookup-domain\.js/);assert.match(read('reporting/core.py'),new RegExp(`VERSION = '${pkg.version}'`));});
test('Smoke acompanha o domínio, a versão do package e limita tempo de rede',()=>{const smoke=read('scripts/smoke-auth.mjs');assert.match(smoke,/readFileSync\(new URL\('\.\.\/package\.json'/);assert.match(smoke,/version===expectedVersion/);assert.doesNotMatch(smoke,/version===['"]\d+\.\d+\.\d+/);for(const script of [smoke,read('scripts/smoke-reports.mjs')]){assert.match(script,/process\.env\.SMOKE_ORIGIN/);assert.match(script,/https:\/\/maximumcnpj\.vercel\.app/);assert.match(script,/AbortSignal\.timeout\(10000\)/);assert.doesNotMatch(script,/maximum-cnpj\.vercel\.app/);}assert.match(read('.env.example'),/APP_ORIGIN=https:\/\/maximumcnpj\.vercel\.app/);});

test('OCR de imagem usa OpenCV headless no servidor',()=>{const py=read('pyproject.toml');assert.match(py,/rapidocr==3\.9\.2/);assert.match(py,/onnxruntime==1\.30\.0/);assert.match(py,/opencv-python-headless==5\.0\.0\.93/);assert.doesNotMatch(py,/dependencies\s*=\s*\[[^\]]*"opencv-python==/s);assert.match(read('reporting/pdf_ocr.py'),/from rapidocr import RapidOCR/);});

test('Extrato usa Blob privado sem expor token ao navegador',()=>{assert.match(read('src/blob-documents.ts'),/access: 'private'/);assert.match(read('src/blob-documents.ts'),/issueSignedToken/);assert.match(read('api/simples.py'),/simplesDocuments/);assert.match(read('.env.example'),/BLOB_READ_WRITE_TOKEN=/);assert.doesNotMatch(read('public/simulator-ui.js'),/BLOB_READ_WRITE_TOKEN/);});

test('a emissão e o recálculo têm prazo compatível com a hospedagem e as travas',()=>{
  assert.equal(config.functions['api/dre.ts'].maxDuration,DRE_FUNCTION_SECONDS);
  assert.ok(DRE_LEASE_MS>DRE_FUNCTION_SECONDS*1000 && DRE_REQUEST_MS>DRE_FUNCTION_SECONDS*1000);
  const id='12345678-1234-1234-1234-123456789abc', analysis='/api/v4/analyses/'+id;
  for (const [path,method] of [[analysis,'GET'],[analysis+'?includeSource=1','GET'],
    [analysis+'/generate?summary=1','POST'],[analysis+'/prepare-dre','POST'],
    [analysis+'/fiscal?summary=1','PATCH'],[analysis+'/fiscal/import','POST'],
    ['/api/v4/analyses/cleanup-versions','POST'],['/api/v4/simulations','POST'],
    ['/api/v4/simulations/'+id+'/refresh','POST'],['/api/v4/simulations/reprocess','POST']]) {
    assert.equal(requestTimeoutMs(path,method),DRE_REQUEST_MS);
  }
  for (const [path,method] of [[analysis+'?summary=1','GET'],[analysis+'/versions','GET'],[analysis,'DELETE'],
    [analysis+'/accounting','PATCH'],['/api/v4/simulations/reprocess','GET']]) {
    assert.equal(requestTimeoutMs(path,method),55_000);
  }
});
