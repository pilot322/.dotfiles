import { View, div } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { checking, closeOverlay, focused, nextCommand, notify, panes, props, run, setShared, shared, spaces, theme } from "herdr";

const bookmarkKey = "harpoon.panes";
const bookmarkLimit = 9;
const bookmarks = () => shared(bookmarkKey) ?? [];
const paneLabel = pane => pane.name || pane.title || pane.program?.name || "Pane";

export default class Harpoon extends View {
  init(_props, cx) {
    this.controller = props()?.controller;
    if (this.controller) {
      if (checking()) return;
      cx.spawn(async () => {
        for (;;) this.command(await nextCommand());
      });
      return;
    }

    this.original = bookmarks();
    this.draft = [...this.original];
    const pane = focused()?.pane;
    this.selected = Math.max(0, this.draft.findIndex(bookmark => bookmark.id === pane));
    this.scroll = ScrollHandle.new();
    if (this.selected > 0) this.scroll.scroll_to_item(this.selected);
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  command(command) {
    if (command === "add") {
      this.add();
    } else if (/^slot-[1-9]$/.test(command)) {
      const slot = Number(command.at(-1));
      const bookmark = bookmarks()[slot - 1];
      if (bookmark) this.jump(bookmark);
      else notify({ title: `Harpoon slot ${slot} is empty`, body: "Press Ctrl+A, then h to bookmark a pane." });
    } else if (command.startsWith("jump-")) {
      const bookmark = bookmarks().find(item => item.id === command.slice(5));
      if (bookmark) this.jump(bookmark);
    }
  }

  add() {
    const target = focused();
    const pane = panes().find(pane => pane.pane === target?.pane);
    if (!pane) {
      notify({ title: "Focus a pane to bookmark it", level: "warning" });
      return;
    }
    const list = [...bookmarks()];
    const existing = list.findIndex(bookmark => bookmark.id === pane.pane);
    if (existing < 0 && list.length >= bookmarkLimit) {
      notify({
        title: `Harpoon is full (${bookmarkLimit} bookmarks)`,
        body: "Remove a bookmark in Harpoon before adding another.",
        level: "warning"
      });
      return;
    }
    const index = existing < 0 ? list.length : existing;
    list[index] = { id: pane.pane, name: paneLabel(pane) };
    setShared(bookmarkKey, list);
    notify({ title: `Harpoon ${index + 1}: ${list[index].name}` });
  }

  jump(bookmark) {
    if (!panes().some(pane => pane.pane === bookmark.id)) {
      notify({ title: "Bookmarked pane is unavailable", body: bookmark.name, level: "warning" });
      return;
    }
    run("pane.focus", { pane: bookmark.id });
  }

  closeEditor() {
    closeOverlay(props().overlay);
  }

  save(cx) {
    if (JSON.stringify(this.original) !== JSON.stringify(bookmarks())) {
      this.message = "Bookmarks changed while editing. Reopen Harpoon and try again.";
      cx.notify();
      return;
    }
    setShared(bookmarkKey, this.draft);
    this.closeEditor();
  }

  jumpFromEditor(index) {
    const bookmark = this.draft[index];
    if (!bookmark) return;
    this.closeEditor();
    run(`harpoon.jump-${bookmark.id}`);
  }

  select(index, cx) {
    this.selected = Math.max(0, Math.min(this.draft.length - 1, index));
    this.scroll.scroll_to_item(this.selected);
    cx.notify();
  }

  move(index, offset, cx) {
    const next = index + offset;
    if (next < 0 || next >= this.draft.length) return;
    const [bookmark] = this.draft.splice(index, 1);
    this.draft.splice(next, 0, bookmark);
    this.select(next, cx);
  }

  remove(index, cx) {
    this.draft.splice(index, 1);
    this.select(index, cx);
  }

  keyDown(event, cx) {
    const { control, shift, alt, platform } = event.modifiers;
    if (alt || platform || (control && event.key !== "s")) return;
    cx.stop_propagation();
    const key = event.key_char || event.key;
    if (control || (event.key === "enter" && /^wq?$/.test(this.exCommand))) {
      this.save(cx);
      return;
    }
    if (this.exCommand !== undefined) {
      if (event.key === "escape" || event.key === "enter") this.exCommand = undefined;
      else if (event.key === "backspace") this.exCommand = this.exCommand.slice(0, -1);
      else if (key.length === 1) this.exCommand += key;
      cx.notify();
      return;
    }
    if (key === ":" || (shift && event.key === ";")) {
      this.exCommand = "";
      cx.notify();
    } else if (event.key === "escape" || key === "q") {
      this.closeEditor();
    } else if (event.key === "enter") {
      this.jumpFromEditor(this.selected);
    } else if (key === "J" || key === "K" || (shift && /^[jk]$/.test(key))) {
      this.move(this.selected, key.toLowerCase() === "j" ? 1 : -1, cx);
    } else if (key === "j" || event.key === "down") {
      this.select(this.selected + 1, cx);
    } else if (key === "k" || event.key === "up") {
      this.select(this.selected - 1, cx);
    } else if ((event.key === "delete" || key === "d") && this.draft.length) {
      this.remove(this.selected, cx);
    }
  }

  render() {
    if (this.controller) return div();
    const t = theme();
    const live = new Map(panes().map(pane => [pane.pane, pane]));
    const locations = new Map(spaces().flatMap(space => space.tabs.map(tab => [tab.id, { space, tab }])));
    const appearances = shared("numbered-spaces.appearance") ?? {};
    const action = (id, label, title, handle) => div().id(id).px(6).py(3).rounded(4)
      .hover(s => s.bg(t.hover)).cursor_pointer().tooltip(title)
      .on_click((_event, cx) => { cx.stop_propagation(); handle(cx); }).child(label);
    const help = this.exCommand !== undefined ? `:${this.exCommand}`
      : this.message ?? (this.draft.length
        ? "Enter jump  ·  J/K reorder  ·  d remove  ·  :w save  ·  q cancel"
        : "Press Ctrl+A, then h to bookmark your current pane.");

    return v_flex().id("harpoon-editor").track_focus(this.handle)
      .on_key_down((event, cx) => this.keyDown(event, cx))
      .w_full().min_h(0).p(12).gap(8).bg(t.popover).text_color(t.foreground).text_size(13)
      .child(h_flex().items_center().justify_between()
        .child(div().font_semibold().child("Harpoon"))
        .child(action("save", "Save", "Save bookmarks", cx => this.save(cx))))
      .child(div().text_size(11.5).text_color(t.muted).child(help))
      .when(this.draft.length > 0, el => el.child(v_flex().id("harpoon-list")
        .h(Math.min(this.draft.length, 10) * 32).min_h(0).track_scroll(this.scroll).overflow_y_scrollbar()
        .children(this.draft.map((bookmark, index) => {
          const current = live.get(bookmark.id);
          const location = locations.get(current?.tab);
          const avatar = appearances[location?.space.id];
          const detail = location ? `${location.space.name} · tab ${location.tab.index}` : "Unavailable";
          return h_flex().id(`bookmark-${bookmark.id}`).h(32).flex_none().px(6).gap(6).items_center().rounded(6)
            .when(index === this.selected, row => row.bg(t.selected))
            .hover(row => row.bg(t.hover))
            .child(div().w(42).flex_none().font_semibold().text_color(t.accent).text_size(11)
              .child(index < bookmarkLimit ? `Alt+${index + 1}` : String(index + 1)))
            .child(div().size(18).flex_none().rounded(5).flex().items_center().justify_center()
              .bg(avatar?.color ?? t.raised).text_color(avatar ? "#ffffff" : t.foreground)
              .child(avatar?.glyph ?? Array.from(bookmark.name)[0]?.toUpperCase() ?? "?"))
            .child(h_flex().id(`open-${bookmark.id}`).min_w(0).flex_1().gap(6).items_center().cursor_pointer()
              .on_click(() => this.jumpFromEditor(index))
              .child(div().flex_1().truncate().child(current ? paneLabel(current) : bookmark.name))
              .child(div().max_w(110).truncate().text_size(11).text_color(t.dim)
                .child(detail)))
            .child(action(`up-${index}`, "↑", "Move up", cx => this.move(index, -1, cx)))
            .child(action(`down-${index}`, "↓", "Move down", cx => this.move(index, 1, cx)))
            .child(action(`remove-${index}`, "×", "Remove bookmark", cx => this.remove(index, cx)));
        }))));
  }
}
