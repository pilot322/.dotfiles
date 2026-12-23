import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { checking, closeOverlay, exec, openOverlay, props, run, setShared, shared, spaces, theme } from "herdr";

// Machine-qualified space IDs in most-recently-hidden order. Kept on this desktop.
const HIDDEN = "numbered-spaces.hidden";
const machineOf = space => space.machine ?? null;

export default class SpaceVisibility extends View {
  init(_props, cx) {
    const { id, folder, machine, overlay } = props() ?? {};
    this.id = id;
    this.machine = machine ?? null;
    this.overlay = overlay;
    this.at = 0;
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (checking() || !id || !folder) return;
    cx.spawn(async cx => {
      try {
        const options = { cwd: folder, on: this.machine };
        const top = await exec("git", ["rev-parse", "--show-toplevel"], options);
        const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], options);
        if (top.code === 0 && common.code === 0) {
          this.checkout = common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
          cx.notify();
        }
      } catch {}
    });
  }

  hide() {
    const all = spaces();
    const at = all.findIndex(space => space.id === this.id);
    if (at === -1) return;
    const hidden = shared(HIDDEN) ?? [];
    if (hidden.includes(this.id)) return;
    setShared(HIDDEN, [this.id, ...hidden]);
    if (!all[at].active) return;

    // Wrap within the machine before switching to a different machine.
    const visible = [...all.slice(at + 1), ...all.slice(0, at)]
      .filter(space => !hidden.includes(space.id));
    const next = visible.find(space => machineOf(space) === machineOf(all[at])) ?? visible[0];
    if (next) run("space.select", { id: next.id });
  }

  restore(id) {
    if (!spaces().some(space => space.id === id)) return;
    setShared(HIDDEN, (shared(HIDDEN) ?? []).filter(hidden => hidden !== id));
    run("space.select", { id });
  }

  worktree(action) {
    const size = action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 };
    openOverlay({ mod: "worktree", kind: "dialog", ...size, props: { space: this.id, action } });
  }

  items() {
    if (this.id) {
      const target = { id: this.id };
      return [
        ["rename", "Rename", "square-pen", () => run("space.rename", target)],
        ["hide", "Hide", "archive", () => this.hide()],
        ...(this.checkout ? [
          ["worktree-new", "New worktree", "git-branch", () => this.worktree("new")],
          ["worktree-open", "Open worktree", "git-branch", () => this.worktree("open")],
        ] : []),
        ...(this.checkout === "linked" ? [
          ["worktree-remove", "Remove worktree", "git-branch", () => this.worktree("remove")],
        ] : []),
        ["close", "Close", "x", () => run("space.close", target)],
      ];
    }

    const onMachine = new Map(spaces().filter(space => machineOf(space) === this.machine)
      .map(space => [space.id, space]));
    const hidden = (shared(HIDDEN) ?? []).map(id => onMachine.get(id)).filter(Boolean);
    if (this.showHidden) return hidden.map(space =>
      [space.id, space.name, "folder", () => this.restore(space.id)]);
    return [["see-hidden", "See hidden", "chevron-right", () => {
      this.showHidden = true;
      this.at = 0;
    }, hidden.length]];
  }

  choose(item, cx) {
    if (!item) return;
    if (item[0] !== "see-hidden") closeOverlay(this.overlay);
    item[3]();
    if (item[0] === "see-hidden") cx.notify();
  }

  keyDown(event, items, cx) {
    if (event.key === "escape") {
      closeOverlay(this.overlay);
    } else if (event.key === "enter") {
      this.choose(items[this.at], cx);
    } else if (items.length && (event.key === "up" || event.key === "down")) {
      const step = event.key === "down" ? 1 : -1;
      this.at = (this.at + step + items.length) % items.length;
      this.scroll.scroll_to_item(this.at);
      cx.notify();
    } else return;
    cx.stop_propagation();
  }

  render() {
    const t = theme();
    const items = this.items();
    return v_flex().id("space-visibility").w_full().min_h(0).p(5).bg(t.popover)
      .text_size(12.8).text_color(t.foreground).track_focus(this.handle)
      .on_key_down((event, cx) => this.keyDown(event, items, cx))
      .when(this.showHidden, el => el.child(div().px(8).py(6).font_semibold().truncate()
        .child(`Hidden spaces · ${this.machine ?? "This computer"}`)))
      .when(!items.length, el => el.child(div().px(8).py(6).text_color(t.muted).child("No hidden spaces.")))
      .child(v_flex().id("space-visibility-items").min_h(0).max_h(279)
        .overflow_y_scrollbar().track_scroll(this.scroll)
        .children(items.map((item, index) => {
          const [id, label, icon, , count] = item;
          return h_flex().id(id).h(31).flex_none().px(8).gap(9).rounded(7).items_center().cursor_pointer()
            .when(index === this.at, el => el.bg(t.selected))
            .hover(el => el.bg(t.hover))
            .on_click((_event, cx) => this.choose(item, cx))
            .child(svg(`mods/workspace-chrome/${icon}.svg`).size(14).flex_none().text_color(t.muted))
            .child(div().min_w(0).flex_1().truncate().child(label))
            .when(count != null, el => el.child(div().text_color(t.muted).child(String(count))));
        })));
  }
}
