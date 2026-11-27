import test from 'node:test';
import assert from 'node:assert/strict';

// Render the client component in a tiny, persistent hooks harness (mimics React
// state across re-renders) to prove the bundle-config field rendering and the
// save op build against a host-backed ConfigForm (getSnapshot/subscribe/mutate).
let Component;

function makeElement(type, props, ...children) {
  return { type, props: props ?? {}, children: children.flat() };
}
let store = [];
let cursor = 0;
const React = {
  createElement: makeElement,
  useState(init) {
    const i = cursor++;
    if (!(i in store)) store[i] = typeof init === 'function' ? init() : init;
    const set = (v) => { store[i] = typeof v === 'function' ? v(store[i]) : v; };
    return [store[i], set];
  },
  useEffect() {},
  useCallback(fn) { return fn; },
  useRef(init) { const i = cursor++; if (!(i in store)) store[i] = { current: typeof init === 'function' ? init() : init }; return store[i]; },
};

global.window = {
  __ModuleLoader__: {
    load: (o) => {
      const plugin = o.factory((name) => { if (name === 'react') return React; throw new Error('require ' + name); });
      let reg;
      // A ConfigForm-shaped mock so the component can read via getSnapshot()/subscribe().
      const cfg = {
        listen: () => {},
        form: {
          getSnapshot: () => ({ status: 'ready', value: { token: 'abc', userId: '1', language: 'zh', autoStart: true, showBar: false, liveFeed: true }, revision: 5, writable: true }),
          subscribe: () => () => {},
          mutate: async () => true,
        },
      };
      global.__cfg = cfg.form;
      plugin.apply({
        get: (name) => (name === 'configForms'
          ? { get: () => cfg.form, whileServed: (_n, register) => register() }
          : undefined),
        slots: {
          inject: (_s, cb) => { cb(); },
          register: (opts, comp) => { reg = { opts, comp }; return () => {}; },
        },
      });
      Component = reg.comp;
      global.__regOpts = reg.opts;
    },
  },
};
await import('../client.js');

function render(props) { cursor = 0; return Component(props); }
function reset() { store = []; cursor = 0; }
function textOf(node) {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children);
}
function walk(node, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) { for (const n of node) walk(n, acc); return acc; }
  if (node.props) acc.push(node);
  if (node.children) walk(node.children, acc);
  return acc;
}

test('registers plugins.bundle.config keyed by the package name', () => {
  assert.equal(global.__regOpts.name, 'plugins.bundle.config');
  assert.equal(global.__regOpts.key, '@junerver/dsh-telegram');
});

test('summary view returns a one-liner', () => {
  reset();
  const out = render({ view: 'summary' });
  assert.equal(typeof out, 'string');
  assert.match(out, /Bot Token/);
});

test('page view draws all fields and a save button from host values', () => {
  reset();
  const out = render({ view: 'page' });
  const blob = JSON.stringify(out);
  for (const label of ['Bot Token', '允许的 User ID', '代理地址', '界面语言', '自动开始长轮询', '显示底部按钮键盘', '实时流式显示思考/工具']) {
    assert.ok(blob.includes(label), `missing label ${label}`);
  }
  assert.ok(blob.includes('保存'), 'has save button');
});

test('toggling a switch + save sends the correct path ops through form.mutate', async () => {
  reset();
  let opsSent = null;
  let revSent = null;
  // The wrapper in client.js binds the module-level `configForms.get('telegram')`
  // form and overrides any props-provided one, so drive mutate through that
  // captured shape: point the mock form's mutate at our recorders.
  const cfg = global.__cfg;
  cfg.mutate = async (ops, rev) => { opsSent = ops; revSent = rev; return true; };
  cfg.getSnapshot = () => ({ status: 'ready', value: { token: '', userId: '', proxy: '', language: 'zh', autoStart: false, showBar: false, liveFeed: false }, revision: 9, writable: true });
  let nodes = walk(render({ view: 'page' }));
  const switchBtn = nodes.find((n) => n.props && n.props['aria-label'] === '自动开始长轮询');
  assert.ok(switchBtn, 'autoStart switch present');
  switchBtn.props.onClick();
  nodes = walk(render({ view: 'page' }));
  const save = nodes.find((n) => n.type === 'button' && !n.props['aria-label'] && textOf(n).trim() === '保存');
  assert.ok(save, 'save button present');
  assert.equal(save.props.disabled, false, 'save enabled because a field is dirty');
  await save.props.onClick();
  assert.deepEqual(opsSent, [{ op: 'set', path: ['autoStart'], value: true }]);
  assert.equal(revSent, 9, 'revision fenced');
});
