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

// ── Token endpoint: credential vs. temporary failures (review 2026-11, findings 2, 3, 7, 11) ──

const NON_CREDENTIAL_ANSWERS = [
  ['404', { status: 404, body: '<html>not found</html>' }],
  ['408', { status: 408, body: 'timeout' }],
  ['501', { status: 501, body: 'not implemented' }],
  ['CDN 520', { status: 520, body: '<html>origin error</html>' }],
  ['CDN 530', { status: 530, body: '<html>origin dns</html>' }],
  ['200 HTML', { status: 200, body: '<html>maintenance</html>' }],
  ['200 without token', { status: 200, body: { code: 0, msg: 'ok' } }],
];

test('token-endpoint answers that are not about the credentials are temporary: no latch, refresh token kept', async () => {
  for (const [label, answer] of NON_CREDENTIAL_ANSWERS) {
    // Refresh: no password fallback, refresh token kept, nothing latched or reported
    let calls = mockFetch([answer]);
    const api = newApi();
    let authFailures = 0;
    let refreshRejected = 0;
    api.onAuthFailure = () => { authFailures++; };
    api.onRefreshTokenRejected = () => { refreshRejected++; };
    api.refreshToken = 'R1';
    await assert.rejects(api.refreshAccessToken(), DreameTransientError, `${label} (refresh)`);
    assert.strictEqual(calls.length, 1, `${label}: no password login`);
    assert.strictEqual(api.refreshToken, 'R1', label);
    assert.strictEqual(api.authFailure, null, label);
    assert.strictEqual(authFailures + refreshRejected, 0, label);

    // Password login: transient, retried later
    calls = mockFetch([answer, TOKEN_OK]);
    const api2 = newApi();
    await assert.rejects(api2.login(), DreameTransientError, `${label} (login)`);
    assert.strictEqual(api2.authFailure, null, label);
    await api2.login();
    assert.strictEqual(api2.accessToken, 'AT', label);
    assert.strictEqual(calls.length, 2, label);
  }
});

test('400/401/403 and explicit OAuth rejections are credential failures and latch', async () => {
  mockFetch([{ status: 403, body: { error: 'access_denied', error_description: 'account disabled' } }]);
  const api = newApi();
  await assert.rejects(api.login(), (err) => err instanceof DreameAuthError && err.kind === 'forbidden');
  assert.strictEqual(api.authFailure.kind, 'forbidden');

  // An explicit OAuth code counts whatever the status
  mockFetch([{ status: 200, body: { error: 'invalid_grant', error_description: 'Bad credentials' } }]);
  await assert.rejects(newApi().login(), (err) => err instanceof DreameAuthError && err.kind === 'other');
  mockFetch([{ status: 429, body: { error: 'limit_attempts_unauthorized', error_description: 'user password not match', remains: '0' } }]);
  await assert.rejects(newApi().login(), (err) => err instanceof DreameAuthError && err.kind === 'locked');
});

test('refresh: only a rejected refresh token is cleared (also in storage) and falls back to the password', async () => {
  // 401 invalid_token "Invalid refresh token (expired)": forget it, one password login
  let calls = mockFetch([
    { status: 401, body: { error: 'invalid_token', error_description: 'Invalid refresh token (expired): R1' } },
    TOKEN_OK,
  ]);
  const api = newApi();
  let refreshRejected = 0;
  api.onRefreshTokenRejected = () => { refreshRejected++; assert.strictEqual(api.refreshToken, null); };
  api.refreshToken = 'R1';
  await api.refreshAccessToken();
  assert.strictEqual(refreshRejected, 1);
  assert.ok(calls[1].opts.body.includes('grant_type=password'));
  assert.strictEqual(api.refreshToken, 'RT');

  // 403, or a 401 that is not about the refresh token: credential failure without password
  // fallback (Tasshack), refresh token kept
  for (const answer of [{ status: 403, body: { error: 'access_denied' } }, { status: 401, body: '' }]) {
    calls = mockFetch([answer]);
    const other = newApi();
    let rejected = 0;
    other.onRefreshTokenRejected = () => { rejected++; };
    other.refreshToken = 'R1';
    await assert.rejects(other.refreshAccessToken(), DreameAuthError);
    assert.strictEqual(calls.length, 1, 'no password login');
    assert.strictEqual(rejected, 0);
    assert.strictEqual(other.refreshToken, 'R1');
    assert.ok(['forbidden', 'refresh_rejected'].includes(other.authFailure.kind));
    // Latched: no automatic refresh either
    await assert.rejects(other.refreshAccessToken(), DreameAuthError);
    assert.strictEqual(calls.length, 1);
  }
});

