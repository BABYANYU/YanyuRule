import {appendFile} from 'node:fs/promises';
import {CLIENTS} from '../site/clients.mjs';

const source = 'https://magicrule.pages.dev/data';
async function readJSON(path) {
  const response = await fetch(source + path, {
    headers: {Accept: 'application/json'},
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw Error(path + ' HTTP ' + response.status);
  return response.json();
}
const {clients} = await readJSON('/meta/clients.json');
if (!Array.isArray(clients) || !clients.length || clients.some(c => typeof c?.name !== 'string')) {
  throw Error('Invalid upstream client directory');
}
const available = new Set(clients.map(c => c.name));
const missing = CLIENTS.filter(client => !available.has(client));
if (missing.length) {
  const message = '上游目录缺少 ' + missing.join('、') + '。本次跳过发布，保留上次成功的数据和同步时间。';
  console.log('::warning::' + message);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, message + '\n');
} else {
  for (const client of CLIENTS) {
    const {rules} = await readJSON('/index/' + client + '.json');
    if (!Array.isArray(rules) || !rules.length) throw Error('Empty index for ' + client);
    const ids = new Set();
    for (const rule of rules) {
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(rule?.id) || !rule.name || !rule.manifest || ids.has(rule.id)) {
        throw Error('Invalid upstream entry for ' + client + ': ' + JSON.stringify({id:rule?.id,name:rule?.name,keys:Object.keys(rule??{}),duplicate:ids.has(rule?.id)}).slice(0,600));
      }
      ids.add(rule.id);
    }
  }
}
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, 'ready=' + !missing.length + '\n');
