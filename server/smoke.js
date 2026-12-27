/**
 * Post-deploy check of a running server, as a real client sees it. No dependencies beyond `ws`.
 *
 *   npm run smoke                          production
 *   npm run smoke -- ws://localhost:8085   anywhere else
 *
 * It joins the Global Room for a few seconds, so anyone there briefly sees one more dot. It sends a
 * pulse only when nobody else is in the room, so it never taps a real person.
 */
const WebSocket = require('ws');
const { UNKNOWN_ANCHORS, UNKNOWN_SPREAD_DEG } = require('./countries');

const PRODUCTION_URL = 'wss://api.breathbro.app';
/** An idle Render instance takes about 12 s to wake, sometimes longer. */
const WAKE_TIMEOUT_MS = 60_000;
const REPLY_TIMEOUT_MS = 10_000;

/** True when a dot sits in one of the open-ocean areas used for an unknown country. */
function isUnknownCountryPoint({ lat, lon }) {
  return UNKNOWN_ANCHORS.some(([aLat, aLon]) => {
    const dLat = lat - aLat;
    const dLon = (lon - aLon) * Math.cos((aLat * Math.PI) / 180);
    return Math.hypot(dLat, dLon) <= UNKNOWN_SPREAD_DEG + 0.1;
  });
}

/** Open a socket, then hand back a function that waits for the next message of a type. */
function join(url, headers) {
  const ws = new WebSocket(url, { headers, handshakeTimeout: REPLY_TIMEOUT_MS });
  const messages = [];
  let notify = () => {};
  ws.on('message', (data) => {
    messages.push(JSON.parse(data.toString()));
    notify();
  });
  const failed = new Promise((_, reject) => {
    ws.on('error', reject);
    ws.on('close', (code) => reject(new Error(`socket closed (${code})`)));
  });
  failed.catch(() => {});
  const next = (type) => {
    let timer;
    const found = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`no "${type}" message`)), REPLY_TIMEOUT_MS);
      notify = () => {
        const i = messages.findIndex((m) => m.type === type);
        if (i >= 0) resolve(messages.splice(i, 1)[0]);
      };
      notify();
    });
    return Promise.race([found, failed]).finally(() => clearTimeout(timer));
  };
  return { ws, next };
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

/**
 * @param {string} baseUrl  ws:// or wss:// origin
 * @param {{ headers?: object, log?: (line: string) => void }} [options]
 * @returns {Promise<boolean>} true when every check passed
 */
async function runSmoke(baseUrl, { headers, log = console.log } = {}) {
  const wsBase = baseUrl.replace(/\/+$/, '');
  const httpBase = wsBase.replace(/^ws/, 'http');
  let ok = true;
  const step = async (name, run) => {
    const startedAt = Date.now();
    try {
      const note = await run();
      log(`PASS  ${name} (${Date.now() - startedAt} ms)${note ? `: ${note}` : ''}`);
      return true;
    } catch (err) {
      ok = false;
      log(`FAIL  ${name}: ${err.message}`);
      return false;
    }
  };
  const get = (path, timeoutMs) => fetch(httpBase + path, { signal: AbortSignal.timeout(timeoutMs) });

  log(`Checking ${wsBase}`);
  const awake = await step('health', async () => {
    const res = await get('/health', WAKE_TIMEOUT_MS);
    check(res.ok, `HTTP ${res.status}`);
  });
  if (!awake) return false;

  await step('room counts (used by app 3.0.0)', async () => {
    const res = await get('/api/rooms', REPLY_TIMEOUT_MS);
    check(res.ok, `HTTP ${res.status}`);
    const body = await res.json();
    check(typeof body.rooms?.deep === 'number', 'unexpected body');
  });

  const { ws, next } = join(`${wsBase}/global`, headers);
  try {
    let snapshot;
    await step('join the Global Room', async () => {
      snapshot = await next('snapshot');
      check(snapshot.participants.some((p) => p.id === snapshot.selfId), 'own dot missing');
      return `${snapshot.participants.length} here`;
    });
    if (snapshot) {
      await step('country', async () => {
        const self = snapshot.participants.find((p) => p.id === snapshot.selfId);
        check(self && !isUnknownCountryPoint(self), 'dot is in the ocean: no CF-IPCountry header?');
      });
      if (snapshot.participants.length === 1) {
        await step('pulse', async () => {
          ws.send(JSON.stringify({ type: 'pulse' }));
          const pulse = await next('pulse');
          check(pulse.id === snapshot.selfId, 'echo came from someone else');
        });
      } else {
        log('SKIP  pulse: other people are in the room');
      }
    }
  } finally {
    ws.terminate();
  }
  log(ok ? 'All checks passed.' : 'Some checks failed.');
  return ok;
}

if (require.main === module) {
  runSmoke(process.argv[2] || PRODUCTION_URL).then((ok) => {
    process.exitCode = ok ? 0 : 1;
  });
}

module.exports = { isUnknownCountryPoint, runSmoke };
