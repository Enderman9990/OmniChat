// Stands in for Antigravity's agy in the tests: the same commands and events.
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2);
const marker = path.join(process.env.AGY_HOME, 'signed-out');
if (args[0] === '--version') { console.log('1.9.9'); process.exit(0); }
if (args[0] === 'login' && args[1] === '--status') process.exit(fs.existsSync(marker) ? 1 : 0);
if (args[0] === 'login') { fs.rmSync(marker, { force: true }); process.exit(0); }
if (args[0] === 'models') { console.log('Fetching available models...\ngemini-stand-in-medium\tGemini Stand-in (Medium)'); process.exit(0); }
if (args[0] === 'usage') { console.log(JSON.stringify({ plan: 'Pro', groups: [{ name: 'Gemini', limits: [{ limit: '5-hour', remaining_percent: 80 }] }] })); process.exit(0); }
if (args[0] === 'plugin') { console.log('[]'); process.exit(0); }
const out = (row) => process.stdout.write(JSON.stringify(row) + '\n');
let read = '';
process.stdin.on('data', (chunk) => { read += chunk; });
process.stdin.on('end', () => {
  const said = JSON.parse(read.trim()).message.content;
  fs.writeFileSync(path.join(process.env.AGY_HOME, 'run.json'), JSON.stringify({ args, said }));
  out({ event: 'init', conversation_id: 'conv-1', init: { cwd: process.cwd() } });
  const step = (step_index, more) => out({ event: 'step_update', step_update: { step_index, ...more } });
  fs.writeFileSync('made-by-agy.txt', 'one\ntwo\n');
  step(1, { state: 'DONE', step_type: 'tool', tool_info: { name: 'write_to_file', parameters: { TargetFile: 'made-by-agy.txt', CodeContent: 'one\ntwo\n' } } });
  step(2, { state: 'DONE', step_type: 'tool', tool_info: { name: 'run_command', parameters: { CommandLine: 'echo hi' }, output: 'hi' } });
  step(3, { state: 'ACTIVE', step_type: 'agent_response', text_delta: 'All ' });
  step(3, { state: 'ACTIVE', step_type: 'agent_response', text_delta: 'done.' });
  out({ event: 'result', result: { conversation_id: 'conv-1', status: 'SUCCESS', response: 'All done.' } });
});
