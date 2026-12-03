---
name: herdr-handoff
description: Hand off the current work to a fresh instance of the same coding agent in the same Herdr space.
argument-hint: "What will the next session focus on?"
disable-model-invocation: true
metadata:
  opencode/autoinvoke: false
---

# Herdr handoff

1. **Write the handoff.** Read and follow [`../handoff/SKILL.md`](../handoff/SKILL.md) directly. Pass any arguments as the next agent's focus. Keep the document's absolute path and verify it is readable.

2. **Resolve the source space.** Use `herdr-app ls` on the desktop that owns the window. Match the current agent's terminal address exactly against `.spaces[].tabs[].terminals[].terminal`, and take the enclosing space's `id` and `machine`. Use `hc get "$source_terminal" --json` to inspect the live terminal. Remote addresses in the app include the machine prefix; use those addresses as listed.

   - Use `HC_TERMINAL_ID` when it comes from the current terminal. A detached or shared agent service can inherit a stale value; look for an independent match when its provenance is unclear.
   - If the tool has no trustworthy terminal address, take the current conversation ID from the agent host and match it exactly against `.records` keys in `hc get` for the displayed terminals, when the harness publishes those IDs. Check that the matching record's `app` agrees with the current harness. For a child conversation, use its confirmed parent chain to identify the displayed root session.
   - Require one source terminal in one space. If the evidence is missing, ambiguous, or conflicting, ask for the source terminal address. When the tools cannot reach the correct desktop window, report the blocker and the handoff path. Window focus, tab names, and shared working directories do not identify the source.

3. **Resolve the harness and worktree.** Use the current harness identity and the matched terminal's `.foreground.name`, `.foreground.argv`, and `.status.app` to identify its executable. The terminal's top-level `.argv` can be the shell that started it. Verify the executable and its interactive arguments on the destination machine. Build a fresh `argv` for that same harness: keep verified workspace and interactive mode options that still apply; drop inherited prompts, resume/session flags, and one-shot/print options. Ask if the executable cannot be identified reliably.

   Use the current agent's working directory in the task's actual repo/worktree as `folder`. Check it against `.foreground.cwd` when useful; when the terminal was opened outside the repo, use the verified worktree from the conversation. Confirm the directory exists on the destination machine. Leave the space's default folder out of this decision.

4. **Make the handoff readable at the destination.** For a local space on the same filesystem, set `agent_path` to the original absolute path. For a Herdr remote machine, stage a copy outside the checkout in a private temporary directory on that machine. This example requires executable `mktemp` and `test` on the destination; use equivalent tools there if needed:

   ```sh
   remote_dir=$(hc exec --on "$machine" -- mktemp -d) &&
     agent_path="$remote_dir/handoff.md" &&
     hc file write --on "$machine" "$agent_path" < "$handoff_path" &&
     hc exec --on "$machine" -- test -r "$agent_path"
   ```

   Use the destination path in the prompt. Any referenced local-only artifacts still need to be accessible to the next agent. If the CLI uses a separate execution backend, verify that backend can read the handoff and use the worktree too. Stop if the destination cannot read the document.

5. **Open a fresh tab.** Confirm `tab.new` with `herdr-app commands` and recheck the source terminal's space in `herdr-app ls`. Pass the exact space ID, including any machine prefix, and the fresh interactive command as a JSON argument array. Omit `--task`: Herdr 0.1.18 appends it to the process arguments, where a harness may interpret it as something other than a prompt.

   Set `tab_name` to a short title based on the explicit handoff focus when provided, or the handoff's primary next task otherwise. Name the feature and the kind of work, e.g. `Pane history implementation`, `Pane history review`, or `Pane history fix`.

   ```sh
   herdr-app do tab.new --name "$tab_name" --space "$space_id" --folder "$folder" \
     --argv "$argv_json" --focus false
   ```

6. **Verify and deliver.** Find the returned tab or terminal under the expected space in `herdr-app ls` and take its terminal address as `new_terminal`. Use `hc get "$new_terminal" --json` and `hc read --lines 0 "$new_terminal"` to confirm the harness started and its input is ready. Send the prompt once to the new terminal:

   ```sh
   prompt="Read \"$agent_path\" and continue the work described there. Follow its suggested skills where relevant."
   hc send "$new_terminal" "$prompt" --json
   ```

   If startup is blocked on trust, sign-in, or onboarding that needs the user, report it and leave the tab open. Check the send result and the terminal screen if needed: `started: true` confirms a new turn was observed; a paste alone does not. Inspect the terminal before retrying a failed or uncertain send. Report the new tab or terminal ID and the destination handoff path, distinguishing confirmed receipt from pending or failed delivery. Leave the source agent and original document intact.
