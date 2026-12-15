import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, test } from 'node:test';
import { previewBootstrapKey, QuartoAction, QuartoPreviewBridge, QuartoBridgeState } from './quartoBridge';

const temporaryDirectories: string[] = [];
const bridges: QuartoPreviewBridge[] = [];

afterEach(() => {
  while (bridges.length) {bridges.pop()?.dispose();}
  for (const directory of temporaryDirectories.splice(0)) {fs.rmSync(directory, { recursive: true, force: true });}
});

function fixture(): { root: string; file: string; bridge: QuartoPreviewBridge; actions: QuartoAction[] } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-comments-bridge-'));
  temporaryDirectories.push(root);
  const file = path.join(root, 'document.qmd');
  fs.writeFileSync(file, 'A QMD document.\n');
  const actions: QuartoAction[] = [];
  let running = 0;
  const bridge = new QuartoPreviewBridge(root, {
    state: async (): Promise<QuartoBridgeState> => ({
      sourceText: 'A QMD document.\n', sourceHash: 'a'.repeat(64), author: 'Tester', comments: [], etag: 'state-1'
    }),
    action: async (_file, action) => {
      running++;
      assert.equal(running, 1, 'bridge actions must be serialized');
      await new Promise(resolve => setTimeout(resolve, 10));
      actions.push(action);
      running--;
      return { status: 'ok' };
    }
  });
  bridges.push(bridge);
  return { root, file, bridge, actions };
}

function request(
  endpoint: string,
  requestPath: string,
  options: { method?: string; token?: string; origin?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  const url = new URL(endpoint);
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...options.headers };
    if (options.token) { headers.Authorization = `Bearer ${options.token}`; }
    if (options.origin) { headers.Origin = options.origin; }
    const req = http.request({ hostname: url.hostname, port: url.port, path: requestPath, method: options.method ?? 'GET', headers }, response => {
      let body = '';
      response.setEncoding('utf8'); response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    });
    req.on('error', reject); if (options.body) {req.write(options.body);} req.end();
  });
}

test('protects bridge transport and serializes authenticated actions', async () => {
  const { root, file, bridge, actions } = fixture();
  await bridge.start();
  const descriptor = JSON.parse(fs.readFileSync(bridge.descriptorPathForTesting()!, 'utf8')) as { endpoint: string; token: string };
  assert.match(descriptor.endpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(fs.statSync(bridge.descriptorPathForTesting()!).mode & 0o777, 0o600);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.dirname(bridge.descriptorPathForTesting()!)).mode & 0o777, 0o700);
  }
  const filePath = encodeURIComponent(file);
  const origin = 'http://localhost:4444';
  const preflightHeaders: Record<string, string> = {};
  preflightHeaders['Access-Control-Request-Headers'] = 'authorization, content-type';
  const preflight = await request(descriptor.endpoint, `/v1/actions?filePath=${filePath}`, { method: 'OPTIONS', origin, headers: preflightHeaders });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['access-control-allow-headers'], 'Authorization, Content-Type, If-None-Match');
  assert.equal((await request(descriptor.endpoint, `/v1/state?filePath=${filePath}`, { origin })).status, 401);
  const rawAuthHeaders: Record<string, string> = {}; rawAuthHeaders.Authorization = descriptor.token;
  assert.equal((await request(descriptor.endpoint, `/v1/state?filePath=${filePath}`, { headers: rawAuthHeaders })).status, 401);
  assert.equal((await request(descriptor.endpoint, `/v1/state?filePath=${encodeURIComponent(path.join(root, '..', 'outside.qmd'))}`, { token: descriptor.token })).status, 400);
  const state = await request(descriptor.endpoint, `/v1/state?filePath=${filePath}`, { token: descriptor.token, origin });
  assert.equal(state.status, 200); assert.equal(JSON.parse(state.body).etag, 'state-1');
  const etagHeaders: Record<string, string> = {}; etagHeaders['If-None-Match'] = 'state-1';
  assert.equal((await request(descriptor.endpoint, `/v1/state?filePath=${filePath}`, { token: descriptor.token, headers: etagHeaders })).status, 304);
  const add = JSON.stringify({ type: 'add', sourceHash: 'a'.repeat(64), selection: { text: 'QMD', before: 'A ', after: ' document.' }, text: 'One', author: 'Tester' });
  const actionHeaders: Record<string, string> = {}; actionHeaders['Content-Type'] = 'application/json';
  const responses = await Promise.all([1, 2].map(() => request(descriptor.endpoint, `/v1/actions?filePath=${filePath}`, { method: 'POST', token: descriptor.token, headers: actionHeaders, body: add })));
  assert.deepEqual(responses.map(response => response.status), [200, 200]); assert.equal(actions.length, 2);
});

