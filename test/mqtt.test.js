'use strict';

const test = require('node:test');
const assert = require('node:assert');
const DreameMqtt = require('../lib/DreameMqtt');

test('brokerFor parses host/port and rewrites the KR host', () => {
  assert.deepStrictEqual(DreameMqtt.brokerFor('10000.mt.eu.iot.dreame.tech:19973', 'eu'),
    { host: '10000.mt.eu.iot.dreame.tech', port: 19973 });
  assert.deepStrictEqual(DreameMqtt.brokerFor('10100.mt.kr.iot.dreame.tech:19973', 'kr'),
    { host: '10000.mt.kr.iot.dreame.tech', port: 19973 });
  // Only KR is rewritten
  assert.strictEqual(DreameMqtt.brokerFor('10100.mt.eu.iot.dreame.tech:19973', 'eu').host,
    '10100.mt.eu.iot.dreame.tech');
  assert.strictEqual(DreameMqtt.brokerFor('host.example', 'eu').port, 8883);
});

test('topicsFor uses the owner uid, the selected country and the KR->SG quirk', () => {
  const base = { did: '790067509', uid: 'LOGIN', model: 'dreame.vacuum.r2449a' };
  assert.deepStrictEqual(DreameMqtt.topicsFor({ ...base, masterUid: 'OWNER', country: 'eu', region: 'eu' }),
    ['/status/790067509/OWNER/dreame.vacuum.r2449a/eu/']);
  // Falls back to the login uid when masterUid is unknown
  assert.deepStrictEqual(DreameMqtt.topicsFor({ ...base, country: 'eu' }),
    ['/status/790067509/LOGIN/dreame.vacuum.r2449a/eu/']);
  // Region returned by the login is added when it differs from the selected country
  assert.deepStrictEqual(DreameMqtt.topicsFor({ ...base, masterUid: 'OWNER', country: 'us', region: 'eu' }),
    ['/status/790067509/OWNER/dreame.vacuum.r2449a/us/', '/status/790067509/OWNER/dreame.vacuum.r2449a/eu/']);
  // KR devices still publish on the SG topic
  assert.deepStrictEqual(DreameMqtt.topicsFor({ ...base, masterUid: 'OWNER', country: 'kr', region: 'kr' }),
    ['/status/790067509/OWNER/dreame.vacuum.r2449a/kr/', '/status/790067509/OWNER/dreame.vacuum.r2449a/sg/']);
});

test('isAuthError recognises broker auth refusals', () => {
  assert.ok(DreameMqtt.isAuthError({ message: 'Connection refused: Not authorized', code: 5 }));
  assert.ok(DreameMqtt.isAuthError({ message: 'Connection refused: Bad username or password', code: 4 }));
  assert.ok(!DreameMqtt.isAuthError({ message: 'connect ECONNREFUSED', code: 'ECONNREFUSED' }));
});

test('properties_changed messages are routed by the did in the topic', () => {
  const client = new DreameMqtt({ did: '111' });
  const seen = [];
  client.on('properties', (did, params) => seen.push({ did, params }));
  const payload = Buffer.from(JSON.stringify({
    data: { method: 'properties_changed', params: [{ did: '222', siid: 3, piid: 1, value: 80 }] },
  }));
  client._handleMessage('/status/222/OWNER/dreame.vacuum.r2449a/eu/', payload);
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].did, '222');
  assert.strictEqual(seen[0].params[0].value, 80);
});

test('malformed messages do not throw', () => {
  const client = new DreameMqtt({ did: '111' });
  assert.doesNotThrow(() => client._handleMessage('/status/111/x/y/eu/', Buffer.from('not json')));
  assert.doesNotThrow(() => client._handleMessage('/status/111/x/y/eu/', Buffer.from('null')));
});

test('disconnect() leaves the client stopped and not connected', () => {
  const client = new DreameMqtt({ did: '111' });
  client.disconnect();
  assert.strictEqual(client.connected, false);
  // updateToken on a stopped client does not try to reconnect
  client.updateToken('token');
  assert.strictEqual(client.connected, false);
});

