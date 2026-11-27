/**
 * Misc-domain cards for dsh-telegram.
 *
 * Everything that has no tighter home: the plugins roster (openPluginsCard),
 * skills (openSkillsCard), the subagents browser + detail + continuable
 * probe (openSubagentsCard / openSubagentDetailCard / isContinuableSubagent),
 * background jobs (openJobsCard), dynamic cordis plugins
 * (openDynamicCordisCard), host capabilities (openCapabilitiesCard), message
 * feedback (openFeedbackListCard) and the small display cards — mode,
 * allowed chats, watch, telegram settings, about (openModeCard ..
 * openAboutCard).
 *
 * Plugin-root layer: may import ./harness/... and ./telegram/..., never a dsh
 * package beyond what index.ts itself imports. All plugin-root singletons
 * arrive through one deps object so this module owns no mutable wiring of
 * its own.
 */
import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { TelegramConfig } from "../config.js";
import { mountToken } from "../config.js";
import { listPlugins } from "../harness/adapters/plugins.js";
import { listSkills } from "../harness/adapters/skills.js";
import { listSubagents } from "../harness/adapters/subagents.js";
import { listFeedback } from "../harness/adapters/feedback.js";
import { listJobs } from "../harness/adapters/jobs.js";
import { listDynamicCordis } from "../harness/adapters/dynamicCordis.js";
import { missingServices, probeCapabilities } from "../harness/adapters/capabilities.js";
import { modeSummary } from "../harness/adapters/mode.js";
import { plain, truncate } from "../telegram/html.js";
import { DOT, bold, headerLine, metaJoin, mono, relTime } from "../telegram/ui.js";
import {
  buildBackKeyboard,
  buildCapabilitiesKeyboard,
  buildPagingKeyboard,
  buildPluginLifecycleKeyboard,
  buildSkillsKeyboard,
  buildSubagentDetailKeyboard,
  buildSubagentsKeyboard,
  type PluginRow,
} from "../telegram/keyboard.js";
import type { TelegramTransport } from "../telegram/transport.js";
import { withTimeout, type CardLoad, type OpenCard } from "../core/cards.js";
import { translate, type Translator } from "../i18n.js";

/** One slow subagent listing must never latch a shared sync promise forever:
 * every later panel refresh would otherwise await the same stuck promise.
 * Shared with index.ts's refreshStatusSubagents. */
export const STATUS_SUBAGENTS_TIMEOUT_MS = 5000;

/** Structural slice of the plugin-root state singleton this module reads. */
interface MiscCardsStateSlice {
  /** Active project root (skills cwd fallback, About card). */
  readonly workspaceRoot: string;
  /** Live config (mode name, allowed chats, watch, outbound settings). */
  readonly config: TelegramConfig;
  /** Live transport (About card bot info). Undefined while unmounted. */
  readonly transport: TelegramTransport | undefined;
  /** Whether Telegram long-polling is on (Watch card). */
  readonly watching: boolean;
}

export interface MiscCardsDeps {
  state: MiscCardsStateSlice;
  /** Plugin version reported by the About card (index.ts export). */
  version: string;
  requireCtx(): Context;
  currentAgent(chatId?: number): Agent | undefined;
  boundSessionCwd(ctx: Context, agentId: string | undefined): string | undefined;
  cardLoad: CardLoad;
  openCard: OpenCard;
  token(payload: Record<string, string>, chatId?: number): string;
  log(message: string, error?: unknown): void;
}

/** Build the misc-domain cards. Called once by index.ts; every card closes
 * over the shared deps like the previous module-scope closures did over
 * index.ts singletons. */
