defmodule Polyglot.WatchLinksTest do
  @moduledoc "Links for watching one session. Needs Postgres and Redis."
  use Polyglot.SessionCase, async: false

  setup c do
    {:ok, link} = Sessions.create_watch_link(c.app, c.id, 3600)
    {:ok, token} = Auth.generate_watch_token(link)
    Map.merge(c, %{link: link, token: token})
  end

  defp guest(c, id \\ nil) do
    {:ok, socket} = connect(AgentSocket, %{"app_id" => c.app, "token" => c.token})
    subscribe_and_join(socket, "session:#{id || c.id}", %{"v" => 1, "after" => 0})
  end

  defp http(method, app, path, headers, body \\ nil) do
    conn = Plug.Test.conn(method, "/apps/#{app}/agents#{path}", body && Jason.encode!(body))

    conn =
      Enum.reduce([{"content-type", "application/json"} | headers], conn, fn {k, v}, conn -> Plug.Conn.put_req_header(conn, k, v) end)
      |> @endpoint.call(@endpoint.init([]))

    {conn.status, if(conn.resp_body == "", do: nil, else: Jason.decode!(conn.resp_body))}
  end

  defp bearer(app, user) do
    {:ok, token} = Auth.generate_token(user, app)
    [{"authorization", "Bearer #{token}"}]
  end

  test "a guest sees the session live, and people see a number, not a name", c do
    socket = connector(c.app, c.id, c.key)
    agent = register(socket)
    {:ok, %{people: ["lead"], guests: 0}, _} = watch(c.app, c.id, "lead")

    {:ok, page, _} = guest(c)
    assert %{head: 1, agents: [%{id: ^agent}], people: ["lead"], guests: 1, you: %{role: "viewer", guest: true}} = page
    assert page.you.until == c.link.expires_at
    assert_push "people", %{people: ["lead"], guests: 1}

    send_events(socket, [step(agent)])
    for _ <- 1..2, do: assert_push("entry", %{seq: 2, type: "step"}, 1000)
  end

  test "a guest can't send, renew or report, and leaves nothing in the log", c do
    agent = register(connector(c.app, c.id, c.key))
    {:ok, _, guest} = guest(c)

    command = %{"id" => Ecto.UUID.generate(), "type" => "stop", "target" => %{"agents" => [agent]}, "data" => %{}}
    for {name, body} <- [{"command", command}, {"renew", %{}}] do
      ref = push(guest, name, body)
      assert_reply ref, :error, %{error: "not_allowed"}
    end

    for {name, body} <- [{"events", %{"events" => [step(agent)]}}, {"heartbeat", %{"agents" => [agent]}}, {"report", %{}}] do
      ref = push(guest, name, body)
      assert_reply ref, :error, %{error: "invalid"}
    end

    assert log(c.app, c.id).head == 1
  end

  test "the link opens nothing else", c do
    {:ok, other} = Sessions.create_session(c.app, "Another one")
    assert {:error, %{error: "not_allowed"}} = guest(c, other.id)
    assert :error = connect(AgentSocket, %{"app_id" => "other", "token" => c.token})
    assert :error = connect(Polyglot.Gateway.Socket, %{"app_id" => c.app, "token" => c.token})
    headers = [{"authorization", "Bearer #{c.token}"}]
    for path <- ["/sessions", "/members", "/connector-keys", "/sessions/#{c.id}/watch-links"], do: assert({401, _} = http(:get, c.app, path, headers))
  end

  test "turning a link off closes its guests and nobody else", c do
    {:ok, _, guest} = guest(c)
    assert guest.id == Sessions.socket_id(c.app, {:guest, c.link.id})
    @endpoint.subscribe(guest.id)
    ref = push(guest, "catch_up", %{"after" => 0})
    assert_reply ref, :ok, _

    assert {204, _} = http(:delete, c.app, "/watch-links/#{c.link.id}", bearer(c.app, "owner"))
    assert_receive %Phoenix.Socket.Broadcast{event: "disconnect"}
    ref = push(guest, "catch_up", %{"after" => 0})
    assert_reply ref, :error, %{error: "not_allowed"}
    assert {:error, %{error: "not_allowed"}} = guest(c)
    assert {:ok, _, _} = watch(c.app, c.id, "viewer")
  end

  test "a link ends by itself, also for someone who is watching", c do
    {:ok, _, guest} = guest(c)
    exp = System.system_time(:second)
    :sys.replace_state(guest.channel_pid, &%{&1 | assigns: %{&1.assigns | exp: exp}})
    send(guest.channel_pid, {:expired, exp})
    assert_push "closing", %{error: "token_expired"}

    Repo.update!(Ecto.Changeset.change(c.link, expires_at: DateTime.add(DateTime.utc_now(:second), -1)))
    assert {:error, %{error: "not_allowed"}} = guest(c)
    {:ok, old} = Auth.generate_watch_token(%{c.link | expires_at: DateTime.add(DateTime.utc_now(:second), -1)})
    assert :error = connect(AgentSocket, %{"app_id" => c.app, "token" => old})
    assert {:ok, []} = Sessions.list_watch_links(c.app, c.id)
  end

  test "only owners make, see and turn off links", c do
    path = "/sessions/#{c.id}/watch-links"

    for user <- ~w(lead viewer) do
      assert {403, _} = http(:post, c.app, path, bearer(c.app, user), %{expires_in: 3600})
      assert {403, _} = http(:get, c.app, path, bearer(c.app, user))
      assert {403, _} = http(:delete, c.app, "/watch-links/#{c.link.id}", bearer(c.app, user))
    end

    owner = bearer(c.app, "owner")
    assert {201, %{"id" => id, "token" => token, "expires_at" => _}} = http(:post, c.app, path, owner, %{expires_in: 60})
    assert {:ok, _, _} = guest(%{c | token: token})
    assert {200, %{"links" => [_, %{"id" => ^id} = listed]}} = http(:get, c.app, path, owner)
    refute listed["token"]

    for bad <- [59, 7 * 24 * 3600 + 1, "3600", nil, 90.5], do: assert({400, _} = http(:post, c.app, path, owner, %{expires_in: bad}))
    assert {404, _} = http(:post, c.app, "/sessions/#{Ecto.UUID.generate()}/watch-links", owner, %{expires_in: 60})
    assert {404, _} = http(:delete, "#{c.app}-other", "/watch-links/#{id}", [{"x-api-key", "valid_key_#{c.app}-other"}])
  end

  test "a session takes 200 guests, and still lets its own people in", c do
    {:ok, _, _} = guest(c)
    pid = self()
    :sys.replace_state(server(c.id), fn state ->
      %{state | watchers: Enum.reduce(2..200, state.watchers, fn _, all -> Map.put(all, make_ref(), {pid, :guest}) end)}
    end)

    assert {:error, %{error: "full"}} = guest(c)
    assert {:ok, %{guests: 200}, _} = watch(c.app, c.id, "lead")
  end
end
