import json
import os
import shutil
import subprocess
import sys
from uuid import uuid4


def rpc(connection, method, **params):
    request = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
    print(json.dumps(request), file=connection.stdin, flush=True)
    line = connection.stdout.readline()
    if not line:
        raise RuntimeError("Lost connection to Herdr Core.")
    reply = json.loads(line)
    if error := reply.get("error"):
        if error.get("data", {}).get("kind") == "conflict":
            raise RuntimeError("The layout changed while moving the pane. Try the shortcut again.")
        raise RuntimeError(error["message"])
    return reply["result"]


def pane_path(node, pane_id):
    if node.get("type") == "block" and node.get("id") == pane_id:
        return [node]
    for child in node.get("children", []):
        if path := pane_path(child, pane_id):
            return [node, *path]
    return None


def locate(document, pane_id):
    for space in document["spaces"]:
        for tab in space["tabs"]:
            if path := pane_path(tab["root"], pane_id):
                return space, tab, path
    raise RuntimeError("A pane is no longer in the saved layout. Try the shortcut again.")


def set_size(node, size):
    if size is None:
        node.pop("size", None)
    else:
        node["size"] = size


def weight(node):
    return node.get("size", {"weight": 1}).get("weight")


def replace_pane(tab, path, replacement):
    if len(path) == 1:
        tab["root"] = replacement
        return
    parent, pane = path[-2:]
    children = parent["children"]
    children[children.index(pane)] = replacement
    if parent.get("active") == pane["id"]:
        parent["active"] = replacement["id"]


def detach_pane(tab, path):
    # Give the removed pane's share to its neighbor and collapse single-pane splits.
    for depth in range(len(path) - 1, 0, -1):
        parent, pane = path[depth - 1 : depth + 1]
        children = parent["children"]
        index = children.index(pane)
        children.pop(index)
        if children and parent["type"] in ("row", "column"):
            neighbor = children[max(0, index - 1)]
            if weight(pane) is not None and weight(neighbor) is not None:
                neighbor["size"] = {"weight": weight(neighbor) + weight(pane)}
            if len(children) == 1 and depth > 1:
                set_size(neighbor, parent.get("size"))
                replace_pane(tab, path[:depth], neighbor)
            return True
        if children:
            if parent.get("active") == pane["id"]:
                parent["active"] = children[min(index, len(children) - 1)]["id"]
            return True
    return False


def join_right(tab, path, source):
    target = path[-1]
    if len(path) > 1 and path[-2]["type"] == "row":
        children = path[-2]["children"]
        share = weight(target)
        if share is not None:
            target["size"] = {"weight": share / 2}
        source["size"] = {"weight": (1 if share is None else share) / 2}
        children.insert(children.index(target) + 1, source)
        return

    split = {"id": f"s{uuid4().hex}", "type": "row", "children": [target, source]}
    set_size(split, target.pop("size", None))
    set_size(source, None)
    replace_pane(tab, path, split)


def addresses(node):
    if terminal := node.get("content", {}).get("terminal"):
        yield terminal
    for child in node.get("children", []):
        yield from addresses(child)


def edit_layout(document, action, marked, destination):
    source_space, source_tab, source_path = locate(document, marked)
    source = source_path[-1]
    if action == "break":
        if not detach_pane(source_tab, source_path):
            raise RuntimeError("The marked pane is already in its own tab.")
        set_size(source, None)
        tab_id = f"tb{uuid4().hex}"
        new_tab = {
            "id": tab_id, "name": "",
            "root": {"id": tab_id, "type": "row", "children": [source]},
        }
        tabs = source_space["tabs"]
        tabs.insert(tabs.index(source_tab) + 1, new_tab)
        return source_space["id"], tab_id, [(source, source_space, new_tab)], True

    target_space, target_tab, target_path = locate(document, destination)
    if action in ("swap", "swap-tabs") and source_tab is target_tab:
        raise RuntimeError("Both panes are now in the same tab. Try the shortcut again.")

    target = target_path[-1]
    labels = []

    if action == "join":
        if not detach_pane(source_tab, source_path):
            source_space["tabs"].remove(source_tab)
            if not source_space["tabs"]:
                document["spaces"].remove(source_space)
        join_right(target_tab, pane_path(target_tab["root"], destination), source)
        if source_tab is not target_tab:
            labels.append((source, target_space, target_tab))
    elif action == "swap":
        source_size, target_size = source.get("size"), target.get("size")
        replace_pane(source_tab, source_path, target)
        replace_pane(target_tab, target_path, source)
        set_size(source, target_size)
        set_size(target, source_size)
        labels.extend([(source, target_space, target_tab), (target, source_space, source_tab)])
    elif action == "swap-tabs":
        source_index = source_space["tabs"].index(source_tab)
        target_index = target_space["tabs"].index(target_tab)
        source_space["tabs"][source_index] = target_tab
        target_space["tabs"][target_index] = source_tab
        if source_space is not target_space:
            labels.extend([(source_tab["root"], target_space, source_tab), (target_tab["root"], source_space, target_tab)])
        target_tab = source_tab
    else:
        raise RuntimeError(f"Unknown pane action: {action}")

    # tmux keeps the mark when swapping windows within a session.
    consumes_mark = action != "swap-tabs" or source_space is not target_space
    return target_space["id"], target_tab["id"], labels, consumes_mark


def move(connection, action, marked, destination):
    machine, _, source = marked.rpartition("/")
    target_machine, _, target = destination.rpartition("/")
    if action != "break" and machine != target_machine:
        raise RuntimeError("Panes and tabs must stay on their own machine.")
    if source == target:
        raise RuntimeError("Focus a different pane.")

    document = {"name": "herdr-app", "on": machine or None}
    saved = rpc(connection, "doc.get", **document)
    layout = saved["value"]
    if not layout:
        raise RuntimeError("Herdr has not saved this machine's layout yet.")
    space, tab, labels, consumes_mark = edit_layout(layout, action, source, target)
    rpc(connection, "doc.set", **document, version=saved["version"], value=layout)

    prefix = f"{machine}/" if machine else ""
    result = {"space": prefix + space, "tab": prefix + tab, "consumesMark": consumes_mark}
    # Labels also let the app recover a terminal's place if it needs to adopt it again.
    failed = []
    for root, new_space, new_tab in labels:
        placement = {"herdr.space": new_space["id"], "herdr.tab": new_tab["id"]}
        for address in addresses(root):
            try:
                rpc(connection, "terminal.label", terminal=prefix + address, labels=placement)
            except (OSError, RuntimeError):
                failed.append(prefix + address)
    if failed:
        result["warning"] = f"Couldn't update placement labels for {', '.join(failed)}."
    return result


def main(core, action, marked, destination):
    if not os.access(core, os.X_OK):
        core = shutil.which("herdr-core") or shutil.which("hc")
    if not core:
        raise RuntimeError("Herdr Core was not found.")
    with subprocess.Popen(
        ["timeout", "12s", core, "connect"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        text=True, encoding="utf-8",
    ) as connection:
        print(json.dumps(move(connection, action, marked, destination)))


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except (OSError, RuntimeError, ValueError) as error:
        sys.exit(str(error))
