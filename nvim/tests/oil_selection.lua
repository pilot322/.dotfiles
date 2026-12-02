-- Run from the repository root: nvim --headless -u NONE -l nvim/tests/oil_selection.lua
-- Uses the Oil installation managed by lazy.nvim, without loading the user's config.
local nvim_dir = vim.fn.fnamemodify(debug.getinfo(1, "S").source:sub(2), ":p:h:h")
vim.opt.runtimepath:append(vim.fn.stdpath("data") .. "/lazy/oil.nvim")
vim.opt.runtimepath:append(nvim_dir .. "/.config/nvim")
vim.g.mapleader = " "
local selection = require("config.oil_selection")
selection.setup()
local oil = require("oil")
oil.setup({
	columns = {},
	cleanup_delay_ms = false,
	lsp_file_methods = { enabled = false },
	keymaps = {
		["<Tab>"] = { selection.toggle, mode = { "n", "x" } },
		["<S-Tab>"] = { selection.clear, mode = { "n", "x" } },
		["d"] = {
			function()
				return selection.key("d")
			end,
			mode = "n",
			expr = true,
		},
		["y"] = {
			function()
				return selection.key("y")
			end,
			mode = "n",
			expr = true,
		},
		["p"] = {
			function()
				return selection.key("p")
			end,
			mode = "n",
			expr = true,
		},
	},
})
local function keys(value)
	vim.api.nvim_feedkeys(vim.api.nvim_replace_termcodes(value, true, false, true), "xt", false)
end
local function open(path)
	local ready = false
	oil.open(path, {}, function()
		ready = true
	end)
	assert(vim.wait(3000, function()
		return ready and vim.bo.modifiable
	end))
end
local function cursor(name)
	for row = 1, vim.api.nvim_buf_line_count(0) do
		local entry = oil.get_entry_on_line(0, row)
		if entry and entry.name == name then
			vim.api.nvim_win_set_cursor(0, { row, 0 })
			return
		end
	end
	error("missing entry: " .. name)
end
local ns = vim.api.nvim_create_namespace("oil_selection")
local function count()
	return #vim.api.nvim_buf_get_extmarks(0, ns, 0, -1, {})
end
local root = "/tmp/opencode/oil-selection-" .. vim.fn.getpid() .. "-" .. vim.uv.hrtime()
vim.fn.mkdir(root .. "/dest", "p")
for _, name in ipairs({ "a", "b", "c", "d" }) do
	vim.fn.writefile({ name }, root .. "/" .. name)
end
open(root)
cursor("a")
local before_tab = vim.api.nvim_win_get_cursor(0)
keys("<Tab>")
assert(count() == 1, "normal Tab must mark one row")
assert(vim.deep_equal(vim.api.nvim_win_get_cursor(0), before_tab), "normal Tab must not move the cursor")
keys("<S-Tab>")
assert(count() == 0, "normal Shift-Tab must clear marks")
cursor("a")
keys("<Tab>")
cursor("a")
keys("Vj<S-Tab>")
assert(count() == 0, "visual Shift-Tab must clear marks")
assert(vim.fn.mode() == "n", "visual Shift-Tab must leave visual mode")
cursor("a")
keys("<Tab>")
cursor("a")
keys("Vj")
local before_visual_tab = vim.api.nvim_win_get_cursor(0)
keys("<Tab>")
assert(count() == 2, "mixed visual range must mark both rows")
assert(vim.fn.mode() == "n", "visual Tab must leave visual mode")
assert(vim.deep_equal(vim.api.nvim_win_get_cursor(0), before_visual_tab), "visual Tab must not move the cursor")
cursor("a")
keys("Vj<Tab>")
assert(count() == 0, "fully marked visual range must unmark both rows")
cursor("a")
keys("<Tab>")
cursor("c")
keys("<Tab>")
assert(count() == 2, "scattered marks")
keys("d")
assert(not vim.bo.modified, "staging must not modify source")
keys("<S-Tab>")
assert(count() == 0 and not vim.bo.modified, "Shift-Tab must cancel staging without editing source")
assert(selection.key("p") == "p", "cancelled batch must restore normal paste")
cursor("a")
keys("<Tab>")
cursor("c")
keys("<Tab>")
keys("d")
local src = vim.api.nvim_get_current_buf()
keys("p")
assert(not vim.bo.modified, "same-directory paste must be rejected")
open(root .. "/dest")
vim.fn.writefile({ "collision" }, root .. "/dest/a")
keys("p")
assert(not vim.bo.modified and not vim.bo[src].modified, "collision must leave both buffers untouched")
vim.fn.delete(root .. "/dest/a")
keys("p")
assert(vim.bo.modified and vim.bo[src].modified, "paste must edit both buffers")
keys("<S-Tab>")
assert(vim.bo.modified and vim.bo[src].modified, "Shift-Tab must not undo pasted Oil edits")
local done, failure = false, nil
oil.save({ confirm = false }, function(err)
	failure = err
	done = true
end)
assert(vim.wait(5000, function()
	return done
end))
assert(not failure, vim.inspect(failure))
for _, name in ipairs({ "a", "c" }) do
	assert(vim.fn.filereadable(root .. "/dest/" .. name) == 1, "missing moved file " .. name)
	assert(vim.fn.filereadable(root .. "/" .. name) == 0, "source still exists " .. name)
end
for _, name in ipairs({ "b", "d" }) do
	assert(vim.fn.filereadable(root .. "/" .. name) == 1, "unmarked file moved " .. name)
end
open(root)
cursor("b")
keys("<Tab>")
cursor("d")
keys("<Tab>")
keys("y")
local copy_source = vim.api.nvim_get_current_buf()
assert(not vim.bo.modified, "staging a copy must not edit source")
open(root .. "/dest")
keys("p")
assert(vim.bo.modified and not vim.bo[copy_source].modified, "copy paste must edit destination only")
done, failure = false, nil
oil.save({ confirm = false }, function(err)
	failure = err
	done = true
end)
assert(vim.wait(5000, function()
	return done
end))
assert(not failure, vim.inspect(failure))
for _, name in ipairs({ "b", "d" }) do
	assert(vim.fn.filereadable(root .. "/" .. name) == 1, "copy removed source " .. name)
	assert(vim.fn.filereadable(root .. "/dest/" .. name) == 1, "copy missing at destination " .. name)
end
for _, key in ipairs({ "d", "y", "p" }) do
	assert(selection.key(key) == key, "inactive key must fall back to " .. key)
end
cursor("b")
local original = vim.api.nvim_get_current_line()
keys('"zyy')
assert(vim.fn.getreg("z") == original .. "\n", "normal yy must honor named registers")
local line_count = vim.api.nvim_buf_line_count(0)
keys('"zp')
assert(vim.api.nvim_buf_line_count(0) == line_count + 1, "normal p must put register contents")
cursor("b")
keys("dd")
assert(vim.api.nvim_buf_line_count(0) == line_count, "normal dd must delete a row")
-- Discard only this test's unsaved fallback-key edits.
oil.discard_all_changes()
vim.fn.delete(root, "rf")
print(
	"PASS: Tab/Shift-Tab, contextual d/y/p moves and copies, cancellation/collision guards, normal dd/yy/p with named registers"
)
vim.cmd("qa!")