test('persisted latch: no secrets stored, restored for the same credentials only, cooldown respected', async () => {
  mockFetch([{ status: 401, body: { error: 'limit_attempts_unauthorized', error_description: 'user password not match', remains: '4' } }]);
  const api = newApi();
  await assert.rejects(api.login(), DreameAuthError);
  const saved = api.exportAuthLatch();
  assert.strictEqual(saved.kind, 'wrong_password');
  assert.match(saved.credentials, /^[0-9a-f]{64}$/);
  assert.ok(Math.abs(saved.at - Date.now()) < 1000);
  const json = JSON.stringify(saved);
  assert.ok(!json.includes('secret'), 'no password');
  assert.ok(!json.includes(api._hashPassword('secret')), 'no password hash as sent to Dreame');

  // Same credentials: latched without contacting the cloud; an explicit login may try
  const calls = mockFetch([TOKEN_OK]);
  const restarted = newApi();
  assert.strictEqual(restarted.restoreAuthLatch(saved), true);
  assert.strictEqual(restarted.authFailure.kind, 'wrong_password');
  assert.match(restarted.authFailure.message, /Wrong password/);
  await assert.rejects(restarted.getDevices(), DreameAuthError);
  assert.strictEqual(calls.length, 0);
  await restarted.login({ force: true });
  assert.strictEqual(restarted.authFailure, null);

  // Other credentials, or the wrong-password cooldown is over: not restored
  assert.strictEqual(newApi({ password: 'new-secret' }).restoreAuthLatch(saved), false);
  const old = { ...saved, at: Date.now() - DreameApi.WRONG_PASSWORD_COOLDOWN_MS - 1 };
  assert.strictEqual(newApi().restoreAuthLatch(old), false);
  // ... but kinds that only new credentials fix stay latched
  assert.strictEqual(newApi().restoreAuthLatch({ ...old, kind: 'unknown_user' }), true);
  assert.strictEqual(newApi().restoreAuthLatch(null), false);
});

/** A fetch whose answers are released by the test (for in-flight races). */
function deferredFetch() {
  const pending = [];
  global.fetch = (url, opts = {}) => new Promise((resolve) => {
    pending.push({
      url,
      opts,
      answer: (status, body) => {
        const text = typeof body === 'string' ? body : JSON.stringify(body);
        resolve({
          status, ok: status < 400, statusText: String(status), text: async () => text, json: async () => JSON.parse(text),
        });
      },
    });
  });
  return pending;
}

test('a login or refresh in flight is ignored after new credentials or an adopted session', async () => {
  // Stale automatic login with the old password answers 401 after the repair
  let pending = deferredFetch();
  const api = newApi({ password: 'old' });
  let authFailures = 0;
  api.onAuthFailure = () => { authFailures++; };
  const stale = api.login();
  await new Promise(setImmediate);
  const repaired = Object.assign(newApi({ password: 'new' }), {
    accessToken: 'NEW', refreshToken: 'RNEW', tokenExpiry: Date.now() + 3600e3, uid: 'U1',
  });
  api.setCredentials({ username: 'u@example.com', password: 'new', country: 'eu' });
  api.adoptSession(repaired);
  pending[0].answer(401, { error: 'limit_attempts_unauthorized', error_description: 'user password not match', remains: 3 });
  await assert.rejects(stale, (err) => err instanceof DreameTransientError && err.superseded === true);
  assert.strictEqual(api.authFailure, null);
  assert.strictEqual(api.accessToken, 'NEW');
  assert.strictEqual(authFailures, 0);

  // A refresh of the old session that succeeds late does not overwrite the new tokens
  pending = deferredFetch();
  const api2 = newApi();
  api2.refreshToken = 'OLD';
  const staleRefresh = api2.refreshAccessToken();
  await new Promise(setImmediate);
  api2.adoptSession(repaired);
  // A new flight starts at once instead of joining the stale one
  const fresh = api2.refreshAccessToken();
  await new Promise(setImmediate);
  assert.strictEqual(pending.length, 2);
  pending[0].answer(200, { access_token: 'STALE', refresh_token: 'RSTALE', expires_in: 3600 });
  await assert.rejects(staleRefresh, DreameTransientError);
  assert.strictEqual(api2.accessToken, 'NEW');
  pending[1].answer(200, { access_token: 'AT3', refresh_token: 'RT3', expires_in: 3600 });
  await fresh;
  assert.strictEqual(api2.accessToken, 'AT3');
});

