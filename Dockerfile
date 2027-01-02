FROM elixir:1.17-slim AS builder
WORKDIR /app
ENV MIX_ENV=prod

# A compiler for the dependencies written in C, and certificates to download them
RUN apt-get update && apt-get install -y --no-install-recommends build-essential ca-certificates && rm -rf /var/lib/apt/lists/*

COPY mix.exs mix.lock ./
RUN mix local.hex --force && mix local.rebar --force && mix deps.get --only prod && mix deps.compile

COPY config config
COPY lib lib
COPY priv priv
RUN mix release

# The same base again, so the system libraries match and there is nothing more to download
FROM elixir:1.17-slim
RUN useradd --create-home --uid 1000 polyglot
WORKDIR /app
COPY --from=builder --chown=polyglot /app/_build/prod/rel/polyglot ./
USER polyglot
ENV LANG=C.UTF-8
EXPOSE 4000

HEALTHCHECK --interval=5s --timeout=5s --start-period=60s --retries=5 \
  CMD bash -c 'exec 3<>/dev/tcp/127.0.0.1/${APP_PORT:-4000} && printf "GET /alive HTTP/1.0\r\n\r\n" >&3 && head -1 <&3 | grep -q 200'

CMD ["sh", "-c", "bin/polyglot eval 'Polyglot.Release.setup()' && exec bin/polyglot start"]
