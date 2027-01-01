defmodule Polyglot.AgentCommandsTest do
  @moduledoc "Commands to agents. Needs Postgres and Redis."
  use Polyglot.SessionCase, async: false

  defp command(type, target, data \\ %{}, extra \\ %{}) do
    target = if is_binary(target), do: %{"agents" => [target]}, else: target
    Map.merge(%{"id" => Ecto.UUID.generate(), "type" => type, "target" => target, "data" => data}, extra)
  end

  defp instruct(target, extra \\ %{}), do: command("instruct", target, %{"text" => "Use blue"}, extra)

  defp give(watcher, command) do
    ref = push(watcher, "command", command)
    assert_reply ref, :ok, reply, 2000
    for d <- reply.deliveries, do: {d.agent, d.state, d.reason}
  end

  defp refuse(watcher, command) do
    ref = push(watcher, "command", command)
    assert_reply ref, :error, reply, 2000
    reply.error
  end

  # `:ok`, or the error code
  defp report(socket, command, agent, state, reason \\ nil) do
    ref = push(socket, "report", %{"command" => command["id"], "agent" => agent, "state" => state, "reason" => reason})
    assert_receive %Phoenix.Socket.Reply{ref: ^ref, status: status, payload: payload}, 2000
    if status == :ok, do: :ok, else: payload.error
  end

  # The states one command went through for one agent, from the saved log
  defp states(c, command, agent) do
    for %{type: "command", agent: ^agent, data: %{"command" => id} = data} <- log(c.app, c.id).entries,
        id == command["id"],
        do: data["state"]
  end

  defp settings(values) do
    Application.put_env(:polyglot, :sessions, values)
    on_exit(fn -> Application.delete_env(:polyglot, :sessions) end)
  end

  setup c do
    socket = connector(c.app, c.id, c.key)
    {:ok, _, lead} = watch(c.app, c.id, "lead")
    %{socket: socket, lead: lead, agent: register(socket)}
  end

  describe "sending" do
    test "a command goes from sent to received to applied, and everyone sees each step", c do
      %{agent: agent, lead: lead} = c
      command = instruct(agent)
      id = command["id"]
      assert [{^agent, "sent", nil}] = give(lead, command)
      assert_push "delivery", %{command: ^id, agent: ^agent, type: "instruct", data: %{"text" => "Use blue"}}
      assert_push "entry", %{type: "command", by: %{id: "lead"}, data: %{command: ^id, state: "sent", agents: [^agent]}}

      assert :ok = report(c.socket, command, agent, "received")
      assert_push "entry", %{agent: ^agent, by: %{kind: "connector"}, data: %{state: "received"}}
      assert :ok = report(c.socket, command, agent, "applied")
      assert_push "entry", %{agent: ^agent, data: %{state: "applied"}}
      assert states(c, command, agent) == ["received", "applied"]
    end

    test "a role reaches every live agent that has it now, each with its own state", c do
      a = register(c.socket, %{"role" => "Reviewer"})
      b = register(c.socket, %{"role" => "reviewer"})
      ended = register(c.socket, %{"role" => "reviewer"})
      send_events(c.socket, [event(ended, "status", %{"status" => "stopped"})])

      command = instruct(%{"role" => "REVIEWER"})
      assert Enum.sort(give(c.lead, command)) == Enum.sort([{a, "sent", nil}, {b, "sent", nil}])
      register(c.socket, %{"role" => "reviewer"})
      report(c.socket, command, a, "received")
      report(c.socket, command, a, "applied")
      report(c.socket, command, b, "refused", "busy")
      assert states(c, command, a) == ["received", "applied"]
      assert states(c, command, b) == ["refused"]
      assert refuse(c.lead, instruct(%{"role" => "nobody"})) == "not_found"
    end

    test "the server refuses what an agent can't do", c do
      limited = register(c.socket, %{"can" => ["stop"]})
      gone = register(c.socket)
      send_events(c.socket, [event(gone, "status", %{"status" => "stopped"})])
      command = instruct(%{"agents" => [limited, gone, c.agent]})

      assert Enum.sort(give(c.lead, command)) ==
               Enum.sort([{limited, "refused", "unsupported"}, {gone, "refused", "agent_ended"}, {c.agent, "sent", nil}])
    end

    test "malformed commands are refused and not logged", c do
      for bad <- [
            command("shell", c.agent, %{"text" => "ls"}),
            command("instruct", c.agent),
            command("instruct", %{"agents" => []}, %{"text" => "x"}),
            command("instruct", %{"agents" => ["x"]}, %{"text" => "x"}),
            instruct(c.agent, %{"expires_in" => 90_000}),
            instruct(c.agent, %{"id" => "1"}),
            instruct(c.agent, %{"data" => "x"}),
            instruct(Ecto.UUID.generate())
          ] do
        assert refuse(c.lead, bad) in ~w(unsupported invalid not_found)
        # Stay under the rate limit
        Process.sleep(210)
      end

      assert log(c.app, c.id).head == 1
    end

    test "a viewer's command is refused, logged and never delivered", c do
      {:ok, _, viewer} = watch(c.app, c.id, "viewer")
      command = command("stop", c.agent)
      assert refuse(viewer, command) == "not_allowed"
      refute_push "delivery", _
      assert %{type: "command", by: %{"id" => "viewer"}, data: data} = List.last(log(c.app, c.id).entries)
      assert %{"state" => "refused", "reason" => "not_allowed", "type" => "stop"} = data
    end

    test "losing the operator role works on an open connection", c do
      Sessions.put_member(c.app, "lead", "viewer")
      assert refuse(c.lead, instruct(c.agent)) == "not_allowed"
    end

    test "one person can't flood agents with commands", c do
      replies =
        for _ <- 1..12 do
          ref = push(c.lead, "command", instruct(c.agent))
          assert_receive %Phoenix.Socket.Reply{ref: ^ref, payload: payload}, 2000
          payload[:error]
        end

      assert "slow_down" in replies
    end
  end

  describe "at most once" do
    test "a repeated command gets its current state and isn't delivered again", c do
      command = instruct(c.agent)
      give(c.lead, command)
      assert_push "delivery", _
      report(c.socket, command, c.agent, "received")
      assert [{_, "received", nil}] = give(c.lead, command)
      refute_push "delivery", _
      assert refuse(c.lead, %{command | "data" => %{"text" => "Use red"}}) == "id_reused"
      {:ok, _, owner} = watch(c.app, c.id, "owner")
      assert refuse(owner, command) == "id_reused"
    end

    test "reports can be repeated but not contradicted", c do
      command = instruct(c.agent)
      give(c.lead, command)
      assert report(c.socket, command, c.agent, "applied") == "wrong_state"
      for state <- ~w(received received applied applied), do: assert(:ok = report(c.socket, command, c.agent, state))
      assert report(c.socket, command, c.agent, "refused") == "wrong_state"
      assert report(c.socket, command, c.agent, "received") == "wrong_state"
      assert states(c, command, c.agent) == ["received", "applied"]
    end

    test "only the agent's own connector can report", c do
      command = instruct(c.agent)
      give(c.lead, command)
      {:ok, key, _} = Sessions.create_connector_key(c.app, "other")
      assert report(connector(c.app, c.id, key), command, c.agent, "received") == "not_found"
      ref = push(c.lead, "report", %{"command" => command["id"], "agent" => c.agent, "state" => "applied"})
      assert_reply ref, :error, %{error: "invalid"}
    end

    test "an expired command never runs, whoever notices first", c do
      # Nobody asked: the server says so by itself
      quiet = instruct(c.agent, %{"expires_in" => 1})
      quiet_id = quiet["id"]
      give(c.lead, quiet)
      assert_push "entry", %{data: %{command: ^quiet_id, state: "expired"}}, 2000
      assert report(c.socket, quiet, c.agent, "received") == "expired"

      # The connector asks just after the deadline, before the server's own check
      crossing = instruct(c.agent, %{"expires_in" => 60})
      give(c.lead, crossing)
      past = DateTime.add(DateTime.utc_now(), -1)
      :sys.replace_state(server(c.id), &put_in(&1.commands[crossing["id"]].expires_at, past))
      assert report(c.socket, crossing, c.agent, "received") == "expired"
      assert states(c, crossing, c.agent) == ["expired"]
    end

    test "a connector that comes back gets its open commands in order", c do
      [taken, waiting, finished] = for _ <- 1..3, do: instruct(c.agent)
      for command <- [taken, waiting, finished], do: give(c.lead, command)
      report(c.socket, taken, c.agent, "received")
      report(c.socket, finished, c.agent, "received")
      report(c.socket, finished, c.agent, "applied")
      kill(c.socket.channel_pid)
      kill(server(c.id))

      {socket, open} = reconnect(c.app, c.id, c.key)
      assert Enum.map(open, &{&1.command, &1.state}) == [{taken["id"], "received"}, {waiting["id"], "sent"}]
      # Taken but never started: asking again is allowed
      assert :ok = report(socket, taken, c.agent, "received")
      assert :ok = report(socket, taken, c.agent, "applied")
    end

    test "commands of a connector that stays away become unknown, until it says what happened", c do
      settings(heartbeat_timeout_ms: 300, give_up_after_ms: 200)
      [ran, never, lost] = for _ <- 1..3, do: instruct(c.agent)

      for command <- [ran, never, lost] do
        give(c.lead, command)
        report(c.socket, command, c.agent, "received")
      end

      kill(server(c.id))
      kill_if_alive(c.socket.channel_pid)
      {:ok, _, _} = watch(c.app, c.id, "viewer")

      for command <- [ran, never, lost] do
        id = command["id"]
        assert_push "entry", %{data: %{command: ^id, state: "unknown", reason: "connector_away"}}, 2000
      end

      {socket, open} = reconnect(c.app, c.id, c.key)
      assert length(open) == 3
      assert :ok = report(socket, ran, c.agent, "applied")
      # It must not start now: people were already told it's unknown
      assert report(socket, never, c.agent, "received") == "expired"
      assert :ok = report(socket, lost, c.agent, "unknown")
      assert states(c, ran, c.agent) == ["received", "unknown", "applied"]
      assert states(c, never, c.agent) == ["received", "unknown", "refused"]
      assert states(c, lost, c.agent) == ["received", "unknown"]
      kill(socket.channel_pid)
      assert {_, []} = reconnect(c.app, c.id, c.key)
    end

    defp kill_if_alive(pid), do: if(Process.alive?(pid), do: kill(pid))

    test "commands an agent never took are refused when it ends", c do
      [taken, waiting] = for _ <- 1..2, do: instruct(c.agent)
      for command <- [taken, waiting], do: give(c.lead, command)
      report(c.socket, taken, c.agent, "received")
      send_events(c.socket, [event(c.agent, "status", %{"status" => "stopped"})])
      assert states(c, waiting, c.agent) == ["refused"]
      assert :ok = report(c.socket, taken, c.agent, "unknown")
    end

    test "a command stored by a write that looked failed still reaches the connector", c do
      command = instruct(c.agent)
      give(c.lead, command)
      assert_push "delivery", _
      # As if the reply from Postgres was lost: the process doesn't know about its own write
      :sys.replace_state(server(c.id), &%{&1 | stale: true, head: 1, commands: %{}, deliveries: %{}})
      id = command["id"]
      assert [{_, "sent", nil}] = give(c.lead, command)
      assert_push "delivery", %{command: ^id}
      assert :ok = report(c.socket, command, c.agent, "received")
    end
  end

  describe "answers" do
    setup c do
      ask = event(c.agent, "needs_input", %{"request_id" => "q1", "kind" => "permission", "prompt" => "Run npm test?"})
      assert %{rejected: []} = send_events(c.socket, [ask])
      {:ok, _, owner} = watch(c.app, c.id, "owner")
      %{owner: owner}
    end

    defp answer(agent, choice, extra \\ %{}),
      do: command("answer", agent, %{"request_id" => "q1", "choice" => choice}, extra)

    test "the first of two answers wins, also after a restart", c do
      %{agent: agent} = c
      commands = [{c.lead, answer(agent, "allow")}, {c.owner, answer(agent, "deny")}]
      refs = for {who, command} <- commands, do: push(who, "command", command)
      results = for ref <- refs do
        assert_reply ref, :ok, %{deliveries: [delivery]}, 2000
        {delivery.state, delivery.reason}
      end
      assert Enum.sort(results) == [{"refused", "already_answered"}, {"sent", nil}]

      kill(server(c.id))
      {:ok, _, lead} = watch(c.app, c.id, "lead")
      assert [{_, "refused", "already_answered"}] = give(lead, answer(agent, "allow"))
    end

    test "a refused answer opens the question again; an applied one closes it for good", c do
      first = answer(c.agent, "allow")
      give(c.lead, first)
      report(c.socket, first, c.agent, "refused", "busy")
      second = answer(c.agent, "deny")
      assert [{_, "sent", nil}] = give(c.owner, second)
      report(c.socket, second, c.agent, "received")
      report(c.socket, second, c.agent, "applied")
      assert [{_, "refused", "already_answered"}] = give(c.lead, answer(c.agent, "allow"))
    end

    test "wrong choices, unknown and closed questions are refused", c do
      assert [{_, "refused", "invalid"}] = give(c.lead, answer(c.agent, "always allow"))
      other = command("answer", c.agent, %{"request_id" => "q2", "text" => "hi"})
      assert [{_, "refused", "not_found"}] = give(c.lead, other)
      assert refuse(c.lead, %{answer(c.agent, "allow") | "target" => %{"role" => "tester"}}) == "invalid"
      send_events(c.socket, [event(c.agent, "input_closed", %{"request_id" => "q1", "reason" => "timed out"})])
      assert [{_, "refused", "not_found"}] = give(c.lead, answer(c.agent, "allow"))
    end

    test "a question id can't be used twice", c do
      again = event(c.agent, "needs_input", %{"request_id" => "q1", "kind" => "question", "prompt" => "?"})
      assert %{rejected: [%{error: "id_reused"}]} = send_events(c.socket, [again])
    end
  end
end
