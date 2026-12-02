return {
  "ibhagwan/fzf-lua",
  lazy = true,
  cmd = "FzfLua",
  opts = {
    fzf_opts = {
      ["--bind"] = "up:previous-history,down:next-history",
    }
  },
}
