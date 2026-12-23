import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, focused, home, nextCommand, notify, openOverlay, panes, props, run, setShared, shared, spaces, terminals, theme } from "herdr";

const markedPaneKey = "tmux-keys.marked-pane";
const markRevisionKey = "tmux-keys.marked-pane-revision";
const maxJumpHistory = 100;
const paneActions = { p: "join", s: "swap", S: "swap-tabs", "!": "break" };
const bindings = {
  c: ["tab.new"],
  "|": ["pane.split", { direction: "right" }],
  "-": ["pane.split", { direction: "down" }],
  E: ["pane.split", { direction: "right", argv: ["nvim", "/tmp/prompt.md"] }],
  n: ["tab.next"],
  z: ["pane.zoom"],
  P: ["terminal.paste"],
  "]": ["terminal.paste"],
  w: ["mod.open", { name: "quick-edit" }],
  f: ["mod.open", { name: "picker" }],
  "{": ["pane.swap", { direction: "up" }],
  "}": ["pane.swap", { direction: "down" }],
  "?": ["app.help"],
};

const arrows = { left: "left", right: "right", up: "up", down: "down" };
const selectionMoves = {
  ...arrows,
  h: "left", j: "down", k: "up", l: "right",
  pageup: "page_up", pagedown: "page_down",
  "ctrl-b": "page_up", "ctrl-f": "page_down",
  "0": "line_start", "$": "line_end",
  g: "home", G: "end",
};

const shiftedSymbols = { "\\": "|", "/": "?", "1": "!", "4": "$", "7": "&", "9": "(", "0": ")", "[": "{", "]": "}", "'": '"' };
const shiftedTerminalKeys = { "~": "`", "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6",
  "&": "7", "*": "8", "(": "9", ")": "0", "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\",
  ":": ";", '"': "'", "<": ",", ">": ".", "?": "/" };

function keyName(event) {
  if (event.modifiers.control || event.modifiers.alt || event.modifiers.platform) return event.keystroke;
  const key = event.key_char || event.key;
  if (event.modifiers.shift && key === event.key && key.length === 1) return shiftedSymbols[key] ?? key.toUpperCase();
  return key;
}

function terminalKey(event) {
  const { control, alt, shift, platform } = event.modifiers;
  const base = shiftedTerminalKeys[event.key];
  const text = event.key_char || (base ? event.key : undefined);
  const shifted = shift || base || /^[A-Z]$/.test(text || event.key);
  // Ghostty's modifier bits: Shift, Ctrl, Alt, Super.
  const modifiers = (shifted ? 1 : 0) | (control ? 2 : 0) | (alt ? 4 : 0) | (platform ? 8 : 0);
  return {
    key: (base || event.key).toLowerCase(),
    text: text && !/[\x00-\x1f\x7f]/.test(text) ? text : undefined,
    modifiers,
  };
}

function cycleSpace(step) {
  const all = spaces();
  const hidden = new Set(shared("numbered-spaces.hidden") ?? []);
  const at = all.findIndex(space => space.active);
  const start = at < 0 && step < 0 ? 0 : at;
  for (let offset = 1; offset <= all.length; offset++) {
    const next = all[(start + step * offset + all.length) % all.length];
    if (!hidden.has(next.id)) {
      if (!next.active) run("space.select", { id: next.id });
      return;
    }
  }
}

function visiblePaneIds(allPanes) {
  const hidden = new Set(shared("numbered-spaces.hidden") ?? []);
  const visibleTabs = new Set();
  for (const space of spaces()) {
    if (hidden.has(space.id)) continue;
    for (const tab of space.tabs) visibleTabs.add(tab.id);
  }
  const visible = new Set();
  for (const item of allPanes) {
    if (visibleTabs.has(item.tab)) visible.add(item.pane);
  }
  return visible;
}

export default class TmuxKeys extends View {
  init(_props, cx) {
    this.controller = props()?.controller;
    if (this.controller) {
      this.paneHistory = [];
      this.jumpList = [];
      this.jumpIndex = -1;
      this.lastRecordedPane = null;
      this.pendingJump = null;
      if (checking()) return;
      cx.spawn(async cx => {
        for (;;) {
          const command = await nextCommand();
          if (command === "last-pane") this.focusPreviousPane(focused()?.pane);
          if (command === "jump-prev") this.jumpPane(-1);
          if (command === "jump-next") this.jumpPane(1);
          if (command === "next-space") cycleSpace(1);
          if (command === "prev-space") cycleSpace(-1);
          if (command === "preview-start") this.previewing = true;
          if (command === "preview-end") {
            this.previewing = false;
            cx.notify();
          }
        }
      });
      return;
    }

    this.target = focused();
    this.copyMode = false;
    this.selecting = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (checking()) return;
    this.hintTimer = cx.timer.after(500, cx => {
      this.hintTimer = null;
      this.showPrefixHint = true;
      cx.notify();
    });
  }

