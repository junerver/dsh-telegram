import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply as applyPlugin, Config } from '../dist/index.js';
import { plainConfigValues } from '../dist/plugin-settings.js';

// Regression for the v0.4.4 activation failure:
//   telegram (@junerver/dsh-telegram): ConfigError: config.language: must be a string
// The loader hands `apply` the RESOLVED plugin Config, whose form fields are
// volatile references. Feeding those ref objects straight into the runtime
// config normalizer made `language` fail its "must be a string" check and the
// whole plugin failed to activate. `plainConfigValues` must unwrap them.

function volatileRef(value) {
  return { get: () => value, raw: value };
}

function mockCtx() {
  const listeners = new Map();
  const ctx = {
    get: () => undefined,
    provide: (_n, v) => ctx.services.set(_n, v),
    on: (name, l) => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(l); return () => {}; },
    effect: () => {},
    tools: { register: () => {} },
    commands: { register: () => {} },
    agents: { get: () => undefined, list: () => [], async create() { throw new Error('no create'); } },
    services: new Map(),
    fiber: { runtime: { Config } },
  };
  return ctx;
}

test('plainConfigValues unwraps volatile refs and drops !!js markers', () => {
  const out = plainConfigValues({
    language: volatileRef('zh'),
    autoStart: volatileRef(true),
    token: volatileRef(''),
    proxy: { __jsExpr: 'process.env.X' },
    bar: { enabled: volatileRef(false) },
    security: { allowedChatIds: volatileRef([7]) },
  });
  assert.deepEqual(out, {
    language: 'zh',
    autoStart: true,
    token: '',
    bar: { enabled: false },
    security: { allowedChatIds: [7] },
  });
  assert.equal(out.proxy, undefined, 'a !!js marker carries no usable plain value');
});

test('apply survives a loader config whose form fields are volatile refs (activation regression)', () => {
  const base = mkdtempSync(join(tmpdir(), 'dsh-tg-volatile-'));
  const oldCwd = process.cwd();
  const oldToken = process.env.TELEGRAM_BOT_TOKEN;
  mkdirSync(join(base, '.pi'));
  process.chdir(base);
  process.env.TELEGRAM_BOT_TOKEN = '123456:volatile-test';
  try {
    const ctx = mockCtx();
    // Exactly the shape the Host resolves from the volatile Config: refs for the
    // form fields, plain values for the runtime sections. autoStart stays false
    // so this test never starts a real polling loop.
    assert.doesNotThrow(() => {
      applyPlugin(ctx, {
        language: volatileRef('zh'),
        autoStart: volatileRef(false),
        showBar: volatileRef(false),
        liveFeed: volatileRef(false),
        token: volatileRef(''),
        userId: volatileRef(''),
        proxy: volatileRef(''),
        watch: { autoStart: false },
        bar: { enabled: false },
        security: { allowedChatIds: [771813866] },
        outbound: { liveFeed: false },
      });
    }, 'apply must not throw "config.language: must be a string" on volatile refs');

    const svc = ctx.services.get('telegram');
    assert.ok(svc, 'telegram service provided');
    const cfg = svc.getConfig();
    assert.equal(cfg.language, 'zh', 'the unwrapped language reached the runtime config');
    assert.deepEqual([...cfg.security.allowedChatIds], [771813866]);
  } finally {
    process.chdir(oldCwd);
    if (oldToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN; else process.env.TELEGRAM_BOT_TOKEN = oldToken;
    rmSync(base, { recursive: true, force: true });
  }
});