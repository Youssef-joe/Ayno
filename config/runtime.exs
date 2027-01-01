import Config

# Evaluated at boot, so releases read the real environment instead of build-time values.

# Load environment variables
if Code.ensure_loaded?(Dotenvy) do
  Dotenvy.source!(["#{config_env()}.env", ".env"])
end

# Get required secrets
secret_key_base =
  System.get_env("SECRET_KEY_BASE") || (config_env() == :prod && raise("SECRET_KEY_BASE not set")) ||
    "dev-secret-key"

jwt_secret =
  System.get_env("JWT_SECRET") || (config_env() == :prod && raise("JWT_SECRET not set")) ||
    "dev-jwt-secret"

app_port = System.get_env("APP_PORT", "4000") |> String.to_integer()
app_env = config_env()

# Outside production the demo key is public, so only this computer can connect unless APP_BIND says so
app_bind =
  case System.get_env("APP_BIND", if(app_env == :prod, do: "0.0.0.0", else: "127.0.0.1"))
       |> String.to_charlist()
       |> :inet.parse_address() do
    {:ok, ip} -> ip
    {:error, _} -> raise("APP_BIND must be an IP address, such as 127.0.0.1 or 0.0.0.0")
  end

parse_bool = fn value, default ->
  case String.downcase(System.get_env(value, default)) do
    "1" -> true
    "true" -> true
    "yes" -> true
    "on" -> true
    _ -> false
  end
end

# PostgreSQL Configuration
db_host = System.get_env("DB_HOST", "localhost")
db_port = System.get_env("DB_PORT", "5432") |> String.to_integer()
db_user = System.get_env("DB_USER", "polyglot")
db_password = System.get_env("DB_PASSWORD", "polyglot")
db_name = System.get_env("DB_NAME", "polyglot_#{app_env}")

config :polyglot, Polyglot.Repo,
  adapter: Ecto.Adapters.Postgres,
  username: db_user,
  password: db_password,
  database: db_name,
  hostname: db_host,
  port: db_port,
  pool_size: String.to_integer(System.get_env("DB_POOL_SIZE", "10")),
  ssl: System.get_env("DB_SSL", "false") |> String.to_atom()

config :polyglot, Polyglot.Gateway.Endpoint,
  pubsub_server: Polyglot.PubSub,
  http: [ip: app_bind, port: app_port],
  server: true,
  secret_key_base: secret_key_base,
  url: [host: System.get_env("APP_HOST", "localhost"), port: app_port],
  # Security headers
  cors: [
    origins: System.get_env("CORS_ORIGINS", "http://localhost:3000") |> String.split(","),
    credentials: true,
    max_age: 3600
  ]

# Logging
config :logger, level: String.to_atom(System.get_env("LOG_LEVEL", "info"))

config :polyglot, :auth,
  jwt_secret: jwt_secret,
  # Accepts "valid_token_<user>" and connections without a token. Never enable in production.
  allow_dev_auth:
    parse_bool.("ALLOW_DEV_AUTH", if(app_env == :prod, do: "false", else: "true")),
  require_tenant_config:
    parse_bool.("AUTH_REQUIRE_TENANT_CONFIG", if(app_env == :prod, do: "true", else: "false")),
  require_user_records:
    parse_bool.("AUTH_REQUIRE_USER_RECORDS", if(app_env == :prod, do: "true", else: "false")),
  allow_legacy_api_keys:
    parse_bool.("ALLOW_LEGACY_API_KEYS", if(app_env == :prod, do: "false", else: "true"))

config :polyglot, :session_store,
  session_ttl_seconds: System.get_env("SESSION_TTL_SECONDS", "3600") |> String.to_integer(),
  presence_ttl_seconds: System.get_env("PRESENCE_TTL_SECONDS", "120") |> String.to_integer()

config :polyglot, :storage,
  history_ttl_seconds: System.get_env("HISTORY_TTL_SECONDS", "3600") |> String.to_integer(),
  history_max_events: System.get_env("HISTORY_MAX_EVENTS", "1000") |> String.to_integer()

# Sentry Configuration (error tracking) - disabled for now
# To enable: uncomment sentry dependency in mix.exs and set SENTRY_DSN env var
