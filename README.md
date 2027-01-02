# Ayno

A self-hosted, multi-tenant realtime server built with Elixir and Phoenix. Your backend publishes over HTTP; browsers and services receive over WebSocket. The code still uses its earlier name, Polyglot.

**[See the site](https://youssef-joe.github.io/Ayno/)** and the [documentation](https://youssef-joe.github.io/Ayno/docs.html). Both live in [`site/`](site/), with no build step; merging to `main` publishes them.

In progress: a live control layer for AI agents. The server, a [Claude Code connector](connectors/claude-code/README.md) and a [board](docs/board.md) work together, but it is young. The [protocol draft](docs/protocol.md) describes how it fits together.

> **Status: prototype.** Not ready for production, no published performance numbers, one server only, and no rate limiting yet.

## Watch an agent with one command

You need Docker, Node 20 or newer and [Claude Code](https://code.claude.com/docs). macOS and Linux.

```bash
git clone https://github.com/Youssef-joe/Ayno
./Ayno/ayno ~/my-project "Fix the failing tests"
```

This starts a server that only your computer can reach, starts a Claude Code agent in `~/my-project`, and opens the board where you can watch it, answer it and stop it. The first time takes a few minutes, because it downloads about 400 MB and builds the server. [More about `./ayno`](connectors/claude-code/README.md#start).

## Architecture

- **Elixir Gateway**: Phoenix WebSocket/HTTP server with multi-tenant channels
- **Go Processor**: Event processing and analytics (HTTP on port 8080)
- **gRPC to the processor**: Not working yet; the gateway uses HTTP
- **C++ Driver**: Placeholder that sleeps instead of processing; to be removed
- **Storage**: Postgres for tenant/API/user records, Redis for sessions/ephemeral state, optional ClickHouse analytics sink in Go processor

## Run the server without Docker

You need Elixir 1.17+, with PostgreSQL and Redis running.

1. Start the server:
```bash
export DB_USER=your_postgres_user        # must be able to create databases
export DB_PASSWORD=your_postgres_password
mix setup        # dependencies, tables and a demo app
mix phx.server   # http://localhost:4000
```

2. Optional, start the Go processor in another terminal. Without it `/ready` returns 503:
```bash
cd go_processor && go build -o processor . && ./processor
```

3. Try it:
```bash
# Health check
curl http://localhost:4000/health

# Publish event
curl -X POST http://localhost:4000/apps/demo-app/channels/room:test/publish \
  -H "Content-Type: application/json" \
  -H "X-API-Key: demo-app-local-key" \
  -d '{"type": "message", "data": {"text": "Hello World"}}'

# Get history
curl http://localhost:4000/apps/demo-app/channels/room:test/history \
  -H "X-API-Key: demo-app-local-key"
```

## API

### WebSocket

```javascript
import { Socket } from "phoenix";

const socket = new Socket("ws://localhost:4000/socket", {
  params: { app_id: "your-app", token: tokenFromYourBackend }
});

socket.connect();

const channel = socket.channel("room:lobby", {});
channel.join();
channel.on("event", (event) => console.log(event));
```

### HTTP

```bash
# Publish
curl -X POST /apps/{app_id}/channels/{channel}/publish \
  -H "X-API-Key: <postgres-backed-api-key>" \
  -d '{"type": "message", "data": {"text": "Hello"}}'

# History
curl /apps/{app_id}/channels/{channel}/history \
  -H "X-API-Key: <postgres-backed-api-key>"

# Issue a signed user token (from your backend, never the browser)
curl -X POST /apps/{app_id}/tokens \
  -H "Content-Type: application/json" \
  -H "X-API-Key: <postgres-backed-api-key>" \
  -d '{"user_id": "user123"}'
```

## Clients

Use the official [`phoenix`](https://www.npmjs.com/package/phoenix) package, as shown above. The older `polyglot-realtime-client` package does not work with this server: it sends credentials in a way the server does not read.

## Docker

`./ayno` uses [its own small Compose file](connectors/claude-code/compose.yml). The older `docker-compose.yml`, with several servers, is not ready. Running several gateways behind a load balancer does not work either, because events are not shared between servers.

## Examples

See `examples/` directory for client implementations in HTML/JavaScript and Python.

## Testing

Run benchmarks:
```bash
mix run benchmarks/benchmark.exs
```

Run tests:
```bash
mix test
```

## Development

- Elixir 1.17+
- Go 1.21+
- PostgreSQL
- Redis
- ClickHouse (optional, when `ANALYTICS_BACKEND=clickhouse`)

## License

[MIT](LICENSE)
