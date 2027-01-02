defmodule Polyglot.Sessions do
  @moduledoc """
  Live sessions in which people watch and steer AI agents. See docs/protocol.md.
  """
  import Ecto.Query

  alias Polyglot.Operational.{APIKey, UserRecord}
  alias Polyglot.Repo
  alias Polyglot.Sessions.{ConnectorKey, Entry, Server, Session, WatchLink}

  @page 500
  # Strongest first
  @roles ~w(owner operator viewer)

  # Sessions

  def create_session(app_id, name) do
    with {:ok, name} <- label(name), do: {:ok, Repo.insert!(%Session{app_id: app_id, name: name})}
  end

  def list_sessions(app_id),
    do: Repo.all(from s in Session, where: s.app_id == ^app_id, order_by: [desc: s.inserted_at])

  def delete_session(app_id, id) do
    with {:ok, session} <- fetch(Session, app_id, id) do
      Repo.delete!(session, allow_stale: true)

      with [{pid, _}] <- Registry.lookup(Polyglot.Sessions.Registry, session.id),
           do: DynamicSupervisor.terminate_child(Polyglot.Sessions.Supervisor, pid)

      :ok
    end
  end

  # People. Roles live in the existing user records, next to any roles the app uses itself.

  def role(app_id, user_id) do
    query = from u in UserRecord, where: u.app_id == ^app_id and u.user_id == ^user_id

    case Repo.one(query) do
      %{status: "active", roles: roles} -> Enum.find(@roles, &(&1 in roles))
      _ -> nil
    end
  end

  @doc "Whether `role` includes everything `needed` may do."
  def allows?(nil, _), do: false
  def allows?(role, needed), do: rank(role) <= rank(needed)
  defp rank(role), do: Enum.find_index(@roles, &(&1 == role))

  def list_members(app_id) do
    users = Repo.all(from u in UserRecord, where: u.app_id == ^app_id, order_by: u.user_id)
    for u <- users, role = Enum.find(@roles, &(&1 in u.roles)), do: %{user_id: u.user_id, role: role}
  end

  def put_member(app_id, user_id, role) when role in @roles do
    now = DateTime.utc_now(:second)
    row = %{app_id: app_id, user_id: user_id, roles: [role], inserted_at: now, updated_at: now}

    Repo.insert_all(UserRecord, [Map.put(row, :id, Ecto.UUID.generate())],
      on_conflict: set_roles([role]),
      conflict_target: [:app_id, :user_id]
    )

    :ok
  end

  def put_member(_, _, _), do: {:error, "invalid"}

  def remove_member(app_id, user_id) do
    query = from u in set_roles([]), where: u.app_id == ^app_id and u.user_id == ^user_id
    Repo.update_all(query, [])
    disconnect(app_id, {:person, user_id})
    :ok
  end

  defp set_roles(roles) do
    from u in UserRecord,
      update: [
        set: [
          roles:
            fragment(
              "array(select r from unnest(?) r where r <> all(?)) || ?",
              u.roles,
              ^@roles,
              ^roles
            )
        ]
      ]
  end

  # Connector keys

  def create_connector_key(app_id, name) do
    with {:ok, name} <- label(name) do
      raw = "ayno_ck_" <> Base.url_encode64(:crypto.strong_rand_bytes(32), padding: false)
      hash = APIKey.hash_raw_key(raw)
      {:ok, Repo.insert!(%ConnectorKey{app_id: app_id, name: name, key_hash: hash}), raw}
    end
  end

  def list_connector_keys(app_id) do
    Repo.all(
      from k in ConnectorKey,
        where: k.app_id == ^app_id and is_nil(k.revoked_at),
        order_by: k.inserted_at
    )
  end

  def revoke_connector_key(app_id, id) do
    with {:ok, key} <- fetch(ConnectorKey, app_id, id) do
      Repo.update!(Ecto.Changeset.change(key, revoked_at: DateTime.utc_now()))
      disconnect(app_id, {:connector, key.id})
      :ok
    end
  end

  def connector_by_raw_key(app_id, raw) do
    hash = APIKey.hash_raw_key(raw)
    active_key(from k in ConnectorKey, where: k.app_id == ^app_id and k.key_hash == ^hash)
  end

  def connector_by_id(app_id, id),
    do: active_key(from k in ConnectorKey, where: k.app_id == ^app_id and k.id == ^id)

  defp active_key(query), do: Repo.one(from k in query, where: is_nil(k.revoked_at))

  # Watch-only links. Whoever has one sees everything in its session and can't send anything.

  @link_seconds 60..(7 * 24 * 3600)

  def create_watch_link(app_id, session_id, seconds) when seconds in @link_seconds do
    with {:ok, session} <- fetch(Session, app_id, session_id) do
      expires_at = DateTime.add(DateTime.utc_now(:second), seconds)
      {:ok, Repo.insert!(%WatchLink{app_id: app_id, session_id: session.id, expires_at: expires_at})}
    end
  end

  def create_watch_link(_, _, _), do: {:error, "invalid"}

  def list_watch_links(app_id, session_id) do
    with {:ok, session} <- fetch(Session, app_id, session_id),
         do: {:ok, Repo.all(from l in working_links(), where: l.session_id == ^session.id, order_by: l.inserted_at)}
  end

  def revoke_watch_link(app_id, id) do
    with {:ok, link} <- fetch(WatchLink, app_id, id) do
      Repo.update!(Ecto.Changeset.change(link, revoked_at: DateTime.utc_now()))
      disconnect(app_id, {:guest, link.id})
      :ok
    end
  end

  @doc "Whether this link still opens this session."
  def watch_link?(app_id, id, session_id) do
    with {:ok, id} <- Ecto.UUID.cast(id), {:ok, session_id} <- Ecto.UUID.cast(session_id) do
      Repo.exists?(from l in working_links(), where: l.id == ^id and l.app_id == ^app_id and l.session_id == ^session_id)
    else
      _ -> false
    end
  end

  defp working_links,
    do: from(l in WatchLink, where: is_nil(l.revoked_at) and l.expires_at > ^DateTime.utc_now())

  # Live

  @doc "`who` is a user id, or `:guest` for someone with a watch-only link."
  def watch(app_id, id, pid, who), do: call(app_id, id, {:watch, pid, who})
  def connect(app_id, id, pid, key), do: call(app_id, id, {:connect, pid, key})
  def snapshot(server), do: safe_call(server, :snapshot)
  def push_events(server, pid, events), do: safe_call(server, {:events, pid, events})
  def command(server, app_id, user_id, raw) do
    allowed = allows?(role(app_id, user_id), "operator")
    safe_call(server, {if(allowed, do: :command, else: :refused_command), user_id, raw})
  end

  @doc "A connector tells how a command is going for one of its agents."
  def report(server, pid, %{"command" => command, "agent" => agent, "state" => state} = raw)
      when state in ~w(received applied refused unknown) do
    reason = if is_binary(raw["reason"]), do: raw["reason"] |> String.replace(<<0>>, "") |> String.slice(0, 500)

    with {:ok, command} <- Ecto.UUID.cast(command), {:ok, agent} <- Ecto.UUID.cast(agent) do
      safe_call(server, {:report, pid, command, agent, state, reason})
    else
      _ -> {:error, "invalid"}
    end
  end

  def report(_, _, _), do: {:error, "invalid"}

  def heartbeat(server, pid, agent_ids), do: safe_call(server, {:heartbeat, pid, agent_ids})

  @doc "Entries after `after_seq` up to `head`, and whether there are more."
  def page(session_id, after_seq, head) do
    entries =
      Repo.all(
        from e in Entry,
          where: e.session_id == ^session_id and e.seq > ^after_seq and e.seq <= ^head,
          order_by: e.seq,
          limit: @page
      )

    {entries, entries != [] and List.last(entries).seq < head}
  end

  @doc "The socket id used to close every connection of a person or connector."
  def socket_id(app_id, {kind, id}), do: "agents:#{kind}:#{app_id}:#{id}"

  defp disconnect(app_id, who),
    do: Polyglot.Gateway.Endpoint.broadcast(socket_id(app_id, who), "disconnect", %{})

  defp call(app_id, id, message) do
    with {:ok, session} <- fetch(Session, app_id, id) do
      case DynamicSupervisor.start_child(Polyglot.Sessions.Supervisor, {Server, session.id}) do
        {:ok, pid} -> safe_call(pid, message)
        {:error, {:already_started, pid}} -> safe_call(pid, message)
        _ -> {:error, "unavailable"}
      end
    end
  end

  # Every request is safe to repeat, so a crash or timeout only means "try again"
  defp safe_call(server, message) do
    GenServer.call(server, message)
  catch
    :exit, _ -> {:error, "unavailable"}
  end

  defp fetch(schema, app_id, id) do
    with {:ok, id} <- Ecto.UUID.cast(id),
         %{} = record <- Repo.get_by(schema, id: id, app_id: app_id) do
      {:ok, record}
    else
      _ -> {:error, "not_found"}
    end
  end

  defp label(name) do
    name = if is_binary(name), do: String.trim(name), else: ""

    if name != "" and String.length(name) <= 64 and not String.contains?(name, <<0>>),
      do: {:ok, name},
      else: {:error, "invalid"}
  end
end
