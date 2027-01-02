defmodule Polyglot.Gateway.AgentRouter do
  @moduledoc """
  Sessions, people and connector keys, under `/apps/:app_id/agents`.

  The app's own backend uses its API key and may do everything. People use their token, and their
  role decides.
  """
  use Plug.Router

  alias Polyglot.{Auth, Sessions}

  plug :match
  plug :dispatch

  get "/sessions" do
    allow(conn, "viewer", fn app_id ->
      {200, %{sessions: Enum.map(Sessions.list_sessions(app_id), &session/1)}}
    end)
  end

  post "/sessions" do
    allow(conn, "operator", fn app_id ->
      with {:ok, session} <- Sessions.create_session(app_id, conn.body_params["name"]),
           do: {201, session(session)}
    end)
  end

  delete "/sessions/:id" do
    allow(conn, "owner", &Sessions.delete_session(&1, id))
  end

  get "/sessions/:id/watch-links" do
    allow(conn, "owner", fn app_id ->
      with {:ok, links} <- Sessions.list_watch_links(app_id, id),
           do: {200, %{links: Enum.map(links, &link/1)}}
    end)
  end

  # The token is shown once, here. Whoever has it can watch this session
  post "/sessions/:id/watch-links" do
    allow(conn, "owner", fn app_id ->
      with {:ok, link} <- Sessions.create_watch_link(app_id, id, conn.body_params["expires_in"]),
           {:ok, token} <- Auth.generate_watch_token(link),
           do: {201, Map.put(link(link), :token, token)}
    end)
  end

  delete "/watch-links/:id" do
    allow(conn, "owner", &Sessions.revoke_watch_link(&1, id))
  end

  get "/members" do
    allow(conn, "owner", &{200, %{members: Sessions.list_members(&1)}})
  end

  put "/members/:user_id" do
    allow(conn, "owner", &Sessions.put_member(&1, user_id, conn.body_params["role"]))
  end

  delete "/members/:user_id" do
    allow(conn, "owner", &Sessions.remove_member(&1, user_id))
  end

  get "/connector-keys" do
    allow(conn, "owner", &{200, %{keys: Enum.map(Sessions.list_connector_keys(&1), fn k -> key(k) end)}})
  end

  # The key itself is shown once, here
  post "/connector-keys" do
    allow(conn, "owner", fn app_id ->
      with {:ok, key, raw} <- Sessions.create_connector_key(app_id, conn.body_params["name"]),
           do: {201, Map.put(key(key), :key, raw)}
    end)
  end

  delete "/connector-keys/:id" do
    allow(conn, "owner", &Sessions.revoke_connector_key(&1, id))
  end

  post "/connector-tokens" do
    app_id = conn.params["app_id"]

    with [raw] <- get_req_header(conn, "x-connector-key"),
         %{} = key <- Sessions.connector_by_raw_key(app_id, raw),
         {:ok, token} <- Auth.generate_connector_token(key.id, app_id) do
      json(conn, 200, %{token: token, expires_in: Auth.token_ttl()})
    else
      {:error, _} -> json(conn, 503, %{error: "unavailable"})
      _ -> json(conn, 401, %{error: "not_allowed"})
    end
  end

  match _ do
    json(conn, 404, %{error: "not_found"})
  end

  defp allow(conn, needed, fun) do
    app_id = conn.params["app_id"]

    case caller_role(conn, app_id) do
      {:ok, role} ->
        if Sessions.allows?(role, needed),
          do: respond(conn, fun.(app_id)),
          else: json(conn, 403, %{error: "not_allowed"})

      :error ->
        json(conn, 401, %{error: "not_allowed"})
    end
  end

  defp caller_role(conn, app_id) do
    case get_req_header(conn, "authorization") do
      ["Bearer " <> token] ->
        with {:ok, user_id} <- Auth.verify_token(token, app_id),
             do: {:ok, Sessions.role(app_id, user_id)},
             else: (_ -> :error)

      _ ->
        if Auth.verify_app_key(conn, app_id) == :ok, do: {:ok, "owner"}, else: :error
    end
  end

  defp respond(conn, {status, body}) when is_integer(status), do: json(conn, status, body)
  defp respond(conn, :ok), do: send_resp(conn, 204, "")
  defp respond(conn, {:error, "not_found"}), do: json(conn, 404, %{error: "not_found"})
  defp respond(conn, {:error, code}), do: json(conn, 400, %{error: code})

  defp session(s), do: %{id: s.id, name: s.name, created_at: s.inserted_at}
  defp link(l), do: %{id: l.id, expires_at: l.expires_at, created_at: l.inserted_at}
  defp key(k), do: %{id: k.id, name: k.name, created_at: k.inserted_at}

  defp json(conn, status, body) do
    conn |> put_resp_content_type("application/json") |> send_resp(status, Jason.encode!(body))
  end
end
