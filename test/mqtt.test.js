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
