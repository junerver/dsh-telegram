import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionLifecycle, selectSessionModel, resumeSession, currentSessionModel, releaseModelSelection } from '../dist/harness/adapters/sessions.js';

// ---------------------------------------------------------------------------
// #SL-1: convergence guarantees for the per-session model selection when the
// agent identity under a session id changes out-of-band.
//
// (a) A selection entry must never be REUSED across agent identities: a
//     replaced agent's stale entry is disposed/replaced and a switch lands
//     on the LIVE instance (the same-identity one-listener reuse is asserted).
// (b) A switch racing a resume converges to EXACTLY ONE final selection on
//     the POST-resume agent in both interleavings — no lost update when the
//     switch completes before the resume runs, no double install when the
//     resume reinstates before the switch lands — and closing/deleting the
//     session wipes the remembered switch so a reused id starts clean.
//
// DSH 0.3 removed the mutable ModelSelectionRef: installModelSelection(agentCtx)
// now installs ONE `agent/pre-step` notice listener, and a route is chosen with
// the agent's `model.select()` (which appends the durable `model/selection`
// session event). These fakes therefore record BOTH the listener registrations
// and the `model.select()` calls, and the assertions read the recorded
// selections instead of an assemble-listener's variables.
// ---------------------------------------------------------------------------

/** Agent-scoped cordis double that records installModelSelection listener
 * registrations (1 per install) plus disposals, and the agent's model.select()
 * calls. */
function makeSpyCtx() {
  const spy = { listeners: [], disposedCount: 0, selected: [] };
  spy.ctx = {
    on: (name, fn) => {
      spy.listeners.push({ name, fn });
      return () => { spy.disposedCount += 1; };
    },
  };
  spy.installed = () => spy.listeners.length;
  spy.disposed = () => spy.disposedCount;
  return spy;
}

/** A live agent double: options carry the inherited route, `model.select`
 * records the chosen route, and `session.append` accepts the durable event. */
function agentWith(spy, options) {
  return {
    id: options.id,
    status: 'idle',
    options,
    ctx: spy.ctx,
    model: { select: (selection) => { spy.selected.push(selection); } },
    session: { append: () => {} },
  };
}

function lastSelected(spy) {
  return spy.selected.length === 0 ? undefined : spy.selected[spy.selected.length - 1];
}

function llmIdentity() {
  return { resolveCallConfig: async (config) => config };
}

test('a selection entry is never reused across agent identities under one session id (#SL-1)', async () => {
  const id = 'conv-identity';
  try {
    const aSpy = makeSpyCtx();
    const live = new Map([[id, agentWith(aSpy, { id, provider: 'p0', model: 'm0' })]]);
    const ctx = {
      agents: { list: () => [...live.values()], get: (key) => live.get(String(key)) },
      get: (name) => (name === 'llm' ? llmIdentity() : undefined),
    };

    assert.equal((await selectSessionModel(ctx, id, 'p1', 'm1')).ok, true);
    assert.equal(aSpy.installed(), 1, 'one pre-step listener pins identity A');
    assert.equal(lastSelected(aSpy).model, 'm1', 'the switch selected the route on identity A');

    // Identity swap WITHOUT any tracked destroy path (multi-agent registry
    // reuse / external dispose): same session id, brand-new agent instance.
    const bSpy = makeSpyCtx();
    live.set(id, agentWith(bSpy, { id, provider: 'p0', model: 'm0' }));

    assert.equal((await selectSessionModel(ctx, id, 'p2', 'm2')).ok, true);
    assert.equal(aSpy.disposed(), aSpy.installed(), 'the stale identity-A listener is disposed, not reused');
    assert.equal(bSpy.installed(), 1, 'the switch installs fresh on identity B');
    assert.equal(bSpy.disposed(), 0);
    assert.equal(lastSelected(bSpy).model, 'm2', 'the switch lands on the live agent');
    assert.equal(currentSessionModel(ctx, id).model, 'm2');

    // Same-identity taps keep first-installed-wins: no re-install churn.
    assert.equal((await selectSessionModel(ctx, id, 'p3', 'm3')).ok, true);
    assert.equal(bSpy.installed(), 1, 'the same identity reuses the existing entry');
    assert.equal(currentSessionModel(ctx, id).model, 'm3');
  } finally {
    releaseModelSelection(id);
  }
});