export function createMiscCards(deps: MiscCardsDeps): {
  openPluginsCard(chatId: number, page?: number): Promise<void>;
  openSkillsCard(chatId: number): Promise<void>;
  openSubagentsCard(chatId: number): Promise<void>;
  isContinuableSubagent(parentId: string, childId: string): Promise<boolean>;
  openSubagentDetailCard(chatId: number, parentId: string, childId: string): Promise<void>;
  openJobsCard(chatId: number, page?: number): Promise<void>;
  openDynamicCordisCard(chatId: number): Promise<void>;
  openCapabilitiesCard(chatId: number): Promise<void>;
  openFeedbackListCard(chatId: number, sessionId: string): Promise<void>;
  openModeCard(chatId: number): Promise<void>;
  openAllowedCard(chatId: number): Promise<void>;
  openWatchCard(chatId: number): Promise<void>;
  openSettingsCard(chatId: number): Promise<void>;
  openAboutCard(chatId: number): Promise<void>;
} {
  const { state, version, requireCtx, currentAgent, boundSessionCwd, cardLoad, openCard, token, log } = deps;

  /** Translator bound to the live UI language (read per call so a language
   * change hot-applies without a restart). */
  const t: Translator = (key, params) => translate(state.config.language ?? "zh")(key, params);

  /** Plugin inventory page size. */
  const PLUGINS_PAGE_SIZE = 20;

  async function openPluginsCard(chatId: number, page = 0): Promise<void> {
    const ctx = requireCtx();
    const plugins = listPlugins(ctx);
    const totalPages = Math.max(1, Math.ceil(plugins.length / PLUGINS_PAGE_SIZE));
    const safe = Math.max(0, Math.min(page, totalPages - 1));
    const pageItems = plugins.slice(safe * PLUGINS_PAGE_SIZE, (safe + 1) * PLUGINS_PAGE_SIZE);
    const lines = [headerLine("\u{1F50C}", t("plugins.title"), `${plugins.length}`, t("plugins.page", { page: safe + 1, pages: totalPages })), ""];
    for (const plugin of pageItems) {
      lines.push(`${plugin.enabled ? "\u2705" : "\u26AA"} ${bold(truncate(plugin.moduleName ?? plugin.entryId, 36))} ${DOT}${plain(plugin.fiberPhase ?? "\u2014")}`);
    }
    const dynamic = listDynamicCordis(ctx);
    if (dynamic.length > 0) {
      lines.push("", t("plugins.dynamicPackages", { count: dynamic.length }));
      for (const row of dynamic.slice(0, 10)) lines.push(`\u2022 ${mono(String(row.pluginId))}`);
    }
    lines.push("", t("plugins.toggleHint"));
    await openCard(chatId, lines.join("\n"), buildPagingKeyboard({
      ...(safe > 0 ? { previous: token({ action: "plugins-page", page: String(safe - 1) }, chatId) } : {}),
      ...(safe + 1 < totalPages ? { next: token({ action: "plugins-page", page: String(safe + 1) }, chatId) } : {}),
      back: "m:back",
    }));
  }

  async function openSkillsCard(chatId: number): Promise<void> {
    const ctx = requireCtx();
    const agent = currentAgent(chatId);
    // Web skill.list is addressed by session + cwd + scope: pass the live
    // session's project root (header cwd, else the workspace root) and ask for
    // the user-invocable scope, then filter client-side for registries that
    // ignore the scope option.
    const cwd = boundSessionCwd(ctx, agent?.id) ?? state.workspaceRoot;
    const skills = await cardLoad(chatId, "skills list", () => listSkills(ctx, { ...(agent?.id === undefined ? {} : { sessionId: agent.id }), cwd, scope: "user" }));
    if (skills === undefined) return;
    const userSkills = skills.filter((skill) => skill.userInvocable);
    const lines = [headerLine("\u{1F9D1}\u200D\u{1F3EB}", t("skills.title"), t("skills.userInvocableCount", { count: userSkills.length })), ""];
    for (const skill of userSkills.slice(0, 30)) {
      lines.push(metaJoin(`\u2022 ${bold(skill.name)}`, plain(skill.source)));
      lines.push(`  ${plain(truncate(skill.description, 80))}`);
      lines.push(metaJoin(t("skills.model", { value: skill.modelInvocable ? t("skills.yes") : t("skills.no") }), t("skills.provider", { value: plain(skill.provider) })));
    }
    if (userSkills.length > 30) lines.push(t("skills.moreNotShown", { count: userSkills.length - 30 }));
    if (skills.length === 0) lines.push(t("skills.noneRegistered"));
    else if (userSkills.length === 0) lines.push(t("skills.noneInvocable"));
    else if (userSkills.length < skills.length) lines.push("", t("skills.modelOnlyHidden", { count: skills.length - userSkills.length }));
    await openCard(chatId, lines.join("\n"), buildSkillsKeyboard());
  }

  async function openSubagentsCard(chatId: number): Promise<void> {
    const agent = currentAgent(chatId);
    if (!agent) {
      await openCard(chatId, t("subagents.noLiveAgent"), buildBackKeyboard());
      return;
    }
    const entries = await cardLoad(chatId, "subagents list", () => listSubagents(requireCtx(), agent.id));
    if (entries === undefined) return;
    const lines = [headerLine("\u{1F916}", t("subagents.title"), mono(truncate(agent.id, 24)), `${entries.length}`), ""];
    for (const entry of entries.slice(0, 15)) {
      const flags: string[] = [entry.kind, entry.activity];
      if (entry.mode !== undefined) flags.push(entry.mode);
      if (entry.hasChildren === true) flags.push(t("subagents.children"));
      flags.push(entry.parentAvailable === false ? t("subagents.parentUnavailable") : t("subagents.parentAvailable"));
      lines.push(metaJoin(`\u2022 ${mono(truncate(entry.id, 28))}`, ...flags, entry.label !== undefined ? plain(truncate(entry.label, 20)) : undefined));
      if (entry.kind === "diagnostic") lines.push(t("subagents.reason", { reason: plain(entry.reason ?? t("subagents.unavailable")) }));
    }
    if (entries.length > 15) lines.push(t("subagents.moreNotShown", { count: entries.length - 15 }));
    if (entries.length === 0) lines.push(t("subagents.none"));
    const rows = entries.slice(0, 15).map((entry) => ({ id: entry.id, cb: token({ action: "subagent", parentId: agent.id, childId: entry.id }, chatId) }));
    await openCard(chatId, lines.join("\n"), buildSubagentsKeyboard(rows));
  }

  async function isContinuableSubagent(parentId: string, childId: string): Promise<boolean> {
    try {
      const entries = await withTimeout(listSubagents(requireCtx(), parentId), STATUS_SUBAGENTS_TIMEOUT_MS, "subagents.listChildren");
      return entries.some((entry) => entry.id === childId && entry.kind === "child" && entry.mode === "continuable");
    } catch {
      return false;
    }
  }

  async function openSubagentDetailCard(chatId: number, parentId: string, childId: string): Promise<void> {
    const entries = await cardLoad(chatId, "subagents list", () => listSubagents(requireCtx(), parentId));
    if (entries === undefined) return;
    const entry = entries.find((candidate) => candidate.id === childId);
    const lines = [
      headerLine("\u{1F916}", truncate(childId, 32)),
      "",
      metaJoin(t("subagentDetail.parent"), mono(truncate(parentId, 24))),
      entry === undefined
        ? t("subagentDetail.notListed")
        : metaJoin(
            t("subagentDetail.kind", { kind: entry.kind }),
            t("subagentDetail.activity", { activity: entry.activity }),
            entry.mode !== undefined ? t("subagentDetail.mode", { mode: entry.mode }) : undefined,
            entry.hasChildren === true ? t("subagentDetail.hasChildren") : undefined,
            entry.parentAvailable === false ? t("subagentDetail.parentUnavailable") : undefined,
          ),
      entry?.label !== undefined ? metaJoin(t("subagentDetail.label"), plain(truncate(entry.label, 40))) : "",
      entry?.kind === "diagnostic" ? t("subagents.reason", { reason: plain(entry.reason ?? t("subagents.unavailable")) }) : "",
    ].filter((line) => line !== "");
    const continuable = entry?.kind === "child" && entry.mode === "continuable";
    const callbacks = {
      ...(continuable
        ? {
            prompt: token({ action: "subagent-prompt", parentId, childId }, chatId),
            interrupt: token({ action: "subagent-interrupt", parentId, childId }, chatId),
          }
        : {}),
      history: token({ action: "subagent-history", parentId, childId }, chatId),
    };
    if (!continuable) lines.push("", t("subagentDetail.notContinuable"));
    await openCard(chatId, lines.join("\n"), buildSubagentDetailKeyboard(callbacks));
  }

  const JOBS_PAGE_SIZE = 20;

  async function openJobsCard(chatId: number, page = 0): Promise<void> {
    const agent = currentAgent(chatId);
    const jobs = listJobs(requireCtx(), agent?.id);
    const totalPages = Math.max(1, Math.ceil(jobs.length / JOBS_PAGE_SIZE));
    const safe = Math.max(0, Math.min(page, totalPages - 1));
    const pageItems = jobs.slice(safe * JOBS_PAGE_SIZE, (safe + 1) * JOBS_PAGE_SIZE);
    const lines = [headerLine("\u{1F3D7}\uFE0F", t("jobs.title"), `${jobs.length}`, t("plugins.page", { page: safe + 1, pages: totalPages })), ""];
    for (const job of pageItems) {
      lines.push(metaJoin(`\u2022 ${bold(job.kind)} ${mono(job.id)}`, job.status, job.detail !== undefined ? plain(truncate(job.detail, 30)) : undefined));
      lines.push(`  ${plain(truncate(job.label, 60))} \u00B7 ${t("jobs.started", { time: relTime(job.startedAt) })}`);
    }
    if (jobs.length === 0) lines.push(t("jobs.none"));
    await openCard(chatId, lines.join("\n"), buildPagingKeyboard({
      ...(safe > 0 ? { previous: token({ action: "jobs-page", page: String(safe - 1) }, chatId) } : {}),
      ...(safe + 1 < totalPages ? { next: token({ action: "jobs-page", page: String(safe + 1) }, chatId) } : {}),
      back: "m:back",
    }));
  }

  async function openDynamicCordisCard(chatId: number): Promise<void> {
    const rows = listDynamicCordis(requireCtx());
    // B-5r mint side: stamp the chat's currently bound session into the
    // lifecycle tokens so plugin-run/stop/remove-confirm act on that session
    // even after a rebind; with no live agent the field is omitted exactly as
    // before and the consumer falls back to its current resolution.
    const agent = currentAgent(chatId);
    const agentStamp: Record<string, string> = agent?.id !== undefined ? { agentId: agent.id } : {};
    const lines = [headerLine("\u{1F9F0}", t("dynamic.title"), `${rows.length}`), ""];
    const pluginRows: PluginRow[] = [];
    for (const row of rows.slice(0, 15)) {
      const pluginId = String(row.pluginId);
      const running = row.activeRun !== undefined && row.activeRun !== null;
      const current = row.currentPackageId === undefined || row.currentPackageId === null ? undefined : String(row.currentPackageId);
      const versions = Array.isArray(row.packages) ? row.packages.length : 0;
      lines.push(
        metaJoin(
          `\u2022 ${bold(pluginId)}`,
          t("dynamic.pkg", { count: versions }),
          current !== undefined ? `@ ${mono(truncate(current, 18))}` : undefined,
          running ? t("dynamic.running") : undefined,
        ),
      );
      pluginRows.push({
        pluginId,
        running,
        callbacks: {
          run: token({ action: "plugin-run", pluginId, ...agentStamp }, chatId),
          stop: token({ action: "plugin-stop", pluginId, ...agentStamp }, chatId),
          remove: token({ action: "plugin-remove", pluginId, ...agentStamp }, chatId),
        },
      });
    }
    if (rows.length === 0) {
      lines.push(t("dynamic.none"), "", t("dynamic.installIntro"), t("dynamic.addHint"), '{"name": "my-decoder", "purpose": "...", "host": "<js source>"}', t("dynamic.hostHalf"));
    }
    await openCard(chatId, lines.join("\n"), buildPluginLifecycleKeyboard(pluginRows));
  }

  async function openCapabilitiesCard(chatId: number): Promise<void> {
    const caps = probeCapabilities(requireCtx());
    // 🧪 probe: this card literally probes which host services answer.
    const lines = [headerLine("\u{1F9EA}", t("capabilities.title")), ""];
    for (const [key, available] of Object.entries(caps) as [string, boolean][]) {
      lines.push(`${available ? "\u2705" : "\u274C"} ${mono(key)}`);
    }
    const missing = missingServices(requireCtx());
    if (missing.length > 0) lines.push("", t("capabilities.missing", { list: missing.map(plain).join(", ") }));
    await openCard(chatId, lines.join("\n"), buildCapabilitiesKeyboard());
  }

  async function openFeedbackListCard(chatId: number, sessionId: string): Promise<void> {
    const items = await cardLoad(chatId, "feedback list", () => listFeedback(requireCtx(), sessionId));
    if (items === undefined) return;
    const lines = [headerLine("\u{1F4CB}", t("feedback.title"), mono(truncate(sessionId, 24)), `${items.length}`), ""];
    const rows: { text: string; callback_data: string }[][] = [];
    for (const item of items.slice(0, 20)) {
      lines.push(`\u2022 ${item.rating === "positive" ? "\u{1F44D}" : "\u{1F44E}"} [${item.messageId.slice(0, 8)}]${item.note ? ` ${plain(truncate(item.note, 40))}` : ""}`);
      rows.push([
        {
          text: t("feedback.delete", { id: item.messageId.slice(0, 8) }),
          callback_data: token({ action: "feedback-delete", sessionId, messageId: item.messageId, ifVersion: item.version }, chatId),
        },
      ]);
    }
    if (items.length === 0) lines.push(t("feedback.noneYet"));
    rows.push([{ text: t("generic.back"), callback_data: "m:back" }]);
    await openCard(chatId, lines.join("\n"), { inline_keyboard: rows });
  }

  async function openModeCard(chatId: number): Promise<void> {
    const mode = modeSummary();
    const displayName = state.config.mode?.name;
    const lines = [
      headerLine("\u{1F3AD}", t("mode.title"), displayName !== undefined ? bold(displayName) : undefined),
      "",
      plain(mode.note),
      metaJoin(t("mode.profiles"), mode.profiles.length > 0 ? mode.profiles.map(plain).join(", ") : t("mode.noneFound")),
    ];
    lines.push("", t("mode.switchHint"));
    await openCard(chatId, lines.join("\n"), buildBackKeyboard());
  }

  async function openAllowedCard(chatId: number): Promise<void> {
    const allowed = state.config.security.allowedChatIds;
    const lines = [headerLine("\u{1F510}", t("allowed.title"), `${allowed.length}`), ""];
    for (const id of allowed) lines.push(`\u2022 ${mono(String(id))}`);
    if (allowed.length === 0) lines.push(t("allowed.none"));
    await openCard(chatId, lines.join("\n"), {
      inline_keyboard: [
        [{ text: t("allowed.allowThisChat"), callback_data: "m:allowthis" }],
        [{ text: t("generic.back"), callback_data: "m:back" }],
      ],
    });
  }

  async function openWatchCard(chatId: number): Promise<void> {
    // The icon carries the state: green while polling, red while paused.
    const lines = [
      headerLine(state.watching ? "\u{1F7E2}" : "\u{1F534}", t("watch.title"), state.watching ? t("watch.pollingOn") : t("watch.pollingOff"), t("watch.autoStart", { value: state.config.watch.autoStart ? t("skills.yes") : t("skills.no") })),
    ];
    await openCard(chatId, lines.join("\n"), {
      inline_keyboard: [
        [{ text: state.watching ? t("watch.pause") : t("watch.start"), callback_data: "m:watchtoggle" }],
        [{ text: t("generic.back"), callback_data: "m:back" }],
      ],
    });
  }

  async function openSettingsCard(chatId: number): Promise<void> {
    const c = state.config.outbound;
    const lines = [
      headerLine("\u2699\uFE0F", t("settings.title")),
      "",
      metaJoin(t("settings.parseMode"), mono(c.parseMode)),
      metaJoin(t("settings.disableNotification"), String(c.disableNotification)),
      metaJoin(t("settings.maxRetries", { value: c.maxRetries }), t("settings.sendRate", { value: c.sendRatePerSecond })),
      metaJoin(t("settings.maxMessageLength"), mono(String(c.maxMessageLength))),
      "",
      t("settings.editHint"),
      "",
      t("settings.hostCredHint"),
    ];
    await openCard(chatId, lines.join("\n"), {
      inline_keyboard: [[{ text: t("generic.back"), callback_data: "m:back" }]],
    });
  }

  async function openAboutCard(chatId: number): Promise<void> {
    const bot = state.transport ? await state.transport.botInfo().catch(() => undefined) : undefined;
    const lines = [
      headerLine("\u2139\uFE0F", "dsh-telegram", `v${version}`),
      "",
      metaJoin(t("about.bot"), bot !== undefined ? mono(`@${bot.username} (${bot.id})`) : t("about.notConnected")),
      metaJoin(t("about.token"), mountToken() !== undefined ? mono(t("about.tokenSet")) : mono(t("about.tokenMissing"))),
      metaJoin(t("about.workspace"), mono(truncate(state.workspaceRoot, 40))),
    ];
    await openCard(chatId, lines.join("\n"), {
      inline_keyboard: [[{ text: t("generic.back"), callback_data: "m:back" }]],
    });
  }

  return {
    openPluginsCard, openSkillsCard, openSubagentsCard, isContinuableSubagent, openSubagentDetailCard,
    openJobsCard, openDynamicCordisCard, openCapabilitiesCard, openFeedbackListCard,
    openModeCard, openAllowedCard, openWatchCard, openSettingsCard, openAboutCard,
  };
}
