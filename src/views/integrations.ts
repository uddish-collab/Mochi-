// Integration cards shown in the overview's left card — DOM ports of
// IntegrationCardView and friends from IslandViewContent.swift.
//
// Cal.com is the one simplification: macOS shows a three-level calendar
// (month → day → booking); here it is the list of upcoming bookings.

import { h, svg, clear, dot } from "./dom";
import { ICONS } from "./icons";
import { State, type AgentTask } from "../core/state";
import { Bridge } from "../core/bridge";
import { isComingSoon, pillDefinition } from "../core/pills";
import { refreshHookPills } from "../island/integrations";
import { readActivity, readPulse, readStats } from "../core/github";
import { githubDetail, githubPulseCard } from "./github";
import { t } from "../i18n/i18n";
import { githubAccountActions } from "./github-auth";

/** Same shape as the Swift `timeAgo` computed properties. */
export function timeAgo(value: unknown): string {
  const date = typeof value === "number" ? new Date(value) : new Date(String(value));
  const diff = (Date.now() - date.getTime()) / 1000;
  if (!Number.isFinite(diff)) return "";
  if (diff < 60) return t("just now");
  if (diff < 3600) return t("{n}m", { n: Math.floor(diff / 60) });
  if (diff < 86400) return t("{n}h", { n: Math.floor(diff / 3600) });
  return t("{n}d", { n: Math.floor(diff / 86400) });
}

function header(color: string, name: string, kind: string, extra?: Node): HTMLElement {
  const row = h("div", { class: "int-head" }, dot(color, 7), h("b", { text: name }), kind ? h("span", { text: kind }) : null);
  if (extra) row.append(extra);
  return row;
}

/** Highlighted first row + plain rows, the layout every list card shares. */
function listRow(accent: string, first: boolean, ...children: Node[]): HTMLElement {
  const row = h("div", { class: first ? "int-row first" : "int-row" }, dot(accent, 5), ...children);
  if (first) row.style.background = `${accent}14`;
  return row;
}

function get(id: string): Record<string, unknown> {
  return (State.integrations[id]?.data ?? {}) as Record<string, unknown>;
}

function arr(id: string, key: string): Record<string, unknown>[] {
  const v = get(id)[key];
  return Array.isArray(v) ? (v as Record<string, unknown>[]) : [];
}

// ── Not configured / idle ─────────────────────────────────────────────────────

const OPEN_URLS: Record<string, string> = {
  
  integration_github: "https://github.com",
  integration_vscode: "https://code.visualstudio.com/",
  
};

/** IntegrationCardView.statusLabel on macOS. */
export function idleStatus(
  id: string,
  info: { configured: boolean; error: string | null; githubAuthState?: string } | undefined,
  chatModel: string,
): { label: string; color: string } {
  if (isComingSoon(id)) return { label: t("Coming soon"), color: "#6B7079" };
  if (info?.error) return { label: info.error, color: "#F4505E" };
  const configured = info?.configured ?? false;
  const def = pillDefinition(id);
  const ok = (label: string) => ({ label, color: "#22C55E" });
  const missing = (label: string) => ({ label, color: "#F4505E" });
  
  // Pills driven by hooks never have a key: they are connected once the hooks
  // are in place (Mac #183). A session replaces this card; nothing is loading.
  if (def?.connect.kind === "hooks") return configured ? ok(t("Hooks installed")) : missing(t("Hooks not installed"));
  if (def?.connect.kind === "account") {
    if (id === "integration_github" && info?.githubAuthState === "missing-cli") return missing(t("GitHub CLI is not installed"));
    if (id === "integration_github" && info?.githubAuthState === "error") return missing(t("Could not read GitHub CLI account status"));
    if (id === "integration_github" && !configured) return missing(t("Sign in to GitHub CLI to load your activity"));
    return ok(t("Open your account in the browser"));
  }
  if (def?.connect.kind === "none") return ok(t("Ready · no setup needed"));
  if (def?.connect.kind === "server") return configured ? ok(t("Connected")) : missing(t("Not connected"));
  if (def?.category === "ai") {
    if (!configured) return missing(t("Key not configured"));
    return ok(id === "ai_anthropic" ? t("Key configured · {model}", { model: chatModel }) : t("Key configured"));
  }
  return configured ? ok(t("Connected · loading…")) : missing(t("Key not configured"));
}