  close() {
    if (this.controller) return;
    this.hintTimer?.cancel();
    this.prefixInput = null;
    if (this.copyMode) run("terminal.clear_selection", { terminal: this.target.terminal });
  }

  confirm(title, detail, name, args) {
    openOverlay({ kind: "dialog", mod: "confirm", width: 420, height: 170,
      props: { title, detail, command: { name, args } } });
  }

  rename(key) {
    const space = spaces().find((space) => space.id === this.target?.space);
    const tab = space?.tabs.find((tab) => tab.id === this.target?.tab);
    const item = key === "," ? tab : space;
    if (!item) return;
    const kind = key === "," ? "tab" : "space";
    openOverlay({ kind: "dialog", mod: "prompt", width: 420, height: 185,
      props: { title: `Rename ${kind}`, value: item.name, command: { name: `${kind}.rename`, args: { id: item.id } } } });
  }

  markedPane() {
    const id = shared(markedPaneKey);
    return panes().find(pane => pane.pane === id);
  }

  markPane() {
    const pane = panes().find(pane => pane.pane === this.target?.pane);
    if (!pane) {
      notify({ title: "Focus a pane to mark it", level: "warning" });
      return;
    }
    const unmark = pane.pane === shared(markedPaneKey);
    // A later popup can re-mark the same pane before a move finishes.
    setShared(markRevisionKey, (shared(markRevisionKey) ?? 0) + 1);
    setShared(markedPaneKey, unmark ? null : pane.pane);
    notify({ title: unmark ? "Pane unmarked" : "Pane marked", body: pane.name || pane.title || pane.terminal });
  }

