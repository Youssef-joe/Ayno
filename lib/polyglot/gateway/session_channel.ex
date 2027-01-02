defmodule Polyglot.Gateway.SessionChannel do
  @moduledoc "One person, guest or connector in one session. The messages are described in docs/protocol.md."
  use Phoenix.Channel

  alias Polyglot.{Auth, Sessions}

  @version 1
  @max_batch 100

  def join("session:" <> id, %{"v" => @version} = params, socket) do
    if expires_in(socket) > 0,
      do: join_as(socket.assigns.who, id, params, socket),
      else: error("token_expired", "connect again with a new token")
  end

  def join(_, _, _) do
    {:error, reason} = error("unsupported_version", "this server speaks version #{@version}")
    {:error, Map.put(reason, :supported, [@version])}
  end

  defp join_as({:connector, key_id}, id, _params, socket) do
    app_id = socket.assigns.app_id

    with %{} = key <- Sessions.connector_by_id(app_id, key_id),
         {:ok, server, deliveries} <- Sessions.connect(app_id, id, self(), key) do
      {:ok, %{v: @version, deliveries: deliveries}, joined(socket, server, id)}
    else
      nil -> error("not_allowed", "this connector key was revoked")
      {:error, code} -> error(code)
    end
  end

  defp join_as({kind, name}, id, params, socket) do
    after_seq = Map.get(params, "after", 0)
    who = if kind == :guest, do: :guest, else: name

    with %{} = you <- you(socket, id),
         {:after, true} <- {:after, is_integer(after_seq) and after_seq >= 0},
         {:ok, server, snapshot} <- Sessions.watch(socket.assigns.app_id, id, self(), who) do
      {:ok, page(id, after_seq, snapshot, you), joined(socket, server, id)}
    else
      nil -> error("not_allowed", "you are not a member of this workspace, or the link was turned off")
      {:after, _} -> error("invalid", "after must be a number, 0 or higher")
      {:error, code} -> error(code)
    end
  end

  defp joined(socket, server, id) do
    Process.monitor(server)
    socket |> assign(server: server, session_id: id) |> expire_later()
  end

  # Who is asking and what they may do now, or nil if they may not watch
  defp you(%{assigns: %{who: {:person, user_id}, app_id: app_id}}, _session_id) do
    role = Sessions.role(app_id, user_id)
    if Sessions.allows?(role, "viewer"), do: %{id: user_id, role: role}
  end

  defp you(%{assigns: %{who: {:guest, link_id}, app_id: app_id, exp: exp}}, session_id) do
    if Sessions.watch_link?(app_id, link_id, session_id),
      do: %{id: "guest", role: "viewer", guest: true, until: DateTime.from_unix!(exp)}
  end

  # People and guests

  def handle_in("catch_up", %{"after" => after_seq}, %{assigns: %{who: {kind, _}, session_id: id}} = socket)
      when kind in [:person, :guest] and is_integer(after_seq) and after_seq >= 0 do
    reply =
      with %{} = you <- you(socket, id),
           {:ok, snapshot} <- Sessions.snapshot(socket.assigns.server) do
        {:ok, page(id, after_seq, snapshot, you)}
      else
        nil -> error("not_allowed")
        {:error, code} -> error(code)
      end

    {:reply, reply, socket}
  end

  def handle_in("command", raw, %{assigns: %{who: {:person, user_id}} = assigns} = socket) do
    {:reply, result(Sessions.command(assigns.server, assigns.app_id, user_id, raw)), socket}
  end

  # Not even logged: a guest has no name, and anyone could fill the log
  def handle_in(name, _, %{assigns: %{who: {:guest, _}}} = socket) when name in ~w(command renew),
    do: {:reply, error("not_allowed", "this link is for watching only"), socket}

  # Connectors

  def handle_in("report", raw, %{assigns: %{who: {:connector, _}}} = socket) do
    {:reply, result(Sessions.report(socket.assigns.server, self(), raw)), socket}
  end

  def handle_in("events", %{"events" => events}, %{assigns: %{who: {:connector, _}}} = socket)
      when is_list(events) do
    reply =
      if length(events) <= @max_batch,
        do: result(Sessions.push_events(socket.assigns.server, self(), events)),
        else: error("too_large", "a batch can hold up to #{@max_batch} events")

    {:reply, reply, socket}
  end

  def handle_in("heartbeat", %{"agents" => ids}, %{assigns: %{who: {:connector, _}}} = socket)
      when is_list(ids) do
    {:reply, result(Sessions.heartbeat(socket.assigns.server, self(), Enum.uniq(ids))), socket}
  end

  # Both

  def handle_in("renew", _, %{assigns: %{who: {kind, id}, app_id: app_id}} = socket) do
    issued =
      if kind == :person,
        do: Auth.generate_token(id, app_id),
        else: Auth.generate_connector_token(id, app_id)

    case issued do
      {:ok, token} ->
        socket = assign(socket, :exp, System.system_time(:second) + Auth.token_ttl())
        reply = %{token: token, expires_in: Auth.token_ttl()}
        {:reply, {:ok, reply}, expire_later(socket)}

      _ ->
        {:reply, error("unavailable"), socket}
    end
  end

  def handle_in(name, _, socket) when name in ~w(catch_up command events heartbeat report),
    do: {:reply, error("invalid", "wrong fields, or not for this kind of token"), socket}

  def handle_in(_, _, socket),
    do: {:reply, error("unsupported", "this server doesn't know that message"), socket}

  def handle_info({:session, name, payload}, socket) do
    push(socket, name, payload)
    {:noreply, socket}
  end

  # The client sees an error, joins again and catches up
  def handle_info({:DOWN, _, :process, pid, _}, %{assigns: %{server: pid}} = socket),
    do: {:stop, {:shutdown, :session_restarted}, socket}

  def handle_info({:expired, exp}, %{assigns: %{exp: exp}} = socket) do
    push(socket, "closing", %{error: "token_expired"})
    {:stop, {:shutdown, :token_expired}, socket}
  end

  def handle_info(_, socket), do: {:noreply, socket}

  defp expire_later(socket) do
    Process.send_after(self(), {:expired, socket.assigns.exp}, max(expires_in(socket), 0) * 1000)
    socket
  end

  defp expires_in(socket), do: socket.assigns.exp - System.system_time(:second)

  # `agents` is the state at `head`. Entries up to `head` are history.
  defp page(session_id, after_seq, snapshot, you) do
    {entries, more} = Sessions.page(session_id, after_seq, snapshot.head)
    Map.merge(snapshot, %{v: @version, entries: entries, more: more, you: you})
  end

  defp result({:ok, reply}), do: {:ok, reply}
  defp result({:error, code}), do: error(code)

  defp result({:error, code, extra}),
    do: {:error, Map.merge(%{error: code, message: code}, extra)}

  defp error(code, message \\ nil), do: {:error, %{error: code, message: message || code}}
end