const ICON_OPEN = '<path d="M7 17 17 7"/><path d="M8 7h9v9"/>';
const ICON_REFRESH = '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>';
function iconBtn(title: string, color: string, paths: string, onclick: () => void): HTMLElement {
  const b = h("button", { class: "int-icon", title, onclick });
  b.setAttribute("aria-label", title);
  b.style.color = color;
  b.innerHTML =
    `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" ` +
    `stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
  return b;
}

function idleCard(task: AgentTask, _openSettings: () => void): HTMLElement {
  const info = State.integrations[task.id];
  const configured = info?.configured ?? false;
  const def = pillDefinition(task.id);
  const status = idleStatus(task.id, info, State.settings.model);

  const actions = h("div", { class: "int-actions" });

  if (task.id === "integration_github" && info?.githubAuthState === "missing-cli") {
    actions.append(iconBtn(t("Install GitHub CLI"), task.color, ICON_OPEN, () =>
      void Bridge.openUrl("https://cli.github.com/")));
  }

  // Open: VS Code opens the app, everything else opens its website.
  if (task.id === "integration_vscode" || OPEN_URLS[task.id]) {
    actions.append(
      iconBtn(t("Open {name}", { name: task.name }), task.color, ICON_OPEN, () =>
        task.id === "integration_vscode"
          ? void Bridge.openInVSCode(null)
          : void Bridge.openUrl(OPEN_URLS[task.id])),
    );
  }

  // GitHub: sign in or switch account.
  if (task.id === "integration_github") {
    actions.append(githubAccountActions(configured, info?.githubAccounts ?? [], task.color));
  }

  // Refresh, or Settings when something still has to be set up.
  const hookPill = def?.connect.kind === "hooks";
  if (isComingSoon(task.id) || def?.connect.kind === "none") {
    // Nothing to set up, and nothing to refresh.
  } else if (configured && (hookPill || def?.category !== "ai")) {
    actions.append(
      iconBtn(t("Refresh"), task.color, ICON_REFRESH, () =>
        void (hookPill ? refreshHookPills() : task.id === "integration_github"
          ? Bridge.githubRefreshNow()
          : Bridge.refreshIntegration(task.id))),
    );
  }

  // Only say something when it matters: green "all good" lines are left out.
  const showStatus = status.color !== "#22C55E";
  return h(
    "div",
    { class: "int-card" },
    header(task.color, task.name, ""),
    showStatus
      ? h("div", { class: "int-status" }, dot(status.color, 5), h("span", { text: status.label }))
      : null,
    actions,
  );
}
function statRow(icon: string, color: string, label: string, value: string): HTMLElement {
  return h(
    "div",
    { class: "int-stat" },
    h("i", { class: "int-stat-icon", style: `color:${color}` }, svg(icon, 10)),
    h("span", { class: "int-stat-label", text: label }),
    h("span", { class: "int-stat-value", text: value }),
  );
}

function githubCard(): HTMLElement {
  const info = State.integrations.integration_github;
  const d = get("integration_github");
  const stars = Number(d.totalStars ?? 0);
  const repos = Number(d.totalRepos ?? 0);
  const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  return h(
    "div",
    { class: "int-card" },
    header("#F4505E", "GitHub", t("Overview")),
    h(
      "div",
      { class: "int-stats" },
      statRow(ICONS.star, "#F5A524", t("Total stars"), fmt(stars)),
      statRow(ICONS.stack, "#6B7079", t("Repositories"), String(repos)),
    ),
    githubAccountActions(info?.configured ?? false, info?.githubAccounts ?? [], "#F4505E"),
    info?.configured
      ? iconBtn(t("Refresh"), "#F4505E", ICON_REFRESH, () => void Bridge.githubRefreshNow())
      : null,
  );
}

export interface IntegrationCardHooks {
  detailOpen: boolean;
  openDetail(): void;
  closeDetail(): void;
  openSettings(): void;
}

/** True when this integration has data worth showing instead of the idle card. */
export function hasIntegrationData(id: string): boolean {
  const info = State.integrations[id];
  if (!info || info.error) return false;
  if (id === "integration_github") {
    return get(id).totalRepos != null || readPulse(get(id)) != null;
  }
  return false;
}

export function renderIntegrationCard(task: AgentTask, hooks: IntegrationCardHooks): HTMLElement {
  if (!hasIntegrationData(task.id)) return idleCard(task, hooks.openSettings);

  // With the pulse in, GitHub gets the Mac's richer card and its lists.
  if (task.id === "integration_github") {
    const d = get(task.id);
    const pulse = readPulse(d);
    if (pulse) {
      return hooks.detailOpen
        ? githubDetail(pulse, readStats(d), readActivity(d), hooks.closeDetail)
        : githubPulseCard(pulse, readStats(d), readActivity(d), hooks.openDetail);
    }
    return githubCard();
  }

  return idleCard(task, hooks.openSettings);
}

export { clear };
