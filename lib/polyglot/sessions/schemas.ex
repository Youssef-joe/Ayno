defmodule Polyglot.Sessions.Session do
  @moduledoc "One piece of work with its own agents and log."
  use Ecto.Schema

  @primary_key {:id, Ecto.UUID, autogenerate: true}
  @timestamps_opts [type: :utc_datetime_usec]
  schema "agent_sessions" do
    field :app_id, :string
    field :name, :string
    timestamps()
  end
end

defmodule Polyglot.Sessions.ConnectorKey do
  @moduledoc "Lets one connector ask for short-lived connector tokens. Only its hash is stored."
  use Ecto.Schema

  @primary_key {:id, Ecto.UUID, autogenerate: true}
  @timestamps_opts [type: :utc_datetime_usec]
  schema "connector_keys" do
    field :app_id, :string
    field :name, :string
    field :key_hash, :string
    field :revoked_at, :utc_datetime_usec
    timestamps()
  end
end

defmodule Polyglot.Sessions.WatchLink do
  @moduledoc "Lets anyone who has the link watch one session until it expires or is turned off."
  use Ecto.Schema

  @primary_key {:id, Ecto.UUID, autogenerate: true}
  @timestamps_opts [type: :utc_datetime_usec]
  schema "watch_links" do
    field :app_id, :string
    field :session_id, Ecto.UUID
    field :expires_at, :utc_datetime
    field :revoked_at, :utc_datetime_usec
    timestamps()
  end
end

defmodule Polyglot.Sessions.Agent do
  @moduledoc "The current state of an agent. Always written together with the log entry that changed it."
  use Ecto.Schema

  @public [
    :id, :name, :role, :instructions, :task, :status, :ended, :online, :can, :last_seen
  ]
  @derive {Jason.Encoder, only: @public}
  @primary_key false
  schema "agents" do
    field :session_id, Ecto.UUID, primary_key: true
    field :id, Ecto.UUID, primary_key: true
    field :connector_id, Ecto.UUID
    field :name, :string
    field :role, :string
    field :instructions, :string
    field :task, :string
    field :status, :string, default: "idle"
    field :ended, :boolean, default: false
    field :online, :boolean, default: true
    field :can, {:array, :string}, default: []
    field :last_seen, :utc_datetime_usec
  end
end

defmodule Polyglot.Sessions.Entry do
  @moduledoc "One line of a session's log. Never changed after it is written."
  use Ecto.Schema

  @derive {Jason.Encoder, only: [:seq, :id, :at, :agent, :by, :type, :data]}
  @primary_key false
  schema "agent_log" do
    field :session_id, Ecto.UUID, primary_key: true
    field :seq, :integer, primary_key: true
    field :id, Ecto.UUID
    field :at, :utc_datetime_usec
    field :agent, Ecto.UUID
    field :by, :map
    field :type, :string
    field :data, :map
  end
end

defmodule Polyglot.Sessions.Command do
  @moduledoc "What a person asked for. Each chosen agent has its own delivery."
  use Ecto.Schema

  @primary_key false
  schema "agent_commands" do
    field :session_id, Ecto.UUID, primary_key: true
    field :id, Ecto.UUID, primary_key: true
    field :seq, :integer
    field :by, :map
    field :type, :string
    field :target, :map
    field :data, :map
    field :expires_in, :integer
    field :expires_at, :utc_datetime_usec
  end
end

defmodule Polyglot.Sessions.Delivery do
  @moduledoc """
  One command for one agent.

  `settled` means nothing can change any more. An `unknown` set by the server is not settled:
  the connector may come back and tell what happened.
  """
  use Ecto.Schema

  @primary_key false
  schema "agent_deliveries" do
    field :session_id, Ecto.UUID, primary_key: true
    field :command_id, Ecto.UUID, primary_key: true
    field :agent, Ecto.UUID, primary_key: true
    field :state, :string, default: "sent"
    field :reason, :string
    field :settled, :boolean, default: false
  end
end
