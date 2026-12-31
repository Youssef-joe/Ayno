defmodule Polyglot.AgentSessionsTest do
  @moduledoc "Agent sessions through the real endpoint. Needs Postgres and Redis."
  use ExUnit.Case, async: false

  import Ecto.Query
  import Phoenix.ChannelTest

  alias Polyglot.{Auth, Repo, Sessions}
  alias Polyglot.Gateway.AgentSocket

  @endpoint Polyglot.Gateway.Endpoint

  setup do
    app = "agents-#{:rand.uniform(1_000_000_000_000)}"
    {:ok, session} = Sessions.create_session(app, "Login page")
    {:ok, key, raw} = Sessions.create_connector_key(app, "mac-studio")
    for {id, role} <- [sara: "operator", vera: "viewer", olga: "owner"], do: Sessions.put_member(app, "#{id}", role)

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

  defp person(app, user) do
    {:ok, token} = Auth.generate_token(user, app)
    {:ok, socket} = connect(AgentSocket, %{"app_id" => app, "token" => token})
    socket
  end

  defp watch(app, id, user, after_seq \\ 0),
    do: subscribe_and_join(person(app, user), "session:#{id}", %{"v" => 1, "after" => after_seq})

  defp connector(app, id, key) do
    {:ok, token} = Auth.generate_connector_token(key.id, app)
    {:ok, socket} = connect(AgentSocket, %{"app_id" => app, "token" => token})
    {:ok, _, socket} = subscribe_and_join(socket, "session:#{id}", %{"v" => 1})
    socket
  end

  defp event(agent, type, data \\ %{}),
    do: %{"id" => Ecto.UUID.generate(), "agent" => agent, "type" => type, "data" => data}

  defp send_events(socket, events) do
    ref = push(socket, "events", %{"events" => events})
    assert_reply ref, :ok, reply, 2000
    reply
  end

  defp register(socket, data \\ %{}) do
    agent = Ecto.UUID.generate()
    event = event(agent, "registered", Map.merge(%{"name" => "Mona", "role" => "tester"}, data))
    assert %{accepted: [_], rejected: []} = send_events(socket, [event])
    agent
  end

  defp step(agent, text \\ "Ran the tests"), do: event(agent, "step", %{"summary" => text})

  defp server(id) do
    [{pid, _}] = Registry.lookup(Sessions.Registry, id)
    pid
  end

  defp kill(pid) do
    ref = Process.monitor(pid)
    Process.exit(pid, :kill)
    assert_receive {:DOWN, ^ref, _, _, _}
  end

  defp log(app, id, after_seq \\ 0) do
    {:ok, reply, socket} = watch(app, id, "sara", after_seq)
    leave(socket)
    reply
  end

  defp http(method, app, path, body \\ nil, headers \\ nil) do
    headers = headers || [{"x-api-key", "valid_key_#{app}"}]
    conn = Plug.Test.conn(method, "/apps/#{app}#{path}", body && Jason.encode!(body))

    conn =
      [{"content-type", "application/json"} | headers]
      |> Enum.reduce(conn, fn {k, v}, conn -> Plug.Conn.put_req_header(conn, k, v) end)
      |> @endpoint.call(@endpoint.init([]))

    {conn.status, if(conn.resp_body == "", do: nil, else: Jason.decode!(conn.resp_body))}
  end

  describe "watching" do
    test "two people see the same agents and log, within a second", c do
      {:ok, _, _} = watch(c.app, c.id, "sara")
      {:ok, _, _} = watch(c.app, c.id, "vera")
      socket = connector(c.app, c.id, c.key)
      agent = register(socket)
      send_events(socket, [event(agent, "status", %{"status" => "working"}), step(agent)])

      for seq <- 1..3, _person <- 1..2, do: assert_push("entry", %{seq: ^seq}, 1000)

      reply = log(c.app, c.id)
      assert %{head: 3, more: false, agents: [%{id: ^agent, status: "working", online: true}]} = reply
      assert ["registered", "status", "step"] = Enum.map(reply.entries, & &1.type)
      assert %{by: %{"kind" => "connector", "name" => "mac-studio"}} = hd(reply.entries)
      assert Jason.encode!(reply)
    end

    test "a late or returning client gets exactly what it missed, in pages", c do
      socket = connector(c.app, c.id, c.key)
      agents = for _ <- 1..7, do: register(socket)
      for agent <- agents, do: send_events(socket, for(_ <- 1..90, do: step(agent)))

      {:ok, first, watcher} = watch(c.app, c.id, "sara", 10)
      assert first.head == 637 and first.more
      assert Enum.map(first.entries, & &1.seq) == Enum.to_list(11..510)

      ref = push(watcher, "catch_up", %{"after" => 510})
      assert_reply ref, :ok, rest
      assert Enum.map(rest.entries, & &1.seq) == Enum.to_list(511..637)
      refute rest.more
    end

    test "shows who is watching", c do
      {:ok, %{people: ["sara"]}, _} = watch(c.app, c.id, "sara")
      {:ok, %{people: ["sara", "vera"]}, vera} = watch(c.app, c.id, "vera")
      assert_push "people", %{people: ["sara", "vera"]}
      leave(vera)
      assert_push "people", %{people: ["sara"]}
    end

    test "nothing published elsewhere can pose as a session event", c do
      {:ok, _, _} = watch(c.app, c.id, "sara")
      body = %{type: "step", data: %{}}
      assert {400, _} = http(:post, c.app, "/channels/session:#{c.id}/publish", body)
      assert {400, _} = http(:post, c.app, "/channels/session%3A#{c.id}/publish", body)
      Phoenix.PubSub.broadcast(Polyglot.PubSub, "session:#{c.id}", {:event, %{id: "fake"}})
      refute_push "entry", _
      assert log(c.app, c.id).head == 0
    end
  end

  describe "who may do what" do
    test "outsiders, other apps and wrong versions can't join", c do
      assert {:error, %{error: "not_allowed"}} = watch(c.app, c.id, "nobody")
      other = "#{c.app}-other"
      Sessions.put_member(other, "sara", "owner")
      on_exit(fn -> Repo.delete_all(from u in Polyglot.Operational.UserRecord, where: u.app_id == ^other) end)
      assert {:error, %{error: "not_found"}} = watch(other, c.id, "sara")
      assert {:error, %{error: "not_found"}} = watch(c.app, "not-a-uuid", "sara")

      assert {:error, %{error: "unsupported_version", supported: [1]}} =
               subscribe_and_join(person(c.app, "sara"), "session:#{c.id}", %{"v" => 2})
    end

    test "people can't send events and connectors can't read the log", c do
      {:ok, _, sara} = watch(c.app, c.id, "sara")
      ref = push(sara, "events", %{"events" => []})
      assert_reply ref, :error, %{error: "invalid"}
      ref = push(connector(c.app, c.id, c.key), "catch_up", %{"after" => 0})
      assert_reply ref, :error, %{error: "invalid"}
    end

    test "connector tokens don't work anywhere else", c do
      {:ok, token} = Auth.generate_connector_token(c.key.id, c.app)
      assert :error = connect(Polyglot.Gateway.Socket, %{"app_id" => c.app, "token" => token})
      assert :error = connect(AgentSocket, %{"app_id" => "other", "token" => token})
      assert {401, _} = http(:get, c.app, "/agents/sessions", nil, [{"authorization", "Bearer #{token}"}])
    end

    test "a connector can't touch another connector's agent", c do
      agent = register(connector(c.app, c.id, c.key))
      {:ok, key, _} = Sessions.create_connector_key(c.app, "other")
      other = connector(c.app, c.id, key)
      assert %{accepted: [], rejected: [%{error: "not_allowed"}]} = send_events(other, [step(agent)])
      ref = push(other, "heartbeat", %{"agents" => [agent, "junk", nil]})
      assert_reply ref, :ok, %{agents: []}
    end

    test "removing a person or revoking a key works at once", c do
      sara = Sessions.socket_id(c.app, {:person, "sara"})
      mac = Sessions.socket_id(c.app, {:connector, c.key.id})
      Enum.each([sara, mac], &@endpoint.subscribe/1)
      {:ok, _, watcher} = watch(c.app, c.id, "sara")
      assert watcher.id == sara
      assert connector(c.app, c.id, c.key).id == mac

      Sessions.remove_member(c.app, "sara")
      assert_receive %{topic: ^sara, event: "disconnect"}
      ref = push(watcher, "catch_up", %{"after" => 0})
      assert_reply ref, :error, %{error: "not_allowed"}

      Sessions.revoke_connector_key(c.app, c.key.id)
      assert_receive %{topic: ^mac, event: "disconnect"}
      {:ok, token} = Auth.generate_connector_token(c.key.id, c.app)
      assert :error = connect(AgentSocket, %{"app_id" => c.app, "token" => token})
    end

    test "a connection closes when its token runs out, unless it is renewed", c do
      soon = System.system_time(:second) + 1
      join = &subscribe_and_join(&1, "session:#{c.id}", %{"v" => 1})
      {:ok, _, short} = join.(%{person(c.app, "sara") | assigns: %{app_id: c.app, who: {:person, "sara"}, exp: soon}})
      {:ok, _, renewed} = join.(%{person(c.app, "vera") | assigns: %{app_id: c.app, who: {:person, "vera"}, exp: soon}})
      ref = push(renewed, "renew", %{})
      assert_reply ref, :ok, %{token: token, expires_in: 3600}
      assert {:ok, "vera"} = Auth.verify_token(token, c.app)

      short_pid = short.channel_pid
      assert_receive {:EXIT, ^short_pid, {:shutdown, :token_expired}}, 2500
      assert Process.alive?(renewed.channel_pid)
      expired = %{person(c.app, "sara") | assigns: %{app_id: c.app, who: {:person, "sara"}, exp: soon - 5}}
      assert {:error, %{error: "token_expired"}} = join.(expired)
    end
  end

  describe "events" do
    test "sending the same event twice stores it once", c do
      socket = connector(c.app, c.id, c.key)
      event = step(register(socket))
      assert %{accepted: [id, id]} = send_events(socket, [event, event])
      assert %{accepted: [^id]} = send_events(socket, [event])
      assert log(c.app, c.id).head == 2
    end

    test "bad events are refused one by one", c do
      socket = connector(c.app, c.id, c.key)
      agent = register(socket)

      bad = [
        event(agent, "made_up"),
        event(agent, "step"),
        event(agent, "status", %{"status" => "asleep"}),
        event(agent, "status", %{"status" => "working", "ended" => true}),
        event("x", "step", %{"summary" => "hi"}),
        event(Ecto.UUID.generate(), "step", %{"summary" => "hi"}),
        step(agent, String.duplicate("a", 17_000)),
        "junk"
      ]

      reply = send_events(socket, bad ++ [step(agent, "still fine")])
      assert [_] = reply.accepted

      assert Enum.map(reply.rejected, & &1.error) ==
               ~w(invalid invalid invalid invalid invalid not_found too_large invalid)
    end

    test "text with NUL characters is stored without them", c do
      socket = connector(c.app, c.id, c.key)
      send_events(socket, [step(register(socket), "a\0b")])
      assert %{data: %{"summary" => "ab"}} = List.last(log(c.app, c.id).entries)
    end

    test "an ended agent stays ended", c do
      socket = connector(c.app, c.id, c.key)
      agent = register(socket)
      send_events(socket, [event(agent, "status", %{"status" => "failed", "ended" => true})])
      assert %{rejected: [%{error: "agent_ended"}]} = send_events(socket, [step(agent)])
      assert %{agents: [%{status: "failed", ended: true, online: false}]} = log(c.app, c.id)
    end

    test "a noisy agent is slowed down without affecting others", c do
      socket = connector(c.app, c.id, c.key)
      [noisy, calm] = [register(socket), register(socket)]
      send_events(socket, for(_ <- 1..90, do: step(noisy)))
      reply = send_events(socket, for(_ <- 1..90, do: step(noisy)) ++ [step(calm)])
      assert reply.retry_after_ms > 0
      assert Enum.all?(reply.rejected, &(&1.error == "slow_down")) and length(reply.rejected) > 50
      assert %{agent: ^calm} = List.last(log(c.app, c.id).entries)
    end
  end

  describe "online and offline" do
    test "a lost connector takes its agents offline but keeps their status", c do
      socket = connector(c.app, c.id, c.key)
      agent = register(socket, %{"status" => "working"})
      {:ok, _, _} = watch(c.app, c.id, "sara")
      kill(socket.channel_pid)
      assert_push "entry", %{type: "agent_offline", agent: ^agent, by: %{kind: "server"}}
      assert %{agents: [%{status: "working", online: false}]} = log(c.app, c.id)

      ref = push(connector(c.app, c.id, c.key), "heartbeat", %{"agents" => [agent]})
      assert_reply ref, :ok, %{agents: [^agent]}
      assert_push "entry", %{type: "agent_online", agent: ^agent}
    end

    test "a silent connector's agents go offline", c do
      Application.put_env(:polyglot, :sessions, heartbeat_timeout_ms: 300)
      on_exit(fn -> Application.delete_env(:polyglot, :sessions) end)
      {:ok, _, _} = watch(c.app, c.id, "sara")
      agent = register(connector(c.app, c.id, c.key))
      assert_push "entry", %{type: "agent_offline", agent: ^agent}, 1000
    end
  end

  describe "crashes" do
    test "killing the session process at random loses and repeats nothing", c do
      agent = register(connector(c.app, c.id, c.key))
      events = for n <- 1..90, do: step(agent, "#{n}")
      test = self()

      killer =
        spawn(fn ->
          for _ <- 1..25 do
            Process.sleep(:rand.uniform(15))
            for {pid, _} <- Registry.lookup(Sessions.Registry, c.id), do: Process.exit(pid, :kill)
          end

          send(test, :killer_done)
        end)

      # What a connector does: send one batch at a time and repeat it until it is confirmed
      events |> Enum.chunk_every(3) |> Enum.each(&send_until_confirmed(c, &1))
      Process.exit(killer, :kill)

      reply = log(c.app, c.id)
      steps = for %{type: "step", data: data} <- reply.entries, do: data["summary"]
      assert steps == Enum.map(1..90, &"#{&1}")
      assert Enum.map(reply.entries, & &1.seq) == Enum.to_list(1..reply.head)
    end

    defp send_until_confirmed(c, batch) do
      with {:ok, server} <- Sessions.connect(c.app, c.id, self(), c.key),
           {:ok, %{rejected: []}} <- Sessions.push_events(server, self(), batch) do
        :ok
      else
        _ ->
          Process.sleep(5)
          send_until_confirmed(c, batch)
      end
    end

    test "one session failing leaves the others alone", c do
      {:ok, other} = Sessions.create_session(c.app, "Other")
      {:ok, _, a} = watch(c.app, c.id, "sara")
      {:ok, _, b} = watch(c.app, other.id, "sara")
      before = server(other.id)
      kill(server(c.id))
      a_pid = a.channel_pid
      assert_receive {:EXIT, ^a_pid, {:shutdown, :session_restarted}}
      assert Process.alive?(b.channel_pid) and server(other.id) == before
      assert {:ok, _, _} = watch(c.app, c.id, "sara")
    end

    test "after a restart, agents nobody reports on are shown offline", c do
      agent = register(connector(c.app, c.id, c.key))
      kill(server(c.id))
      {:ok, _, _} = watch(c.app, c.id, "sara")
      _ = :sys.get_state(server(c.id))
      assert %{agents: [%{id: ^agent, online: false}]} = log(c.app, c.id)
    end

    test "a write that succeeded although it looked failed is picked up", c do
      socket = connector(c.app, c.id, c.key)
      agent = register(socket)
      {:ok, _, _} = watch(c.app, c.id, "sara")

      Repo.insert!(%Sessions.Entry{
        session_id: c.id, seq: 2, id: Ecto.UUID.generate(), at: DateTime.utc_now(),
        agent: agent, by: %{}, type: "step", data: %{"summary" => "lost reply"}
      })

      # The process still thinks the head is 1, so its first write clashes
      ref = push(socket, "events", %{"events" => [event = step(agent)]})
      assert_reply ref, :error, %{error: "unavailable"}
      assert %{rejected: []} = send_events(socket, [event])
      assert_push "entry", %{seq: 2, data: %{"summary" => "lost reply"}}
      assert_push "entry", %{seq: 3}
    end
  end

  describe "HTTP" do
    test "roles decide who can manage sessions, people and keys", c do
      auth = fn user ->
        {:ok, token} = Auth.generate_token(user, c.app)
        [{"authorization", "Bearer #{token}"}]
      end

      assert {200, %{"sessions" => [_]}} = http(:get, c.app, "/agents/sessions", nil, auth.("vera"))
      assert {403, _} = http(:post, c.app, "/agents/sessions", %{name: "x"}, auth.("vera"))
      assert {201, %{"id" => id}} = http(:post, c.app, "/agents/sessions", %{name: "x"}, auth.("sara"))
      assert {400, _} = http(:post, c.app, "/agents/sessions", %{}, auth.("sara"))
      assert {403, _} = http(:delete, c.app, "/agents/sessions/#{id}", nil, auth.("sara"))
      assert {403, _} = http(:put, c.app, "/agents/members/sara", %{role: "owner"}, auth.("sara"))
      assert {403, _} = http(:get, c.app, "/agents/connector-keys", nil, auth.("nobody"))
      assert {401, _} = http(:get, c.app, "/agents/sessions", nil, [])

      assert {204, _} = http(:put, c.app, "/agents/members/new", %{role: "viewer"}, auth.("olga"))
      assert {400, _} = http(:put, c.app, "/agents/members/new", %{role: "admin"}, auth.("olga"))
      assert {200, %{"members" => members}} = http(:get, c.app, "/agents/members")
      assert %{"user_id" => "new", "role" => "viewer"} in members
      assert {204, _} = http(:delete, c.app, "/agents/members/new")
      assert Sessions.role(c.app, "new") == nil
    end

    test "a connector key gives short-lived tokens until it is revoked", c do
      assert {201, %{"id" => id, "key" => raw}} = http(:post, c.app, "/agents/connector-keys", %{name: "ci"})
      ask = fn key -> http(:post, c.app, "/agents/connector-tokens", nil, [{"x-connector-key", key}]) end
      assert {200, %{"token" => token}} = ask.(raw)
      assert {:ok, _} = connect(AgentSocket, %{"app_id" => c.app, "token" => token})
      assert {401, _} = ask.("wrong")
      {200, %{"keys" => keys}} = http(:get, c.app, "/agents/connector-keys")
      refute inspect(keys) =~ "ayno_ck_"
      assert {204, _} = http(:delete, c.app, "/agents/connector-keys/#{id}")
      assert {401, _} = ask.(raw)
    end

    test "deleting a session removes its log and closes it", c do
      register(connector(c.app, c.id, c.key))
      {:ok, _, watcher} = watch(c.app, c.id, "sara")
      pid = watcher.channel_pid
      assert {404, _} = http(:delete, c.app <> "x", "/agents/sessions/#{c.id}")
      assert {204, _} = http(:delete, c.app, "/agents/sessions/#{c.id}")
      assert_receive {:EXIT, ^pid, _}
      assert {:error, %{error: "not_found"}} = watch(c.app, c.id, "sara")
      refute Repo.exists?(from e in Sessions.Entry, where: e.session_id == ^c.id)
    end

    test "setting a role keeps the app's own roles", c do
      Repo.insert!(%Polyglot.Operational.UserRecord{app_id: c.app, user_id: "mix", roles: ["member", "viewer"]})
      Sessions.put_member(c.app, "mix", "owner")
      assert Repo.get_by(Polyglot.Operational.UserRecord, app_id: c.app, user_id: "mix").roles == ["member", "owner"]
    end
  end
end
