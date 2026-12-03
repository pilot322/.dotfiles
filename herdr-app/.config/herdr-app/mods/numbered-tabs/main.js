import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { checking, spaces, panes, run, openOverlay, theme, window, shared, setShared, layout, settings, nextCommand } from "herdr";

const PALETTE = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
// What a stored color name looks like on an avatar: one strong color per
// hue, light and dark alike.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

// Keep the whole leading emoji in the avatar (same rule as the picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;

function spaceAvatar(name) {
  return EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?");
}

function rgb(color) {
  if (typeof color !== "string" || !/^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(color)) return null;
  return [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
}

function mix(base, color, weight) {
  return base.map((value, i) => Math.round(value * (1 - weight) + color[i] * weight));
}

// Resolve appearances here so they stay current while the sidebar is hidden.
function publishSpaceAppearance(allSpaces, theme, dark) {
  const saved = shared("space.colors") ?? {};
  const ids = new Set(allSpaces.map(space => space.id));
  const kept = Object.fromEntries(Object.entries(saved).filter(([id]) => ids.has(id)));
  let changed = Object.keys(kept).length !== Object.keys(saved).length;
  for (const space of allSpaces) {
    if (kept[space.id] || space.name === "~") continue;
    const uses = color => Object.values(kept).filter(value => value === color).length;
    kept[space.id] = PALETTE.reduce((best, color) => uses(color) < uses(best) ? color : best);
    changed = true;
  }
  const live = !checking();
  if (live && changed) setShared("space.colors", kept);

  // Use only the chrome's RGB so the bars are opaque even on this layout.
  const chrome = rgb(theme.chrome) ?? (dark ? [23, 23, 26] : [243, 241, 238]);
  const base = dark ? mix(chrome, [0, 0, 0], 0.25) : mix(chrome, [255, 255, 255], 0.5);
  const weight = dark ? 0.25 : 0.1;
  const appearance = Object.fromEntries(allSpaces.map(space => {
    const raw = kept[space.id] ?? "ansi6";
    const fill = typeof raw === "string" && (raw.startsWith("#") ? raw : MARK[raw] ?? theme[raw]);
    const avatar = rgb(fill);
    const color = avatar ? fill : MARK.ansi6;
    const tint = "#" + mix(base, avatar ?? rgb(MARK.ansi6), weight)
      .map(value => value.toString(16).padStart(2, "0")).join("");
    return [space.id, { glyph: spaceAvatar(space.name), color, tint }];
  }));
  const previous = shared("numbered-spaces.appearance") ?? {};
  if (live && (Object.keys(previous).length !== allSpaces.length || Object.entries(appearance).some(([id, entry]) => {
    const old = previous[id];
    return !old || old.glyph !== entry.glyph || old.color !== entry.color || old.tint !== entry.tint;
  }))) setShared("numbered-spaces.appearance", appearance);

  return appearance;
}

const tintFade = { duration: 240, easing: "ease-in-out" };
const sidebarSpring = { response: 305, damping: 0.8, epsilon: 0.25 };
const sidebarMotionKey = "sidebar-motion";
const sidebarMinWidth = 44;

// Publish one sequence of paint layers for the tab bar, status bar and sidebar.
function publishBackground(view, color) {
  const now = Date.now();
  const layers = view.tintLayers ??= [{ id: 0, color }];
  const last = layers.at(-1);
  if (last.color !== color) {
    // Keep the old paint until the incoming layer covers it. Allow a frame
    // margin between this render and the native transition starting.
    layers.push({ id: last.id + 1, color, coveredAt: now + tintFade.duration + 80 });
  }
  const covered = layers.findLastIndex(layer => layer.coveredAt <= now);
  if (covered > 0) layers.splice(0, covered);

  const overlays = layers.slice(1).map(layer => ({ id: layer.id, color: layer.color, opacity: 1 }));
  // Give the next layer a native zero-opacity starting point.
  overlays.push({ id: layers.at(-1).id + 1, color, opacity: 0 });
  const background = { base: layers[0].color, overlays, fade: tintFade };
  const serialized = JSON.stringify(background);
  if (!checking() && serialized !== view.publishedBackground) {
    view.publishedBackground = serialized;
    setShared("numbered-spaces.background", background);
  }
  return background;
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    try { this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}"); } catch { this.panels = {}; }
    if (!this.panels || typeof this.panels !== "object" || Array.isArray(this.panels)) this.panels = {};
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.sidebarMotionId = 0;
    if (checking()) return;
    this.restoreSidebar = JSON.parse(localStorage.getItem(sidebarMotionKey) ?? "null");
    cx.spawn(async cx => {
      for (;;) {
        if (await nextCommand() === "toggle-sidebar") this.toggleSidebar(cx);
      }
    });
  }

  toggleSidebar(cx) {
    const sidebar = find(layout(), "sidebar");
    if (!sidebar) return;
    const previous = this.sidebarMotion?.finishing ? null : this.sidebarMotion;
    const opening = previous ? !previous.opening : Boolean(sidebar.hidden);
    const width = previous?.width ?? Math.max(sidebarMinWidth, sidebar.size?.px ?? 268);
    const start = previous?.lastWidth ?? (sidebar.hidden ? 0 : width);
    const id = previous?.id ?? ++this.sidebarMotionId;
    const motion = this.sidebarMotion = { id, opening, width, lastWidth: start, started: previous?.started };
    localStorage.setItem(sidebarMotionKey, JSON.stringify({ opening, width }));
    if (!previous && opening) {
      run("layout.resize", { id: "sidebar", px: 0 });
      run("layout.show", { id: "sidebar" });
    }
    this.sidebarTimer?.cancel();
    // Let the spring settle before hiding the zero-width node or saving its full width.
    this.sidebarTimer = cx.timer.after(550, cx => {
      motion.finishing = true;
      this.finishSidebar(motion);
      this.sidebarTimer = null;
      cx.notify();
    });
    cx.notify();
  }

  finishSidebar({ opening, width }) {
    if (!opening) run("layout.hide", { id: "sidebar" });
    run("layout.resize", { id: "sidebar", px: width });
    if (opening) run("layout.show", { id: "sidebar" });
  }

  sidebarMotionElement(sidebar, zoom) {
    if (!sidebar) return [];
    if (this.restoreSidebar) {
      this.sidebarMotion = { ...this.restoreSidebar, finishing: true };
      this.finishSidebar(this.restoreSidebar);
      this.restoreSidebar = null;
      return [];
    }
    const motion = this.sidebarMotion;
    if (motion?.finishing) {
      if (Boolean(sidebar.hidden) !== motion.opening && sidebar.size?.px === motion.width) {
        this.sidebarMotion = null;
        localStorage.removeItem(sidebarMotionKey);
      }
      return [];
    }
    if (!motion) {
      // The spring needs to reach zero; manual resizing still stops at the compact rail.
      if (!checking() && !sidebar.hidden && sidebar.size?.px < sidebarMinWidth) {
        run("layout.resize", { id: "sidebar", px: sidebarMinWidth });
      }
      return [];
    }
    // Measure a native spring, then apply its width to the real layout node.
    const target = motion.opening ? motion.width : 0;
    return [div().id(`sidebar-width-spring-${motion.id}`).absolute().h(0)
      .w(motion.started ? target : motion.lastWidth).spring("width", sidebarSpring)
      .on_size_change(({ width }, cx) => {
        if (motion !== this.sidebarMotion || motion.finishing) return;
        if (!motion.started) {
          motion.started = true;
          cx.notify();
        }
        const px = Math.max(0, Math.round(width / zoom));
        if (px === motion.lastWidth) return;
        motion.lastWidth = px;
        run("layout.resize", { id: "sidebar", px });
      })];
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  render() {
    const t = theme();
    const look = settings();
    const numberColor = look.dark ? "#ffdc5e" : "#805d00";
    const allSpaces = spaces();
    const appearance = publishSpaceAppearance(allSpaces, t, look.dark);
    const space = allSpaces.find(p => p.active);
    const activeAppearance = appearance[space?.id];
    const background = publishBackground(this, activeAppearance?.tint ?? t.chrome);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i, tabNumber) => {
      const lead = panes().find(p => p.tab === c.id && p.program?.agent) ?? panes().find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1).border_color(c.active ? t.border : "#00000000")
        .when(c.active, el => el.bg(t.raised)).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(tabNumber !== null, el => el.child(div().flex_none().font_semibold().text_color(numberColor).child(String(tabNumber))))
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    const sidebarAnimation = this.sidebarMotionElement(sidebar, look.zoom);
    const motion = this.sidebarMotion;
    let spaceReveal = sidebar?.hidden || sidebar?.size?.px === 0 ? 1 : 0;
    if (motion?.finishing) spaceReveal = motion.opening ? 0 : 1;
    else if (motion) spaceReveal = 1 - Math.min(1, motion.lastWidth / motion.width);
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / look.zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    this.syncPanel(space, panel, body, enabled);
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).when(on, el => el.bg(t.selected)).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        }).child(svg(icon).size(14)).child(label);
    };
    // Number only the tabs reached by tab.select's numeric shortcuts.
    let nextNumber = 1;
    return h_flex().relative().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(background.base).border_b(1).border_color(t.border)
      .children(sidebarAnimation)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => this.wheel(e))
      .children(background.overlays.map(layer => div().id(`space-tint-${layer.id}`).absolute().inset_0()
        .bg(layer.color).opacity(layer.opacity).transition("opacity", background.fade)))
      .child(h_flex().flex_1().min_w(0).h_full().items_center()
        .when(Boolean(space && sidebar), el => el.child(
          // Clip to the sidebar spring's progress, keeping the label at its natural width.
          h_flex().flex_none().overflow_hidden().opacity(spaceReveal)
            .when(spaceReveal < 1, clip => clip.w((this.activeSpaceWidth ?? 0) * spaceReveal))
            .child(h_flex().id("active-space").h(29).pl(8).pr(11).gap(7).flex_none().items_center()
              .on_size_change(({ width }, cx) => {
                this.activeSpaceWidth = width / look.zoom;
                cx.notify();
              })
              .text_size(12.8).font_semibold().text_color(t.foreground).tooltip(space.name)
              .child(h_flex().size(18).flex_none().rounded(5).bg(activeAppearance.color)
                .items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff").child(activeAppearance.glyph))
              .child(div().max_w(170).truncate().child(space.name)))
        ))
        .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().track_scroll(this.scroll)
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
          .children(shown.map((tab, index) => item(tab, index, tab.settled ? null : nextNumber++)))))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/numbered-tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/numbered-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/numbered-tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
