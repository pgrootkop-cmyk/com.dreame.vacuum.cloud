'use strict';

const test = require('node:test');
const assert = require('node:assert');
const DreameApi = require('../lib/DreameApi');

const { DreameAuthError, DreameTransientError, DreameCommandError } = DreameApi;

/** Install a fake fetch that answers from a queue and records requests. */
function mockFetch(responses) {
  const calls = [];
  const queue = [...responses];
  global.fetch = async (url, opts = {}) => {
    calls.push({ url, opts });
    const next = queue.shift();
    if (!next) throw new Error(`unexpected fetch ${url}`);
    if (next instanceof Error) throw next;
    const body = typeof next.body === 'string' ? next.body : JSON.stringify(next.body);
    return {
      status: next.status || 200,
      ok: (next.status || 200) < 400,
      statusText: String(next.status || 200),
      text: async () => body,
      json: async () => JSON.parse(body),
      arrayBuffer: async () => Buffer.from(body),
    };
  };
  return calls;
}

const TOKEN_OK = {
  status: 200,
  body: {
    access_token: 'AT', refresh_token: 'RT', expires_in: 3600, uid: 'UID1', tenant_id: '000000', region: 'eu',
  },
};

function newApi(extra = {}) {
  return new DreameApi({
    username: ' john+homey@example.com ', password: 'secret', country: 'eu', ...extra,
  });
}

test('login URL-encodes and trims the username and hashes the password', async () => {
  const calls = mockFetch([TOKEN_OK]);
  const api = newApi();
  await api.login();
  const body = new URLSearchParams(calls[0].opts.body);
  assert.strictEqual(body.get('username'), 'john+homey@example.com');
  assert.ok(calls[0].opts.body.includes('username=john%2Bhomey%40example.com'));
  assert.match(body.get('password'), /^[0-9a-f]{32}$/);
  assert.strictEqual(api.accessToken, 'AT');
  assert.strictEqual(api.uid, 'UID1');
});

test('wrong password latches: no automatic retries, explicit login allowed', async () => {
  const calls = mockFetch([
    { status: 401, body: { error: 'limit_attempts_unauthorized', error_description: 'user password not match', maxAttempts: '5', remains: '3' } },
    TOKEN_OK,
  ]);
  const api = newApi();
  await assert.rejects(api.login(), (err) => err instanceof DreameAuthError && err.kind === 'wrong_password' && err.remains === 3);
  // Automatic login (e.g. from a poll) is refused without contacting the cloud
  await assert.rejects(api.login(), DreameAuthError);
  await assert.rejects(api.getDevices(), DreameAuthError);
  assert.strictEqual(calls.length, 1);
  // An explicit user action (repair) may try again
  await api.login({ force: true });
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(api.authFailure, null);
});

test('account lockout and unknown user produce actionable errors', async () => {
  mockFetch([{ status: 401, body: { error: 'limit_attempts_unauthorized', error_description: 'user password not match', remains: '0' } }]);
  await assert.rejects(newApi().login(), (err) => err.kind === 'locked' && /locked/i.test(err.message));
  mockFetch([{ status: 400, body: { error: 'invalid_user', error_description: 'username or password error' } }]);
  const api = newApi();
  await assert.rejects(api.login(), (err) => err.kind === 'unknown_user' && /region/i.test(err.message));
  // Unknown user stays latched until new credentials are set
  await assert.rejects(api.login(), DreameAuthError);
  api.setCredentials({ username: 'other@example.com', password: 'x', country: 'sg' });
  assert.strictEqual(api.authFailure, null);
  assert.strictEqual(api.country, 'sg');
});

test('server errors during login are transient and do not latch', async () => {
  mockFetch([{ status: 503, body: 'Service Unavailable' }, TOKEN_OK]);
  const api = newApi();
  await assert.rejects(api.login(), DreameTransientError);
  assert.strictEqual(api.authFailure, null);
  await api.login();
  assert.strictEqual(api.accessToken, 'AT');
});

test('401 on a request refreshes once and retries; a second 401 is an auth error (never undefined)', async () => {
  const calls = mockFetch([
    TOKEN_OK, // login
    { status: 401, body: {} }, // request
    { status: 200, body: { access_token: 'AT2', refresh_token: 'RT2', expires_in: 3600 } }, // refresh
    { status: 200, body: { code: 0, data: [{ did: '1' }] } }, // retried request
  ]);
  const api = newApi();
  const devices = await api.getDevices();
  assert.deepStrictEqual(devices, [{ did: '1' }]);
  assert.strictEqual(api.accessToken, 'AT2');
  assert.strictEqual(calls.length, 4);

  mockFetch([
    { status: 401, body: {} },
    { status: 200, body: { access_token: 'AT3', expires_in: 3600 } },
    { status: 401, body: {} },
  ]);
  await assert.rejects(api.getDevices(), (err) => err instanceof DreameAuthError && err.kind === 'session');
});

test('rejected refresh token falls back to exactly one password login', async () => {
  const calls = mockFetch([
    { status: 400, body: { error: 'invalid_grant', error_description: 'Invalid refresh token' } },
    TOKEN_OK,
  ]);
  const api = newApi();
  api.refreshToken = 'OLD';
  // Concurrent refreshes share one flight
  const [a, b] = await Promise.all([api.refreshAccessToken(), api.refreshAccessToken()]);
  assert.strictEqual(a.access_token, 'AT');
  assert.strictEqual(b.access_token, 'AT');
  assert.strictEqual(calls.length, 2);
  assert.ok(calls[1].opts.body.includes('grant_type=password'));
});