test('stable client id per device instance', () => {
  const a = new DreameMqtt({ did: '111' });
  assert.match(a._mqttClientId, /^p_[0-9a-f]{32}$/);
  assert.notStrictEqual(a._mqttClientId, new DreameMqtt({ did: '111' })._mqttClientId);
});

test('connect subscribes with a topic list mqtt.js accepts, and retries when subscribing fails', async () => {
  const EventEmitter = require('events');
  // mqtt.js's own topic validation, resolved through the package ("./*" export -> build/*.js),
  // so it also works in a git worktree that has no node_modules of its own
  const { validateTopics } = require('mqtt/lib/validations');
  const seen = [];
  let failNext = false;
  const connectAsync = async () => {
    const fake = new EventEmitter();
    fake.end = () => {};
    fake.subscribeAsync = async (topicObject, opts) => {
      let list;
      if (typeof topicObject === 'string') list = [topicObject];
      else if (Array.isArray(topicObject)) list = topicObject;
      else list = Object.keys(topicObject);
      validateTopics(list); // throws "topic.split is not a function" for invalid shapes
      seen.push({ list, opts });
      if (failNext) throw new Error('subscribe timeout');
      return list.map(topic => ({ topic, qos: 0 }));
    };
    return fake;
  };
  {
    const logs = [];
    const client = new DreameMqtt({ did: '790067509', logger: m => logs.push(m), connectAsync });
    let connected = 0;
    client.on('connected', () => { connected++; });
    const cfg = {
      uid: 'U', accessToken: 'T', bindDomain: '10000.mt.eu.iot.dreame.tech:19973', did: '790067509', model: 'dreame.vacuum.r2449a', country: 'eu', masterUid: 'OWNER',
    };
    await client.connect(cfg);
    assert.strictEqual(connected, 1);
    assert.deepStrictEqual(seen[0].list, ['/status/790067509/OWNER/dreame.vacuum.r2449a/eu/']);
    assert.deepStrictEqual(seen[0].opts, { qos: 0 });
    assert.ok(client.connected !== false);

    // A failed subscribe rejects the connect (so the reconnect logic takes over) and never
    // reports 'connected'
    failNext = true;
    await assert.rejects(client.connect({}), /MQTT subscribe failed: subscribe timeout/);
    assert.strictEqual(connected, 1);
    client.disconnect();
  }
});

// ── Reconnect backoff (review 2026-11, findings 1 and 6) ──

const EventEmitter = require('events');

const CFG = {
  uid: 'U', accessToken: 'T0', bindDomain: '10000.mt.eu.iot.dreame.tech:19973', did: '790067509', model: 'dreame.vacuum.r2449a', country: 'eu',
};
const flush = () => new Promise(r => setImmediate(r));

/** A fake mqtt.js client (no network): subscribes fine, events are emitted by the test. */
function fakeClient() {
  const c = new EventEmitter();
  c.end = () => {};
  c.subscribeAsync = async topics => topics.map(topic => ({ topic, qos: 0 }));
  return c;
}

/** connectAsync stub that records the token of every attempt and refuses or accepts it. */
function fakeBroker({ refuse = () => true } = {}) {
  const broker = { tokens: [], clients: [] };
  broker.connectAsync = async (url, opts) => {
    broker.tokens.push(opts.password);
    if (refuse(opts.password)) throw Object.assign(new Error('Connection refused: Not authorized'), { code: 5 });
    const c = fakeClient();
    broker.clients.push(c);
    return c;
  };
  return broker;
}

