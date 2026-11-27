/**
 * dsh-telegram Settings panel (client half).
 *
 * Registers a "Telegram" section in DSH's Settings page. Renders a small form
 * for the bot token, allowed Telegram user id(s), proxy, language and the two
 * UI toggles (bottom bar / live feed). Values are read from and written to the
 * host settings namespace `telegram` (the loader entry id) through
 * `ctx.remote.settings.describe()` / `mutate()`.
 *
 * This is the browser half; the host half owns the actual bot. Loaded through
 * the package `dsh.client` manifest (plain IIFE, React provided by the loader).
 */
window.__ModuleLoader__.load({
  id: '@junerver/dsh-telegram',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'telegram';

    /** Read the `telegram` namespace view out of a settings describe() value. */
    function pickNs(view) {
      if (!view || !Array.isArray(view.namespaces)) return undefined;
      return view.namespaces.find((n) => n.ns === NS);
    }

    function FieldRow(props) {
      return h('label', {
        style: {
          display: 'flex', flexDirection: 'column', gap: 4,
          marginBottom: 14, fontSize: 13,
        },
      },
        h('span', { style: { fontWeight: 600, color: 'var(--ui-text, #ddd)' } }, props.label),
        h('input', {
          type: props.password ? 'password' : 'text',
          value: props.value,
          placeholder: props.placeholder || '',
          onChange: (e) => props.onChange(e.target.value),
          style: {
            padding: '6px 8px', borderRadius: 6, border: '1px solid var(--ui-border, #444)',
            background: 'var(--ui-bg, #1b1b1b)', color: 'var(--ui-text, #eee)', fontSize: 13,
          },
        }),
        props.hint ? h('span', { style: { fontSize: 11, color: 'var(--ui-muted, #888)' } }, props.hint) : null,
      );
    }

    function ToggleRow(props) {
      return h('label', {
        style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, fontSize: 13, cursor: 'pointer' },
      },
        h('input', { type: 'checkbox', checked: props.value, onChange: (e) => props.onChange(e.target.checked) }),
        h('span', null, props.label),
      );
    }

    /** The Settings section body. */
    function TelegramSettingsSection() {
      const [state, setState] = React.useState({ status: 'loading', error: null, revision: 0, writable: true });
      const [form, setForm] = React.useState({ token: '', userId: '', proxy: '', language: 'zh', showBar: false, liveFeed: false });
      const [saved, setSaved] = React.useState(null);
      const [saving, setSaving] = React.useState(false);

      const load = React.useCallback(async () => {
        setState((s) => ({ ...s, status: 'loading', error: null }));
        try {
          const response = await window.__dshTelegramClientCtx.remote.settings.describe();
          if (!response || !response.ok) {
            setState({ status: 'error', error: (response && response.error && response.error.message) || 'describe failed', revision: 0, writable: false });
            return;
          }
          const ns = pickNs(response.value);
          const v = (ns && ns.value) || {};
          const ids = Array.isArray(v.allowedChatIds) ? v.allowedChatIds.join(',') : '';
          setForm({
            token: '',
            userId: ids,
            proxy: '',
            language: v.language === 'en' ? 'en' : 'zh',
            showBar: !!(v.bar && v.bar.enabled),
            liveFeed: !!(v.outbound && v.outbound.liveFeed),
          });
          setState({ status: 'ready', error: null, revision: (ns && ns.revision) || 0, writable: ns ? ns.writable !== false : true });
        } catch (error) {
          setState({ status: 'error', error: error instanceof Error ? error.message : String(error), revision: 0, writable: false });
        }
      }, []);

      // Load the current values once mounted (ctx stashed in apply()).
      React.useEffect(() => { load(); }, [load]);

      async function save() {
        const client = window.__dshTelegramClientCtx;
        if (!client) return;
        setSaving(true); setSaved(null);
        const ops = [];
        if (form.token && form.token.trim() !== '') ops.push({ op: 'set', path: ['token'], value: form.token.trim() });
        {
          const ids = form.userId.split(/[,，\s]+/).map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0);
          ops.push({ op: 'set', path: ['allowedChatIds'], value: ids });
        }
        if (form.proxy.trim() !== '') ops.push({ op: 'set', path: ['proxy'], value: form.proxy.trim() });
        ops.push({ op: 'set', path: ['language'], value: form.language });
        ops.push({ op: 'set', path: ['bar', 'enabled'], value: !!form.showBar });
        ops.push({ op: 'set', path: ['outbound', 'liveFeed'], value: !!form.liveFeed });
        try {
          const response = await client.remote.settings.mutate(NS, ops, state.revision);
          if (response && response.ok) { setSaved({ ok: true }); await load(); }
          else setSaved({ ok: false, error: (response && response.error && response.error.message) || '保存失败' });
        } catch (error) {
          setSaved({ ok: false, error: error instanceof Error ? error.message : String(error) });
        } finally {
          setSaving(false);
        }
      }

      if (state.status === 'loading') return h('div', { style: { padding: 16, color: 'var(--ui-muted,#888)' } }, '加载中…');
      if (state.status === 'error') return h('div', { style: { padding: 16, color: 'var(--ui-error,#e66)' } }, '无法读取配置：' + state.error);

      return h('div', { style: { padding: '16px 20px', maxWidth: 560 } },
        h('h3', { style: { margin: '0 0 6px', fontSize: 15 } }, 'Telegram 连接'),
        h('p', { style: { margin: '0 0 16px', fontSize: 12, color: 'var(--ui-muted,#888)' } },
          '在此填写后点击保存；保存会写入本插件的设置并即时生效（token/代理留空则沿用环境变量或本地文件）。'),
        h(FieldRow, {
          label: 'Bot Token', password: true, value: form.token,
          placeholder: '留空=不修改（沿用当前 token）',
          hint: '在 @BotFather 创建 bot 获得，形如 123456:ABC...',
          onChange: (v) => setForm((f) => ({ ...f, token: v })),
        }),
        h(FieldRow, {
          label: '允许的 Telegram User ID', value: form.userId,
          placeholder: '如 771813866，多个用逗号分隔',
          hint: '在 @userinfobot 获取你的数字 ID；留空=不限制',
          onChange: (v) => setForm((f) => ({ ...f, userId: v })),
        }),
        h(FieldRow, {
          label: '代理（可选）', value: form.proxy,
          placeholder: 'http://127.0.0.1:7890',
          hint: 'api.telegram.org 被墙时填写；留空=沿用环境变量或 dsh-telegram-proxy.txt',
          onChange: (v) => setForm((f) => ({ ...f, proxy: v })),
        }),
        h('label', { style: { display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 14, fontSize: 13 } },
          h('span', { style: { fontWeight: 600 } }, '界面语言'),
          h('select', {
            value: form.language,
            onChange: (e) => setForm((f) => ({ ...f, language: e.target.value })),
            style: { padding: '6px 8px', borderRadius: 6, border: '1px solid var(--ui-border,#444)', background: 'var(--ui-bg,#1b1b1b)', color: 'var(--ui-text,#eee)' },
          },
            h('option', { value: 'zh' }, '中文'),
            h('option', { value: 'en' }, 'English'),
          ),
        ),
        h(ToggleRow, { label: '显示底部常驻按钮键盘', value: form.showBar, onChange: (v) => setForm((f) => ({ ...f, showBar: v })) }),
        h(ToggleRow, { label: '实时流式显示思考/工具过程', value: form.liveFeed, onChange: (v) => setForm((f) => ({ ...f, liveFeed: v })) }),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, marginTop: 6 } },
          h('button', {
            onClick: save, disabled: saving || !state.writable,
            style: { padding: '7px 18px', borderRadius: 6, border: 'none', cursor: saving ? 'default' : 'pointer', background: 'var(--ui-accent,#3b82f6)', color: '#fff', fontSize: 13, fontWeight: 600 },
          }, saving ? '保存中…' : '保存'),
          saved ? h('span', { style: { fontSize: 12, color: saved.ok ? 'var(--ui-success,#3c6)' : 'var(--ui-error,#e66)' } }, saved.ok ? '已保存 ✓' : ('保存失败：' + saved.error)) : null,
        ),
        h('p', { style: { marginTop: 16, fontSize: 11, color: 'var(--ui-muted,#888)' } },
          '注意：token 字段出于安全不回显，留空即保持当前值不变。'),
      );
    }

    return {
      inject: ['slots', 'remote'],
      apply(ctx) {
        // Expose the client context to the async form loaders/savers.
        window.__dshTelegramClientCtx = ctx;
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'dsh-telegram',
          order: 25,
          label: () => 'Telegram',
        }, TelegramSettingsSection));
      },
    };
  },
});
