defmodule Polyglot.Sessions.Server do
  @moduledoc """
  The one process that writes a session's log, so numbers have no gaps.

  Entries are stored before anyone sees them. Everything needed to carry on is in Postgres, so
  this process can crash at any point: clients notice, join again and catch up.
  """
  use GenServer, restart: :temporary
  import Ecto.Query
  require Logger

  alias Polyglot.Repo
  alias Polyglot.Sessions.{Agent, Entry, Event}

  @max_agents 200
  @rate_per_second 20
  @burst 100

  def start_link(session_id),
    do: GenServer.start_link(__MODULE__, session_id, name: via(session_id))

  def via(session_id), do: {:via, Registry, {Polyglot.Sessions.Registry, session_id}}

  @impl true
  def init(session_id) do
    state = %{
      id: session_id,
      head: 0,
      agents: %{},
      # Postgres may be ahead of us: after a start, or a write whose outcome we never learned
      stale: true,
      watchers: %{},
      connectors: %{},
      # agent id => {connector ref, last sign of life in ms}
      holders: %{},
      buckets: %{}
    }

    {:ok, state, {:continue, :load}}
  end

  @impl true
  def handle_continue(:load, state) do
    schedule_check()

    case refresh(state) do
      {:ok, state} -> {:noreply, check_online(state)}
      {:error, _} -> {:stop, {:shutdown, :unavailable}, state}
    end
  end

  @impl true
  def handle_call({:watch, pid, person}, _from, state) do
    state = put_in(state.watchers[Process.monitor(pid)], {pid, person})
    broadcast(state, "people", %{people: people(state)})
    {:reply, {:ok, self(), snapshot(state)}, state}
  end

  def handle_call(:snapshot, _from, state), do: {:reply, {:ok, snapshot(state)}, state}

  def handle_call({:connect, pid, key}, _from, state) do
    connector = %{pid: pid, id: key.id, by: %{kind: "connector", id: key.id, name: key.name}}
    {:reply, {:ok, self()}, put_in(state.connectors[Process.monitor(pid)], connector)}
  end

  def handle_call({:events, pid, events}, _from, state) do
    with {ref, connector} <- find_connector(state, pid),
         {:ok, state} <- refresh(state) do
      plan = %{state: state, entries: [], accepted: [], rejected: [], retry_after_ms: 0}
      plan = Map.put(plan, :known, known_ids(state, events))
      plan = Enum.reduce(events, plan, &plan_event(&1, &2, ref, connector))

      case commit(state, plan.state, plan.entries) do
        {:ok, state} ->
          reply = %{accepted: Enum.reverse(plan.accepted), rejected: Enum.reverse(plan.rejected)}

          reply =
            if plan.retry_after_ms > 0,
              do: Map.put(reply, :retry_after_ms, plan.retry_after_ms),
              else: reply

          {:reply, {:ok, reply}, state}

        {:error, state} ->
          {:reply, {:error, "unavailable"}, state}
      end
    else
      nil -> {:reply, {:error, "not_allowed"}, state}
      {:error, state} -> {:reply, {:error, "unavailable"}, state}
    end
  rescue
    error in [DBConnection.ConnectionError, Postgrex.Error] ->
      {:reply, {:error, "unavailable"}, db_failed(state, error)}
  end

  def handle_call({:heartbeat, pid, agent_ids}, _from, state) do
    with {ref, connector} <- find_connector(state, pid), {:ok, state} <- refresh(state) do
      own = for id <- agent_ids, agent = state.agents[id], own_live?(agent, connector), do: id
      next = Enum.reduce(own, state, &seen(&2, &1, ref))
      entries = for id <- own, not state.agents[id].online, do: server_entry("agent_online", id)

      case commit(state, next, entries) do
        {:ok, state} ->
          broadcast(state, "seen", %{agents: own, at: DateTime.utc_now()})
          {:reply, {:ok, %{agents: own}}, state}

        {:error, state} ->
          {:reply, {:error, "unavailable"}, state}
      end
    else
      nil -> {:reply, {:error, "not_allowed"}, state}
      {:error, state} -> {:reply, {:error, "unavailable"}, state}
    end
  end

  @impl true
  def handle_info({:DOWN, ref, :process, _, _}, state) do
    if state.watchers[ref] do
      state = %{state | watchers: Map.delete(state.watchers, ref)}
      broadcast(state, "people", %{people: people(state)})
      {:noreply, state}
    else
      {:noreply, check_online(%{state | connectors: Map.delete(state.connectors, ref)})}
    end
  end

  def handle_info(:check_online, state) do
    schedule_check()
    {:noreply, check_online(state)}
  end

  # Planning: works out what a batch changes, without changing anything yet

  defp plan_event(raw, plan, ref, connector) do
    with {:ok, event} <- Event.parse(raw),
         {:new, true} <- {:new, not MapSet.member?(plan.known, event.id)},
         agent = plan.state.agents[event.agent],
         :ok <- owned(agent, connector),
         :ok <- room(agent, plan.state),
         {:ok, changed} <- Event.apply_to(agent, event),
         {:ok, buckets} <- take(plan.state.buckets, event.agent) do
      changed = %{changed | session_id: plan.state.id, connector_id: connector.id}
      agents = Map.put(plan.state.agents, event.agent, changed)
      state = seen(%{plan.state | agents: agents, buckets: buckets}, event.agent, ref)
      entry = Map.merge(event, %{by: connector.by})

      back =
        if agent && not agent.online, do: [server_entry("agent_online", event.agent)], else: []

      %{
        plan
        | state: state,
          entries: [entry | back] ++ plan.entries,
          accepted: [event.id | plan.accepted],
          known: MapSet.put(plan.known, event.id)
      }
    else
      # Already stored: confirm it again, so the connector can forget it
      {:new, false} ->
        %{plan | accepted: [String.downcase(raw["id"]) | plan.accepted]}

      {:slow_down, ms} ->
        plan = %{plan | retry_after_ms: max(plan.retry_after_ms, ms)}
        reject(plan, raw, "slow_down", "too many events from this agent")

      {:error, code, message} ->
        reject(plan, raw, code, message)
    end
  end

  defp reject(plan, raw, code, message) do
    id = if is_map(raw), do: raw["id"]
    %{plan | rejected: [%{id: id, error: code, message: message} | plan.rejected]}
  end

  defp known_ids(state, events) do
    ids =
      for %{"id" => id} <- events, is_binary(id), byte_size(id) == 36,
          {:ok, id} <- [Ecto.UUID.cast(id)], do: id

    from(e in Entry, where: e.session_id == ^state.id and e.id in ^ids, select: e.id)
    |> Repo.all()
    |> MapSet.new()
  end

  defp owned(nil, _), do: :ok
  defp owned(%{connector_id: id}, %{id: id}), do: :ok
  defp owned(_, _), do: {:error, "not_allowed", "this agent belongs to another connector"}

  defp own_live?(agent, connector), do: agent.connector_id == connector.id and not agent.ended

  defp room(nil, state) do
    if Enum.count(state.agents, fn {_, agent} -> not agent.ended end) < @max_agents,
      do: :ok,
      else: {:error, "too_many_agents", "a session can hold #{@max_agents} live agents"}
  end

  defp room(_, _), do: :ok

  defp take(buckets, agent_id) do
    now = System.monotonic_time(:millisecond)
    {tokens, at} = Map.get(buckets, agent_id, {@burst, now})
    tokens = min(@burst, tokens + (now - at) * @rate_per_second / 1000)

    if tokens >= 1,
      do: {:ok, Map.put(buckets, agent_id, {tokens - 1, now})},
      else: {:slow_down, ceil((1 - tokens) * 1000 / @rate_per_second)}
  end

  # Signs of life

  defp seen(state, agent_id, ref) do
    holders = Map.put(state.holders, agent_id, {ref, System.monotonic_time(:millisecond)})

    update_in(state.agents[agent_id], fn agent ->
      %{agent | online: not agent.ended, last_seen: DateTime.utc_now()}
    end)
    |> Map.put(:holders, holders)
  end

  # Runs after a connector leaves and on a timer, so a failed write is simply tried again
  defp check_online(state) do
    oldest = System.monotonic_time(:millisecond) - heartbeat_timeout()

    with {:ok, state} <- refresh(state) do
      gone =
        for {id, %{online: true}} <- state.agents,
            not alive?(state, state.holders[id], oldest),
            do: id

      next = Enum.reduce(gone, state, &put_in(&2.agents[&1].online, false))
      {_, state} = commit(state, next, Enum.map(gone, &server_entry("agent_offline", &1)))
      state
    else
      {:error, state} -> state
    end
  end

  defp alive?(_, nil, _), do: false
  defp alive?(state, {ref, at}, oldest), do: is_map_key(state.connectors, ref) and at >= oldest

  # Storage

  # `entries` is newest first. On failure the old state is kept, marked stale.
  defp commit(_old, next, []), do: {:ok, next}

  defp commit(old, next, entries) do
    now = DateTime.utc_now()

    entries =
      entries
      |> Enum.reverse()
      |> Enum.with_index(old.head + 1)
      |> Enum.map(fn {entry, seq} ->
        struct!(Entry, Map.merge(entry, %{session_id: old.id, seq: seq, at: now}))
      end)

    agents = for {id, agent} <- next.agents, agent != old.agents[id], do: agent

    {:ok, _} =
      Repo.transaction(fn ->
        Repo.insert_all(Entry, Enum.map(entries, &row/1))

        Repo.insert_all(Agent, Enum.map(agents, &row/1),
          on_conflict: {:replace_all_except, [:session_id, :id]},
          conflict_target: [:session_id, :id]
        )
      end)

    Enum.each(entries, &broadcast(next, "entry", &1))
    {:ok, %{next | head: old.head + length(entries)}}
  rescue
    error in [DBConnection.ConnectionError, Postgrex.Error] -> {:error, db_failed(old, error)}
  end

  # A write can succeed even though we saw an error. Read back what is really there first.
  defp refresh(%{stale: false} = state), do: {:ok, state}

  defp refresh(state) do
    agents = Repo.all(from a in Agent, where: a.session_id == ^state.id)
    missed = from e in Entry, where: e.session_id == ^state.id and e.seq > ^state.head

    head =
      if map_size(state.watchers) == 0 do
        Repo.aggregate(missed, :max, :seq) || state.head
      else
        entries = Repo.all(from e in missed, order_by: e.seq)
        Enum.each(entries, &broadcast(state, "entry", &1))
        if entries == [], do: state.head, else: List.last(entries).seq
      end

    {:ok, %{state | agents: Map.new(agents, &{&1.id, clean(&1)}), head: head, stale: false}}
  rescue
    error in [DBConnection.ConnectionError, Postgrex.Error] -> {:error, db_failed(state, error)}
  end

  defp db_failed(state, error) do
    Logger.error("Session #{state.id} could not reach Postgres: #{Exception.message(error)}")
    %{state | stale: true}
  end

  defp row(struct), do: struct |> Map.from_struct() |> Map.delete(:__meta__)
  defp clean(agent), do: struct!(Agent, row(agent))

  # Output

  defp server_entry(type, agent_id),
    do: %{id: Ecto.UUID.generate(), agent: agent_id, type: type, data: %{}, by: %{kind: "server"}}

  defp snapshot(state),
    do: %{head: state.head, agents: Map.values(state.agents), people: people(state)}

  defp people(state),
    do: state.watchers |> Map.values() |> Enum.map(fn {_, p} -> p end) |> Enum.uniq() |> Enum.sort()

  # Sent straight to the clients that joined, so nothing published elsewhere can pose as an entry
  defp broadcast(state, name, payload) do
    for {_, {pid, _}} <- state.watchers, do: send(pid, {:session, name, payload})
    :ok
  end

  defp find_connector(state, pid), do: Enum.find(state.connectors, fn {_, c} -> c.pid == pid end)

  defp schedule_check, do: Process.send_after(self(), :check_online, div(heartbeat_timeout(), 6))

  defp heartbeat_timeout,
    do: Application.get_env(:polyglot, :sessions, [])[:heartbeat_timeout_ms] || 30_000
end
