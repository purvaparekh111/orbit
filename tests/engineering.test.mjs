import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {corpus, judgments} from '../dist/ai/corpus.mjs';
import {benchmark, chunkDocuments, cosine, createIndex, project3D} from '../dist/ai/retrieval.mjs';
import {createKnowledgeBase} from '../dist/ai/orbit-core.mjs';
import {buildOrbitServer} from '../server/orbit.mjs';

const staff = {id:'staff', tenant:'alpha', role:'staff'};
const admin = {id:'admin', tenant:'alpha', role:'admin'};
const doc = {id:'private-policy', title:'Cerulean approvals', department:'Finance', role:'admin',
  text:'Cerulean approval requires two signatures. Requests close on Friday.'};
test('Orbit applies role and tenant scope before indexing or returning sources', () => {
  const workspace = createKnowledgeBase();
  assert.equal(workspace.ask(staff, {question:'What is the database snapshot retention?'}).status, 'abstained');
  assert.match(workspace.ask(admin, {question:'What is the database snapshot retention?'}).evidence[0].text, /45 days/);
  assert.equal(workspace.ask(admin, {question:'What is the database snapshot retention?',department:'Finance'}).status, 'abstained');
  assert.throws(() => workspace.ingest(staff, doc), /administrator/);
  workspace.ingest(admin, doc);
  assert.ok(workspace.list(admin).some(record => record.id === doc.id));
  assert.ok(!workspace.list(staff).some(record => record.id === doc.id));
  assert.ok(!workspace.list({...admin,tenant:'beta'}).some(record => record.id === doc.id));
});

test('Orbit reuses unchanged versions and removes stale active evidence on update', () => {
  const workspace = createKnowledgeBase();
  assert.deepEqual(workspace.ingest(admin, doc), {status:'created',version:1,chunksChanged:2});
  assert.deepEqual(workspace.ingest(admin, doc), {status:'unchanged',version:1,chunksChanged:0});
  const updated = {...doc,text:'Cerulean approval requires four signatures.'};
  assert.deepEqual(workspace.ingest(admin, updated), {status:'updated',version:2,chunksChanged:2});
  const result = workspace.ask(admin, {question:'How many signatures does Cerulean approval require?'});
  assert.ok(result.evidence.length > 0);
  assert.ok(result.evidence.every(item => item.version === 2 && !item.text.includes('two')));
  assert.equal(workspace.ask(admin, {question:'And what about it?',previous:doc.title}).usedMemory, true);
});

test('Orbit HTTP rejects unauthenticated and cross-origin requests and persists tenant-local data', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'orbit-release-'));
  const path = join(temp, 'test.sqlite');
  const password = 'fixture-123456789-an';
  const users = {alice:{tenant:'alpha',role:'admin',password}, bob:{tenant:'alpha',role:'staff',password}, carol:{tenant:'beta',role:'admin',password}};
  const call = (port, route, user, data, headers = {}) => fetch('http://127.0.0.1:' + port + '/api/orbit/' + route, {
    method:data ? 'POST' : 'GET', headers:{...(user ? {authorization:'Basic ' + Buffer.from(user + ':' + password).toString('base64')} : {}),
      ...(data ? {'content-type':'application/json'} : {}), ...headers}, ...(data ? {body:JSON.stringify(data)} : {})
  });
  let server;
  async function start() {
    server = buildOrbitServer({path, users}).listen(0,'127.0.0.1');
    await once(server,'listening');
    return server.address().port;
  }
  try {
    let port = await start();
    assert.equal((await call(port,'sources')).status, 401);
    assert.equal((await call(port,'ingest','alice',doc,{'sec-fetch-site':'cross-site'})).status, 403);
    assert.equal((await call(port,'ingest','alice',doc)).status, 200);
    await new Promise(resolve => server.close(resolve));
    port = await start();
    for (const [user, allowed] of [['alice',true],['bob',false],['carol',false]]) {
      const response = await call(port,'sources',user);
      const body = await response.json();
      assert.equal(body.sources.some(item => item.id === doc.id), allowed);
    }
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(temp,{recursive:true,force:true});
  }
});

test('Orbit refuses seed ID collisions and rechecks scoped follow-up evidence', () => {
  const kb = createKnowledgeBase();
  assert.throws(() => kb.ingest(admin, {...doc, id:'retention'}), /built-in sources/);
  const successful = kb.ask(admin, {question:'What is the database snapshot retention?'});
  assert.equal(successful.evidence[0].id, 'retention');
  const followup = {question:'And what about it?', previousDocument:'retention'};
  assert.equal(kb.ask(admin, followup).evidence[0].id, 'retention');
  assert.equal(kb.ask(staff, followup).status, 'abstained');
  assert.equal(kb.ask(admin, {...followup, question:'What about satellite fuel?' }).status, 'abstained');
});
