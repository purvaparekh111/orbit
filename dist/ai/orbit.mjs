import {createKnowledgeBase} from './orbit-core.mjs';
import {corpus} from './corpus.mjs';
import {byId as $, element, readStored, row} from './ui.mjs';

const storageKey = 'orbit-demo-sources-v1';
const stored = readStored(storageKey, []);
const saved = Array.isArray(stored) ? stored.filter(entry => Array.isArray(entry) && typeof entry[1]?.id === 'string' && typeof entry[1]?.text === 'string') : [];
let knowledge = createKnowledgeBase([...corpus.filter(doc => !saved.some(([, source]) => source.id === doc.id)), ...saved.map(([, doc]) => doc)]);
const conversation = [];
const server = location.pathname === '/orbit.html' && new URLSearchParams(location.search).get('mode') === 'server';
let busy = false;
const auth = () => ({role: $('role').value, id: 'demo-' + $('role').value});
const department = () => $('department').value;

async function request(path, body) {
  const response = await fetch('/api/orbit/' + path, body === undefined ? {} : {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'Workspace request failed.');
  return data;
}
async function refresh() {
  const data = server ? await request('sources?department=' + encodeURIComponent(department())) : {sources: knowledge.list(auth(), department()), revision: knowledge.revision()};
  $('source-list').replaceChildren(...data.sources.map(doc => row(doc.title + ' · v' + doc.version, doc.department + ' · ' + doc.chunks + ' passages · ' + doc.id)));
  $('index-state').replaceChildren(element('span', data.sources.length + ' visible sources'), element('span', 'Index revision ' + data.revision));
}
function clear() {
  conversation.length = 0;
  $('ask-state').hidden = true;
  $('conversation').replaceChildren();
  $('trace').replaceChildren();
}
async function exclusive(task, errorTarget = 'ingest-state') {
  if (busy) return;
  busy = true;
  const controls = [...document.querySelectorAll('#ask button,#ingest-form button,#role,#department,[data-query],#clear-chat')];
  controls.forEach(control => { control.disabled = true; });
  try { await task(); } catch (error) { $(errorTarget).hidden = false; $(errorTarget).textContent = error.message; }
  finally { controls.forEach(control => { control.disabled = false; }); busy = false; }
}
async function ask(question) {
  const lastSupported = conversation.findLast(turn => turn.result.evidence.length);
  const previous = lastSupported ? lastSupported.question + ' ' + lastSupported.result.evidence[0].title : '';
  $('ask-state').hidden = true;
  const input = {question, department: department(), previous, previousDocument: lastSupported?.result.evidence[0].id};
  const result = server ? await request('ask', input) : knowledge.ask(auth(), input);
  conversation.push({question, result});
  if (conversation.length > 20) conversation.shift();
  const turn = element('section', undefined, 'result-row');
  turn.append(element('h3', question));
  if (!result.evidence.length) turn.append(element('p', 'I couldn’t find sufficient evidence in the accessible documents.'));
  for (const [i, passage] of result.evidence.entries()) {
    const details = element('details');
    details.append(element('summary', '[' + (i + 1) + '] ' + passage.title + ' · v' + passage.version),
      element('p', passage.department + ' · characters ' + passage.start + '–' + passage.end));
    turn.append(element('p', passage.text + ' [' + (i + 1) + ']'), details);
  }
  $('conversation').prepend(turn);
  if ($('conversation').children.length > 20) $('conversation').lastElementChild.remove();
  $('trace').replaceChildren(...[
    result.status === 'cited' ? 'Evidence found' : 'Abstained', result.traces.eligibleChunks + ' eligible chunks',
    result.traces.candidates + ' candidates', result.traces.ms.toFixed(2) + ' ms',
    result.usedMemory ? 'Follow-up context applied' : 'Standalone question'
  ].map(text => element('span', text)));
}
$('ask').onsubmit = event => { event.preventDefault(); exclusive(() => ask($('question').value.trim()), 'ask-state'); };
for (const button of document.querySelectorAll('[data-query]')) button.onclick = () => {
  $('question').value = button.dataset.query;
  exclusive(() => ask(button.dataset.query), 'ask-state');
};
for (const id of ['role', 'department']) $(id).onchange = () => { clear(); exclusive(refresh); };
$('clear-chat').onclick = clear;
$('doc-file').onchange = async () => {
  const file = $('doc-file').files[0];
  if (!file) return;
  if (file.size > 24000) { $('ingest-state').textContent = 'File exceeds the upload limit.'; return; }
  try {
    const text = await file.text();
    if (text.length > 6000 || text.includes('\0')) throw Error('Choose a plain-text file with at most 6,000 characters.');
    $('doc-text').value = text;
    if (!$('doc-title').value) $('doc-title').value = file.name.slice(0, 100);
  } catch (error) { $('ingest-state').textContent = error.message; }
};
$('ingest-form').onsubmit = event => {
  event.preventDefault();
  exclusive(async () => {
    const input = {id: $('doc-id').value, title: $('doc-title').value, text: $('doc-text').value, department: $('doc-department').value, role: $('doc-role').value};
    const result = server ? await request('ingest', input) : knowledge.ingest(auth(), input);
    $('ingest-state').textContent = result.status + ' · version ' + result.version + ' · ' + result.chunksChanged + ' changed or removed passages';
    if (!server) {
      try { localStorage.setItem(storageKey, JSON.stringify(knowledge.export().filter(([, doc]) => doc.owner))); }
      catch { $('ingest-state').textContent += ' · browser storage unavailable.'; }
    }
    if (result.status !== 'unchanged') clear();
    await refresh();
  });
};
if (server) {
  $('role-field').hidden = true;
  $('orbit-mode').textContent = 'Authenticated workspace · access enforced by the local server.';
}
exclusive(refresh);
