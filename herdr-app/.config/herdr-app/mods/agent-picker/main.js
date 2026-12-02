import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, closeOverlay, props, run, settings, spaces, theme } from "herdr";

export default class AgentPicker extends View {
  init(_props, cx) {
    // Keep numbers tied to the same agents while the picker is open.
    const tabs = new Map(spaces().flatMap(space => space.tabs.map(tab => [tab.id, tab])));
    this.choices = agents().map(agent => {
      const tab = tabs.get(agent.tab);
      const title = agent.title?.replace(/^(?:\[ [!.] \] |[^\p{L}\p{N}\p{Ps}\p{Pi}])+/u, "").trim();
      const name = agent.pane_name || (tab?.named && tab.name) || title || agent.program.name;
      return { ...agent, name };
    });
    this.number = "";
    this.hint = "";
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  choose(number, cx) {
    const choice = this.choices[number - 1];
    if (!choice) {
      this.hint = `Choose a number from 1 to ${this.choices.length}.`;
      cx.notify();
      return;
    }

    const agent = agents().find(agent => agent.address === choice.address);
    if (!agent) {
      this.hint = `Agent ${number} is no longer available.`;
      cx.notify();
      return;
    }

    closeOverlay(props().overlay);
    run("pane.focus", { pane: agent.pane });
  }

  keyDown(event, cx) {
    if (event.key === "escape") {
      cx.stop_propagation();
      closeOverlay(props().overlay);
      return;
    }
    if (event.modifiers.control || event.modifiers.alt || event.modifiers.platform || event.modifiers.shift) return;

    cx.stop_propagation();
    const count = this.choices.length;
    if (!count) return;

    const key = event.key_char || event.key;
    if (count < 10) {
      if (/^[1-9]$/.test(key) && !event.is_held) this.choose(Number(key), cx);
      return;
    }

    if (event.key === "enter") {
      this.choose(Number(this.number), cx);
    } else if (event.key === "backspace") {
      this.number = this.number.slice(0, -1);
      this.hint = "";
      cx.notify();
    } else if (/^[0-9]$/.test(key) && this.number.length < String(count).length) {
      this.number += key;
      this.hint = "";
      cx.notify();
    }
  }

  render() {
    const colors = theme();
    const count = this.choices.length;
    const numberColor = settings().dark ? "#ffdc5e" : "#805d00";
    return v_flex().id("agent-picker").track_focus(this.handle)
      .on_key_down((event, cx) => this.keyDown(event, cx))
      .w_full().min_h(0).p(12).gap(8).bg(colors.popover).text_size(13)
      .child(h_flex().items_center().justify_between()
        .child(div().font_semibold().text_color(colors.foreground).child("Go to agent"))
        .child(div().text_size(11).text_color(colors.muted).child("Esc to close")))
      .when(count === 0, el => el.child(div().py(6).text_color(colors.muted).child("No agents running.")))
      .when(count > 0, el => el.child(div().text_size(12).text_color(colors.muted)
        .child(this.hint || (count < 10 ? "Press an agent’s number" : `Type a number and press Enter: ${this.number || "…"}`))))
      .when(count > 0, el => el.child(v_flex().id("agent-picker-list")
        .h(Math.min(count, 10) * 32).min_h(0).overflow_y_scrollbar()
        .children(this.choices.map((agent, index) =>
          h_flex().id(`agent-picker-${agent.address}`).h(32).flex_none().px(8).gap(8).items_center().rounded(6)
            .when(Number(this.number) === index + 1, row => row.bg(colors.selected))
            .hover(row => row.bg(colors.hover)).cursor_pointer()
            .on_click((_event, cx) => this.choose(index + 1, cx))
            .child(div().w(28).flex_none().font_semibold().text_color(numberColor).child(String(index + 1)))
            .child(div().size(16).flex_none()
              .when(Boolean(agent.program.icon), slot => slot.child(agent.program.tint
                ? svg(agent.program.icon).size(16).text_color(colors.foreground)
                : image(agent.program.icon).size(16))))
            .child(div().flex_1().min_w(0).truncate().text_color(colors.foreground).child(agent.name))
            .child(div().max_w(160).truncate().text_size(11).text_color(colors.muted)
              .child(`${agent.space_name} · tab ${agent.tab_index}`))))));
  }
}
