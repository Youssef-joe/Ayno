defmodule Polyglot.AgentSessionsTest do
  @moduledoc "Agent sessions. Needs Postgres and Redis."
  use Polyglot.SessionCase, async: false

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
      {:ok, _, _} = watch(c.app, c.id, "lead")
      {:ok, _, _} = watch(c.app, c.id, "viewer")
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

      {:ok, first, watcher} = watch(c.app, c.id, "lead", 10)
      assert first.head == 637 and first.more
      assert Enum.map(first.entries, & &1.seq) == Enum.to_list(11..510)

      ref = push(watcher, "catch_up", %{"after" => 510})
      assert_reply ref, :ok, rest
      assert Enum.map(rest.entries, & &1.seq) == Enum.to_list(511..637)
      refute rest.more
    end

    test "shows who is watching", c do
      {:ok, %{people: ["lead"]}, _} = watch(c.app, c.id, "lead")
      {:ok, %{people: ["lead", "viewer"]}, viewer} = watch(c.app, c.id, "viewer")
      assert_push "people", %{people: ["lead", "viewer"]}
      leave(viewer)
      assert_push "people", %{people: ["lead"]}
    end

    test "nothing published elsewhere can pose as a session event", c do
      {:ok, _, _} = watch(c.app, c.id, "lead")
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
      Sessions.put_member(other, "lead", "owner")
      on_exit(fn -> Repo.delete_all(from u in Polyglot.Operational.UserRecord, where: u.app_id == ^other) end)
      assert {:error, %{error: "not_found"}} = watch(other, c.id, "lead")
      assert {:error, %{error: "not_found"}} = watch(c.app, "not-a-uuid", "lead")

      assert {:error, %{error: "unsupported_version", supported: [1]}} =
               subscribe_and_join(person(c.app, "lead"), "session:#{c.id}", %{"v" => 2})
    end

    test "people can't send events and connectors can't read the log", c do
      {:ok, _, lead} = watch(c.app, c.id, "lead")
      ref = push(lead, "events", %{"events" => []})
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
      lead = Sessions.socket_id(c.app, {:person, "lead"})
      mac = Sessions.socket_id(c.app, {:connector, c.key.id})
      Enum.each([lead, mac], &@endpoint.subscribe/1)
      {:ok, _, watcher} = watch(c.app, c.id, "lead")
      assert watcher.id == lead
      assert connector(c.app, c.id, c.key).id == mac

      Sessions.remove_member(c.app, "lead")
      assert_receive %{topic: ^lead, event: "disconnect"}
      ref = push(watcher, "catch_up", %{"after" => 0})
      assert_reply ref, :error, %{error: "not_allowed"}

      Sessions.revoke_connector_key(c.app, c.key.id)
      assert_receive %{topic: ^mac, event: "disconnect"}
      {:ok, token} = Auth.generate_connector_token(c.key.id, c.app)
      assert :error = connect(AgentSocket, %{"app_id" => c.app, "token" => token})
    end

    test "a connection closes when its token runs out, unless it is renewed", c do
      soon = System.system_time(:second) + 2
      join = &subscribe_and_join(&1, "session:#{c.id}", %{"v" => 1})
      {:ok, _, short} = join.(%{person(c.app, "lead") | assigns: %{app_id: c.app, who: {:person, "lead"}, exp: soon}})
      {:ok, _, renewed} = join.(%{person(c.app, "viewer") | assigns: %{app_id: c.app, who: {:person, "viewer"}, exp: soon}})
      ref = push(renewed, "renew", %{})
      assert_reply ref, :ok, %{token: token, expires_in: 3600}
      assert {:ok, "viewer"} = Auth.verify_token(token, c.app)

      short_pid = short.channel_pid
      assert_receive {:EXIT, ^short_pid, {:shutdown, :token_expired}}, 3500
      assert Process.alive?(renewed.channel_pid)
      expired = %{person(c.app, "lead") | assigns: %{app_id: c.app, who: {:person, "lead"}, exp: soon - 5}}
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
      {:ok, _, _} = watch(c.app, c.id, "lead")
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
      {:ok, _, _} = watch(c.app, c.id, "lead")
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
      with {:ok, server, _} <- Sessions.connect(c.app, c.id, self(), c.key),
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
      {:ok, _, a} = watch(c.app, c.id, "lead")
      {:ok, _, b} = watch(c.app, other.id, "lead")
      before = server(other.id)
      kill(server(c.id))
      a_pid = a.channel_pid
      assert_receive {:EXIT, ^a_pid, {:shutdown, :session_restarted}}
      assert Process.alive?(b.channel_pid) and server(other.id) == before
      assert {:ok, _, _} = watch(c.app, c.id, "lead")
    end

    test "after a restart, agents nobody reports on are shown offline", c do
      agent = register(connector(c.app, c.id, c.key))
      kill(server(c.id))
      {:ok, _, _} = watch(c.app, c.id, "lead")
      _ = :sys.get_state(server(c.id))
      assert %{agents: [%{id: ^agent, online: false}]} = log(c.app, c.id)
    end

    test "a write that succeeded although it looked failed is picked up", c do
      socket = connector(c.app, c.id, c.key)
      agent = register(socket)
      {:ok, _, _} = watch(c.app, c.id, "lead")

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

      assert {200, %{"sessions" => [_]}} = http(:get, c.app, "/agents/sessions", nil, auth.("viewer"))
      assert {403, _} = http(:post, c.app, "/agents/sessions", %{name: "x"}, auth.("viewer"))
      assert {201, %{"id" => id}} = http(:post, c.app, "/agents/sessions", %{name: "x"}, auth.("lead"))
      assert {400, _} = http(:post, c.app, "/agents/sessions", %{}, auth.("lead"))
      assert {403, _} = http(:delete, c.app, "/agents/sessions/#{id}", nil, auth.("lead"))
      assert {403, _} = http(:put, c.app, "/agents/members/lead", %{role: "owner"}, auth.("lead"))
      assert {403, _} = http(:get, c.app, "/agents/connector-keys", nil, auth.("nobody"))
      assert {401, _} = http(:get, c.app, "/agents/sessions", nil, [])

      assert {204, _} = http(:put, c.app, "/agents/members/new", %{role: "viewer"}, auth.("owner"))
      assert {400, _} = http(:put, c.app, "/agents/members/new", %{role: "admin"}, auth.("owner"))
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
      {:ok, _, watcher} = watch(c.app, c.id, "lead")
      pid = watcher.channel_pid
      assert {404, _} = http(:delete, c.app <> "x", "/agents/sessions/#{c.id}")
      assert {204, _} = http(:delete, c.app, "/agents/sessions/#{c.id}")
      assert_receive {:EXIT, ^pid, _}
      assert {:error, %{error: "not_found"}} = watch(c.app, c.id, "lead")
      refute Repo.exists?(from e in Sessions.Entry, where: e.session_id == ^c.id)
    end

    test "setting a role keeps the app's own roles", c do
      Repo.insert!(%Polyglot.Operational.UserRecord{app_id: c.app, user_id: "mix", roles: ["member", "viewer"]})
      Sessions.put_member(c.app, "mix", "owner")
      assert Repo.get_by(Polyglot.Operational.UserRecord, app_id: c.app, user_id: "mix").roles == ["member", "owner"]
    end
  end
end
