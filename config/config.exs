import Config

# Build-time settings only. Everything read from the environment lives in runtime.exs.
config :polyglot, ecto_repos: [Polyglot.Repo]
config :polyglot, Polyglot.Gateway.Endpoint,
  render_errors: [formats: [json: Polyglot.Gateway.ErrorJSON], layout: false]

config :phoenix, :json_library, Jason

# Tokens arrive as WebSocket parameters, which Phoenix logs
config :phoenix, :filter_parameters, ["password", "token"]
