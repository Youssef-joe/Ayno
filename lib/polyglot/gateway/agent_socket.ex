defmodule Polyglot.Gateway.AgentSocket do
  @moduledoc "WebSocket for agent sessions, used by boards and connectors. Always needs a token."
  use Phoenix.Socket

  channel("session:*", Polyglot.Gateway.SessionChannel)

  def connect(%{"app_id" => app_id, "token" => token}, socket, _info) do
    case Polyglot.Auth.verify_claims(token, app_id) do
      {:ok, claims} ->
        kind = %{nil => :person, "connector" => :connector, "guest" => :guest}[claims["kind"]]
        {:ok, assign(socket, app_id: app_id, who: {kind, claims["sub"]}, exp: claims["exp"])}

      _ ->
        :error
    end
  end

  def connect(_, _, _), do: :error

  def id(socket), do: Polyglot.Sessions.socket_id(socket.assigns.app_id, socket.assigns.who)
end
