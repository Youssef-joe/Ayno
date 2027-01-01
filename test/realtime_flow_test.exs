defmodule Polyglot.RealtimeFlowTest do
  @moduledoc "End to end through the real endpoint. Needs Postgres and Redis."
  use ExUnit.Case, async: false

  import Phoenix.ChannelTest

  @endpoint Polyglot.Gateway.Endpoint

  setup do
    original = Application.get_env(:polyglot, :auth)
    Application.put_env(:polyglot, :auth, Keyword.put(original, :allow_dev_auth, false))
    on_exit(fn -> Application.put_env(:polyglot, :auth, original) end)

    suffix = :rand.uniform(1_000_000_000_000)
    %{app: "app-#{suffix}", other_app: "other-#{suffix}"}
  end

  defp request(method, app, path, body \\ nil, headers \\ nil) do
    headers = headers || [{"x-api-key", "valid_key_#{app}"}]
    conn = Plug.Test.conn(method, "/apps/#{app}#{path}", body && Jason.encode!(body))

    [{"content-type", "application/json"} | headers]
    |> Enum.reduce(conn, fn {k, v}, conn -> Plug.Conn.put_req_header(conn, k, v) end)
    |> @endpoint.call(@endpoint.init([]))
  end

  defp token(app, user) do
    conn = request(:post, app, "/tokens", %{user_id: user})
    assert conn.status == 200
    Jason.decode!(conn.resp_body)["token"]
  end

  test "connect, join, publish, receive", %{app: app} do
    params = %{"app_id" => app, "token" => token(app, "user-1")}
    assert {:ok, socket} = connect(Polyglot.Gateway.Socket, params)
    assert {:ok, _, _} = subscribe_and_join(socket, "room:lobby", %{})

    body = %{type: "message", data: %{text: "hi"}}
    assert request(:post, app, "/channels/room:lobby/publish", body).status == 200
    assert_push "event", %{type: "message", data: %{"text" => "hi"}}
  end

  test "another app's events never arrive", %{app: app, other_app: other} do
    params = %{"app_id" => app, "token" => token(app, "user-1")}
    {:ok, socket} = connect(Polyglot.Gateway.Socket, params)
    {:ok, _, _} = subscribe_and_join(socket, "room:lobby", %{})

    body = %{type: "message", data: %{text: "secret"}}
    assert request(:post, other, "/channels/room:lobby/publish", body).status == 200
    refute_push "event", _
  end

  test "history is private to its app and needs a key", %{app: app, other_app: other} do
    body = %{type: "message", data: %{text: "secret"}}
    request(:post, app, "/channels/room:lobby/publish", body)

    own = request(:get, app, "/channels/room:lobby/history")
    assert %{"count" => 1} = Jason.decode!(own.resp_body)

    foreign = request(:get, other, "/channels/room:lobby/history")
    assert %{"count" => 0} = Jason.decode!(foreign.resp_body)

    assert request(:get, app, "/channels/room:lobby/history", nil, []).status == 401
  end

  test "malformed JSON gets a JSON 400", %{app: app} do
    conn =
      Plug.Test.conn(:post, "/apps/#{app}/channels/room:lobby/publish", "{oops")
      |> Plug.Conn.put_req_header("content-type", "application/json")

    assert_raise Plug.Parsers.ParseError, fn -> @endpoint.call(conn, @endpoint.init([])) end
    assert_received {_, {400, _headers, body}}
    assert Jason.decode!(body) == %{"error" => "Bad Request"}
  end

  test "missing, unsigned, tampered and cross-app tokens are refused",
       %{app: app, other_app: other} do
    [header, claims, _signature] = String.split(token(app, "user-1"), ".")
    exp = System.system_time(:second) + 600
    unsigned = Base.url_encode64(Jason.encode!(%{sub: "user-1", app_id: app, exp: exp}))

    for bad <- [
          "valid_token_alice",
          "dev.#{unsigned}.sig",
          "#{header}.#{claims}.AAAA",
          token(other, "user-1")
        ] do
      assert :error = connect(Polyglot.Gateway.Socket, %{"app_id" => app, "token" => bad})
    end

    assert :error = connect(Polyglot.Gateway.Socket, %{"app_id" => app})
  end
end
