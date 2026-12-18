'use strict';
// A stand-in for `codeburn` in tests (CC_CODEBURN). Logs every call's argv to $FAKE_CB_LOG, then by $FAKE_CB_MODE:
//   ok (default) prints the file $FAKE_CB_JSON | bad: not JSON | fail: exit 2 | hang: never ends | big: endless output
const fs = require('fs');
if (process.env.FAKE_CB_LOG) fs.appendFileSync(process.env.FAKE_CB_LOG, `${JSON.stringify(process.argv.slice(2))}\n`);
if (process.argv.includes('--apply')) { console.error('--apply must never be used'); process.exit(99); }
const mode = process.env.FAKE_CB_MODE || 'ok';
if (mode === 'hang' || mode === 'big') setTimeout(() => process.exit(0), 20000); // never an orphan if the test forgets to kill it
if (mode === 'bad') { console.log('this is {not json'); process.exit(0); }
if (mode === 'fail') { console.error('boom'); process.exit(2); }
if (mode === 'hang') setInterval(() => {}, 1000);
else if (mode === 'big') { const chunk = 'x'.repeat(65536); const t = setInterval(() => process.stdout.write(chunk), 1); }
else process.stdout.write(process.env.FAKE_CB_JSON ? fs.readFileSync(process.env.FAKE_CB_JSON, 'utf8') : '{"findings":[]}');
