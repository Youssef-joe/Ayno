# Polyglot Realtime Engine

A multi-tenant realtime platform built with Elixir Phoenix, supporting WebSocket and HTTP APIs for chat, trading, gaming, and any realtime application.

[![npm version](https://badge.fury.io/js/polyglot-realtime-client.svg)](https://badge.fury.io/js/polyglot-realtime-client)

> **Status: prototype.** Not ready for production, and no published performance numbers yet.

## Architecture

- **Elixir Gateway**: Phoenix WebSocket/HTTP server with multi-tenant channels
- **Go Processor**: Event processing and analytics (HTTP on port 8080)
- **C++ Driver**: Placeholder that sleeps instead of processing; to be removed
- **Storage**: Postgres for tenant/API/user records, Redis for sessions/ephemeral state, optional ClickHouse analytics sink in Go processor

## Quick Start

### Using Docker (Recommended)

```bash
docker-compose up --build
```

This starts:
- Nginx load balancer on `http://localhost`
- Elixir server on `localhost:4000` (internal)
- Go processor on `localhost:8080` (internal)
- PostgreSQL on `localhost:5432` (internal)
- Redis on `localhost:6379` (internal)

### Scaling

Scale services with Docker Compose:
```bash
# Scale Elixir servers
docker-compose up --scale polyglot=3

# Scale Go processors
docker-compose up --scale go-processor=2
```

The load balancer automatically distributes traffic.

### Manual Setup

1. Build components:
```bash
make all  # or manually: cd go_processor && go build -o processor .
```

2. Start services:
```bash
# Terminal 1: Go Processor
cd go_processor && ./processor

# Terminal 2: Elixir Gateway
mix deps.get
mix ecto.setup
mix phx.server
```

3. Test:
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

## Client SDKs

- **JavaScript/TypeScript**: [polyglot-realtime-client on npm](https://www.npmjs.com/package/polyglot-realtime-client)
  ```bash
  npm install polyglot-realtime-client ws
  ```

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

MIT
