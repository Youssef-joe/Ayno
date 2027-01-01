defmodule Polyglot.SessionCase do
  @moduledoc "A workspace with a session, a connector key and three people, through the real endpoint."
  use ExUnit.CaseTemplate

  import Ecto.Query
  import Phoenix.ChannelTest

  alias Polyglot.{Auth, Repo, Sessions}
  alias Polyglot.Gateway.AgentSocket

  @endpoint Polyglot.Gateway.Endpoint

  using do
    quote do
      import Ecto.Query
      import Phoenix.ChannelTest
      import Polyglot.SessionCase

      alias Polyglot.{Auth, Repo, Sessions}
      alias Polyglot.Gateway.AgentSocket

      @endpoint Polyglot.Gateway.Endpoint
    end
  end

  setup do
    app = "agents-#{:rand.uniform(1_000_000_000_000)}"
    {:ok, session} = Sessions.create_session(app, "Login page")
    {:ok, key, raw} = Sessions.create_connector_key(app, "mac-studio")
    for {id, role} <- [lead: "operator", viewer: "viewer", owner: "owner"], do: Sessions.put_member(app, "#{id}", role)

    on_exit(fn ->
      Repo.delete_all(from s in Sessions.Session, where: s.app_id == ^app)
      Repo.delete_all(from k in Sessions.ConnectorKey, where: k.app_id == ^app)
      Repo.delete_all(from u in Polyglot.Operational.UserRecord, where: u.app_id == ^app)
    end)

    %{app: app, id: session.id, key: key, raw: raw}
  end

  # Channels are linked to the test, and some tests close them on purpose
  setup do
    Process.flag(:trap_exit, true)
    :ok
  end

  def person(app, user) do
    {:ok, token} = Auth.generate_token(user, app)
    {:ok, socket} = connect(AgentSocket, %{"app_id" => app, "token" => token})
    socket
  end

  def watch(app, id, user, after_seq \\ 0),
    do: subscribe_and_join(person(app, user), "session:#{id}", %{"v" => 1, "after" => after_seq})

  def connector(app, id, key) do
    {:ok, token} = Auth.generate_connector_token(key.id, app)
    {:ok, socket} = connect(AgentSocket, %{"app_id" => app, "token" => token})
    {:ok, _, socket} = subscribe_and_join(socket, "session:#{id}", %{"v" => 1})
    socket
  end

  # Joins again and returns the deliveries the connector gets back
  def reconnect(app, id, key) do
    {:ok, token} = Auth.generate_connector_token(key.id, app)
    {:ok, socket} = connect(AgentSocket, %{"app_id" => app, "token" => token})
    {:ok, %{deliveries: open}, socket} = subscribe_and_join(socket, "session:#{id}", %{"v" => 1})
    {socket, open}
  end

  @can ~w(instruct assign_task set_role answer pause resume stop)

  def event(agent, type, data \\ %{}),
    do: %{"id" => Ecto.UUID.generate(), "agent" => agent, "type" => type, "data" => data}

  def send_events(socket, events) do
    ref = push(socket, "events", %{"events" => events})
    assert_reply ref, :ok, reply, 2000
    reply
  end

  def register(socket, data \\ %{}) do
    agent = Ecto.UUID.generate()
    event = event(agent, "registered", Map.merge(%{"name" => "review-1", "role" => "tester", "can" => @can}, data))
    assert %{accepted: [_], rejected: []} = send_events(socket, [event])
    agent
  end

  def step(agent, text \\ "Ran the tests"), do: event(agent, "step", %{"summary" => text})

  def server(id) do
    [{pid, _}] = Registry.lookup(Sessions.Registry, id)
    pid
  end

  def kill(pid) do
    ref = Process.monitor(pid)
    Process.exit(pid, :kill)
    assert_receive {:DOWN, ^ref, _, _, _}
  end

  def log(app, id, after_seq \\ 0) do
    {:ok, reply, socket} = watch(app, id, "lead", after_seq)
    leave(socket)
    reply
  end
end
