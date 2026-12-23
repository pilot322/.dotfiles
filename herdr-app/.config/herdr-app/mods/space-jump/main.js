import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { closeOverlay, props, run, shared, spaces, theme } from "herdr";

function visibleSpaces() {
  const hidden = new Set(shared("numbered-spaces.hidden") ?? []);
  return spaces().filter(space => !hidden.has(space.id));
}

export default class SpaceJump extends View {
  init(_props, cx) {
    this.number = "";
    this.invalid = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  keyDown(event, cx) {
    if (event.modifiers.control || event.modifiers.alt || event.modifiers.platform || event.modifiers.shift) return;
    cx.stop_propagation();
    const key = event.key_char || event.key;
    if (event.key === "escape") {
      closeOverlay(props().overlay);
    } else if (event.key === "enter") {
      const space = visibleSpaces()[Number(this.number) - 1];
      if (space) {
        closeOverlay(props().overlay);
        run("space.select", { id: space.id });
      } else {
        this.invalid = true;
      }
    } else if (event.key === "backspace") {
      this.number = this.number.slice(0, -1);
      this.invalid = false;
    } else if (/^[0-9]$/.test(key) && !event.is_held) {
      if (this.invalid) this.number = "";
      this.number += key;
      this.invalid = false;
    }
    cx.notify();
  }

  render() {
    const t = theme();
    const count = visibleSpaces().length;
    return v_flex().id("space-jump").track_focus(this.handle)
      .on_key_down((event, cx) => this.keyDown(event, cx))
      .w_full().p(12).gap(8).bg(t.popover).text_color(t.foreground)
      .child(div().font_semibold().child("Go to space"))
      .child(div().text_size(12).text_color(t.muted).child(
        count === 0 ? "No visible spaces."
          : this.invalid ? `Choose a space from 1 to ${count}.`
          : `Type a number and press Enter: ${this.number || "…"}`,
      ));
  }
}
