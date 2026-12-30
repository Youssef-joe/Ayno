import Config

# Build-time settings only. Everything read from the environment lives in runtime.exs.
config :polyglot, ecto_repos: [Polyglot.Repo]
config :phoenix, :json_library, Jason