test('a timeout while reading the token answer is a transient error', async () => {
  global.fetch = async () => ({
    status: 200,
    ok: true,
    text: async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); },
  });
  const api = newApi();
  api.refreshToken = 'R';
  await assert.rejects(api.refreshAccessToken(), DreameTransientError);
  assert.strictEqual(api.refreshToken, 'R');
  // With a still valid access token the failure is not fatal
  Object.assign(api, { accessToken: 'A', tokenExpiry: Date.now() + 120e3 });
  await api.ensureSession();
});

// ── Cloud error answers (finding 5) ──

test('HTTP 200 error answers throw a typed error instead of looking like empty data', async () => {
  const api = newApi();
  const error = { body: { code: 10007, success: false, msg: 'device not bound' } };
  mockFetch([TOKEN_OK, error, error, error]);
  for (const call of [() => api.getDevices(), () => api.getDeviceInfo('1'), () => api.getPropertiesFromCloud('1', [{ siid: 2, piid: 1 }])]) {
    await assert.rejects(call(), (err) => err instanceof DreameCommandError && err.code === 10007 && /device not bound/.test(err.message));
  }
  // success:false without a code is an error too
  mockFetch([{ body: { success: false, msg: 'system busy' } }]);
  await assert.rejects(api.getDevices(), DreameCommandError);
  // A relay answer that reports a failure is never a result, even with data
  mockFetch([{ body: { success: false, code: 10001, data: { result: [{ siid: 4, piid: 4, code: 0 }] } } }]);
  await assert.rejects(api.setProperties('1', 'h.x', [{ siid: 4, piid: 4, value: 1 }]), (err) => err.code === 10001);
  // set_properties without a result list does not confirm the write
  mockFetch([{ body: { code: 0, success: true, data: { id: 1, result: { not: 'a list' } } } }]);
  await assert.rejects(api.setProperties('1', 'h.x', [{ siid: 4, piid: 4, value: 1 }]), /no result list/);
});

test('map download: an error answer of the first endpoint falls back to the second', async () => {
  const api = newApi();
  const calls = mockFetch([
    TOKEN_OK,
    { body: { code: 10007, success: false, msg: 'no file' } },
    { body: { code: 0, success: true, data: 'https://files.example/map' } },
    { body: 'MAPDATA' },
  ]);
  const buf = await api.getMapData('1', 'ali_dreame/U/1/0', 'dreame.vacuum.r2449a');
  assert.strictEqual(buf.toString(), 'MAPDATA');
  assert.ok(calls[2].url.endsWith('/getOss1dDownloadUrl'));
});

test('responses whose body is not read are released (an unread fetch body keeps its socket)', async () => {
  let cancelled = 0;
  const queue = [
    { status: 503, body: { cancel: async () => { cancelled += 1; } } },
    { status: 200, body: { cancel: async () => { cancelled += 1; } }, json: { code: 0, data: { ok: true } } },
  ];
  global.fetch = async (url) => {
    if (String(url).includes('/oauth/token')) {
      const text = JSON.stringify(TOKEN_OK.body);
      return { status: 200, ok: true, statusText: '200', text: async () => text, json: async () => JSON.parse(text) };
    }
    const next = queue.shift();
    return {
      status: next.status, ok: next.status < 400, statusText: String(next.status), body: next.body,
      json: async () => next.json,
    };
  };
  const api = newApi();
  const data = await api._request('/dreame-user-iot/iotuserbind/device/listV2', {}, { retries: 1 });
  assert.deepEqual(data, { code: 0, data: { ok: true } });
  assert.equal(cancelled, 1, 'the 503 body was released, the read 200 body was not cancelled');
});
