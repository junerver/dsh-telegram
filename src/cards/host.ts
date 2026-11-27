/**
 * Host-domain cards for dsh-telegram.
 *
 * Host settings namespaces (openHostSettingsCard), one namespace's document
 * view (openSettingsNamespaceCard), the credential ref roster
 * (openCredentialsCard), the host overview (openHostCard) and the
 * breadcrumb host directory browser (openHostDirectoryCard).
 *
 * Plugin-root layer: may import ./harness/... and ./telegram/..., never a dsh
 * package beyond what index.ts itself imports. All plugin-root singletons
 * arrive through one deps object so this module owns no mutable wiring of
 * its own.
 */
import { homedir } from "node:os";
import { join, parse, resolve } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import type { TelegramConfig } from "../config.js";
import { describeSettings } from "../harness/adapters/settings.js";
import { listCredentialRefs } from "../harness/adapters/credentials.js";
import { breadcrumbSegments, describeHost, listDirectory, parentOf } from "../harness/adapters/host.js";
import { plain, truncate } from "../telegram/html.js";
import { headerLine } from "../telegram/ui.js";
import { buildCredentialsKeyboard, buildHostKeyboard, buildProjectKeyboard, buildSettingsKeyboard } from "../telegram/keyboard.js";
import type { OpenCard } from "../core/cards.js";
import { translate, type Translator } from "../i18n.js";

/** Structural slice of the plugin-root state singleton this module reads. */
interface HostCardsStateSlice {
  /** Active project root (host card cwd context). */
  readonly workspaceRoot: string;
  /** Live config — security.browseRoots gates every directory listing. */
  readonly config: TelegramConfig;
}

export interface HostCardsDeps {
  state: HostCardsStateSlice;
  requireCtx(): Context;
  openCard: OpenCard;
  token(payload: Record<string, string>, chatId?: number): string;
}

/** Build the host-domain cards. Called once by index.ts; every card closes
 * over the shared deps like the previous module-scope closures did over
 * index.ts singletons. */
