import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply as applyPlugin, Config } from '../dist/index.js';
import { readUserSettings, SETTINGS_NAMESPACE } from '../dist/plugin-settings.js';

// The plugin-page form is a volatile schemastery Config surfaced through the
// Host settings service, plus a client renderer. These tests pin the contract
// the Host half must keep for that pipeline.

function mockCtx() {
  const listeners = new Map();
  const ctx = {
    get: () => undefined,
    provide: (_n, v) => ctx.services.set(_n, v),
    on: (name, l) => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(l); return () => {}; },
    effect: () => {},
    inject: (keys, fn) => { fn({ effect: () => {} }); },
    tools: { register: () => {} },
    commands: { register: () => {} },
    agents: { get: () => undefined, list: () => [], async create() { throw new Error('no create'); } },
    services: new Map(),
    fiber: { runtime: { Config } },
  };
  return ctx;
}

test('Config exposes the user-facing form fields as volatile', () => {
  const fields = Object.keys(Config.dict ?? {});
  for (const f of ['token', 'userId', 'proxy', 'language', 'autoStart', 'showBar', 'liveFeed']) {
    assert.ok(fields.includes(f), `Config must include ${f}`);
  }
  // The Host settings service only projects volatile fields into the form.
  assert.equal(SETTINGS_NAMESPACE, 'telegram', 'namespace must equal the patch row id');
  const json = JSON.stringify(Config);
  assert.ok(json.includes('"volatile"'), 'fields must be volatile so the settings form exposes them');
});

test('readUserSettings parses plain saved values', () => {
  const s = readUserSettings({ token: 'abc', userId: '1, 2 3', proxy: 'http://p', language: 'en', autoStart: true, showBar: false, liveFeed: true });
  assert.equal(s.token, 'abc');
  assert.deepEqual(s.userIds, [1, 2, 3]);
  assert.equal(s.proxy, 'http://p');
  assert.equal(s.language, 'en');
  assert.equal(s.autoStart, true);
  assert.equal(s.showBar, false);
  assert.equal(s.liveFeed, true);
});

test('readUserSettings unwraps volatile .get() references and !!js markers', () => {
  const rec = {
    token: { get: () => 'live-token' },
    userId: { get: () => '7, 8' },
    language: { get: () => 'zh' },
    showBar: { get: () => true },
    proxy: { __jsExpr: 'process.env.X' },
  };
  const s = readUserSettings(rec);
  assert.equal(s.token, 'live-token');
  assert.deepEqual(s.userIds, [7, 8]);
  assert.equal(s.language, 'zh');
  assert.equal(s.showBar, true);
  assert.equal(s.proxy, undefined, 'a JS-expression marker is not a usable value');
});

test('apply maps form values into the live runtime config', () => {
  const base = mkdtempSync(join(tmpdir(), 'dsh-tg-form-'));
  const oldCwd = process.cwd();
  const oldToken = process.env.TELEGRAM_BOT_TOKEN;
  mkdirSync(join(base, '.pi'));
  process.chdir(base);
  process.env.TELEGRAM_BOT_TOKEN = '123456:form-test';
  try {
    const ctx = mockCtx();
    applyPlugin(ctx, {
      token: '999:formtoken',
      userId: '42, 43',
      proxy: 'http://127.0.0.1:7890',
      language: 'en',
      autoStart: false,
      showBar: true,
      liveFeed: true,
    });
    const svc = ctx.services.get('telegram');
    assert.ok(svc, 'telegram service provided');
    const cfg = svc.getConfig();
    assert.equal(cfg.language, 'en', 'language applied');
    assert.equal(cfg.watch.autoStart, false, 'autoStart applied');
    assert.equal(cfg.bar.enabled, true, 'showBar -> bar.enabled');
    assert.equal(cfg.outbound.liveFeed, true, 'liveFeed applied');
    assert.deepEqual([...cfg.security.allowedChatIds].sort(), [42, 43], 'userId -> allowedChatIds');
  } finally {
    process.chdir(oldCwd);
    if (oldToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN; else process.env.TELEGRAM_BOT_TOKEN = oldToken;
    rmSync(base, { recursive: true, force: true });
  }
});
