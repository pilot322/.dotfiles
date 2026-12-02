import { View, div } from "gpui-kit";
import { appHome, checking, closeOverlay, focused, hc, home, notify, openOverlay, props, terminals } from "herdr";

const targetLabel = "herdr.edit-target";

export default class QuickEdit extends View {
  init(_props, cx) {
    if (checking()) return;

    const { overlay } = props();
    const pane = focused();
    const target = pane?.shown ?? pane?.terminal;
    const all = terminals();
    if (!target || all.some(item => item.address === target && item.labels?.[targetLabel])) {
      cx.spawn(async () => closeOverlay(overlay));
      return;
    }

    cx.spawn(async cx => {
      try {
        let editor = all.find(item => item.state === "live" && item.labels?.[targetLabel] === target)?.address;
        if (!editor) {
          const result = await hc(["run", "--bg", "--rm", "--no-parent", "--no-notify", "--json",
            "--label", `${targetLabel}=${target}`, "--", "python3", `${appHome()}/mods/quick-edit/quick-edit.py`,
            `${home()}/.local/bin/herdr-core`, target]);
          if (result.code !== 0) throw new Error(result.stderr || result.stdout);
          editor = JSON.parse(result.stdout).address;
          if (!editor) throw new Error("Herdr Core did not return an editor terminal.");
        }
        this.showEditor(editor, overlay, Date.now() + 2000, cx);
      } catch (error) {
        closeOverlay(overlay);
        notify({ title: "Couldn't open Neovim", body: String(error), level: "error" });
      }
    });
  }

  showEditor(editor, overlay, deadline, cx) {
    if (terminals().some(item => item.address === editor && item.state === "live")) {
      closeOverlay(overlay);
      openOverlay({
        kind: "popup",
        frame: "none",
        at: "top",
        offset: 64,
        width: 0.8,
        height: 0.8,
        layout: {
          type: "column",
          border: { width: 1, color: "border" },
          radius: 8,
          children: [
            { type: "block", size: { px: 34 }, content: { mod: "peek", props: { terminal: editor } } },
            { type: "block", content: { terminal: editor } },
          ],
        },
      });
    } else if (Date.now() < deadline) {
      cx.timer.after(50, cx => this.showEditor(editor, overlay, deadline, cx));
    } else {
      closeOverlay(overlay);
      notify({ title: "Couldn't show the Neovim terminal", body: "Press Ctrl+A, then w to reopen it.", level: "error" });
    }
  }

  render() {
    return div();
  }
}
