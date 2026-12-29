// Stands in for Codex in the tests: the same commands and app-server messages.
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2);
const marker = path.join(process.env.CODEX_HOME, 'signed-out');
if (args[0] === '--version') { console.log('codex-cli 9.9.9'); process.exit(0); }
if (args[0] === 'login' && args[1] === 'status') process.exit(fs.existsSync(marker) ? 1 : 0);
// Signing in: waits while a "stall" file is there, and fails on a "refuse" one.
if (args[0] === 'login') {
  process.stderr.write('If your browser did not open, visit:\n\nhttps://auth.example.com/go?x=1\n');
  const has = (name) => fs.existsSync(path.join(process.env.CODEX_HOME, name));
  return setInterval(() => {
    if (has('refuse')) { process.stderr.write('Error: the port is busy\n'); process.exit(1); }
    if (!has('stall')) { fs.rmSync(marker, { force: true }); process.exit(0); }
  }, 200);
}
const out = (row) => process.stdout.write(JSON.stringify(row) + '\n');
const note = (method, params) => out({ method, params: { threadId: 't-1', turnId: 'u-1', ...params } });
const thread = { id: 't-1', preview: 'Fix the total', cwd: process.env.CODEX_PROJECT, updatedAt: 1800000000, name: null, model: 'gpt-stand-in' };
const change = (status) => ({ type: 'fileChange', id: 'f1', status, changes: [{ path: 'made-by-codex.txt', kind: { type: 'update' }, diff: '@@ -1 +1,2 @@\n-old\n+new\n+more\n' }] });
let buffered = '', cwd = '';
process.stdin.on('data', (chunk) => {
  buffered += chunk;
  const lines = buffered.split('\n');
  buffered = lines.pop();
  for (const line of lines.filter(Boolean)) {
    const { id, method, params = {}, result } = JSON.parse(line);
    const reply = (value) => out({ id, result: value });
    if (!method) {
      const yes = result.decision === 'accept';
      if (yes) fs.writeFileSync(path.join(cwd, 'made-by-codex.txt'), 'new\nmore\n');
      note('item/completed', { item: change(yes ? 'completed' : 'declined') });
      note('turn/completed', { turn: { id: 'u-1', status: 'completed' } });
    } else if (method === 'initialize') reply({ userAgent: 'stand-in' });
    else if (method === 'thread/start' || method === 'thread/resume') { cwd = params.cwd; fs.writeFileSync(path.join(process.env.CODEX_HOME, 'thread.json'), JSON.stringify(params)); reply({ thread: { id: 't-1' }, model: 'gpt-stand-in' }); }
    else if (method === 'thread/backgroundTerminals/list') reply({ data: global.ended ? [] : [{ itemId: 'b1', processId: '7', command: 'npm run dev' }], nextCursor: null });
    else if (method === 'thread/backgroundTerminals/terminate') { global.ended = true; reply({ terminated: true }); }
    else if (method === 'thread/list') reply({ data: [thread] });
    else if (method === 'thread/read') reply({ thread: { turns: [{ items: [{ type: 'userMessage', id: 'm', content: [{ type: 'text', text: 'Fix the total' }] }, { type: 'agentMessage', id: 'a', text: 'Done.' }, change('completed')] }] } });
    else if (method === 'skills/list') reply({ data: [{ cwd: params.cwds[0], skills: [{ name: 'deploy', description: 'Ship it', path: '/skills/deploy', enabled: true }] }] });
    else if (method === 'model/list') reply({ data: [{ model: 'gpt-stand-in', displayName: 'GPT Stand-in' }] });
    else if (method === 'account/rateLimits/read') reply({ rateLimits: { planType: 'plus', primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1800000000 }, secondary: { usedPercent: 7, windowDurationMins: 10080, resetsAt: 1800000000 } } });
    else if (method === 'thread/compact/start') { reply({}); note('item/completed', { item: { type: 'contextCompaction', id: 'c' } }); note('turn/completed', { turn: { id: 'u-1', status: 'completed' } }); }
    else if (method === 'turn/start') {
      fs.writeFileSync(path.join(process.env.CODEX_HOME, 'turn.json'), JSON.stringify(params));
      reply({ turn: { id: 'u-1' } });
      note('item/started', { item: { type: 'reasoning', id: 'r', summary: [], content: [] } });
      note('item/reasoning/summaryTextDelta', { itemId: 'r', delta: 'Weighing it.' });
      note('item/agentMessage/delta', { itemId: 'a', delta: 'Working on it.' });
      note('item/started', { item: { type: 'commandExecution', id: 'x1', command: 'npm test', status: 'inProgress' } });
      note('item/commandExecution/outputDelta', { itemId: 'x1', delta: 'running tests' });
      if (params.input[0].text === 'wait') continue;
      note('item/completed', { item: { type: 'collabAgentToolCall', id: 'g', tool: 'spawnAgent', status: 'completed', prompt: 'Check the docs', receiverThreadIds: ['t-2'], agentsStates: { 't-2': { status: 'running' } } } });
      out({ method: 'item/started', params: { threadId: 't-2', item: { type: 'commandExecution', id: 'h1', command: 'ls docs', status: 'inProgress' } } });
      out({ method: 'turn/completed', params: { threadId: 't-2', turn: { status: 'completed' } } });
      note('item/completed', { item: { type: 'commandExecution', id: 'x1', command: 'npm test', status: 'completed', exitCode: 0, aggregatedOutput: 'ok', durationMs: 4200 } });
      note('item/started', { item: change('inProgress') });
      out({ id: 900, method: 'item/fileChange/requestApproval', params: { threadId: 't-1', turnId: 'u-1', itemId: 'f1' } });
    } else reply({});
  }
});
process.stdin.on('end', () => process.exit(0));