test('rejects symlinked QMD paths that escape the workspace', async () => {
  const { root, bridge } = fixture();
  const outside = path.join(os.tmpdir(), `collab-comments-outside-${Date.now()}.qmd`);
  fs.writeFileSync(outside, 'outside');
  const link = path.join(root, 'escape.qmd'); fs.symlinkSync(outside, link);
  await bridge.start();
  const descriptor = JSON.parse(fs.readFileSync(bridge.descriptorPathForTesting()!, 'utf8')) as { endpoint: string; token: string };
  const response = await request(descriptor.endpoint, `/v1/state?filePath=${encodeURIComponent(link)}`, { token: descriptor.token });
  assert.equal(response.status, 400);
  fs.unlinkSync(outside);
});

test('issues file-scoped preview capabilities', async () => {
  const { root, file, bridge, actions } = fixture();
  const anotherFile = path.join(root, 'another.qmd'); fs.writeFileSync(anotherFile, 'Another QMD document.\n');
  await bridge.start();
  const descriptor = JSON.parse(fs.readFileSync(bridge.descriptorPathForTesting()!, 'utf8')) as { endpoint: string; bootstrapSecret: string };
  const contentTypeHeaders: Record<string, string> = {}; contentTypeHeaders['Content-Type'] = 'application/json';
  const key = previewBootstrapKey(descriptor.bootstrapSecret, 'document.qmd');
  const bootstrap = await request(descriptor.endpoint, '/v1/bootstrap', { method: 'POST', origin: 'http://localhost:4444', headers: contentTypeHeaders, body: JSON.stringify({ inputFile: file, key }) });
  assert.equal(bootstrap.status, 200);
  const capability = JSON.parse(bootstrap.body).token as string;
  assert.equal((await request(descriptor.endpoint, '/v1/bootstrap', { method: 'POST', origin: 'http://[::1]:4444', headers: contentTypeHeaders, body: JSON.stringify({ inputFile: file, key }) })).status, 200);
  assert.equal((await request(descriptor.endpoint, '/v1/bootstrap', { method: 'POST', origin: 'https://example.com', headers: contentTypeHeaders, body: JSON.stringify({ inputFile: file, key }) })).status, 401);
  const reply = JSON.stringify({ type: 'reply', threadId: 'thread', text: 'reply', author: 'Tester' });
  const response = await request(descriptor.endpoint, `/v1/actions?filePath=${encodeURIComponent(file)}`, { method: 'POST', token: capability, headers: contentTypeHeaders, body: reply });
  assert.equal(response.status, 200); assert.equal(actions[0].type, 'reply');
  assert.equal((await request(descriptor.endpoint, `/v1/actions?filePath=${encodeURIComponent(anotherFile)}`, { method: 'POST', token: capability, headers: contentTypeHeaders, body: reply })).status, 401);
  const huge = 'x'.repeat(70 * 1024);
  assert.equal((await request(descriptor.endpoint, `/v1/actions?filePath=${encodeURIComponent(file)}`, { method: 'POST', token: capability, headers: contentTypeHeaders, body: huge })).status, 413);
});

test('dispatches each supported bridge action discriminator', async () => {
  const { file, bridge, actions } = fixture();
  await bridge.start();
  const descriptor = JSON.parse(fs.readFileSync(bridge.descriptorPathForTesting()!, 'utf8')) as { endpoint: string; token: string };
  const headers: Record<string, string> = {}; headers['Content-Type'] = 'application/json';
  const filePath = encodeURIComponent(file);
  const values: QuartoAction[] = [
    { type: 'add', sourceHash: 'a'.repeat(64), selection: { text: 'QMD', before: 'A ', after: ' document.' }, text: 'Note', author: 'Tester' },
    { type: 'suggest', sourceHash: 'a'.repeat(64), selection: { text: 'QMD', before: 'A ', after: ' document.' }, newText: '', text: '', author: 'Tester' },
    { type: 'reply', threadId: 'thread', text: 'Reply', author: 'Tester' },
    { type: 'set-resolved', threadId: 'thread', resolved: true },
    { type: 'set-resolved', threadId: 'thread', resolved: false },
    { type: 'delete-thread', threadId: 'thread' },
    { type: 'delete-reply', threadId: 'thread', replyId: 'reply' },
    { type: 'merge-tracked-changes', threadId: 'thread' },
    { type: 'navigate', threadId: 'thread' }
  ];
  for (const value of values) {
    const response = await request(descriptor.endpoint, `/v1/actions?filePath=${filePath}`, {
      method: 'POST', token: descriptor.token, headers, body: JSON.stringify(value)
    });
    assert.equal(response.status, 200);
  }
  assert.deepEqual(actions.map(action => action.type), values.map(action => action.type));
});

