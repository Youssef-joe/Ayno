defmodule Polyglot.Application do
  use Application

  def start(_type, _args) do
    redis_host = System.get_env("REDIS_HOST", "localhost")
    redis_port = System.get_env("REDIS_PORT", "6379") |> String.to_integer()
    redis_url = "redis://#{redis_host}:#{redis_port}"
    
    children = [
      Polyglot.Repo,
      {Phoenix.PubSub, name: Polyglot.PubSub},
      {Redix, {redis_url, [name: :redix]}},
      Polyglot.Storage,
      Polyglot.EventPipeline,
      {Polyglot.CircuitBreaker, :processor_breaker},
      Polyglot.HealthCheck,
      {Registry, keys: :unique, name: Polyglot.Sessions.Registry},
      {DynamicSupervisor, name: Polyglot.Sessions.Supervisor, strategy: :one_for_one},
      Polyglot.Gateway.Endpoint
    ]

    opts = [strategy: :one_for_one, name: Polyglot.Supervisor]
    {:ok, _pid} = Supervisor.start_link(children, opts)
    
    # Initialize processor client (circuit breaker + gRPC)
    Polyglot.ProcessorClient.init_breaker()
    
    {:ok, _pid}
  end
end
