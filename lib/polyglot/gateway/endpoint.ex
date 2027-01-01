defmodule Polyglot.Gateway.Endpoint do
  use Phoenix.Endpoint, otp_app: :polyglot

  socket "/socket", Polyglot.Gateway.Socket,
    websocket: true,
    longpoll: false

  socket "/agents", Polyglot.Gateway.AgentSocket,
    websocket: [max_frame_size: 2_000_000],
    longpoll: false

  # Security & Observability Plugs (order matters)
  plug Plug.RequestId
  plug Plug.Telemetry, event_prefix: [:phoenix, :endpoint]

  # Security headers
  plug Polyglot.Plugs.SecurityHeaders

  # The board, see docs/board.md. No long caching: its files change together
  plug Plug.Static,
    at: "/board",
    from: {:polyglot, "priv/static/board"},
    only:
      ~w(board.css board.js desert.js ground.js state.js link.js logo.svg icon.svg pattern.svg) ++
        ~w(desert-wide.jpg night-wide.webp night-tall.webp) ++
        ~w(reem-kufi-latin.woff2 reem-kufi-arabic.woff2 readex-pro-latin.woff2 readex-pro-arabic.woff2),
    cache_control_for_etags: "no-cache"

  # Body parsing
  plug Plug.Parsers,
    parsers: [:urlencoded, :multipart, :json],
    pass: ["*/*"],
    json_decoder: Phoenix.json_library()

  # Request logging
  plug Plug.Logger, log: :debug

  plug Polyglot.Gateway.Router
end