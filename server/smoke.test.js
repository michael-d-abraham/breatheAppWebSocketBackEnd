const test = require('node:test');
const assert = require('node:assert/strict');
const { server } = require('./index');
const { pointForCountry } = require('./countries');
const { isUnknownCountryPoint, runSmoke } = require('./smoke');

let base;

test.before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `ws://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

test('tells unknown-country points from real countries', () => {
  for (let i = 0; i < 300; i += 1) {
    assert.equal(isUnknownCountryPoint(pointForCountry('XX')), true);
    for (const code of ['US', 'BR', 'IN', 'AU', 'ZA']) {
      assert.equal(isUnknownCountryPoint(pointForCountry(code)), false, code);
    }
  }
});

test('passes against a healthy server', async () => {
  const lines = [];
  const ok = await runSmoke(base, { headers: { 'cf-ipcountry': 'US' }, log: (l) => lines.push(l) });
  assert.equal(ok, true, lines.join('\n'));
});

test('fails when the country header does not arrive', async () => {
  const lines = [];
  assert.equal(await runSmoke(base, { log: (l) => lines.push(l) }), false);
  assert.ok(lines.some((l) => l.startsWith('FAIL  country')), lines.join('\n'));
});
