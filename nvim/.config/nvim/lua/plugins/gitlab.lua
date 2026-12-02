return {
  "harrisoncramer/gitlab.nvim",
  keys = {
    "glS", "glc", "gls", "glA", "glR", "glM", "glC", "gln", "gld",
    "glp", "glo", "glu", "glD", "glP", "glaa", "glad", "glla", "glld", "glra", "glrd",
  },
  dependencies = {
    "MunifTanjim/nui.nvim",
    "nvim-lua/plenary.nvim",
    "sindrets/diffview.nvim",
    "stevearc/dressing.nvim", -- Recommended but not required. Better UI for pickers.
    "nvim-tree/nvim-web-devicons", -- Recommended but not required. Icons in discussion tree.
  },
  build = function()
    require("gitlab.server").build(true)
  end, -- Builds the Go binary
  config = function()
    require("gitlab").setup()
  end,
}
