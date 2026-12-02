import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, focused, hc, home, notify, openOverlay, panes, props, run, setShared, shared, spaces, terminals, theme } from "herdr";

const markedPaneKey = "tmux-keys.marked-pane";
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
  "(": ["space.prev"],
  ")": ["space.next"],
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

const shiftedSymbols = { "\\": "|", "/": "?", "1": "!", "4": "$", "7": "&", "9": "(", "0": ")", "[": "{", "]": "}" };

function keyName(event) {
  if (event.modifiers.control || event.modifiers.alt || event.modifiers.platform) return event.keystroke;
  const key = event.key_char || event.key;
  if (event.modifiers.shift && key === event.key && key.length === 1) return shiftedSymbols[key] ?? key.toUpperCase();
  return key;
}

export default class TmuxKeys extends View {
  init(_props, cx) {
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
    this.hintTimer?.cancel();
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

  prefix(key, cx) {
    if (key === "[" && this.target?.terminal) {
      this.copyMode = true;
      run("terminal.select", { terminal: this.target.terminal });
      cx.notify();
      return;
    }

    if (key === "ctrl-a" && this.target?.terminal) {
      if (this.sendingPrefix) return;
      this.sendingPrefix = true;
      if (this.showPrefixHint) cx.notify();
      const terminal = this.target.terminal;
      const overlay = props().overlay;
      cx.spawn(async () => {
        try {
          const result = await hc(["keys", terminal, "ctrl+a"]);
          if (result.code !== 0) throw new Error(result.stderr);
        } catch (error) {
          notify({ title: "Couldn't send Ctrl+A", body: String(error), level: "error" });
        } finally {
          closeOverlay(overlay);
        }
      });
      return;
    }

    if (Object.hasOwn(paneActions, key)) {
      this.placeMarkedPane(paneActions[key], cx);
      return;
    }

    closeOverlay(props().overlay);
    if (key === "m") {
      this.markPane();
    } else if (key === "o") {
      const tabPanes = panes().filter(pane => pane.tab === this.target?.tab);
      const index = tabPanes.findIndex(pane => pane.pane === this.target?.pane);
      if (index >= 0 && tabPanes.length > 1) {
        run("pane.focus", { pane: tabPanes[(index + 1) % tabPanes.length].pane });
      }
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
      this.confirm("Close pane?", "This ends the program in this pane.", "pane.close", { pane: this.target.pane });
    } else if (key === "&" && this.target?.tab) {
      this.confirm("Close tab?", "This ends every terminal in this tab.", "tab.close", { id: this.target.tab, confirmed: true });
    } else if (key === "K" && this.target?.space) {
      run("space.close", { id: this.target.space });
    }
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
    const root = div().id("tmux-keys").track_focus(this.handle).w_full()
      .on_key_down((event, cx) => {
        cx.stop_propagation();
        if (this.placingPane) return;
        this.hintTimer?.cancel();
        this.hintTimer = null;
        if (this.copyMode) this.copy(keyName(event), cx);
        else this.prefix(keyName(event), cx);
      });
    if (!this.copyMode && !this.placingPane && (!this.showPrefixHint || this.sendingPrefix)) return root;

    const colors = theme();
    const marked = this.markedPane();
    const title = this.copyMode ? "Copy mode"
      : this.placingPane ? "Moving marked pane…"
      : marked ? `Ctrl+A · Marked: ${marked.name || marked.title || marked.terminal || marked.mod}`
      : "Ctrl+A · tmux prefix";
    const hint = this.copyMode
      ? `h j k l move   ·   ${this.selecting ? "y copy" : "v start selection"}   ·   q exit`
      : "| / - split   ·   [ copy   ·   o next pane   ·   w edit";
    return root.child(v_flex().w_full().h(62).justify_center().px(13)
      .bg(colors.popover).border(1).border_color(colors.border).rounded(8)
      .child(div().truncate().text_size(13).font_semibold().text_color(colors.foreground).child(title))
      .when(!this.placingPane, el => el.child(div().text_size(12).text_color(colors.muted).child(hint)))
      .when(!this.copyMode && !this.placingPane, el => el.child(div().text_size(12).text_color(colors.muted)
        .child("m mark   ·   p join right   ·   ! break   ·   s swap pane   ·   S swap tab"))));
  }
}
