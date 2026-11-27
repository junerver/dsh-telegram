/**
 * dsh-telegram — Client half.
 *
 * Renders the plugin's configuration directly on the bundle's Plugins page
 * (the same place dsh-context / ds-harness-remote put theirs) by registering
 * into the keyed slot `plugins.bundle.config` under the package name
 * `@junerver/dsh-telegram`.
 *
 * Why a client half at all: this DSH does not auto-render a plugin's `Config`
 * into the Plugins page; each plugin ships its own renderer. The Host half
 * exposes a volatile `Config` whose settings namespace is `telegram` (its
 * patch row id). We read that namespace's host-backed form through the
 * `configForms` client service (`get('telegram')`) and draw the fields, saving
 * with one atomic mutation — exactly dsh-context's approach.
 *
 * Only `react` (from the browser module table) is required; styling uses the
 * host theme CSS variables so it matches light/dark.
 */
window.__ModuleLoader__.load({
  id: '@junerver/dsh-telegram',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;

    // Slot key = the bundle's PACKAGE NAME (that is how `plugins.bundle.config`
    // is keyed, and how the page decides a bundle is "configured").
    const BUNDLE_KEY = '@junerver/dsh-telegram';
    // Settings namespace = the patch row id (Host `Config` entry id).
    const NAMESPACE = 'telegram';

    const FIELDS = [
      { path: 'token', label: 'Bot Token', kind: 'secret', placeholder: '@BotFather 获取，留空回退环境变量/.telegram-token' },
      { path: 'userId', label: '允许的 User ID', kind: 'text', placeholder: '@userinfobot 获取，多个用逗号分隔；留空=沿用 .pi/telegram.json' },
      { path: 'proxy', label: '代理地址', kind: 'text', placeholder: 'http://127.0.0.1:7890（留空用 TG_PROXY / HTTPS_PROXY）' },
      { path: 'language', label: '界面语言', kind: 'select', options: [
        { value: 'zh', label: '中文 (zh)' },
        { value: 'en', label: 'English (en)' },
      ] },
      { path: 'autoStart', label: '自动开始长轮询', kind: 'bool', hint: '等价 watch.autoStart' },
      { path: 'showBar', label: '显示底部按钮键盘', kind: 'bool', hint: '等价 bar.enabled' },
      { path: 'liveFeed', label: '实时流式显示思考/工具', kind: 'bool', hint: '等价 outbound.liveFeed' },
    ];

    function coerce(kind, raw) {
      if (kind === 'bool') return raw === true;
      if (typeof raw !== 'string') return raw === undefined || raw === null ? '' : String(raw);
      return raw;
    }
    function draftOf(value) {
      const src = value && typeof value === 'object' ? value : {};
      const out = {};
      for (const f of FIELDS) out[f.path] = coerce(f.kind, src[f.path]);
      return out;
    }
    function same(kind, a, b) {
      if (kind === 'bool') return (a === true) === (b === true);
      return String(a === undefined ? '' : a) === String(b === undefined ? '' : b);
    }

    const CSS = `
      .dstg-form{display:flex;flex-direction:column;gap:14px;padding:4px 0}
      .dstg-field{display:flex;flex-direction:column;gap:6px}
      .dstg-row{display:flex;align-items:center;justify-content:space-between;gap:12px}
      .dstg-label{font-size:13px;font-weight:600;color:var(--ui-text,#e8e8e8)}
      .dstg-hint{font-size:11px;color:var(--ui-muted,#9aa0a6)}
      .dstg-input,.dstg-select{width:100%;box-sizing:border-box;padding:7px 10px;border-radius:8px;
        border:1px solid var(--ui-border,#3a3f46);background:var(--ui-surface,#1b1e23);
        color:var(--ui-text,#e8e8e8);font-size:13px;font-family:inherit;outline:none}
      .dstg-input:focus,.dstg-select:focus{border-color:var(--ui-accent,#4c8bf5)}
      .dstg-input:disabled,.dstg-select:disabled{opacity:.55}
      .dstg-switch{position:relative;width:40px;height:22px;border-radius:999px;border:1px solid var(--ui-border,#3a3f46);
        background:var(--ui-surface,#1b1e23);cursor:pointer;transition:background .15s;flex:none;padding:0}
      .dstg-switch[data-on="true"]{background:var(--ui-accent,#4c8bf5);border-color:transparent}
      .dstg-knob{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;
        background:#fff;transition:left .15s}
      .dstg-switch[data-on="true"] .dstg-knob{left:20px}
      .dstg-actions{display:flex;align-items:center;gap:10px;margin-top:4px}
      .dstg-btn{padding:7px 16px;border-radius:8px;border:1px solid var(--ui-border,#3a3f46);
        background:var(--ui-accent,#4c8bf5);color:var(--ui-accent-text,#fff);font-size:13px;font-weight:600;cursor:pointer}
      .dstg-btn:disabled{opacity:.5;cursor:default}
      .dstg-btn2{padding:7px 14px;border-radius:8px;border:1px solid var(--ui-border,#3a3f46);
        background:transparent;color:var(--ui-muted,#9aa0a6);font-size:13px;cursor:pointer}
      .dstg-status{font-size:12px;color:var(--ui-muted,#9aa0a6)}
      .dstg-status[data-kind="ok"]{color:var(--ui-success,#3fb950)}
      .dstg-status[data-kind="err"]{color:var(--ui-error,#f85149)}
    `;

    /**
     * Subscribe to a host-backed `ConfigForm` (getSnapshot/subscribe/mutate).
     * Returns the current snapshot and keeps a React state in sync so the form
     * repaints when the Host accepts a write or another editor changes values.
     */
    function useFormSnapshot(form) {
      const [snap, setSnap] = useState(() => (form && form.getSnapshot ? form.getSnapshot() : undefined));
      const formRef = useRef(form);
      formRef.current = form;
      useEffect(() => {
        if (!form || typeof form.subscribe !== 'function') return undefined;
        setSnap(form.getSnapshot());
        return form.subscribe(() => setSnap(form.getSnapshot()));
        // Re-subscribe only when the form identity changes.
      }, [form]);
      return snap;
    }

    function TelegramConfigForm(props) {
      const { view } = props;
      if (view === 'summary') {
        return 'Bot Token / User ID / 代理 / 语言 / 开关';
      }
      // The bundle.config slot does not pass `form`; read it from configForms.
      const form = props.form || (props.__form) || undefined;
      const snap = useFormSnapshot(form);
      const value = snap && snap.value && typeof snap.value === 'object' ? snap.value : {};
      const writable = !!(snap && snap.writable) && snap.status === 'ready';

      const [draft, setDraft] = useState(() => draftOf(value));
      const [saving, setSaving] = useState(false);
      const [status, setStatus] = useState(null);

      useEffect(() => { setDraft(draftOf(value)); }, [JSON.stringify(value)]);

      const setField = useCallback((path, next) => { setDraft((p) => ({ ...p, [path]: next })); setStatus(null); }, []);

      const dirty = FIELDS.some((f) => !same(f.kind, draft[f.path], coerce(f.kind, value[f.path])));

      const save = useCallback(async () => {
        if (!form || typeof form.mutate !== 'function' || !snap) return;
        const ops = [];
        for (const f of FIELDS) {
          if (!same(f.kind, draft[f.path], coerce(f.kind, value[f.path]))) {
            ops.push({ op: 'set', path: [f.path], value: f.kind === 'bool' ? draft[f.path] === true : draft[f.path] });
          }
        }
        if (ops.length === 0) return;
        setSaving(true); setStatus(null);
        try {
          const ok = await form.mutate(ops, snap.revision);
          setStatus(ok ? { kind: 'ok', text: '已保存，正在应用…' } : { kind: 'err', text: '保存被拒绝（可能已过期），请刷新后重试' });
        } catch (e) {
          setStatus({ kind: 'err', text: '保存失败：' + (e && e.message ? e.message : String(e)) });
        } finally { setSaving(false); }
      }, [draft, value, form, snap]);

      const discard = useCallback(() => { setDraft(draftOf(value)); setStatus(null); }, [value]);

      const children = [h('style', { key: '__css', dangerouslySetInnerHTML: { __html: CSS } })];
      for (const f of FIELDS) {
        const id = 'dstg-' + f.path;
        const disabled = !writable || saving;
        let control;
        if (f.kind === 'bool') {
          control = h('div', { className: 'dstg-field' },
            h('div', { className: 'dstg-row' },
              h('div', null,
                h('div', { className: 'dstg-label', id }, f.label),
                f.hint ? h('div', { className: 'dstg-hint' }, f.hint) : null),
              h('button', {
                type: 'button', className: 'dstg-switch', 'data-on': draft[f.path] === true ? 'true' : 'false',
                'aria-label': f.label, 'aria-pressed': draft[f.path] === true, disabled,
                onClick: () => setField(f.path, !(draft[f.path] === true)),
              }, h('span', { className: 'dstg-knob' }))));
        } else if (f.kind === 'select') {
          control = h('div', { className: 'dstg-field' },
            h('label', { className: 'dstg-label', htmlFor: id }, f.label),
            h('select', {
              id, className: 'dstg-select', value: draft[f.path] || 'zh', disabled,
              onChange: (e) => setField(f.path, e.target.value),
            }, f.options.map((o) => h('option', { key: o.value, value: o.value }, o.label))));
        } else {
          control = h('div', { className: 'dstg-field' },
            h('label', { className: 'dstg-label', htmlFor: id }, f.label),
            h('input', {
              id, type: f.kind === 'secret' ? 'password' : 'text', className: 'dstg-input',
              value: draft[f.path] === undefined ? '' : draft[f.path], placeholder: f.placeholder || '',
              disabled, autoComplete: 'off', spellCheck: false,
              onChange: (e) => setField(f.path, e.target.value),
            }),
            f.hint ? h('div', { className: 'dstg-hint' }, f.hint) : null);
        }
        children.push(h('div', { key: f.path }, control));
      }
      children.push(h('div', { key: '__actions', className: 'dstg-actions' },
        h('button', { type: 'button', className: 'dstg-btn', disabled: !writable || saving || !dirty, onClick: save },
          saving ? '保存中…' : '保存'),
        h('button', { type: 'button', className: 'dstg-btn2', disabled: !dirty || saving, onClick: discard }, '撤销'),
        status ? h('span', { className: 'dstg-status', 'data-kind': status.kind }, status.text) : null,
        !writable ? h('span', { className: 'dstg-status' }, snap && snap.status === 'loading' ? '加载中…' : '此配置不可写') : null));
      return h('div', { className: 'dstg-form' }, children);
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // `configForms` (dsh-client-ui-settings) is a core client service; it
        // provides the host-backed form for a settings namespace. Read the
        // `telegram` namespace's form from it, then register the bundle page
        // renderer once that namespace is served (dsh-context's pattern).
        const bind = (cf) => {
          let boundForm;
          try { if (cf && typeof cf.get === 'function') boundForm = cf.get(NAMESPACE); } catch { /* not ready */ }
          const register = () => ctx.slots.register({
            name: 'plugins.bundle.config',
            key: BUNDLE_KEY,
          }, (props) => TelegramConfigForm({ ...props, __form: boundForm }));
          ctx.slots.inject('plugins.bundle.config', () => {
            if (cf && typeof cf.whileServed === 'function') return cf.whileServed([NAMESPACE], register);
            return register();
          });
        };
        const cf = ctx.get ? ctx.get('configForms') : undefined;
        if (cf !== undefined) { bind(cf); return; }
        if (typeof ctx.inject === 'function') {
          ctx.inject(['configForms'], (child) => bind(child.get('configForms')));
          return;
        }
        bind(undefined);
      },
    };
  },
});