  placeMarkedPane(action, cx) {
    const marked = this.markedPane();
    const breaking = action === "break";
    const destination = breaking ? null : panes().find(pane => pane.pane === this.target?.pane);
    const overlay = props().overlay;
    if (!marked || (!breaking && (!destination || marked.pane === destination.pane
      || (action === "swap-tabs" && marked.tab === destination.tab)))) {
      const body = !marked ? "Use Ctrl+A → m to mark a pane first."
        : action === "swap-tabs" ? "Focus a pane in a different tab."
        : "Focus a different pane.";
      closeOverlay(overlay);
      notify({ title: "Can't place marked pane", body, level: "warning" });
      return;
    }

    if (action === "swap" && marked.tab === destination.tab) {
      closeOverlay(overlay);
      run("pane.swap", { pane: destination.pane, target: marked.pane });
      run("pane.focus", { pane: marked.pane });
      return;
    }

    const markRevision = shared(markRevisionKey);
    this.placingPane = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const result = await exec("python3", [
          `${appHome()}/mods/tmux-keys/place-pane.py`, `${home()}/.local/bin/herdr-core`,
          action, marked.pane, destination?.pane ?? "",
        ], { timeout: 15000 });
        if (result.code !== 0) throw new Error(result.stderr.trim() || "Herdr Core did not complete the request.");
        const placement = JSON.parse(result.stdout);
        if (placement.warning) {
          notify({ title: "Pane moved with a warning", body: placement.warning, level: "warning" });
        }
        if (placement.consumesMark && shared(markRevisionKey) === markRevision && shared(markedPaneKey) === marked.pane) {
          setShared(markedPaneKey, null);
        }
        this.focusPlacedPane(marked.pane, placement, action === "join", overlay, Date.now() + 2000, cx);
      } catch (error) {
        closeOverlay(overlay);
        notify({ title: "Couldn't place marked pane", body: error.message, level: "error" });
      }
    });
  }

  focusPlacedPane(pane, { space, tab }, revealSplit, overlay, deadline, cx) {
    const all = panes();
    const ready = all.some(item => item.pane === pane && item.tab === tab)
      && spaces().find(item => item.id === space)?.tabs.some(item => item.id === tab);
    if (!ready && Date.now() < deadline) {
      cx.timer.after(50, cx => this.focusPlacedPane(pane, { space, tab }, revealSplit, overlay, deadline, cx));
      return;
    }
    closeOverlay(overlay);
    if (ready) {
      const zoomed = revealSplit && all.find(item => item.tab === tab && item.zoomed);
      if (zoomed) run("pane.zoom", { pane: zoomed.pane });
      run("pane.focus", { pane });
    }
  }

  pruneJumpList(live) {
    const next = [];
    let nextIndex = -1;
    for (let i = 0; i < this.jumpList.length; i++) {
      const id = this.jumpList[i];
      if (live.has(id)) {
        if (next[next.length - 1] !== id) next.push(id);
        if (i <= this.jumpIndex) nextIndex = next.length - 1;
      } else if (i <= this.jumpIndex && next.length > 0) {
        nextIndex = next.length - 1;
      }
    }
    if (next.length > 0 && nextIndex < 0) nextIndex = 0;
    this.jumpList = next;
    this.jumpIndex = nextIndex;
  }

  recordPane(pane) {
    if (!pane || this.previewing) return;
    const live = new Set(panes().map(item => item.pane));
    if (!live.has(pane)) return;

    if (pane !== this.paneHistory[0]) {
      this.paneHistory = [pane, ...this.paneHistory.filter(id => id !== pane && live.has(id))];
    }

    if (this.pendingJump) {
      if (pane === this.pendingJump) {
        this.pendingJump = null;
        this.lastRecordedPane = pane;
        return;
      }
      if (pane === this.lastRecordedPane) return;
      this.pendingJump = null;
    }

    if (pane === this.lastRecordedPane) return;

    this.pruneJumpList(live);
    const from = this.lastRecordedPane;
    if (this.jumpIndex >= 0 && this.jumpIndex < this.jumpList.length - 1
      && from && live.has(from) && this.jumpList[this.jumpList.length - 1] !== from) {
      this.jumpList.push(from);
    }
    if (this.jumpList[this.jumpList.length - 1] !== pane) {
      this.jumpList.push(pane);
    }
    if (this.jumpList.length > maxJumpHistory) {
      this.jumpList = this.jumpList.slice(this.jumpList.length - maxJumpHistory);
    }
    this.jumpIndex = this.jumpList.length - 1;
    this.lastRecordedPane = pane;
  }

  jumpPane(step) {
    if (!this.pendingJump) this.recordPane(focused()?.pane);
    const allPanes = panes();
    const live = new Set(allPanes.map(item => item.pane));
    this.pruneJumpList(live);
    if (this.jumpList.length === 0) return;

    const current = this.pendingJump ?? focused()?.pane;
    const visible = visiblePaneIds(allPanes);
    for (let i = this.jumpIndex + step; i >= 0 && i < this.jumpList.length; i += step) {
      const target = this.jumpList[i];
      if (target !== current && visible.has(target)) {
        this.jumpIndex = i;
        this.pendingJump = target;
        run("pane.focus", { pane: target });
        return;
      }
    }
  }

  focusPreviousPane(current) {
    if (!current) return;
    this.recordPane(current);
    const live = new Set(panes().map(item => item.pane));
    const previous = this.paneHistory.find(pane => pane !== current && live.has(pane));
    if (previous) run("pane.focus", { pane: previous });
  }

  prefix(key, cx) {
    if (key === "[" && this.target?.terminal) {
      this.copyMode = true;
      run("terminal.select", { terminal: this.target.terminal });
      cx.notify();
      return;
    }

    if (key === "ctrl-a" && (this.target?.shown || this.target?.terminal)) {
      this.sendPrefix(cx);
      return;
    }

    if (Object.hasOwn(paneActions, key)) {
      this.placeMarkedPane(paneActions[key], cx);
      return;
    }

    closeOverlay(props().overlay);
    if (key === "b") {
      if (shared("layout") === "transparent") run("numbered-tabs.toggle-sidebar");
      else run("layout.toggle", { id: "sidebar" });
    } else if ((key === "h" || key === "e") && shared("layout") === "transparent") {
      if (key === "h") run("harpoon.add");
      else run("mod.open", { name: "harpoon" });
    } else if (key === "m") {
      this.markPane();
    } else if (key === "'") {
      const marked = this.markedPane();
      if (marked) run("pane.focus", { pane: marked.pane });
      else notify({ title: "No marked pane", body: "Use Ctrl+A → m to mark a pane first.", level: "warning" });
    } else if (key === "l" && shared("layout") === "transparent") {
      run("tmux-keys.last-pane");
    } else if (key === "o") {
      const tabPanes = panes().filter(pane => pane.tab === this.target?.tab);
      const index = tabPanes.findIndex(pane => pane.pane === this.target?.pane);
      if (index >= 0 && tabPanes.length > 1) {
        run("pane.focus", { pane: tabPanes[(index + 1) % tabPanes.length].pane });
      }
    } else if (key === "(" || key === ")") {
      cycleSpace(key === "(" ? -1 : 1);
    } else if (Object.hasOwn(bindings, key)) {
      run(...bindings[key]);
    } else if (/^[1-9]$/.test(key)) {
      run("tab.select", { index: Number(key) });
    } else if (Object.hasOwn(arrows, key)) {
      run("pane.go", { direction: arrows[key] });
    } else if (/^(alt|ctrl)-(left|right|up|down)$/.test(key)) {
      const [modifier, direction] = key.split("-");
      const cell = direction === "left" || direction === "right" ? 9 : 17;
      run("pane.resize", { direction, px: modifier === "alt" ? cell * 5 : cell });
    } else if (key === "," || key === "$") {
      this.rename(key);
    } else if (key === "x" && this.target?.pane) {
      openOverlay({ kind: "dialog", mod: "confirm-close-pane", width: 420, height: 170,
        props: { pane: this.target.pane } });
    } else if (key === "&" && this.target?.tab) {
      this.confirm("Close tab?", "This ends every terminal in this tab.", "tab.close", { id: this.target.tab, confirmed: true });
    } else if (key === "K" && this.target?.space) {
      run("space.close", { id: this.target.space });
    }
  }

  sendPrefix(cx) {
    const terminal = this.target.shown || this.target.terminal;
    const overlay = props().overlay;
    const pending = this.prefixInput = [{ key: "a", modifiers: 2 }];
    if (this.showPrefixHint) cx.notify();
    cx.spawn(async () => {
      try {
        // Keep fast follow-up keys in order until the direct input stream has sent the batch.
        while (this.prefixInput === pending && pending.length) {
          const batch = pending.splice(0);
          const result = await exec("python3", [`${appHome()}/mods/quick-edit/quick-edit.py`, "--type-keys",
            `${home()}/.local/bin/herdr-core`, terminal, JSON.stringify(batch)], { timeout: 15000 });
          if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim());
        }
      } catch (error) {
        notify({ title: "Couldn't forward keys to the terminal", body: String(error), level: "error" });
      } finally {
        if (this.prefixInput === pending) closeOverlay(overlay);
      }
    });
  }

  copy(key, cx) {
    const terminal = this.target.terminal;
    if (key === "q" || key === "escape") {
      closeOverlay(props().overlay);
    } else if (key === "v") {
      const at = terminals().find((item) => item.address === terminal)?.selection?.end;
      if (at) {
        run("terminal.select", { terminal, at });
        this.selecting = true;
        cx.notify();
      }
    } else if (key === "y" && this.selecting) {
      run("terminal.copy");
      closeOverlay(props().overlay);
    } else if (Object.hasOwn(selectionMoves, key)) {
      run("terminal.adjust_selection", { terminal, direction: selectionMoves[key] });
    }
  }

  render() {
    if (this.controller) {
      this.recordPane(focused()?.pane);
      return div();
    }

    const root = div().id("tmux-keys").track_focus(this.handle).w_full()
      .on_key_down((event, cx) => {
        cx.stop_propagation();
        if (this.placingPane) return;
        if (this.prefixInput) {
          this.prefixInput.push(terminalKey(event));
          return;
        }
        this.hintTimer?.cancel();
        this.hintTimer = null;
        if (this.copyMode) this.copy(keyName(event), cx);
        else this.prefix(keyName(event), cx);
      });
    if (!this.copyMode && !this.placingPane && (!this.showPrefixHint || this.prefixInput)) return root;

    const colors = theme();
    const marked = this.markedPane();
    const title = this.copyMode ? "Copy mode"
      : this.placingPane ? "Moving marked pane…"
      : marked ? `Ctrl+A · Marked: ${marked.name || marked.title || marked.terminal || marked.mod}`
      : "Ctrl+A · tmux prefix";
    const paneHint = shared("layout") === "transparent" ? "o next / l last pane" : "o next pane";
    const hint = this.copyMode
      ? `h j k l move   ·   ${this.selecting ? "y copy" : "v start selection"}   ·   q exit`
      : `| / - split  ·  [ copy  ·  ${paneHint}  ·  w edit  ·  b sidebar  ·  h bookmark  ·  e Harpoon`;
    return root.child(v_flex().w_full().h(62).justify_center().px(13)
      .bg(colors.popover).border(1).border_color(colors.border).rounded(8)
      .child(div().truncate().text_size(13).font_semibold().text_color(colors.foreground).child(title))
      .when(!this.placingPane, el => el.child(div().text_size(12).text_color(colors.muted).child(hint)))
      .when(!this.copyMode && !this.placingPane, el => el.child(div().text_size(12).text_color(colors.muted)
        .child("m mark   ·   ' jump to mark   ·   p join right   ·   ! break   ·   s swap pane   ·   S swap tab"))));
  }
}
