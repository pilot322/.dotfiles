import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, closeOverlay, focused, panes, props, run, settings, shared, spaces, terminals, theme } from "herdr";

const COLUMNS = ["spaces", "agents", "tabs"];
const AGENT_STATUS_ORDER = new Map(["done", "blocked", "working", "idle"].map((status, index) => [status, index]));
const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const SHORTCUT_WINDOW = 500;
const STATUS_HISTORY = "agents.statusHistory";

const clean = (title) => (title ?? "").replace(/^(?:\[ [!.] \] |[^\p{L}\p{N}\p{Ps}\p{Pi}])+/u, "").trim();
const alpha = (color, opacity) => color.slice(0, 7) + opacity;

function completionTime(agent) {
  // Herdr keeps `since` when viewing a done agent turns it idle.
  return agent.status === "done" || agent.status === "idle" ? agent.since ?? -1 : -1;
}

function statusAge(since, now) {
  if (since == null) return null;
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function slot(slots, id) {
  if (!slots.has(id)) slots.set(id, slots.size + 1);
  return slots.get(id);
}

function paneLetter(number) {
  let label = "";
  while (number > 0) {
    number -= 1;
    label = LETTERS[number % LETTERS.length] + label;
    number = Math.floor(number / LETTERS.length);
  }
  return label;
}

function rowsOf(items, columns) {
  const rows = [];
  for (let start = 0; start < items.length; start += columns) rows.push(items.slice(start, start + columns));
  return rows;
}

function gridWidth(columns, cell, gap) {
  return columns * (cell + gap) - gap;
}

function gridCell(width, columns, gap) {
  return (width - (columns - 1) * gap) / columns;
}

function density(model, scale) {
  const compact = scale < 1;
  const gap = (compact ? 3 : 4) * scale;
  const tabWidth = (compact ? 114 : 136) * scale;
  const tabRow = (compact ? 29 : 34) * scale;
  const badgeHeight = 19 * scale;
  const badges = new Map(model.tabs.map(tab => {
    const panes = model.byTab.get(tab.id);
    const width = Math.max(19, ...panes.map(pane => 8 + 7 * pane.letter.length)) * scale;
    const badgeGap = 3 * scale;
    // Keep ordinary splits inline. Extra badges get their own rows inside the card.
    const inline = gridWidth(panes.length, width, badgeGap) <= tabWidth * 0.44;
    const across = Math.max(1, Math.floor((tabWidth - 18 * scale + badgeGap) / (width + badgeGap)));
    const rows = inline ? [] : rowsOf(panes, across);
    const height = tabRow + rows.length * (badgeHeight + badgeGap);
    return [tab.id, { width, rows, height, gap: badgeGap }];
  }));
  return {
    scale, gap, tabRow, tabWidth, badgeHeight, badges,
    row: (compact ? 30 : 36) * scale,
    group: (compact ? 20 : 24) * scale,
    spaceWidth: (compact ? 110 : 132) * scale,
    agentWidth: (compact ? 116 : 150) * scale,
  };
}

function packTabs(spaces, width, height, size, groupGap) {
  const mostTabs = Math.max(1, ...spaces.map(space => space.tabs.length));
  const maxTracks = Math.min(mostTabs, Math.floor((width + size.gap) / (size.tabWidth + size.gap)));
  if (maxTracks < 1) return null;
  if (!spaces.length) return { groupRows: [], columnTracks: [1], columnWidths: [size.tabWidth], required: size.tabWidth };

  const maxColumns = Math.min(spaces.length, Math.floor((width + groupGap) / (size.tabWidth + groupGap)));
  let best;
  for (let tracks = 1; tracks <= maxTracks; tracks++) {
    // Let a large space use more card columns while keeping it under one heading.
    const groups = spaces.map(space => {
      const rows = rowsOf(space.tabs, tracks).map(tabs => ({
        tabs,
        height: Math.max(...tabs.map(tab => size.badges.get(tab.id).height)),
      }));
      const height = size.group + size.gap + rows.reduce((sum, row) => sum + row.height + size.gap, 0);
      return { space, rows, height, tracks: Math.max(1, Math.min(tracks, space.tabs.length)) };
    });

    for (let columns = 1; columns <= maxColumns; columns++) {
      // Start the next row below the tallest group so headings read left to right.
      const groupRows = rowsOf(groups, columns);
      const totalHeight = groupRows.reduce((sum, row) => sum + Math.max(...row.map(group => group.height)), 0);
      if (totalHeight > height) continue;

      const columnTracks = Array(columns).fill(1);
      for (const row of groupRows) {
        row.forEach((group, index) => {
          columnTracks[index] = Math.max(columnTracks[index], group.tracks);
        });
      }
      const columnWidths = columnTracks.map(count => gridWidth(count, size.tabWidth, size.gap));
      const required = columnWidths.reduce((sum, columnWidth) => sum + columnWidth, (columns - 1) * groupGap);
      if (required > width) continue;
      if (!best || columns < best.columnTracks.length || (columns === best.columnTracks.length && best.tracks === 1 && tracks === 2)) {
        best = { groupRows, columnTracks, columnWidths, required, tracks };
      }
      break;
    }
    if (best?.columnTracks.length === 1) break;
  }
  return best;
}

function fitPicker(model, width, height, size) {
  const chrome = Math.min(1, width / 540, height / 275);
  const padding = 7 * chrome;
  const listHeight = height - 75 * chrome - padding - 2;
  const capacity = Math.floor((listHeight + size.gap) / (size.row + size.gap));
  if (capacity < 1) return null;
  const spaces = Math.max(1, Math.ceil(model.spaces.length / capacity));
  const agents = Math.max(1, Math.ceil(model.agents.length / capacity));
  const first = gridWidth(spaces, size.spaceWidth, size.gap) + padding * 2;
  const second = gridWidth(agents, size.agentWidth, size.gap) + padding * 2 + 1;
  const tabRoom = width - 2 - first - second - padding * 2 - 1;
  const groupGap = 2 * size.gap;
  const tabs = packTabs(model.spaces, tabRoom, listHeight, size, groupGap);
  if (!tabs) return null;
  const spare = tabRoom - tabs.required;
  const widths = [first + spare * 0.25, second + spare * 0.30, width - 2 - first - second - spare * 0.55];
  return { width, height, chrome, padding, size, spaces, agents, widths, groupGap, ...tabs };
}

function pickerLayout(model, viewport, zoom) {
  const width = Math.max(24, Math.floor((viewport?.width || 1200) * 0.94 / zoom));
  const pixelsHigh = viewport?.height || 760;
  const height = Math.max(24, Math.floor(Math.min(pixelsHigh * 0.88, pixelsHigh - 54) / zoom));
  const initialWidth = Math.min(1080, width);
  const initialHeight = Math.min(520, height, Math.max(24, Math.floor(pixelsHigh * 0.68 / zoom)));
  const frames = [[initialWidth, initialHeight], [width, initialHeight], [width, height]];
  // Give the lists more of the window before reducing type and controls together.
  for (let scale = 1; ; scale *= 0.82) {
    const size = density(model, scale);
    for (const [w, h] of frames) {
      const layout = fitPicker(model, w, h, size);
      if (layout) return layout;
    }
  }
}

function programIcon(program, color, size) {
  if (!program?.icon) return null;
  return (program.tint ? svg(program.icon).text_color(color) : image(program.icon)).size(size).flex_none();
}

function avatar(space, marks, size) {
  const mark = marks[space.id];
  return h_flex().size(size).flex_none().rounded(size * 0.27).items_center().justify_center()
    .bg(mark?.color ?? "#22a99a").text_color("#ffffff").text_size(size * 0.58).font_bold()
    .child(mark?.glyph ?? ([...space.name][0]?.toUpperCase() ?? "?"));
}

function statusDot(status, t, scale) {
  if (status === "working") {
    return svg("mods/workspace-chrome/spinner.svg").size(11 * scale).flex_none().text_color(t.working).spin(900);
  }
  const color = t[status] ?? t.dim;
  return div().size(7 * scale).mx(2 * scale).rounded(4 * scale).flex_none()
    .when(status === "idle", el => el.border(1.5 * scale).border_color(color))
    .when(status !== "idle", el => el.bg(color));
}

export default class AgentPicker extends View {
  init(_props, cx) {
    this.overlay = props()?.overlay;
    this.origin = focused();
    this.trackPreview = this.overlay && shared("layout") === "transparent";
    if (this.trackPreview) run("tmux-keys.preview-start");
    this.column = "spaces";
    this.slots = { agents: null, panes: new Map() };
    this.shortcutInputs = {};
    this.handle = cx.focus_handle();
    if (this.overlay) {
      this.handle.focus();
      cx.timer.every(1000, cx => {
        const now = Date.now();
        if (this.choices?.agents.some(agent => agent.age !== statusAge(agent.since, now))) cx.notify();
      });
    }
  }

  async close() {
    // Click-away, Escape and the native mod.open toggle all release this copy.
    try {
      if (this.accepted || !this.previewed || !this.origin) return;
      const { space, tab, pane, terminal } = this.origin;
      const originalSpace = spaces().find(item => item.id === space);
      if (!originalSpace) return;
      if (pane && panes().some(item => item.pane === pane && item.tab === tab)) {
        run("pane.focus", { pane });
      } else if (originalSpace.tabs.some(item => item.id === tab)) {
        run("tab.select", { id: tab });
        if (!pane && terminal) run("pane.focus", { terminal });
      } else {
        run("space.select", { id: space });
      }
    } finally {
      if (this.trackPreview) run("tmux-keys.preview-end");
    }
  }

  model() {
    const hidden = new Set(shared("numbered-spaces.hidden") ?? []);
    const allSpaces = spaces().filter(space => !hidden.has(space.id))
      .map((space, index) => ({ ...space, number: index + 1 }));
    const tabs = allSpaces.flatMap(space => space.tabs);
    const byTab = new Map(tabs.map(tab => [tab.id, []]));
    for (const pane of panes()) byTab.get(pane.tab)?.push(pane);

    const paneShortcuts = new Map();
    // Letters follow the old picker: spaces, then tabs, then pane layout order.
    for (const tab of tabs) {
      const list = byTab.get(tab.id);
      byTab.set(tab.id, list.map(pane => {
        const letter = paneLetter(slot(this.slots.panes, pane.pane));
        paneShortcuts.set(letter, { id: tab.id, pane: pane.pane });
        return { ...pane, letter };
      }));
    }

    const history = shared(STATUS_HISTORY);
    const turns = new Map(terminals().map(t => [t.address, t.turn]));
    let agentList = agents().filter(agent => !hidden.has(agent.space)).map(agent => {
      const saved = history?.[agent.address];
      const status = agent.status === "done" ? "idle" : agent.status;
      const turn = turns.get(agent.address);
      if (!saved || (saved.app && agent.app && saved.app !== agent.app)
          || (saved.turn != null && Number.isInteger(turn) && saved.turn !== turn)) return agent;
      const at = saved.s === status ? saved.at
        : status === "idle" && saved.s === "working" && Number.isInteger(turn) ? saved.idleAt
        : null;
      return Number.isFinite(at) ? { ...agent, since: at } : agent;
    });
    // Rank before assigning slots on open; later renders keep those slots as statuses change.
    if (!this.slots.agents) {
      this.slots.agents = new Map();
      const rank = status => AGENT_STATUS_ORDER.get(status) ?? AGENT_STATUS_ORDER.size;
      agentList = [...agentList].sort((a, b) =>
        completionTime(b) - completionTime(a) || rank(a.status) - rank(b.status));
    }
    const now = Date.now();
    const allAgents = agentList.map(agent => ({
      ...agent, id: agent.address, number: slot(this.slots.agents, agent.address), age: statusAge(agent.since, now),
    })).sort((a, b) => a.number - b.number);
    const shortcuts = {
      spaces: new Map(allSpaces.map(space => [String(space.number), space])),
      agents: new Map(allAgents.map(agent => [String(agent.number), agent])),
      tabs: paneShortcuts,
    };
    return { spaces: allSpaces, agents: allAgents, tabs, byTab, shortcuts };
  }

  selected(column, current) {
    if (this.cursor?.column === column) return this.cursor.id;
    if (column === "spaces") return current?.space;
    if (column === "tabs") return current?.tab;
    return this.choices.agents.find(agent => agent.pane === current?.pane)?.id;
  }

  preview(column, choice, cx, pane = choice.pane) {
    this.column = column;
    this.cursor = { column, id: choice.id, pane };
    this.previewed = true;
    if (pane) run("pane.focus", { pane });
    else if (column === "tabs") run("tab.select", { id: choice.id });
    else run("space.select", { id: choice.id });
    cx.notify();
  }

  cycle(step, cx) {
    const choices = this.choices[this.column];
    if (!choices.length) return;
    const selected = this.selected(this.column, focused());
    const index = choices.findIndex(item => item.id === selected);
    const from = index < 0 && step < 0 ? 0 : index;
    this.preview(this.column, choices[(from + step + choices.length) % choices.length], cx);
  }

  shortcut(column, key, cx) {
    const choices = this.choices.shortcuts[column];
    const labels = [...choices.keys()];
    const now = Date.now();
    const prior = this.shortcutInputs[column];
    const hasPrefix = input => labels.some(label => label.startsWith(input));
    const combined = prior && now - prior.at <= SHORTCUT_WINDOW ? prior.input + key : key;
    const input = hasPrefix(combined) ? combined : key;
    const prefix = hasPrefix(input);
    this.shortcutInputs[column] = prefix ? { input, at: now } : null;
    const choice = choices.get(input);
    if (choice) this.preview(column, choice, cx);
    else if (prefix || column !== "tabs") {
      this.column = column;
      cx.notify();
    }
  }

  keyDown(event, cx) {
    if (!this.overlay) return;
    const { key, modifiers } = event;
    const bare = !modifiers.alt && !modifiers.control && !modifiers.platform;
    const character = modifiers.alt ? key : event.key_char || key;
    if (key === "escape" && bare && !modifiers.shift) {
      cx.stop_propagation();
      closeOverlay(this.overlay);
    } else if (key === "enter" && bare && !modifiers.shift) {
      cx.stop_propagation();
      this.accepted = true;
      closeOverlay(this.overlay);
    } else if (key === "tab" && bare) {
      cx.stop_propagation();
      const step = modifiers.shift ? -1 : 1;
      this.column = COLUMNS[(COLUMNS.indexOf(this.column) + step + COLUMNS.length) % COLUMNS.length];
      this.cursor = null;
      cx.notify();
    } else if (!modifiers.alt && !modifiers.platform && !modifiers.shift &&
      (key === "up" || key === "down" || (modifiers.control && (key === "n" || key === "p")))) {
      cx.stop_propagation();
      this.cycle(key === "up" || key === "p" ? -1 : 1, cx);
    } else if (!modifiers.control && !modifiers.platform && !modifiers.shift && /^[0-9]$/.test(character)) {
      cx.stop_propagation();
      if (!event.is_held) this.shortcut(modifiers.alt ? "spaces" : "agents", character, cx);
    } else if (bare && !modifiers.shift && /^[a-z]$/.test(character)) {
      cx.stop_propagation();
      if (!event.is_held) this.shortcut("tabs", character, cx);
    }
  }

  row(column, choice, active, t, size, tooltip) {
    const selected = active === choice.id;
    const { scale } = size;
    return h_flex().id(`${column}-${choice.id}`).min_w(0).h(size.row).flex_none()
      .px(7 * scale).gap(8 * scale).items_center().overflow_hidden().text_size(13 * scale)
      .rounded(7 * scale).border(scale).border_color(selected && this.column === column ? t.accent : "#00000000")
      .bg(selected ? t.selected : alpha(t.surface, "6a"))
      .hover(el => el.bg(t.hover)).cursor_pointer().tooltip(tooltip)
      .on_click((_event, cx) => this.preview(column, choice, cx));
  }

  spaceRow(space, active, marks, t, numberColor, size, width) {
    const { scale } = size;
    const shortcut = `Alt+${space.number}`;
    const tooltip = `${shortcut} · ${space.name}${space.machine ? ` · ${space.machine}` : ""}`;
    return this.row("spaces", space, active, t, size, tooltip)
      .child(div().flex_none().font_semibold().text_color(numberColor).child(shortcut))
      .child(avatar(space, marks, 18 * scale))
      .child(div().flex_1().min_w(0).truncate().child(space.name))
      .when(width >= 175 * scale && Boolean(space.machine), el => el.child(div().max_w(42 * scale).truncate().text_size(10 * scale).text_color(t.dim).child(space.machine)))
      .when(width >= 140 * scale && Boolean(space.status), el => el.child(statusDot(space.status, t, scale)));
  }

  agentRow(agent, active, model, marks, t, numberColor, size, width) {
    const { scale } = size;
    const tab = model.tabs.find(item => item.id === agent.tab);
    const space = model.spaces.find(item => item.id === agent.space) ?? { id: agent.space, name: agent.space_name };
    const name = agent.pane_name || (tab?.named && tab.name) || clean(agent.title) || agent.program?.name || agent.address;
    const icon = programIcon(agent.program, t.foreground, 16 * scale);
    return this.row("agents", agent, active, t, size, `${agent.number} · ${name} · ${space.name}`)
      .child(div().min_w(16 * scale).flex_none().font_semibold().text_color(numberColor).child(String(agent.number)))
      .when(width >= 135 * scale && Boolean(icon), el => el.child(icon))
      .child(v_flex().min_w(0).flex_1()
        .child(div().truncate().line_height(`${15 * scale}px`).child(name))
        .child(h_flex().min_w(0).gap(4 * scale).items_center()
          .child(avatar(space, marks, 12 * scale))
          .child(div().flex_1().min_w(0).truncate().line_height(`${12 * scale}px`).text_size(10.5 * scale).text_color(t.muted).child(space.name))
          .when(agent.age != null, el => el.child(div().flex_none().line_height(`${12 * scale}px`)
            .text_size(10.5 * scale).text_color(t.muted).child(agent.age)))))
      .when(width >= 135 * scale, el => el.child(statusDot(agent.status, t, scale)));
  }

  tabCard(tab, list, accent, tint, active, shownPane, t, size, width, height) {
    const { scale } = size;
    const badges = size.badges.get(tab.id);
    const selected = active === tab.id;
    const split = list.length > 1;
    const lead = list.find(pane => pane.program?.agent) ?? list[0];
    const name = tab.named ? tab.name : clean(lead?.program?.agent ? lead.title : "") || lead?.program?.name || tab.name;
    const icon = programIcon(lead?.program, t.foreground, 16 * scale);
    const badgeRow = (panes) => h_flex().h(size.badgeHeight).gap(badges.gap).flex_none()
      .children(panes.map(pane => {
        const shown = pane.pane === shownPane;
        const title = pane.name || pane.title || pane.program?.name || pane.mod || tab.name;
        const label = pane.letter.toUpperCase();
        return h_flex().id(`pane-${pane.pane}`).w(badges.width).h(size.badgeHeight).flex_none().items_center().justify_center()
          .rounded(4 * scale).bg(shown ? accent : alpha(accent, "44"))
          .text_color(shown ? "#000000" : t.foreground).text_size(11 * scale).font_semibold()
          .when(split, badge => badge.tooltip(`${label} · ${title}`).cursor_pointer()
            .hover(el => el.bg(t.selected).text_color(t.foreground))
            .on_click((_event, cx) => {
              cx.stop_propagation();
              this.preview("tabs", tab, cx, pane.pane);
            }))
          .child(label);
      }));
    return v_flex().id(`tab-${tab.id}`).w(width).h(height).min_w(0).flex_none().px(8 * scale)
      .rounded(7 * scale).bg(alpha(tint, selected ? "ff" : "bd")).border(scale).overflow_hidden()
      .border_color(selected ? accent : alpha(accent, "44"))
      .hover(el => el.bg(t.hover)).cursor_pointer().tooltip(`${name} · ${list.map(pane => pane.letter.toUpperCase()).join(", ")}`)
      .on_click((_event, cx) => this.preview("tabs", tab, cx))
      .child(h_flex().h(size.tabRow - 2 * scale).flex_none().gap(6 * scale).text_size(13 * scale)
        .when(width >= 146 * scale && Boolean(icon), el => el.child(icon))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(name))
        .when(width >= 146 * scale && Boolean(tab.status), el => el.child(statusDot(tab.status, t, scale)))
        .when(list.length > 0 && !badges.rows.length, el => el.child(badgeRow(list))))
      .when(badges.rows.length > 0, el => el.child(v_flex().gap(badges.gap).children(badges.rows.map(badgeRow))));
  }

  panel(column, title, hint, rows, empty, layout, t) {
    const { chrome, padding, widths } = layout;
    const active = this.column === column;
    return v_flex().w(widths[COLUMNS.indexOf(column)]).flex_none().min_w(0).min_h(0)
      .when(column !== "spaces", el => el.border_l(1).border_color(alpha(t.border, "b0")))
      .child(h_flex().h(42 * chrome).flex_none().px(13 * chrome).gap(6 * chrome).items_center()
        .bg(alpha(t.surface, "45")).text_size(13 * chrome)
        .child(div().size(6 * chrome).rounded(3 * chrome).flex_none().bg(active ? t.accent : "#00000000"))
        .child(div().min_w(0).flex_1().truncate().font_semibold().text_color(active ? t.foreground : t.muted).child(title))
        .child(div().min_w(0).truncate().text_size(10.5 * chrome).text_color(t.dim).child(hint)))
      .child(v_flex().id(`picker-${column}`).min_h(0).px(padding).pb(padding).gap(layout.size.gap)
        .children(rows.length ? rows : [div().px(8).text_color(t.muted).child(empty)]));
  }

  tabGroups(model, activeTab, shownPane, marks, t, layout) {
    const { size, padding, widths, groupRows, columnTracks, columnWidths, required, groupGap } = layout;
    const contentWidth = widths[2] - 2 * padding - 1;
    const extra = (contentWidth - required) / columnTracks.reduce((sum, tracks) => sum + tracks, 0);
    return v_flex().w_full().flex_none().gap(size.gap).children(groupRows.map(groups =>
      h_flex().w_full().flex_none().items_start().gap(groupGap).children(groups.map(({ space, rows }, index) => {
        const groupWidth = columnWidths[index] + columnTracks[index] * extra;
        const cellWidth = gridCell(groupWidth, columnTracks[index], size.gap);
        const color = marks[space.id]?.color ?? t.accent;
        const tint = marks[space.id]?.tint ?? t.surface;
        const { scale } = size;
        return v_flex().w(groupWidth).flex_none().gap(size.gap).child(h_flex().id(`tab-group-${space.id}-${index}`).h(size.group).flex_none()
          .px(3 * scale).gap(7 * scale)
          .child(avatar(space, marks, 15 * scale))
          .child(div().flex_1().min_w(0).truncate().font_semibold().text_size(11.5 * scale).child(space.name))
          .child(div().text_size(10.5 * scale).text_color(t.dim).child(String(space.tabs.length))))
          .children(rows.map(row => h_flex().gap(size.gap).children(row.tabs.map(tab =>
            this.tabCard(tab, model.byTab.get(tab.id), color, tint, activeTab, shownPane, t, size, cellWidth, row.height)))));
      }))));
  }

  render() {
    const t = theme();
    const marks = shared("numbered-spaces.appearance") ?? {};
    const preferences = settings();
    const numberColor = preferences.dark ? "#ffdc5e" : "#805d00";
    const current = focused();
    const model = this.choices = this.model();
    const layout = pickerLayout(model, globalThis.window?.viewport_size?.(), Number(preferences.zoom) || 1);
    const { width, height, chrome, padding, size, widths } = layout;
    const activeSpace = this.selected("spaces", current);
    const activeAgent = this.selected("agents", current);
    const activeTab = this.selected("tabs", current);
    const shownPane = this.cursor?.pane ?? current?.pane;
    const gridRows = (items, tracks, available, draw) => {
      const cellWidth = gridCell(available, tracks, size.gap);
      return rowsOf(items, tracks).map(itemsInRow => h_flex().w_full().flex_none().gap(size.gap)
        .children(itemsInRow.map(item => draw(item, cellWidth).w(cellWidth))));
    };
    const spaceRows = gridRows(model.spaces, layout.spaces, widths[0] - 2 * padding,
      (space, cellWidth) => this.spaceRow(space, activeSpace, marks, t, numberColor, size, cellWidth));
    const agentRows = gridRows(model.agents, layout.agents, widths[1] - 2 * padding - 1,
      (agent, cellWidth) => this.agentRow(agent, activeAgent, model, marks, t, numberColor, size, cellWidth));
    const tabRows = model.spaces.length ? [this.tabGroups(model, activeTab, shownPane, marks, t, layout)] : [];

    // A native show/focus command may move GPUI focus as it changes the pane behind us.
    if (this.overlay && !this.accepted && !this.handle.is_focused()) this.handle.focus();
    const popup = v_flex().id("agent-picker").w(width).h(height).min_h(0).flex_none().rounded(12).overflow_hidden()
      .track_focus(this.handle).on_key_down((event, cx) => this.keyDown(event, cx))
      .bg(alpha(t.popover, "b8")).border(1).border_color(alpha(t.border, "d8")).shadow_lg()
      .text_size(13).text_color(t.foreground)
      .child(h_flex().flex_1().min_h(0).items_stretch()
        .child(this.panel("spaces", "Spaces", "Alt+number", spaceRows, "No visible spaces.", layout, t))
        .child(this.panel("agents", "Agents", "Number", agentRows, "No agents in view.", layout, t))
        .child(this.panel("tabs", "Tabs", "A–Z, AA… for panes", tabRows, "No visible tabs.", layout, t)))
      .child(h_flex().h(33 * chrome).flex_none().px(13 * chrome).gap(8 * chrome)
        .justify_between().items_center().bg(alpha(t.surface, "45"))
        .border_t(1).border_color(alpha(t.border, "b0")).text_size(11 * chrome).text_color(t.muted)
        .child(div().flex_1().min_w(0).truncate().child("↑ ↓ / Ctrl+N/P to preview · Tab / Shift+Tab to change column"))
        .child(div().min_w(0).truncate().child("Enter to keep  ·  Esc to cancel")));

    // The native popup reserves its largest width. The gutters center smaller grids and act as click-away.
    const dismiss = (_event, cx) => {
      if (!this.overlay) return;
      cx.stop_propagation();
      closeOverlay(this.overlay);
    };
    const gutter = side => div().id(`picker-gutter-${side}`).flex_1().min_w(0)
      .on_mouse_down("left", dismiss).on_mouse_down("right", dismiss).on_mouse_down("middle", dismiss);
    return h_flex().id("picker-canvas").w_full().h(height).items_stretch()
      .on_size_change((_size, cx) => cx.notify())
      .child(gutter("left")).child(popup).child(gutter("right"));
  }
}
