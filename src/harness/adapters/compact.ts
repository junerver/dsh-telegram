/**
 * Manual compaction through the host-provided `ctx.compaction` engine — the
 * exact seam `/compact` uses, so behavior stays consistent with the harness.
 */
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-compaction";
import type {} from "@deepseek-ai/dsh-agent";
import type {} from "@deepseek-ai/dsh-session";
import { type Language, translate } from "../../i18n.js";
import { fail, ok, type AdapterResult } from "./types.js";

/** Manual compaction summarizes long histories, so it gets real room — but a
 * hung compaction engine must not suspend Telegram command processing forever
 * (the AbortController used to never fire). Same race shape as host.ts's
 * withFsTimeout; the controller is also aborted so signal-aware engines stop
 * their work immediately. */
const COMPACT_TIMEOUT_MS = 120_000;

// TODO(main): compactCurrent's caller (core/dispatch.ts) has no language in
// scope here, so `lang` defaults to the fork default (zh). Thread the chat
// language through if per-chat localization is required.
export async function compactCurrent(ctx: Context, agentId?: string, lang: Language = "zh"): Promise<AdapterResult> {
  const t = translate(lang);
  const agents = ctx.agents?.list() ?? [];
  const agent = agentId !== undefined ? agents.find((a) => a.id === agentId) : agents[0];
  if (!agent) return fail(t("compact.noAgent"));
  if (agent.status !== "idle") return fail(t("compact.busy"));
  if (!ctx.compaction) return fail(t("compact.unavailable"));
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      ctx.compaction.compactNow(agent, controller.signal),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`compaction timed out after ${COMPACT_TIMEOUT_MS}ms`);
          controller.abort(err);
          reject(err);
        }, COMPACT_TIMEOUT_MS);
      }),
    ]);
    if (result === null) return ok(t("compact.empty"));
    return ok(t("compact.done", { count: result.shadowedSeqs.length, tokens: result.shadowedTokenCount }));
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
