// Based on Herdr's confirm dialog, scoped to the pane captured by Ctrl+A → x.
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, theme } from "herdr";

export default class ConfirmClosePane extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  render() {
    const t = theme();
    const { pane, overlay } = props() ?? {};
    const cancel = () => closeOverlay(overlay);
    const accept = () => {
      if (!pane) return;
      cancel();
      run("pane.close", { pane });
    };
    const button = (id, label, bg, fg, border, onClick) =>
      h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1()
        .border_color(border).bg(bg).text_color(fg).cursor_pointer()
        .hover(s => s.opacity(0.88)).on_click(onClick).child(label);

    return v_flex()
      .id("confirm-close-pane")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "enter" || e.keystroke === "y") accept();
        else if (e.key === "escape") cancel();
        else return;
        cx.stop_propagation();
      })
      .size_full()
      .min_h(0)
      .p(18)
      .gap(12)
      .rounded(8)
      .bg(t.popover)
      .text_size(13)
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Close pane?"))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().flex_1().min_h(0).overflow_y_scrollbar().text_color(t.muted)
        .child("This ends the program in this pane."))
      .child(h_flex().justify_end().gap(8).text_size(12)
        .child(button("no", "Cancel", t.raised, t.foreground, t.input, cancel))
        .child(button("yes", "Confirm (Enter / y)", t.solid, t.solid_foreground, t.solid, accept)));
  }
}
