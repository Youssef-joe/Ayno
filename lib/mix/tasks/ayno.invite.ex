defmodule Mix.Tasks.Ayno.Invite do
  @shortdoc "Gives someone a role and prints a link that signs them in to the board"
  @moduledoc """
      mix ayno.invite lead operator

  Roles: viewer, operator, owner. The server must be running. The link works for one hour and signs
  in whoever opens it, so send it privately.

  Uses `AYNO_URL`, `AYNO_APP` and `AYNO_API_KEY`; without them, the local demo app.
  """
  use Mix.Task

  @impl true
  def run([user, role]) when role in ~w(viewer operator owner) do
    {:ok, _} = Application.ensure_all_started([:inets, :ssl, :jason])
    url = System.get_env("AYNO_URL", "http://localhost:4000") |> String.trim_trailing("/")
    app = System.get_env("AYNO_APP", "demo-app")
    base = "#{url}/apps/#{encode(app)}"

    call(:put, "#{base}/agents/members/#{encode(user)}", %{role: role})
    %{"token" => token} = call(:post, "#{base}/tokens", %{user_id: user})

    Mix.shell().info("#{url}/board##{URI.encode_query(app: app, token: token)}")
  end

  def run(_), do: Mix.raise("Usage: mix ayno.invite <user id> <viewer|operator|owner>")

  defp call(method, url, body) do
    key = System.get_env("AYNO_API_KEY", "demo-app-local-key")
    headers = [{~c"x-api-key", String.to_charlist(key)}]
    request = {String.to_charlist(url), headers, ~c"application/json", Jason.encode!(body)}

    case :httpc.request(method, request, [timeout: 10_000], body_format: :binary) do
      {:ok, {{_, status, _}, _, reply}} when status in 200..299 ->
        with {:ok, json} <- Jason.decode(reply), do: json

      {:ok, {{_, status, _}, _, _}} ->
        Mix.raise("The server answered #{status}. Are AYNO_APP and AYNO_API_KEY right?")

      {:error, _} ->
        Mix.raise("Can't reach the server. Is it running, and is AYNO_URL right?")
    end
  end

  defp encode(text), do: URI.encode(text, &URI.char_unreserved?/1)
end