test('a completed switch survives a later resume of the same session id (#SL-1 defect 2)', async () => {
  const id = 'conv-before-resume';
  try {
    const aSpy = makeSpyCtx();
    const live = new Map([[id, agentWith(aSpy, { id, provider: 'p0', model: 'm0' })]]);
    let resumed;
    const ctx = {
      agents: {
        list: () => [...live.values()],
        get: (key) => live.get(String(key)),
        // Host-style resume: NEW agent object + scoped context, SAME id,
        // inheriting the previous agent's provider/model.
        resume: async (options) => {
          const bSpy = makeSpyCtx();
          const agent = agentWith(bSpy, { id: String(options.resumeSessionId), provider: options.agentOptions?.provider, model: options.agentOptions?.model });
          live.set(agent.id, agent);
          resumed = { agent, spy: bSpy, dispose: async () => {} };
          return resumed;
        },
      },
      get: (name) => (name === 'llm' ? llmIdentity() : undefined),
    };

    assert.equal((await selectSessionModel(ctx, id, 'p1', 'm1')).ok, true, 'switch fully applies before the resume starts');

    const res = await resumeSession(ctx, id);
    assert.equal(res.ok, true, res.text);

    assert.equal(resumed.spy.installed(), 1, 'exactly one listener lands on the resumed agent');
    assert.equal(lastSelected(resumed.spy).model, 'm1', 'no lost update: the pre-resume switch is re-asserted on the post-resume agent');
    assert.equal(aSpy.disposed(), aSpy.installed(), 'nothing of the orphaned pre-resume listener survives');
    assert.equal(currentSessionModel(ctx, id).model, 'm1');

    // The usual dispatch flow adopts the resumed handle right after: that
    // must reuse the reinstated entry instead of stacking a second listener.
    new SessionLifecycle().adopt(res.handle);
    assert.equal(resumed.spy.installed(), 1, 'adopt() after resume adds no double listener');
  } finally {
    releaseModelSelection(id);
  }
});

test('a switch landing during a resume window converges onto the post-resume agent exactly once (#SL-1 defect 2)', async () => {
  const id = 'conv-during-resume';
  try {
    const aSpy = makeSpyCtx();
    const live = new Map([[id, agentWith(aSpy, { id, provider: 'p0', model: 'm0' })]]);
    let releaseResume;
    const resumeGate = new Promise((resolve) => { releaseResume = resolve; });
    let resumed;
    const ctx = {
      agents: {
        list: () => [...live.values()],
        get: (key) => live.get(String(key)),
        resume: async (options) => {
          await resumeGate; // paused between the entry release and the publish
          const bSpy = makeSpyCtx();
          const agent = agentWith(bSpy, { id: String(options.resumeSessionId), provider: options.agentOptions?.provider, model: options.agentOptions?.model });
          live.set(agent.id, agent);
          resumed = { agent, spy: bSpy, dispose: async () => {} };
          return resumed;
        },
      },
      get: (name) => (name === 'llm' ? llmIdentity() : undefined),
    };

    const resuming = resumeSession(ctx, id);
    // The tap runs to completion while the resume is suspended mid-swap: the
    // registry still exposes the pre-resume agent, so the value lands on an
    // entry that the resume is about to release.
    assert.equal((await selectSessionModel(ctx, id, 'late-p', 'late-m')).ok, true);
    releaseResume();
    assert.equal((await resuming).ok, true);

    assert.equal(resumed.spy.installed(), 1, 'exactly ONE listener ends up on the post-resume agent — no double install');
    assert.equal(lastSelected(resumed.spy).model, 'late-m', 'the mid-window switch converges onto the post-resume agent');
    assert.equal(aSpy.disposed(), aSpy.installed(), 'every orphaned listener (initial + mid-window) is reclaimed');
    assert.equal(currentSessionModel(ctx, id).model, 'late-m');
  } finally {
    releaseModelSelection(id);
  }
});

test('close/delete forgets the remembered switch — a later resume of the id starts clean (#SL-1 trunk)', async () => {
  const id = 'conv-forget';
  try {
    const aSpy = makeSpyCtx();
    const live = new Map([[id, agentWith(aSpy, { id, provider: 'p0', model: 'm0' })]]);
    const ctx = {
      agents: {
        list: () => [...live.values()],
        get: (key) => live.get(String(key)),
        resume: async (options) => {
          const bSpy = makeSpyCtx();
          const agent = agentWith(bSpy, { id: String(options.resumeSessionId), provider: options.agentOptions?.provider, model: options.agentOptions?.model });
          live.set(agent.id, agent);
          return { agent, dispose: async () => {} };
        },
      },
      get: (name) => (name === 'llm' ? llmIdentity() : undefined),
    };
    assert.equal((await selectSessionModel(ctx, id, 'p1', 'm1')).ok, true);

    live.delete(id); // agent gone (delete/external dispose)
    // Untracked close still funnels through the destruction trunk: the
    // selection entry AND the remembered switch must both be wiped, so the
    // result text is irrelevant here.
    await new SessionLifecycle().close(id);

    // Recreate/resume under the SAME id with a DIFFERENT inherited model.
    let resumedSpy;
    const resumeWithInheritance = {
      agents: {
        list: () => [...live.values()],
        get: (key) => live.get(String(key)),
        resume: async (options) => {
          const spy = makeSpyCtx();
          const agent = agentWith(spy, { id: String(options.resumeSessionId), provider: 'inh-p', model: 'inh-m' });
          live.set(agent.id, agent);
          resumedSpy = spy;
          return { agent, dispose: async () => {} };
        },
      },
      get: ctx.get,
    };
    const res = await resumeSession(resumeWithInheritance, id);
    assert.equal(res.ok, true, res.text);

    assert.equal(resumedSpy.installed(), 1, 'our outermost listener still pins the recreated agent');
    // Nothing was re-asserted: no model.select() fired on the fresh agent.
    assert.equal(resumedSpy.selected.length, 0, 'the dead session\'s switch does NOT resurrect — nothing is re-asserted');
    assert.equal(currentSessionModel(resumeWithInheritance, id).model, 'inh-m', 'the inherited agent default serves instead');
  } finally {
    releaseModelSelection(id);
  }
});