test('startup with only a refresh token refreshes instead of a password login', async () => {
  const calls = mockFetch([
    { status: 200, body: { access_token: 'AT9', refresh_token: 'RT9', expires_in: 3600 } },
    { status: 200, body: { data: { did: '1', bindDomain: 'x' } } },
  ]);
  const api = newApi();
  api.refreshToken = 'RT';
  await api.getDeviceInfo('1');
  assert.ok(calls[0].opts.body.includes('grant_type=refresh_token'));
});

test('network errors are retried with a fresh timeout each attempt', async () => {
  const calls = mockFetch([
    TOKEN_OK,
    Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNRESET' } }),
    { status: 502, body: 'bad gateway' },
    { status: 200, body: { data: [] } },
  ]);
  const api = newApi();
  await api.getDevices();
  const signals = calls.slice(1).map(c => c.opts.signal);
  assert.strictEqual(new Set(signals).size, 3);
});

test('sendCommand: empty success retries once; 80001 is a readable command error', async () => {
  const api = newApi();
  mockFetch([TOKEN_OK, { body: { success: true, code: 0 } }, { body: { success: true, data: { id: 2, result: [{ siid: 3, piid: 1, code: 0, value: 80 }] } } }]);
  const props = await api.getProperties('790067509', '10000.mt.eu.iot.dreame.tech:19973', [{ siid: 3, piid: 1 }]);
  assert.strictEqual(props[0].value, 80);

  mockFetch([{ body: { success: false, code: 80001, msg: '设备可能不在线，指令发送超时。' } }]);
  await assert.rejects(api.callAction('790067509', 'x', 2, 1), (err) => err instanceof DreameCommandError && err.code === 80001 && /did not respond/.test(err.message));
});

test('action and set_properties result codes are checked', async () => {
  const api = newApi();
  mockFetch([TOKEN_OK, { body: { data: { result: { code: -2 } } } }]);
  await assert.rejects(api.callAction('1', 'h.x', 4, 1), (err) => err instanceof DreameCommandError && err.code === -2);
  mockFetch([{ body: { data: { result: [{ siid: 4, piid: 4, code: -4004 }] } } }]);
  await assert.rejects(api.setProperties('1', 'h.x', [{ siid: 4, piid: 4, value: 1 }]), DreameCommandError);
  mockFetch([{ body: { data: { result: { code: 0, out: [{ piid: 3, value: 'obj' }] } } } }]);
  const res = await api.callAction('1', 'h.x', 6, 1);
  assert.strictEqual(res.out[0].value, 'obj');
});

test('relay path handles an empty bindDomain', () => {
  const api = newApi();
  assert.strictEqual(api._relayPath('awsde0.iot.dreame.tech:8883'), '/dreame-iot-com-awsde0/device/sendCommand');
  assert.strictEqual(api._relayPath(''), '/dreame-iot-com/device/sendCommand');
});

test('bulk properties get their own batch', () => {
  const props = [{ siid: 4, piid: 50 }, ...Array.from({ length: 20 }, (_, i) => ({ siid: 2, piid: i + 1 }))];
  const batches = DreameApi.batchProperties(props);
  assert.ok(batches[0].some(p => p.piid === 50 && p.siid === 4));
  assert.ok(batches[0].length <= 10);
  assert.ok(batches.every(b => b.length <= 15));
  assert.strictEqual(batches.flat().length, props.length);
});

test('regions: de maps to eu, unknown falls back to eu', () => {
  assert.strictEqual(DreameApi.normalizeRegion('de'), 'eu');
  assert.strictEqual(DreameApi.normalizeRegion('SG'), 'sg');
  assert.strictEqual(DreameApi.normalizeRegion('xx'), 'eu');
  assert.deepStrictEqual(DreameApi.REGIONS, ['eu', 'us', 'sg', 'cn', 'ru', 'kr']);
});

test('cloud cache: keys as a comma-separated string, string values parsed, misses reported', async () => {
  const api = newApi();
  const calls = mockFetch([TOKEN_OK, {
    body: {
      code: 0,
      success: true,
      // Shape captured from the live cloud (2026-11-29)
      data: [{ key: '2.1', value: '21', updateDate: 1795898827508 }, { key: '4.27', value: 'false', updateDate: 1 }, { key: '4.50', value: '{"k":"AutoDry","v":1}', updateDate: 2 }],
    },
  }]);
  const res = await api.getPropertiesFromCloud('790067509', [{ siid: 2, piid: 1 }, { siid: 4, piid: 27 }, { siid: 4, piid: 50 }, { siid: 9, piid: 2 }]);
  const body = JSON.parse(calls[1].opts.body);
  assert.strictEqual(body.keys, '2.1,4.27,4.50,9.2');
  assert.strictEqual(body.did, '790067509');
  assert.deepStrictEqual(res[0], { siid: 2, piid: 1, value: 21, code: 0, updatedAt: 1795898827508 });
  assert.strictEqual(res[1].value, false);
  assert.strictEqual(res[2].value, '{"k":"AutoDry","v":1}');
  assert.deepStrictEqual(res[3], { siid: 9, piid: 2, code: -1 });
  assert.strictEqual(DreameApi.parseCloudValue('-3.5'), -3.5);
  assert.strictEqual(DreameApi.parseCloudValue(''), '');
  assert.strictEqual(DreameApi.parseCloudValue('ali_dreame/x/1'), 'ali_dreame/x/1');
});