test('a refused token backs off: a new token waits for the scheduled attempt, the cap and gave_up still work', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const broker = fakeBroker();
  const client = new DreameMqtt({ did: '790067509', connectAsync: broker.connectAsync });
  let refreshes = 0;
  let gaveUp = 0;
  // The device's reaction: refresh the token on every refusal and hand it over. (Capped so a
  // regression fails this test instead of looping forever: 95 refreshes in 5 s before the fix.)
  client.on('auth_error', () => {
    refreshes++;
    if (refreshes < 50) client.updateToken(`T${refreshes}`);
  });
  client.on('gave_up', () => { gaveUp++; });

  await assert.rejects(client.connect(CFG), /Not authorized/);
  client.updateToken('T-after-refresh'); // what the device does after a refused connect
  await flush();
  assert.strictEqual(broker.tokens.length, 1, 'no reconnect right after the new token');
  assert.strictEqual(client._reconnectAttempts, 1, 'the new token does not reset the counter');

  // 10s, 20s, 40s, 80s, 160s, then 300s: one attempt per backoff, with the newest token
  const delays = [10, 20, 40, 80, 160, 300, 300, 300, 300, 300].map(s => s * 1000);
  for (const [i, delay] of delays.entries()) {
    t.mock.timers.tick(delay - 1);
    await flush();
    assert.strictEqual(broker.tokens.length, i + 1, `attempt ${i + 2} not before its backoff`);
    t.mock.timers.tick(1);
    await flush();
    assert.strictEqual(broker.tokens.length, i + 2, `attempt ${i + 2} after ${delay / 1000}s`);
  }
  assert.strictEqual(broker.tokens[1], 'T-after-refresh');
  assert.strictEqual(broker.tokens[2], 'T1');
  assert.strictEqual(refreshes, 10, 'one refresh per refused attempt, never a loop');
  assert.strictEqual(gaveUp, 1);
  // Gave up: a token update does not start over
  client.updateToken('T-late');
  t.mock.timers.tick(600000);
  await flush();
  assert.strictEqual(broker.tokens.length, 11);
  client.disconnect();
});

test('after other connect failures a new token still reconnects right away', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let calls = 0;
  const connectAsync = async () => {
    calls++;
    if (calls === 1) throw Object.assign(new Error('connect ECONNRESET'), { code: 'ECONNRESET' });
    return fakeClient();
  };
  const client = new DreameMqtt({ did: '1', connectAsync });
  await assert.rejects(client.connect(CFG), /ECONNRESET/);
  client.updateToken('T1');
  await flush();
  assert.strictEqual(calls, 2);
  assert.strictEqual(client.connected, true);
  client.disconnect();
});

test('the reconnect counter starts over only after a stable connection, not on every CONNACK', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const broker = fakeBroker({ refuse: () => false });
  const client = new DreameMqtt({ did: '1', connectAsync: broker.connectAsync });
  await client.connect(CFG);
  assert.strictEqual(client.connected, true);

  // The broker accepts and then drops the connection right away, again and again
  broker.clients[0].emit('close');
  assert.strictEqual(client._reconnectAttempts, 1);
  t.mock.timers.tick(10000);
  await flush();
  assert.strictEqual(broker.clients.length, 2);
  assert.strictEqual(client.connected, true);
  assert.strictEqual(client._reconnectAttempts, 1, 'not reset by the CONNACK');
  broker.clients[1].emit('close');
  assert.strictEqual(client._reconnectAttempts, 2);
  t.mock.timers.tick(20000);
  await flush();
  assert.strictEqual(broker.clients.length, 3);

  // Up for 60 s: the next drop starts the backoff from 10 s again
  t.mock.timers.tick(60000);
  assert.strictEqual(client._reconnectAttempts, 0);
  client.disconnect();
});

test('a listener that throws never escapes into mqtt.js', async () => {
  const broker = fakeBroker({ refuse: () => false });
  const logs = [];
  const client = new DreameMqtt({ did: '42', logger: m => logs.push(m), connectAsync: broker.connectAsync });
  const seen = [];
  // Like the device listener on a malformed message: properties_changed with a null entry
  client.on('properties', (did, params) => params.map(p => p.siid));
  client.on('properties', (did, params) => seen.push(params.length));
  client.on('disconnected', () => { throw new Error('listener bug'); });
  await client.connect({ ...CFG, did: '42' });
  const payload = Buffer.from(JSON.stringify({ data: { method: 'properties_changed', params: [null] } }));
  assert.doesNotThrow(() => broker.clients[0].emit('message', '/status/42/U/m/eu/', payload));
  assert.deepStrictEqual(seen, [1], 'the other listeners still run');
  assert.doesNotThrow(() => broker.clients[0].emit('close'));
  assert.ok(logs.some(l => /'properties' listener failed/.test(l)));
  assert.ok(logs.some(l => /'disconnected' listener failed/.test(l)));
  client.disconnect();
});
