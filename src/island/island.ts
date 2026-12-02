// The island: DOM shell, sizing animation, Momo placement, mouse handling.
// Mirrors IslandRootView.swift + IslandWindowController.swift.

import { invoke } from "@tauri-apps/api/core";
import { Tracked, Spring, clamp } from "../core/anim";
import { Bridge, IS_TAURI } from "../core/bridge";
import {
  EXPANDED_CORNER, EXPANDED_W, NOTCH_W, PANEL_H, PANEL_W,
  ROUNDED_CORNER, VIEW_LAYOUTS, botGlowColor, botGlowOpacity, botPosition, chatPromptHeight,
  islandSize,
  type BotEmoteName, type IslandMode, type IslandViewName,
} from "../core/layout";
import { Sound } from "../core/sound";
import { DEFAULT_SETTINGS, State } from "../core/state";
import {
  SHORTCUTS, SHORTCUT_TEXT, displayKeys, effective,
  recordPress, type Binding,
} from "../core/shortcuts";
import { BotEngine, hexToRGB } from "../momo/engine";
import { Greeting } from "../momo/greeting";
import { createMiniBot, pruneMiniBots, syncMiniBotStates, tickMiniBots } from "../momo/minibots";
import { SeasonCache, parseOutfit } from "../momo/wardrobe";
import { buildHeader, buildViews, type ViewActions, type ViewHost } from "../views/views";
import { h, clear, svg } from "../views/dom";
import { ICONS } from "../views/icons";
import { LANGUAGES, resolveLanguage, setLanguage, systemLanguages, t, tl } from "../i18n/i18n";
import { IslandStateMachine } from "./fsm";
import { DesktopLink } from "./desktop";
import type { ViewCommand } from "./shortcuts";
import { DRAG_THRESHOLD } from "../momo/desktop-logic";

type TodoTask = { text: string; done: boolean };

const BOT_OVERHANG = 40;
const BOT_SIDE = 24;
const HIT_MARGIN = 14;
const TODO_GAP = 12;
const TODO_STORAGE_KEY = "momo.todo-tasks.v1";

const modeOrder = (m: IslandMode) => (m === "hidden" ? 0 : m === "compact" ? 1 : 2);

export class Island {
  readonly fsm = new IslandStateMachine();
  readonly desktop: DesktopLink;

  private root: HTMLElement;
  private islandEl!: HTMLElement;
  private clipEl!: HTMLElement;
  private contentEl!: HTMLElement;
  private viewsEl!: HTMLElement;
  private botCanvas!: HTMLCanvasElement;
  private botGlow!: HTMLElement;
  private greetingCanvas!: HTMLCanvasElement;
  private miniGrid!: HTMLElement;
  private countdown!: HTMLElement;
  private wakeStrip!: HTMLElement;

  private todoEl!: HTMLElement;
  private todoListEl!: HTMLElement;
  private todoOpen = false;
  private todoTasks: TodoTask[] = this.loadTodos();
  private settingsPanelEl!: HTMLElement;
  private settingsOpen = false;
  private settingsPos: { x: number; y: number } | null = null;
  private settingsDragging = false;
  private settingsDragOffset = { x: 0, y: 0 };
  private stopShortcutRecording: (() => void) | null = null;
  private confirmingReset = false;
  private confirmResetTimer: number | null = null;

  private header!: ViewHost;
  private views!: Map<IslandViewName, ViewHost>;

  private width = new Tracked(NOTCH_W);
  private height = new Tracked(0);
  private radius = new Tracked(ROUNDED_CORNER);
  private botCx = new Spring(46);
  private botCy = new Spring(16);
  private botSize = new Spring(10);

  private engine = new BotEngine();
  private greeting = new Greeting();
  private greetingShown = false;
  private seasons = new SeasonCache();

  private running = false;
  private lastFrame = 0;
  private dirty = true;
  private canvasPx = 0;

  private collapsed = false;
  private collapseTimer: number | null = null;
  private wasInIsland = false;
  private pushedRect = { x: -1, y: -1, w: -1, h: -1 };

  private botHovering = false;
  private botHoverTimer: number | null = null;
  private lastLoveTime = 0;
  private botHoverStart = { x: 0, y: 0 };

  private confusedRecovery: number | null = null;
  private prevViewBeforeConfused: IslandViewName = "overview";
  private lastSyncedView: IslandViewName | null = null;

  onGreetingDone: (() => void) | null = null;
  onWake: (() => void) | null = null;

  private botPress: { x: number; y: number } | null = null;
  // Where the island sits inside the full-display window, relative to its
  // default top-centre spot. Dragging changes this; the window never moves.
  private islandOffset = { x: 0, y: 0 };
  private islandPress: { x: number; y: number; ox: number; oy: number } | null = null;
  private islandDragging = false;
  private silentReveal = false;

  constructor(root: HTMLElement) {
    this.root = root;
    this.fillWindow();
    this.desktop = new DesktopLink({
      reveal: () => this.reveal(),
      wardrobeFromDesktop: () => this.wardrobeFromDesktop(),
      dizzyFromDesktop: () => this.handleDizzy(),
    });
    this.build();
    this.wireFsm();
    this.wireInput();
    this.engine.onDizzy = () => this.handleDizzy();
    this.greeting.onComplete = () => {
      this.fsm.greetComplete();
      this.onGreetingDone?.();
    };
    State.subscribe(() => {
      this.dirty = true;
      this.ensureRunning();
    });
  }

  // ── Full-display window ─────────────────────────────────────────────────────

  /// The native window now covers the whole display, so the page fills it with
  /// nothing painted: the island is centred in it, and Rust lets every click
  /// outside the drawn shapes through.
  private fillWindow() {
    const html = document.documentElement.style;
    const body = document.body.style;
    html.background = "transparent";
    html.width = "100%";
    html.height = "100%";
    body.background = "transparent";
    body.margin = "0";
    body.width = "100%";
    body.height = "100%";
    body.overflow = "hidden";
    const r = this.root.style;
    r.position = "fixed";
    r.left = "0";
    r.top = "0";
    r.width = "100vw";
    r.height = "100vh";
    r.overflow = "hidden";
    r.background = "transparent";
  }

  /// Width of the window the island is centred in.
  private viewW(): number {
    return window.innerWidth || PANEL_W;
  }

  // ── To-do List widget ───────────────────────────────────────────────────────