test('validates suggested edits from the preview', async () => {
  const { file, bridge, actions } = fixture();
  await bridge.start();
  const descriptor = JSON.parse(fs.readFileSync(bridge.descriptorPathForTesting()!, 'utf8')) as { endpoint: string; token: string };
  const headers: Record<string, string> = {}; headers['Content-Type'] = 'application/json';
  const post = (value: Record<string, unknown>) => request(descriptor.endpoint, `/v1/actions?filePath=${encodeURIComponent(file)}`, {
    method: 'POST', token: descriptor.token, headers, body: JSON.stringify(value)
  });
  const valid = { type: 'suggest', sourceHash: 'a'.repeat(64), selection: { text: 'QMD', before: 'A ', after: ' doc.', extra: 'x' }, newText: 'Quarto', text: '  Clearer.  ', author: 'Tester' };
  assert.equal((await post(valid)).status, 200);
  assert.deepEqual(actions[0], { type: 'suggest', sourceHash: 'a'.repeat(64), selection: { text: 'QMD', before: 'A ', after: ' doc.' }, newText: 'Quarto', text: 'Clearer.', author: 'Tester' });
  assert.equal((await post({ ...valid, newText: undefined })).status, 400);
  assert.equal((await post({ ...valid, text: 3 })).status, 400);
  assert.equal((await post({ ...valid, author: ' ' })).status, 400);
  assert.equal((await post({ ...valid, newText: 'x'.repeat(40 * 1024) })).status, 400);
  assert.equal(actions.length, 1);
});

test('reports a failing descriptor refresh once and again on recovery', { skip: process.platform === 'win32' }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-comments-bridge-'));
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-comments-runtime-'));
  temporaryDirectories.push(root, runtime);
  const previousRuntime = process.env.XDG_RUNTIME_DIR;
  process.env.XDG_RUNTIME_DIR = runtime;
  try {
    const reports: (string | undefined)[] = [];
    const bridge = new QuartoPreviewBridge(root, {
      state: async () => { throw new Error('unused'); },
      action: async () => { throw new Error('unused'); },
      heartbeatStatus: error => { reports.push(error?.message); }
    });
    bridges.push(bridge);
    await bridge.start();
    const directory = path.dirname(bridge.descriptorPathForTesting()!);
    fs.chmodSync(directory, 0o777);
    assert.doesNotThrow(() => bridge.refreshDescriptorForTesting());
    assert.doesNotThrow(() => bridge.refreshDescriptorForTesting());
    assert.deepEqual(reports, ['Preview descriptor directory permissions are unsafe.']);
    fs.chmodSync(directory, 0o700);
    bridge.refreshDescriptorForTesting();
    assert.deepEqual(reports, ['Preview descriptor directory permissions are unsafe.', undefined]);
  } finally {
    if (previousRuntime === undefined) {delete process.env.XDG_RUNTIME_DIR;} else {process.env.XDG_RUNTIME_DIR = previousRuntime;}
  }
});

