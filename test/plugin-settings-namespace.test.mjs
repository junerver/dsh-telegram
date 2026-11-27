// Headless proof that the plugin-page settings namespace will be exposed for
// the built Config: replicate dsh-settings' volatileForm()/projectForm() over
// our Config schema (same logic the Host's settings.describe() uses) and check
// that (a) volatileForm yields the 7 fields and (b) projectForm projects the
// current values. This exercises the real schema object from dist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Config } from '../dist/plugin-settings.js';
import z from '@deepseek-ai/schemastery';

// --- copied semantics from dsh-settings/src/schema.ts (volatile-only) ---
function volatileForm(schema) {
  if (schema.meta && schema.meta.volatile) return schema;
  if (schema.type === 'object') {
    const dict = {};
    for (const [key, child] of Object.entries(schema.dict ?? {})) {
      const field = volatileForm(child);
      if (field !== undefined) dict[key] = field;
    }
    return Object.keys(dict).length === 0 ? undefined : z.object(dict);
  }
  return undefined;
}

function projectForm(schema, value) {
  if (schema.type === 'object' && value !== null && typeof value === 'object') {
    const out = {};
    for (const [key, child] of Object.entries(schema.dict ?? {})) {
      const v = value[key];
      if (v === undefined) continue;
      out[key] = projectForm(child, v);
    }
    return out;
  }
  return value;
}

test('settings.describe() would expose the telegram namespace with all fields', () => {
  const form = volatileForm(Config);
  assert.ok(form !== undefined, 'volatileForm must be non-empty (else no namespace is exposed)');
  assert.deepEqual(
    Object.keys(form.dict ?? {}).sort(),
    ['autoStart', 'language', 'liveFeed', 'proxy', 'showBar', 'token', 'userId'].sort(),
  );
  const projected = projectForm(form, { token: 'x', userId: '1', language: 'zh', autoStart: true, showBar: false, liveFeed: false });
  assert.deepEqual(projected, { token: 'x', userId: '1', language: 'zh', autoStart: true, showBar: false, liveFeed: false });
});