  private buildTodo() {
    this.todoEl = h("div", {
      id: "todo-widget",
      style:
        "position:fixed;left:0;top:0;width:220px;box-sizing:border-box;" +
        "background:rgba(18,18,18,0.95);backdrop-filter:blur(12px);" +
        "border:1px solid rgba(255,255,255,0.15);border-radius:10px;padding:10px;" +
        "z-index:30;display:none;box-shadow:0 8px 24px rgba(0,0,0,0.5);color:#fff;",
    });

    const head = h(
      "div",
      {
        style:
          "display:flex;align-items:center;margin-bottom:6px;padding-bottom:4px;" +
          "border-bottom:1px solid rgba(255,255,255,0.1);cursor:grab;user-select:none;touch-action:none;",
      },
      h(
        "span",
        {
          style:
            "font-weight:bold;font-size:11px;color:#aaa;text-transform:uppercase;letter-spacing:0.5px;",
        },
        "To-do List",
      ),
    );

    this.todoListEl = h("ul", {
      style: "list-style:none;padding:0;margin:0;font-size:12px;max-height:140px;overflow-y:auto;",
    });

    const input = h("input", {
      type: "text",
      style:
        "background:rgba(0,0,0,0.5);border:1px solid rgba(255,255,255,0.15);color:#fff;" +
        "border-radius:6px;padding:5px 8px;width:100%;margin-top:8px;font-size:11px;" +
        "outline:none;box-sizing:border-box;",
    }) as HTMLInputElement;
    input.addEventListener("focus", () => void Bridge.focusWindow(true));
    input.addEventListener("blur", () => void Bridge.focusWindow(false));
    input.addEventListener("keydown", (e) => {
      // Typing here must not reach the island's own keys (Escape collapses it).
      e.stopPropagation();
      if (e.key === "Enter" && input.value.trim()) {
        this.todoTasks.push({ text: input.value.trim(), done: false });
        input.value = "";
        Sound.play("pop");
        this.saveTodos();
        this.renderTodoItems();
      }
    });

    // Drag: pointer capture keeps the drag alive anywhere on the screen.
    let dragging = false;
    let dx = 0;
    let dy = 0;
    head.addEventListener("pointerdown", (e) => {
      dragging = true;
      head.style.cursor = "grabbing";
      dx = e.clientX - this.todoEl.offsetLeft;
      dy = e.clientY - this.todoEl.offsetTop;
      head.setPointerCapture(e.pointerId);
      e.preventDefault();
      e.stopPropagation();
    });
    head.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const maxX = Math.max(0, window.innerWidth - this.todoEl.offsetWidth);
      const maxY = Math.max(0, window.innerHeight - this.todoEl.offsetHeight);
      this.todoEl.style.left = `${clamp(e.clientX - dx, 0, maxX)}px`;
      this.todoEl.style.top = `${clamp(e.clientY - dy, 0, maxY)}px`;
      this.pushTodoRect();
    });
    const endDrag = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      head.style.cursor = "grab";
      if (head.hasPointerCapture(e.pointerId)) head.releasePointerCapture(e.pointerId);
      this.pushTodoRect();
    };
    head.addEventListener("pointerup", endDrag);
    head.addEventListener("pointercancel", endDrag);

    this.todoEl.append(head, this.todoListEl, input);
    this.renderTodoItems();
  }

  /// Tasks live in the webview's localStorage, so they survive restarts. Storage
  /// can be missing or throw (cleared data, a locked profile): then the list
  /// simply starts empty and works in memory.
  private loadTodos(): TodoTask[] {
    try {
      const raw = localStorage.getItem(TODO_STORAGE_KEY);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((t): t is { text: string; done?: unknown } => !!t && typeof t.text === "string")
        .map((t) => ({ text: t.text, done: t.done === true }));
    } catch {
      return [];
    }
  }

  private saveTodos() {
    try {
      localStorage.setItem(TODO_STORAGE_KEY, JSON.stringify(this.todoTasks));
    } catch {
      /* in-memory only */
    }
  }

  private renderTodoItems() {
    this.todoListEl.replaceChildren();
    this.todoTasks.forEach((task, index) => {
      const text = h(
        "span",
        {
          style:
            `flex:1;word-break:break-all;cursor:pointer;color:${task.done ? "#777" : "#fff"};` +
            `text-decoration:${task.done ? "line-through" : "none"};`,
        },
        task.text,
      );
      text.onclick = () => {
        task.done = !task.done;
        Sound.play(task.done ? "approve" : "blip");
        this.saveTodos();
        this.renderTodoItems();
      };

      const del = h(
        "button",
        {
          style:
            "cursor:pointer;background:none;border:none;color:#ff5555;margin-left:8px;" +
            "font-weight:bold;font-size:12px;",
        },
        "✕",
      );
      del.onclick = () => {
        this.todoTasks.splice(index, 1);
        Sound.play("blip");
        this.saveTodos();
        this.renderTodoItems();
      };

      this.todoListEl.append(
        h(
          "li",
          { style: "display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;" },
          text,
          del,
        ),
      );
    });
    // The list grew or shrank, and so did the widget the mouse has to find.
    this.pushTodoRect();
  }

  /// Tells Rust where the widget is, so it takes the mouse there and nowhere else.
  private pushTodoRect() {
    if (!IS_TAURI) return;
    let x = 0, y = 0, w = 0, hh = 0;
    if (this.settingsOpen && this.settingsPanelEl) {
      const r = this.settingsPanelEl.getBoundingClientRect();
      x = r.left;
      y = r.top;
      w = r.width;
      hh = r.height;
    } else if (this.todoOpen) {
      const r = this.todoEl.getBoundingClientRect();
      x = r.left;
      y = r.top;
      w = r.width;
      hh = r.height;
    }
    void invoke("set_extra_rect", { x, y, width: w, height: hh }).catch(() => {});
  }

  private openTodo() {
    this.todoOpen = true;
    // Directly to the right of the island, kept inside the display.
    const r = this.islandRect();
    const maxX = Math.max(0, window.innerWidth - 220);
    this.todoEl.style.display = "block";
    const maxY = Math.max(0, window.innerHeight - this.todoEl.offsetHeight);
    this.todoEl.style.left = `${clamp(r.x + r.w + TODO_GAP, 0, maxX)}px`;
    this.todoEl.style.top = `${clamp(r.y + TODO_GAP, 0, maxY)}px`;
    Sound.play("blip");
    this.pushTodoRect();
  }

  private closeTodo() {
    if (!this.todoOpen) return;
    this.todoOpen = false;
    this.todoEl.style.display = "none";
    this.pushTodoRect();
  }

  private toggleTodo() {
    if (this.todoOpen) {
      Sound.play("blip");
      this.closeTodo();
    } else {
      this.openTodo();
    }
  }

  // ── Settings Panel ─────────────────────────────────────────────────────────

  private buildSettingsPanel() {
    this.settingsPanelEl = h("div", {
      id: "momo-settings-panel",
      style:
        "position:fixed;left:0;top:0;width:300px;max-height:calc(100vh - 24px);overflow-y:auto;box-sizing:border-box;" +
        "background:rgba(20,20,24,0.92);backdrop-filter:blur(24px) saturate(180%);" +
        "-webkit-backdrop-filter:blur(24px) saturate(180%);" +
        "border:1px solid rgba(255,255,255,0.12);border-radius:14px;padding:12px 14px;" +
        "z-index:35;display:none;box-shadow:0 12px 32px rgba(0,0,0,0.6), 0 0 0 1px rgba(255,255,255,0.06);" +
        "color:#fff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;",
    });
    this.renderSettingsPanelContent();
  }

  refreshSettingsPanel() {
    if (this.settingsOpen) this.renderSettingsPanelContent();
  }

  private renderSettingsPanelContent() {
    if (!this.settingsPanelEl) return;
    this.stopShortcutRecording?.();
    clear(this.settingsPanelEl);

    const sectionTitleStyle =
      "font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:0.6px;color:rgba(255,255,255,0.45);margin-top:12px;margin-bottom:6px;";
    const rowStyle =
      "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:8px;background:rgba(255,255,255,0.04);margin-bottom:4px;";

    // Header
    const closeBtn = h(
      "button",
      {
        title: tl("Close"),
        style:
          "background:transparent;border:0;color:#888;cursor:pointer;padding:2px;display:flex;" +
          "align-items:center;justify-content:center;border-radius:50%;width:20px;height:20px;",
        onclick: (e: Event) => {
          e.stopPropagation();
          this.closeSettingsPanel();
        },
      },
      svg(ICONS.xmark, 10),
    );
    closeBtn.addEventListener("mouseenter", () => {
      closeBtn.style.color = "#fff";
      closeBtn.style.background = "rgba(255,255,255,0.1)";
    });
    closeBtn.addEventListener("mouseleave", () => {
      closeBtn.style.color = "#888";
      closeBtn.style.background = "transparent";
    });

    const versionBadge = h(
      "span",
      {
        style:
          "font-size:10px;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:0.2px;" +
          "color:#e5c158;background:#0b0b0d;border:1px solid rgba(212,175,55,0.35);" +
          "border-radius:999px;padding:1px 6px;line-height:1.3;",
      },
      State.version || "5.0.0",
    );

    const headerTitle = h(
      "div",
      { style: "display:flex;align-items:center;gap:8px;pointer-events:none;" },
      h("span", { style: "font-size:13px;font-weight:600;letter-spacing:-0.2px;color:#fff;" }, tl("Settings")),
      versionBadge,
    );

    const header = h(
      "div",
      {
        id: "settings-panel-header",
        style:
          "display:flex;align-items:center;justify-content:space-between;padding-bottom:8px;border-bottom:1px solid rgba(255,255,255,0.08);cursor:grab;user-select:none;-webkit-user-select:none;",
      },
      headerTitle,
      closeBtn,
    );

    header.addEventListener("pointerdown", (e: PointerEvent) => {
      if ((e.target as HTMLElement)?.closest("button, a, input, select")) return;
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      this.settingsDragging = true;
      header.style.cursor = "grabbing";
      const panelRect = this.settingsPanelEl.getBoundingClientRect();
      this.settingsDragOffset = {
        x: e.clientX - panelRect.left,
        y: e.clientY - panelRect.top,
      };

      const onPointerMove = (ev: PointerEvent) => {
        if (!this.settingsDragging || !this.settingsPanelEl) return;
        const panelW = this.settingsPanelEl.offsetWidth || 300;
        const panelH = this.settingsPanelEl.offsetHeight || 360;
        const maxX = Math.max(0, window.innerWidth - panelW);
        const maxY = Math.max(0, window.innerHeight - panelH);
        const left = clamp(ev.clientX - this.settingsDragOffset.x, 0, maxX);
        const top = clamp(ev.clientY - this.settingsDragOffset.y, 0, maxY);
        this.settingsPos = { x: left, y: top };
        this.settingsPanelEl.style.left = `${left}px`;
        this.settingsPanelEl.style.top = `${top}px`;
        this.pushTodoRect();
      };

      const onPointerUp = () => {
        this.settingsDragging = false;
        header.style.cursor = "grab";
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        this.pushTodoRect();
      };

      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
    });

    // Section 1: General (Launch at startup + Language)
    const generalTitle = h("div", { style: sectionTitleStyle, text: tl("General") });

    const autostartSwitch = h("button", {
      class: State.settings.autostart ? "switch on" : "switch",
      onclick: (e: Event) => {
        e.stopPropagation();
        State.settings.autostart = !State.settings.autostart;
        void Bridge.saveSettings(State.settings);
        State.notify();
        this.renderSettingsPanelContent();
      },
    });
    const autostartRow = h(
      "div",
      { style: rowStyle },
      h("span", { style: "font-size:12px;font-weight:500;" }, tl("Launch at startup")),
      autostartSwitch,
    );

    const langSelect = h("select", {
      style:
        "background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.12);border-radius:6px;color:#fff;font-size:11.5px;padding:3px 6px;outline:none;cursor:pointer;",
    }) as HTMLSelectElement;
    langSelect.append(h("option", { value: "", text: t("System"), style: "background:#1a1a1e;color:#fff;" }));
    for (const { code, name } of LANGUAGES) {
      langSelect.append(h("option", { value: code, text: name, lang: code, style: "background:#1a1a1e;color:#fff;" }));
    }
    langSelect.value = LANGUAGES.some((l) => l.code === State.settings.language) ? State.settings.language : "";
    langSelect.addEventListener("change", () => {
      State.settings.language = langSelect.value;
      void Bridge.saveSettings(State.settings);
      setLanguage(resolveLanguage(State.settings.language, systemLanguages()));
      this.renderSettingsPanelContent();
    });
    const langRow = h(
      "div",
      { style: rowStyle },
      h("span", { style: "font-size:12px;font-weight:500;" }, tl("Language")),
      langSelect,
    );

    // Section 2: Shortcuts (3 shortcuts in compact card-row style with keycap buttons)
    const resetShortcutsBtn = h("button", {
      style:
        "background:transparent;border:0;color:rgba(255,255,255,0.55);font-size:10.5px;cursor:pointer;padding:0;font-family:inherit;",
      text: tl("Reset"),
      onclick: (e: Event) => {
        e.stopPropagation();
        this.stopShortcutRecording?.();
        State.settings.shortcuts = {};
        void Bridge.saveSettings(State.settings);
        this.renderSettingsPanelContent();
      },
    });
    const shortcutsHeader = h(
      "div",
      { style: "display:flex;align-items:center;justify-content:space-between;margin-top:12px;margin-bottom:6px;" },
      h("div", { style: "font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:0.6px;color:rgba(255,255,255,0.45);", text: tl("Shortcuts") }),
      resetShortcutsBtn,
    );

    const shortcutFeedback = h("div", {});
    const shortcutList = h("div", {});

    const storeShortcut = (id: string, binding: Binding) => {
      State.settings.shortcuts = { ...State.settings.shortcuts, [id]: binding };
      void Bridge.saveSettings(State.settings);
      this.renderSettingsPanelContent();
    };

    const startRecording = (id: string, binding: Binding, button: HTMLButtonElement) => {
      this.stopShortcutRecording?.();
      clear(shortcutFeedback);
      button.classList.add("recording");
      button.textContent = t("Press keys…");
      void Bridge.focusWindow(true);
      void Bridge.shortcutsSuspend(true);

      const finish = () => {
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener("blur", finish);
        this.stopShortcutRecording = null;
        void Bridge.shortcutsSuspend(false);
        void Bridge.focusWindow(false);
      };

      const onKey = (ev: KeyboardEvent) => {
        ev.preventDefault();
        ev.stopPropagation();
        const result = recordPress(ev);
        switch (result.kind) {
          case "pending":
            return;
          case "keys":
            finish();
            storeShortcut(id, { keys: result.keys, enabled: true });
            return;
          case "clear":
            finish();
            storeShortcut(id, { keys: "", enabled: binding.enabled });
            return;
          case "typesCharacter":
            finish();
            this.renderSettingsPanelContent();
            shortcutFeedback.append(h("div", {
              class: "notice warn",
              text: t("{keys} types “{char}” on your keyboard, so it can't be a shortcut. Pick another key.", {
                keys: displayKeys(result.keys),
                char: result.typed,
              }),
            }));
            return;
          case "needsModifier":
            shortcutFeedback.replaceChildren(h("div", {
              class: "notice warn",
              text: t("Hold Ctrl, Alt or the Windows key with it."),
            }));
            return;
          case "unsupported":
            shortcutFeedback.replaceChildren(h("div", {
              class: "notice warn",
              text: t("That key can't be used in a shortcut."),
            }));
            return;
          case "cancel":
            finish();
            this.renderSettingsPanelContent();
            return;
        }
      };

      this.stopShortcutRecording = finish;
      window.addEventListener("keydown", onKey, true);
      window.addEventListener("blur", finish);
    };

    for (const d of SHORTCUTS) {
      if (!d.ported) continue;
      const binding = effective(d, State.settings.shortcuts);
      const sw = h("button", {
        class: binding.enabled ? "switch on" : "switch",
        style: "flex-shrink:0;",
        onclick: (e: Event) => {
          e.stopPropagation();
          storeShortcut(d.id, { keys: binding.keys, enabled: !binding.enabled });
        },
      });
      const keycap = h("button", {
        class: "keycap",
        text: binding.keys ? displayKeys(binding.keys) : t("None"),
      }) as HTMLButtonElement;
      keycap.disabled = !binding.enabled;
      keycap.addEventListener("click", (e: Event) => {
        e.stopPropagation();
        startRecording(d.id, binding, keycap);
      });

      const labelCol = h(
        "div",
        { style: "flex:1;min-width:0;display:flex;flex-direction:column;gap:1px;" },
        h("span", {
          style: `font-size:11.5px;font-weight:500;opacity:${binding.enabled ? "1" : "0.5"};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`,
          text: t(SHORTCUT_TEXT[d.id]),
        }),
      );

      shortcutList.append(h("div", { style: rowStyle }, sw, labelCol, keycap));
    }

    // 3rd shortcut: Escape to close the island
    shortcutList.append(h(
      "div",
      { style: rowStyle },
      h("span", { style: "flex:1;min-width:0;font-size:11.5px;font-weight:500;", text: tl("Close the island") }),
      h("span", { class: "keycap static", text: "Esc" }),
    ));

    // Section 3: Troubleshooting (Reset all settings)
    const troubleTitle = h("div", { style: sectionTitleStyle, text: tl("Troubleshooting") });
    const resetAllBtn = h("button", {
      style: this.confirmingReset
        ? "background:rgba(239,68,68,0.22);border:1px solid rgba(239,68,68,0.5);border-radius:6px;color:#fca5a5;font-size:11px;font-weight:600;padding:4px 8px;cursor:pointer;font-family:inherit;"
        : "background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.12);border-radius:6px;color:#fca5a5;font-size:11px;font-weight:500;padding:4px 8px;cursor:pointer;font-family:inherit;",
      text: this.confirmingReset ? tl("Click again to confirm") : tl("Reset All"),
      onclick: (e: Event) => {
        e.stopPropagation();
        if (!this.confirmingReset) {
          this.confirmingReset = true;
          if (this.confirmResetTimer != null) window.clearTimeout(this.confirmResetTimer);
          this.confirmResetTimer = window.setTimeout(() => {
            this.confirmingReset = false;
            this.confirmResetTimer = null;
            this.refreshSettingsPanel();
          }, 3000);
          this.renderSettingsPanelContent();
          return;
        }
        this.confirmingReset = false;
        if (this.confirmResetTimer != null) {
          window.clearTimeout(this.confirmResetTimer);
          this.confirmResetTimer = null;
        }
        State.settings = { ...DEFAULT_SETTINGS };
        void Bridge.saveSettings(State.settings);
        this.applySettings();
        setLanguage(resolveLanguage(State.settings.language, systemLanguages()));
        Sound.play("pop");
        State.notify();
        this.renderSettingsPanelContent();
      },
    });
    const resetRow = h(
      "div",
      { style: rowStyle },
      h("span", { style: "font-size:12px;font-weight:500;" }, tl("Reset all settings")),
      resetAllBtn,
    );

    this.settingsPanelEl.append(
      header,
      generalTitle,
      autostartRow,
      langRow,
      shortcutsHeader,
      shortcutList,
      shortcutFeedback,
      troubleTitle,
      resetRow,
    );
  }

    private positionSettingsPanel() {
    if (!this.settingsOpen || !this.settingsPanelEl) return;
    const panelW = this.settingsPanelEl.offsetWidth || 260;
    const panelH = this.settingsPanelEl.offsetHeight || 300;
    const maxX = Math.max(0, window.innerWidth - panelW);
    const maxY = Math.max(0, window.innerHeight - panelH);

    if (this.settingsPos != null) {
      const left = clamp(this.settingsPos.x, 0, maxX);
      const top = clamp(this.settingsPos.y, 0, maxY);
      this.settingsPos = { x: left, y: top };
      this.settingsPanelEl.style.left = `${left}px`;
      this.settingsPanelEl.style.top = `${top}px`;
      this.pushTodoRect();
      return;
    }

    const r = this.islandRect();
    const SETTINGS_GAP = 10;
    let left = r.x + r.w + SETTINGS_GAP;
    if (left > maxX && r.x - panelW - SETTINGS_GAP >= 0) {
      left = r.x - panelW - SETTINGS_GAP;
    } else {
      left = clamp(left, 0, maxX);
    }
    const top = clamp(r.y, 0, maxY);
    this.settingsPos = { x: left, y: top };
    this.settingsPanelEl.style.left = `${left}px`;
    this.settingsPanelEl.style.top = `${top}px`;
    this.pushTodoRect();
  }

  openSettingsPanel() {
    if (this.todoOpen) this.closeTodo();
    this.settingsOpen = true;
    this.settingsPanelEl.style.display = "block";
    this.renderSettingsPanelContent();
    this.positionSettingsPanel();
    Sound.play("blip");
    this.pushTodoRect();
    State.notify();
  }

  closeSettingsPanel() {
    if (!this.settingsOpen) return;
    this.stopShortcutRecording?.();
    this.confirmingReset = false;
    if (this.confirmResetTimer != null) {
      window.clearTimeout(this.confirmResetTimer);
      this.confirmResetTimer = null;
    }
    this.settingsOpen = false;
    this.settingsPanelEl.style.display = "none";
    this.settingsPos = null;
    this.pushTodoRect();
    State.notify();
  }

  toggleSettingsPanel() {
    if (this.settingsOpen) {
      Sound.play("blip");
      this.closeSettingsPanel();
    } else {
      this.openSettingsPanel();
    }
  }

  // ── DOM ─────────────────────────────────────────────────────────────────────

  private build() {
    const actions: ViewActions = {
      setView: (v) => this.setView(v),
      cancelDrop: () => {},
      collapse: () => this.collapse(),
      foldApproval: () => {},
      setFocus: (id) => {
        State.setFocus(id);
        Sound.play("blip");
      },
      openTerminal: () => {},
      openTarget: () => {},
      openUrl: () => {},
      decide: () => {},
      answer: () => {},
      answerInTerminal: () => {},
      toggleSound: () => {
        State.settings.soundEnabled = !State.settings.soundEnabled;
        Sound.setEnabled(State.settings.soundEnabled);
        void Bridge.saveSettings(State.settings);
        State.notify();
      },
      setVolume: (v) => {
        State.settings.soundVolume = v;
        Sound.setVolume(v);
        void Bridge.saveSettings(State.settings);
        State.notify();
      },
      toggleSettingsPanel: () => this.toggleSettingsPanel(),
      isSettingsOpen: () => this.settingsOpen,
      blip: () => Sound.play("blip"),
      chooseOutfit: (selection) => {
        const momoId = State.focusedMomoId;
        if (parseOutfit(State.focusedMomoOutfit) === selection) return;
        State.settings.momoOutfits = { ...State.settings.momoOutfits, [momoId]: selection };
        void Bridge.saveSettings(State.settings);
        Sound.play("pop");
        this.engine.triggerEmote("proud");
        State.notify();
      },
      previewOutfit: (outfit) => {
        State.wardrobePreview = outfit;
        State.notify();
      },
    };

    this.wakeStrip = h("div", { id: "wake-strip" });
    this.botGlow = h("div", { id: "bot-glow" });
    this.botCanvas = h("canvas", { id: "bot-canvas" });
    this.greetingCanvas = h("canvas", { id: "greeting-canvas" });
    this.miniGrid = h("div", { id: "mini-grid" });
    this.countdown = h("div", { id: "countdown" });

    this.buildTodo();
    this.buildSettingsPanel();

    this.header = buildHeader(actions);

    // The toggle takes its class from a native top-bar button, so its size,
    // circular background, padding and hover state are the island's own, and it
    // sits right after the plus button.
    const buttons = Array.from(this.header.el.querySelectorAll("button"));
    const plusBtn =
      buttons.find((b) => /^\s*\+\s*$/.test(b.textContent ?? "")) ??
      buttons.find((b) =>
        /\b(add|new|plus)\b/i.test(`${b.title} ${b.getAttribute("aria-label") ?? ""} ${b.id}`),
      ) ??
      buttons[0];
    const todoBtn = h("button", { title: "To-do List" }) as HTMLButtonElement;
    // Same icon box as the native icon next to it; stroke follows the button's colour.
    const refSvg = plusBtn?.querySelector("svg");
    const iconPx = refSvg?.getAttribute("width") ?? "14";
    todoBtn.append(
      svg(
        "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5 M9 13h6 M9 17h4",
        Number(iconPx) || 14,
        { stroke: 2 },
      ),
    );
    if (plusBtn) {
      todoBtn.className = plusBtn.className;
      plusBtn.after(todoBtn);
    } else {
      this.header.el.append(todoBtn);
    }
    todoBtn.onclick = (e) => {
      e.stopPropagation();
      this.toggleTodo();
    };

    this.views = buildViews(actions);
    this.viewsEl = h("div", { id: "views" });
    for (const v of this.views.values()) this.viewsEl.append(v.el);
    this.contentEl = h("div", { id: "content" }, this.header.el, this.viewsEl);

    this.clipEl = h(
      "div",
      { id: "island-clip" },
      this.greetingCanvas,
      this.contentEl,
    );
    this.islandEl = h(
      "div",
      { id: "island" },
      this.clipEl,
      this.botGlow,
      this.botCanvas,
      this.miniGrid,
      this.countdown,
    );

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.greetingCanvas.width = Math.round(EXPANDED_W * dpr);
    this.greetingCanvas.height = Math.round(150 * dpr);
    this.greetingCanvas.style.width = `${EXPANDED_W}px`;
    this.greetingCanvas.style.height = "150px";

    // The widget lives on the root, not in the island: the island is transformed
    // and clipped, which would pin the widget to it.
    this.root.append(this.wakeStrip, this.islandEl, this.todoEl, this.settingsPanelEl);
    this.applyGeometry();
  }

  private wireFsm() {
    this.fsm.homeToPetitDelay = State.settings.autoCloseInterval;
    this.fsm.openOnHover = State.settings.openOnHover;
    this.fsm.onTransition = (from, to) => {
      if (from === "coucou" && to !== "coucou") this.desktop.launch();
      switch (to) {
        case "hidden":
          this.setMode("hidden");
          break;
        case "petit":
          if (from === "coucou") this.greeting.interrupt();
          else if (from === "hidden" && !this.silentReveal) Sound.play("peek");
          this.setMode("compact");
          if (from === "coucou") State.view = State.defaultView();
          if (!this.wasInIsland) this.fsm.mouseLeft();
          break;
        case "home":
          this.expand(State.defaultView());
          if (!this.wasInIsland) this.fsm.mouseLeft();
          break;
        case "coucou":
          this.expand("greeting");
          this.greeting.start();
          break;
      }
      State.notify();
      if (from === "hidden") this.onWake?.();
    };
  }

  launch() {
    this.fsm.launch();
  }

  private setMode(mode: IslandMode) {
    const prev = State.mode;
    if (mode === prev) return;
    State.mode = mode;
    if (mode === "expanded") Sound.play("open");
    if (prev === "expanded") {
      Sound.play("close");
      if (!State.pendingApproval) State.isPinned = false;
      void Bridge.focusWindow(false);
    }
    if (mode !== "expanded") {
      this.closeSettingsPanel();
      this.engine.resetMorph();
    }
    // A hidden island shrinks the window to the wake strip: nothing of the
    // widget could be seen or reached any more.
    if (mode === "hidden") {
      this.closeTodo();
      this.closeSettingsPanel();
      // The wake strip is always top-centre: so is the island when it comes back.
      this.islandOffset = { x: 0, y: 0 };
      this.islandPress = null;
      this.islandDragging = false;
    }
    this.updateWindowCollapsed();
    this.animateGeometry(modeOrder(mode) < modeOrder(prev));
    State.notify();
  }

  expand(view: IslandViewName) {
    State.view = view;
    if (State.mode !== "expanded") this.setMode("expanded");
    else this.animateGeometry(false);
    State.lastActivity = performance.now();
    State.notify();
  }

  setView(view: IslandViewName) {
    if (State.mode !== "expanded") {
      this.fsm.forceHome();
      State.view = view;
      this.animateGeometry(false);
      State.notify();
      return;
    }
    const grew = VIEW_LAYOUTS[view].height >= VIEW_LAYOUTS[State.view].height;
    State.view = view;
    State.lastActivity = performance.now();
    this.animateGeometry(!grew);
    State.notify();
  }

  collapse() {
    State.isPinned = false;
    this.fsm.pinned = false;
    this.fsm.forcePetit();
  }

  alert(view: IslandViewName) {
    this.fsm.pinned = State.isPinned;
    this.fsm.forceHome();
    this.expand(view);
  }

  reveal() {
    this.fsm.reveal();
  }

  revealSilently() {
    this.silentReveal = true;
    this.fsm.reveal();
    this.silentReveal = false;
  }

  toggleWardrobe() {
    if (State.paused || State.mode === "hidden") return;
    if (State.mode === "expanded" && (State.view === "greeting")) return;
    if (State.mode === "expanded" && State.view === "wardrobe") this.setView(State.defaultView());
    else this.setView("wardrobe");
  }

  wardrobeFromDesktop() {
    this.wardrobeAnywhere();
  }

  wardrobeAnywhere() {
    if (State.mode === "expanded" && State.view === "wardrobe") {
      this.setView(State.defaultView());
      return;
    }
    if (State.paused) return;
    this.alert("wardrobe");
  }

  dropPin() {
    this.fsm.pinned = false;
    if (!this.wasInIsland) this.fsm.mouseLeft();
  }

  emote(name: BotEmoteName) {
    this.engine.triggerEmote(name);
    this.ensureRunning();
  }

  setPinned(on: boolean) {
    State.isPinned = on;
    this.fsm.pinned = on;
    if (on) {
      this.fsm.cancelTimers();
    } else if (!this.wasInIsland && this.fsm.state === "home") {
      this.fsm.mouseLeft();
    }
    State.notify();
  }

  takeKeyboard() {
    void Bridge.focusWindow(true);
  }

  canLeaveIsland(): boolean {
    return this.desktop.supported;
  }

  flyOutOrHome() {
    const busy = State.mode === "expanded" && (State.view === "greeting");
    if (busy && !State.momoOnDesktop) return;
    this.desktop.flyOutOrHome();
  }

  viewCommand(_command: ViewCommand) {}

  private targetSize(): { w: number; h: number; r: number } {
    let { w, h } = islandSize(State.mode, State.view, State.chatHistory.length);
    const r = State.mode === "expanded" ? EXPANDED_CORNER : ROUNDED_CORNER;
    return { w, h, r };
  }

  private animateGeometry(shrinking: boolean) {
    const { w, h, r } = this.targetSize();
    if (shrinking) {
      this.width.curveTowards(w);
      this.height.curveTowards(h);
      this.radius.curveTowards(r);
    } else {
      this.width.springTo(w);
      this.height.springTo(h);
      this.radius.springTo(r);
    }
    this.ensureRunning();
  }

  private applyGeometry() {
    const w = this.width.value;
    const hh = this.height.value;
    const r = this.radius.value;
    this.islandEl.style.width = `${w}px`;
    this.islandEl.style.height = `${hh}px`;
    this.islandEl.style.borderRadius = `0 0 ${r}px ${r}px`;
    this.clampIslandOffset(w, hh);
    this.islandEl.style.left = `calc(50% + ${this.islandOffset.x}px)`;
    this.islandEl.style.top = `${this.islandOffset.y}px`;
    this.islandEl.style.transform = `translateX(-50%)`;
    this.miniGrid.style.left = `${w - 40 - 14.5}px`;
    this.miniGrid.style.top = `${hh / 2 - 14.5}px`;
    this.greetingCanvas.style.left = `${(w - EXPANDED_W) / 2}px`;

    const rect = this.islandRect();
    const p = this.pushedRect;
    if (
      Math.abs(p.x - rect.x) > 0.5 || Math.abs(p.y - rect.y) > 0.5 ||
      Math.abs(p.w - rect.w) > 0.5 || Math.abs(p.h - rect.h) > 0.5
    ) {
      this.pushedRect = rect;
      void Bridge.setIslandRect(rect.x, rect.y, rect.w, rect.h);
      if (this.settingsOpen) this.positionSettingsPanel();
    }
  }

  private islandRect(): { x: number; y: number; w: number; h: number } {
    const w = this.width.value;
    const hh = this.height.value;
    return {
      x: (this.viewW() - w) / 2 + this.islandOffset.x,
      y: this.islandOffset.y,
      w,
      h: hh,
    };
  }

  /// Keeps the whole island on the display, whatever its size right now.
  private clampIslandOffset(w: number, hh: number) {
    const maxX = Math.max(0, (this.viewW() - w) / 2);
    const maxY = Math.max(0, (window.innerHeight || PANEL_H) - hh);
    this.islandOffset = {
      x: clamp(this.islandOffset.x, -maxX, maxX),
      y: clamp(this.islandOffset.y, 0, maxY),
    };
  }

  private canDragIsland(): boolean {
    if (State.mode === "hidden") return false;
    return !(State.mode === "expanded" && (State.view === "greeting"));
  }

  private updateWindowCollapsed() {
    if (this.collapseTimer != null) {
      window.clearTimeout(this.collapseTimer);
      this.collapseTimer = null;
    }
    if (State.mode === "hidden") {
      this.collapseTimer = window.setTimeout(() => {
        this.collapseTimer = null;
        if (State.mode !== "hidden") return;
        this.collapsed = true;
        void Bridge.setCollapsed(true);
      }, 420);
    } else if (this.collapsed) {
      this.collapsed = false;
      void Bridge.setCollapsed(false);
    }
  }

  private wireInput() {
    this.wakeStrip.addEventListener("mouseenter", () => {
      Sound.resume();
      if (State.mode === "hidden") this.fsm.mouseEntered();
    });

    // The window changes size between the wake strip and the whole display: the
    // island's place in it moves with it, so Rust is told again.
    window.addEventListener("resize", () => {
      this.pushedRect = { x: -1, y: -1, w: -1, h: -1 };
      if (this.settingsOpen) this.positionSettingsPanel();
      this.pushTodoRect();
      this.dirty = true;
      this.ensureRunning();
    });

    this.islandEl.addEventListener("mousedown", (e) => {
      Sound.resume();
      State.lastActivity = performance.now();
      this.fsm.userInteracted();
      if (e.button === 0 && this.isBotHit(e.clientX, e.clientY)) {
        this.botPress = { x: e.clientX, y: e.clientY };
      }
      // Empty island space (not a control, not Momo) drags the whole island.
      const target = e.target as HTMLElement | null;
      if (
        e.button === 0 &&
        this.canDragIsland() &&
        !this.isBotHit(e.clientX, e.clientY) &&
        !target?.closest("button, input, textarea, select, a, [contenteditable], [data-nodrag]")
      ) {
        this.islandPress = {
          x: e.clientX,
          y: e.clientY,
          ox: this.islandOffset.x,
          oy: this.islandOffset.y,
        };
      }
      if (e.button === 2 && this.isBotHit(e.clientX, e.clientY)) {
        this.cancelBotHover();
        this.toggleWardrobe();
        return;
      }
      if (State.mode !== "expanded") {
        this.fsm.click();
        return;
      }
      if (this.isBotHit(e.clientX, e.clientY)) {
        this.cancelBotHover();
        this.engine.slap();
      }
    });

    this.islandEl.addEventListener("contextmenu", (e) => {
      if (this.isBotHit(e.clientX, e.clientY)) e.preventDefault();
    });

    window.addEventListener("mousemove", (e) => {
      if (this.desktop.carrying) {
        this.desktop.carry(e.clientX, e.clientY);
        return;
      }
      const grab = this.islandPress;
      if (grab) {
        if (!(e.buttons & 1)) {
          this.islandPress = null;
          this.islandDragging = false;
        } else if (
          this.islandDragging ||
          Math.hypot(e.clientX - grab.x, e.clientY - grab.y) > DRAG_THRESHOLD
        ) {
          this.islandDragging = true;
          this.islandOffset = { x: grab.ox + e.clientX - grab.x, y: grab.oy + e.clientY - grab.y };
          this.applyGeometry();
          this.ensureRunning();
          return;
        }
      }
      const press = this.botPress;
      if (!press) return;
      if (!(e.buttons & 1)) {
        this.botPress = null;
        return;
      }
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) <= DRAG_THRESHOLD) return;
      this.botPress = null;
      if (!this.canDragOut()) return;
      this.cancelBotHover();
      this.desktop.pickUp(e.clientX, e.clientY);
    });
    window.addEventListener("mouseup", (e) => {
      this.botPress = null;
      this.islandPress = null;
      if (this.islandDragging) {
        this.islandDragging = false;
        // The release that ends a drag is not a click on whatever is underneath.
        const swallowClick = (ev: Event) => ev.stopPropagation();
        window.addEventListener("click", swallowClick, { capture: true, once: true });
        window.setTimeout(() => window.removeEventListener("click", swallowClick, true), 0);
      }
      if (this.desktop.carrying) this.desktop.carryEnd(e.clientX, e.clientY);
    });

        window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (this.settingsOpen) {
          this.closeSettingsPanel();
          e.stopPropagation();
          return;
        }
        if (State.mode === "expanded") {
          if (!State.isPinned) this.collapse();
        }
      }
      State.lastActivity = performance.now();
    });

    if (!IS_TAURI) this.followPageCursor();
  }

  followPageCursor() {
    window.addEventListener("mousemove", (e) => this.onCursor(e.clientX, e.clientY));
    window.addEventListener("mouseout", (e) => {
      if (e.relatedTarget == null) this.onCursor(-10_000, -10_000);
    });
  }

  private pointerInside: boolean | null = null;

  setPointerInside(inside: boolean) {
    this.pointerInside = inside;
  }

  onCursor(x: number, y: number) {
    if (this.pointerInside === false) {
      x = -10_000;
      y = -10_000;
    }
    State.mouse = { x, y };
    const rect = this.islandRect();
    State.mouseInIsland = { x: x - rect.x, y: y - rect.y };


    const inIsland =
      x >= rect.x - HIT_MARGIN && x <= rect.x + rect.w + HIT_MARGIN &&
      y >= rect.y - HIT_MARGIN && y <= rect.y + rect.h + HIT_MARGIN;

    const wasIn = this.wasInIsland;
    this.wasInIsland = inIsland;
    if (inIsland && !wasIn) {
      if (this.fsm.state === "coucou") this.greeting.hover();
      this.fsm.mouseEntered();
    }
    if (!inIsland && wasIn) {
      this.fsm.mouseLeft();
    }

    const overBot = State.mode === "expanded" && State.stateOverride == null && this.isBotHit(x, y);
    if (overBot && !this.botHovering) this.botHoverIn(x, y);
    if (!overBot && this.botHovering) this.cancelBotHover();
    this.botHovering = overBot;
    if (this.botHovering) {
      const d = Math.hypot(x - this.botHoverStart.x, y - this.botHoverStart.y);
      if (d > 40) {
        this.botHoverStart = { x, y };
        this.scheduleLove();
      }
    }

    this.ensureRunning();
  }

  private canDragOut(): boolean {
    if (State.mode === "hidden" || !this.desktop.canPickUp()) return false;
    return !(State.mode === "expanded" && (State.view === "greeting"));
  }

  private isBotHit(x: number, y: number): boolean {
    if (State.momoOnDesktop) return false;
    const rect = this.islandRect();
    const cx = rect.x + this.botCx.value;
    const cy = rect.y + this.botCy.value;
    const radius = this.botSize.value / 2;
    return (x - cx) ** 2 + (y - cy) ** 2 <= radius * radius;
  }

  private botHoverIn(x: number, y: number) {
    if (performance.now() / 1000 - this.lastLoveTime < 6) return;
    this.botHoverStart = { x, y };
    this.engine.blink();
    this.engine.tgEs = 1.08;
    Sound.play("hover");
    this.scheduleLove();
  }

  private scheduleLove() {
    if (this.botHoverTimer != null) window.clearTimeout(this.botHoverTimer);
    this.botHoverTimer = window.setTimeout(() => {
      this.botHoverTimer = null;
      if (!this.botHovering || State.stateOverride != null) return;
      if (performance.now() / 1000 - this.lastLoveTime < 6) return;
      this.lastLoveTime = performance.now() / 1000;
      this.engine.triggerEmote("love");
      Sound.play("love");
    }, 1900);
  }

  private cancelBotHover() {
    if (this.botHoverTimer != null) window.clearTimeout(this.botHoverTimer);
    this.botHoverTimer = null;
    this.engine.tgEs = 1;
  }

  handleDizzy() {
    this.prevViewBeforeConfused = State.view;
    State.stateOverride = "dizzy";
    this.engine.setState("dizzy");
    Sound.play("dizzy");
    this.alert("confused");
    if (this.confusedRecovery != null) window.clearTimeout(this.confusedRecovery);
    this.confusedRecovery = window.setTimeout(() => {
      this.confusedRecovery = null;
      State.stateOverride = null;
      this.engine.setState(State.effectiveState);
      if (State.view === "confused") {
        const fallback = State.defaultView();
        this.setView(this.prevViewBeforeConfused === "confused" ? fallback : this.prevViewBeforeConfused);
      }
      this.engine.triggerEmote("happy");
    }, 3300);
  }

  ensureRunning() {
    if (this.running) return;
    this.running = true;
    this.lastFrame = performance.now();
    requestAnimationFrame(this.frame);
  }

  private frame = (nowMs: number) => {
    const dt = Math.min(0.05, (nowMs - this.lastFrame) / 1000);
    this.lastFrame = nowMs;

    this.width.step(dt, nowMs);
    this.height.step(dt, nowMs);
    this.radius.step(dt, nowMs);
    this.applyGeometry();

    if (this.dirty) {
      this.dirty = false;
      this.syncDom();
    }

    this.updateBotTargets();
    this.botCx.step(dt);
    this.botCy.step(dt);
    this.botSize.step(dt);

    const greetingActive = State.mode === "expanded" && State.view === "greeting";
    if (greetingActive) {
      const gctx = this.greetingCanvas.getContext("2d");
      if (gctx) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        gctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.greeting.draw(gctx);
      }
    } else {
      this.drawBot(dt);
    }

    tickMiniBots(dt);
    const viewAnimating = this.views.get(State.view)?.tick?.(nowMs) === true;
    this.updateCountdown(nowMs);

    const settling =
      this.width.animating || this.height.animating || this.radius.animating;
    const busy = State.mode === "hidden"
      ? settling
      : settling ||
        !this.botCx.settled || !this.botCy.settled || !this.botSize.settled ||
        greetingActive || this.engine.busy || viewAnimating;

    if (busy) {
      requestAnimationFrame(this.frame);
    } else {
      this.running = false;
      Sound.idle();
    }
  };

  private updateBotTargets() {
    const p = botPosition(State.mode, State.view, this.height.value, State.uploadProgress);
    this.botCx.target = p.cx;
    this.botCy.target = p.cy;
    this.botSize.target = p.diameter / 0.6;

    const greetingActive = State.mode === "expanded" && State.view === "greeting";
    const away = State.momoOnDesktop;
    const visible = p.opacity > 0 && !greetingActive && !away;
    this.botCanvas.style.opacity = visible ? "1" : "0";

    if (State.mode === "expanded" && !greetingActive && !away) {
      const d = p.diameter;
      const color = botGlowColor(State.effectiveState);
      this.botGlow.style.display = "block";
      this.botGlow.style.width = `${d * 2.2}px`;
      this.botGlow.style.height = `${d * 2.2}px`;
      this.botGlow.style.left = `${this.botCx.value - d * 1.1}px`;
      this.botGlow.style.top = `${this.botCy.value - d * 1.1}px`;
      this.botGlow.style.background = `radial-gradient(circle, ${color} 0%, transparent 62%)`;
      this.botGlow.style.opacity = String(botGlowOpacity(State.effectiveState));
    } else {
      this.botGlow.style.display = "none";
    }
  }

  private drawBot(dt: number) {
    const size = this.botSize.value;
    const w = Math.max(1, Math.round(size));
    const hCss = w + BOT_OVERHANG;
    const wCss = w + BOT_SIDE * 2;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (this.canvasPx !== w) {
      this.canvasPx = w;
      this.botCanvas.width = Math.round(wCss * dpr);
      this.botCanvas.height = Math.round(hCss * dpr);
      this.botCanvas.style.width = `${wCss}px`;
      this.botCanvas.style.height = `${hCss}px`;
    }
    this.botCanvas.style.left = `${this.botCx.value - wCss / 2}px`;
    this.botCanvas.style.top = `${this.botCy.value - BOT_OVERHANG / 2 - hCss / 2}px`;

    const ctx = this.botCanvas.getContext("2d");
    if (!ctx) return;

    const focus = State.focusTask;
    this.engine.bodyColor = focus?.isIntegration
      ? hexToRGB(focus.color)
      : null;
    this.engine.particleOverhang = BOT_OVERHANG;
    this.engine.lookX = this.lookX();
    this.engine.lookY = this.lookY();
    if (this.engine.morph > 0.3) {
      this.engine.slotHTarget = State.fileDragOver ? 0.2 : 0;
    } else {
      this.engine.slotHTarget = 0;
      if (this.engine.morph < 0.05) {
        this.engine.slotH = 0;
        this.engine.slotHVel = 0;
      }
    }
    const inWardrobe = State.mode === "expanded" && State.view === "wardrobe";
    const outfit = State.wardrobePreview ?? this.seasons.get(parseOutfit(State.focusedMomoOutfit));
    this.engine.setOutfit(outfit, !inWardrobe);
    this.engine.update(dt);
    ctx.setTransform(dpr, 0, 0, dpr, BOT_SIDE * dpr, 0);
    ctx.clearRect(-BOT_SIDE, 0, wCss, hCss);
    ctx.save();
    this.engine.draw(ctx, w, hCss);
    ctx.restore();
  }

  private lookX(): number {
    const rect = this.islandRect();
    const botScreenX = rect.x + this.botCx.value;
    return Math.tanh((State.mouse.x - botScreenX) / 260);
  }

  private lookY(): number {
    return -Math.tanh((State.mouse.y - (this.islandRect().y + this.botCy.value)) / 200);
  }

  private updateCountdown(nowMs: number) {
    const dueAt = this.fsm.homeCollapseDueAt;
    if (State.mode !== "expanded" || State.isPinned || dueAt == null) {
      this.countdown.style.width = "0px";
      return;
    }
    const autoClose = this.fsm.homeToPetitDelay;
    const windowS = Math.min(10, autoClose * 0.6);
    const remaining = (dueAt - nowMs) / 1000;
    this.countdown.style.width =
      remaining < windowS ? `${Math.max(0, clamp(remaining / windowS, 0, 1) * 160)}px` : "0px";
  }

  private syncDom() {
    const expanded = State.mode === "expanded";
    const greetingActive = expanded && State.view === "greeting";

    const live = expanded && !greetingActive;
    this.contentEl.style.opacity = live ? "1" : "0";
    this.contentEl.style.pointerEvents = live ? "auto" : "none";
    this.header.el.style.pointerEvents = live ? "auto" : "none";
    this.greetingCanvas.style.display = greetingActive ? "block" : "none";

    if (this.greetingShown && !greetingActive) this.greeting.leave();
    this.greetingShown = greetingActive;
    if (State.wardrobePreview && !(expanded && State.view === "wardrobe")) State.wardrobePreview = null;

    this.header.sync();
    for (const [name, view] of this.views) {
      const on = name === State.view;
      view.el.classList.toggle("on", on);
      if (on) view.sync();
    }

    if (this.lastSyncedView !== State.view) {
      this.lastSyncedView = State.view;
    }

    const showGrid = State.mode === "compact";
    this.miniGrid.style.opacity = showGrid ? "1" : "0";
    if (showGrid) {
      const others = State.tasks.slice(0, 4);
      const key = others.map((t) => t.id).join("|");
      if (this.miniGrid.dataset.key !== key) {
        this.miniGrid.dataset.key = key;
        this.miniGrid.replaceChildren();
        for (const t of others) {
          this.miniGrid.append(createMiniBot(t, 13));
        }
        pruneMiniBots();
      }
    }

    syncMiniBotStates(State.tasks);
    this.engine.setState(State.effectiveState);
  }

  applySettings() {
    Sound.setEnabled(true);
    Sound.setVolume(0.6);
    this.fsm.homeToPetitDelay = State.settings.autoCloseInterval;
    this.fsm.openOnHover = State.settings.openOnHover;
    State.notify();
  }

  get panelSize() {
    return { w: this.viewW(), h: window.innerHeight || PANEL_H };
  }

  get chatHeight() {
    return chatPromptHeight(State.chatHistory.length);
  }
}