test('passes callbacks the workspace path form when the workspace is opened through a symlink', async () => {
  const real = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'collab-comments-real-')));
  const holder = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-comments-link-'));
  temporaryDirectories.push(real, holder);
  const linkedRoot = path.join(holder, 'workspace');
  fs.symlinkSync(real, linkedRoot, 'dir');
  fs.mkdirSync(path.join(real, 'sub'));
  fs.writeFileSync(path.join(real, 'sub', 'document.qmd'), 'A QMD document.\n');
  const seen: string[] = [];
  const bridge = new QuartoPreviewBridge(linkedRoot, {
    state: async filePath => {
      seen.push(filePath);
      return { sourceText: '', sourceHash: 'a'.repeat(64), author: 'Tester', comments: [], etag: 'state-1' };
    },
    action: async () => ({ status: 'ok' })
  });
  bridges.push(bridge);
  await bridge.start();
  const descriptor = JSON.parse(fs.readFileSync(bridge.descriptorPathForTesting()!, 'utf8')) as { endpoint: string; token: string };
  const expected = path.join(linkedRoot, 'sub', 'document.qmd');
  for (const requested of [expected, path.join(real, 'sub', 'document.qmd')]) {
    const response = await request(descriptor.endpoint, `/v1/state?filePath=${encodeURIComponent(requested)}`, { token: descriptor.token });
    assert.equal(response.status, 200);
  }
  assert.deepEqual(seen, [expected, expected]);
});

test('prunes expired preview capabilities', async (t) => {
  const { file, bridge } = fixture();
  await bridge.start();
  const descriptor = JSON.parse(fs.readFileSync(bridge.descriptorPathForTesting()!, 'utf8')) as { endpoint: string; bootstrapSecret: string };
  const headers: Record<string, string> = {}; headers['Content-Type'] = 'application/json';
  const key = previewBootstrapKey(descriptor.bootstrapSecret, 'document.qmd');
  const bootstrap = (): Promise<{ status: number }> => request(descriptor.endpoint, '/v1/bootstrap',
    { method: 'POST', origin: 'http://localhost:4444', headers, body: JSON.stringify({ inputFile: file, key }) });
  assert.equal((await bootstrap()).status, 200);
  assert.equal((await bootstrap()).status, 200);
  assert.equal(bridge.capabilityCountForTesting(), 2);
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; });
  const later = realNow() + 60_000;
  Date.now = () => later;
  bridge.refreshDescriptorForTesting();
  assert.equal(bridge.capabilityCountForTesting(), 0);
  assert.equal((await bootstrap()).status, 200);
  assert.equal(bridge.capabilityCountForTesting(), 1);
});

test('bootstrap requires the render-time key for the requested file', async () => {
  const { root, file, bridge } = fixture();
  const anotherFile = path.join(root, 'sub', 'another.qmd');
  fs.mkdirSync(path.dirname(anotherFile)); fs.writeFileSync(anotherFile, 'Another QMD document.\n');
  await bridge.start();
  const descriptor = JSON.parse(fs.readFileSync(bridge.descriptorPathForTesting()!, 'utf8')) as {
    endpoint: string; bootstrapSecret: string; schemaVersion: number;
  };
  assert.equal(descriptor.schemaVersion, 2);
  assert.match(descriptor.bootstrapSecret, /^[A-Za-z0-9_-]{43}$/);
  const headers: Record<string, string> = {}; headers['Content-Type'] = 'application/json';
  const origin = 'http://localhost:4444';
  const attempt = async (body: unknown): Promise<number> => (await request(descriptor.endpoint, '/v1/bootstrap', {
    method: 'POST', origin, headers, body: JSON.stringify(body)
  })).status;
  // Any localhost page could send these; none may obtain a capability.
  assert.equal(await attempt({ inputFile: file }), 401);
  assert.equal(await attempt({ inputFile: file, key: 'f'.repeat(40) }), 401);
  assert.equal(await attempt({ inputFile: file, key: previewBootstrapKey('wrong-secret', 'document.qmd') }), 401);
  assert.equal(await attempt({ inputFile: file, key: previewBootstrapKey(descriptor.bootstrapSecret, 'sub/another.qmd') }), 401);
  assert.equal(await attempt({ inputFile: path.join(root, 'missing.qmd'), key: previewBootstrapKey(descriptor.bootstrapSecret, 'missing.qmd') }), 401);
  // The key is bound to the '/'-separated workspace-relative path.
  assert.equal(await attempt({ inputFile: anotherFile, key: previewBootstrapKey(descriptor.bootstrapSecret, 'sub/another.qmd') }), 200);
});

test('previewBootstrapKey matches the Lua filter construction', () => {
  // sha1("secret\ndocument.qmd"), as pandoc.utils.sha1 computes it.
  assert.equal(previewBootstrapKey('secret', 'document.qmd'), 'e7c368092cfbecebe9f68baa96109b033ef8ba90');
});