export function createHostCards(deps: HostCardsDeps): {
  openHostSettingsCard(chatId: number): Promise<void>;
  openSettingsNamespaceCard(chatId: number, ns: string): Promise<void>;
  openCredentialsCard(chatId: number): Promise<void>;
  openHostCard(chatId: number): Promise<void>;
  openHostDirectoryCard(chatId: number, path: string, page?: number): Promise<void>;
} {
  const { state, requireCtx, openCard, token } = deps;

  /** Translator bound to the live UI language (read per call so a language
   * change hot-applies without a restart). */
  const t: Translator = (key, params) => translate(state.config.language ?? "zh")(key, params);

  async function openHostSettingsCard(chatId: number): Promise<void> {
    const { writable, hasDocument, documentPath, namespaces, internalNamespaces } = describeSettings(requireCtx());
    const lines = [headerLine("\u2699\uFE0F", t("hostSettings.title"), t("hostSettings.writable", { writable: String(writable) }), t("hostSettings.document", { document: hasDocument ? plain(truncate(documentPath ?? "yes", 48)) : t("hostSettings.documentNone") })), ""];
    for (const ns of namespaces.slice(0, 15)) {
      const secrets = ns.secrets.filter((secret) => secret.set).length;
      lines.push(t("hostSettings.namespaceRow", { ns: plain(truncate(ns.ns, 36)), applies: plain(ns.applies), revision: ns.revision, secrets }));
    }
    if (namespaces.length === 0) lines.push(t("hostSettings.none"));
    if (internalNamespaces.length > 0) {
      lines.push("", t("hostSettings.outsideBoundary", { list: `${internalNamespaces.slice(0, 8).map(plain).join(", ")}${internalNamespaces.length > 8 ? "\u2026" : ""}` }));
    }
    lines.push("", t("hostSettings.footer"));
    await openCard(chatId, lines.join("\n"), buildSettingsKeyboard(namespaces.map((ns) => ns.ns)));
  }

  async function openSettingsNamespaceCard(chatId: number, ns: string): Promise<void> {
    const { namespaces } = describeSettings(requireCtx());
    const view = namespaces.find((candidate) => candidate.ns === ns);
    if (!view) return openHostSettingsCard(chatId);
    const lines = [
      headerLine("\u2699\uFE0F", truncate(ns, 40)),
      "",
      t("hostNs.appliesRevision", { applies: plain(view.applies), revision: view.revision }),
      view.schema !== undefined ? t("hostNs.schema", { schema: plain(truncate(JSON.stringify(view.schema), 300)) }) : t("hostNs.schemaNotDeclared"),
      // RF-3: the settings contract types value as unknown (undefined allowed);
      // JSON.stringify(undefined) returns undefined and truncate would crash
      // reading .length, so render null like every other JSON line.
      t("hostNs.value", { value: plain(truncate(JSON.stringify(view.value ?? null), 300)) }),
      view.user !== undefined ? t("hostNs.user", { user: plain(truncate(JSON.stringify(view.user), 200)) }) : "",
      t("hostNs.secrets", { list: view.secrets.map((secret) => `${plain(secret.path.join("."))}=${secret.set ? t("hostNs.secretSet") : t("hostNs.secretUnset")}`).join(", ") || t("hostNs.secretNone") }),
    ].filter((line) => line !== "");
    await openCard(chatId, lines.join("\n"), buildSettingsKeyboard([ns]));
  }

  async function openCredentialsCard(chatId: number): Promise<void> {
    const refs = await listCredentialRefs(requireCtx());
    const lines = [
      headerLine("\u{1F511}", t("credentials.title")),
      "",
      t("credentials.describe"),
      t("credentials.setUnset"),
      "",
      refs.length > 0 ? t("credentials.availableRefs", { count: refs.length }) : t("credentials.noRoster"),
      ...refs.slice(0, 12).map((ref) => `\u2022 ${plain(ref)}`),
      refs.length > 12 ? `\u2026 +${refs.length - 12}` : "",
      "",
      t("credentials.secretNeverReturned"),
    ].filter((line) => line !== "");
    await openCard(chatId, lines.join("\n"), buildCredentialsKeyboard(refs.slice(0, 12).map((ref) => ({ ref, cb: token({ action: "credential-show", ref }, chatId) }))));
  }

  async function openHostCard(chatId: number): Promise<void> {
    // No hardcoded version: the host version comes from the hostInfo seam or
    // DSH_VERSION; when the profile exposes neither, say so instead of showing
    // a bridge-owned number (the bridge version lives in About).
    const host = describeHost(requireCtx(), state.workspaceRoot);
    const lines = [
      headerLine("\u{1F5A5}", t("host.title")),
      "",
      t("host.versionLine", { version: host.version ? plain(host.version) : t("host.versionUnknown"), cwd: plain(truncate(host.cwd, 40)) }),
      t("host.modelLine", { provider: host.provider ? `${plain(host.provider)}/` : "", model: host.model ? plain(host.model) : t("host.modelDefault") }),
      t("host.attachedLine", { sessions: host.attachedSessions, canOpenPath: String(host.canOpenPath) }),
      "",
      t("host.footer"),
    ];
    await openCard(chatId, lines.join("\n"), buildHostKeyboard());
  }

  const HOST_BROWSE_PAGE_SIZE = 20;

  /** Telegram-native host.listDirectory: clickable breadcrumb browsing instead
   * of a raw `/ls` dump. Directories are buttons; files are only counted so a
   * large folder never overflows the callback keyboard. */
  async function openHostDirectoryCard(chatId: number, path: string, page = 0): Promise<void> {
    const target = resolve(path);
    const res = await listDirectory(target, state.config.security.browseRoots);
    const dirs = (res.entries ?? []).filter((entry) => entry.kind === "directory");
    const files = (res.entries ?? []).length - dirs.length;
    const totalPages = Math.max(1, Math.ceil(dirs.length / HOST_BROWSE_PAGE_SIZE));
    const safe = Math.max(0, Math.min(page, totalPages - 1));
    const pageDirs = dirs.slice(safe * HOST_BROWSE_PAGE_SIZE, (safe + 1) * HOST_BROWSE_PAGE_SIZE);
    const lines = [
      res.ok ? headerLine("\u{1F4C2}", truncate(target, 80)) : headerLine("\u274C", truncate(target, 80)),
      "",
      res.ok
        ? t("hostBrowse.stats", { dirs: dirs.length, files, page: safe + 1, pages: totalPages })
        : t("hostBrowse.cannotList", { error: plain(res.text) }),
      "",
    ];
    if (res.ok && pageDirs.length === 0) lines.push(t("hostBrowse.filesOnly"));
    // Breadcrumb: every ancestor up to the current directory is one tap.
    const crumbs = breadcrumbSegments(target);
    if (res.ok && crumbs.length > 1) {
      const shown = crumbs.length > 3 ? [{ label: "\u2026", path: crumbs[crumbs.length - 3]!.path }, ...crumbs.slice(-2)] : crumbs.slice(0, -1);
      lines.splice(2, 0, shown.map((crumb) => plain(crumb.label)).join(" \u203A "));
    }
    await openCard(chatId, lines.join("\n"), buildProjectKeyboard(
      pageDirs.map((entry) => ({ label: entry.name, cb: token({ action: "host-open", path: join(target, entry.name) }, chatId) })),
      {
        up: token({ action: "host-open", path: parentOf(target) }, chatId),
        home: token({ action: "host-open", path: homedir() }, chatId),
        root: token({ action: "host-open", path: parse(target).root }, chatId),
        breadcrumb: (res.ok && crumbs.length > 1 ? (crumbs.length > 3 ? [{ label: "\u2026", path: crumbs[crumbs.length - 3]!.path }, ...crumbs.slice(-2)] : crumbs.slice(0, -1)) : []).map(
          (crumb) => ({ label: crumb.label, cb: token({ action: "host-open", path: crumb.path }, chatId) }),
        ),
        paging: [
          ...(safe > 0 ? [{ text: t("hostBrowse.prev"), cb: token({ action: "host-page", path: target, page: String(safe - 1) }, chatId) }] : []),
          ...(safe + 1 < totalPages ? [{ text: t("hostBrowse.more"), cb: token({ action: "host-page", path: target, page: String(safe + 1) }, chatId) }] : []),
        ],
        newFolder: token({ action: "host-mkdir-prompt", path: target }, chatId),
        close: "m:host",
      },
    ));
  }

  return { openHostSettingsCard, openSettingsNamespaceCard, openCredentialsCard, openHostCard, openHostDirectoryCard };
}
