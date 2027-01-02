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
  alias Polyglot.Sessions.{Agent, Command, CommandRules, Delivery, Entry, Event}

  @max_agents 200
  # {per second, burst}
  @event_rate {20, 100}
  @command_rate {5, 5}
  # A link can spread. Without a limit, its guests could slow the session down for the people in it
  @max_guests 200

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
      buckets: %{},
      # Only commands and deliveries that can still change
      commands: %{},
      deliveries: %{},
      # {agent id, request id} => %{state: :open | :closed | :answered | {:answering, command id}, choices: list}
      questions: %{},
      # connector id => since when it is away, in ms
      away: %{}
    }

    {:ok, state, {:continue, :load}}
  end

  @impl true
  def handle_continue(:load, state) do
    schedule_check()

    case refresh(state) do
      {:ok, state} -> {:noreply, check(state)}
      {:error, _} -> {:stop, {:shutdown, :unavailable}, state}
    end
  end

  @impl true
  def handle_call({:watch, pid, who}, _from, state) do
    if who == :guest and guests(state) >= @max_guests do
      {:reply, {:error, "full"}, state}
    else
      state = put_in(state.watchers[Process.monitor(pid)], {pid, who})
      broadcast(state, "people", watching(state))
      {:reply, {:ok, self(), snapshot(state)}, state}
    end
  end

  def handle_call(:snapshot, _from, state), do: {:reply, {:ok, snapshot(state)}, state}

  def handle_call({:connect, pid, key}, _from, state) do
    connector = %{pid: pid, id: key.id, by: %{kind: "connector", id: key.id, name: key.name}}

    case refresh(state) do
      {:ok, state} ->
        state = put_in(state.connectors[Process.monitor(pid)], connector)
        {:reply, {:ok, self(), open_deliveries(state, key.id)}, state}

      {:error, state} ->
        {:reply, {:error, "unavailable"}, state}
    end
  end

  # Someone who may not send commands tried to
  def handle_call({:refused_command, user_id, raw}, _from, state) do
    with {:ok, state} <- refresh(state),
         {:ok, buckets} <- take(state.buckets, {:person, user_id}, @command_rate) do
      state = %{state | buckets: buckets}
      data = %{state: "refused", reason: "not_allowed"}

      data =
        case CommandRules.parse(raw) do
          {:ok, command} -> Map.merge(data, %{command: command.id, type: command.type})
          _ -> data
        end

      {_, state} = commit(state, state, [entry("command", nil, data, person(user_id))])
      {:reply, {:error, "not_allowed"}, state}
    else
      {:slow_down, ms} -> {:reply, {:error, "slow_down", %{retry_after_ms: ms}}, state}
      {:error, state} -> {:reply, {:error, "unavailable"}, state}
    end
  end

  def handle_call({:command, user_id, raw}, _from, state) do
    with {:ok, state} <- refresh(state),
         {:ok, buckets} <- take(state.buckets, {:person, user_id}, @command_rate),
         state = %{state | buckets: buckets},
         {:ok, command} <- CommandRules.parse(raw),
         command = %{command | by: person(user_id), session_id: state.id},
         {:new, nil} <- {:new, Repo.get_by(Command, session_id: state.id, id: command.id)},
         {:ok, chosen} <- CommandRules.choose(command.target, state.agents) do
      case accept(state, command, chosen) do
        {:ok, state, deliveries} -> {:reply, {:ok, receipt(command, deliveries)}, state}
        {:error, state} -> {:reply, {:error, "unavailable"}, state}
      end
    else
      {:new, stored} -> {:reply, repeated(state, stored, user_id, raw), state}
      :error -> {:reply, {:error, "not_found"}, state}
      {:slow_down, ms} -> {:reply, {:error, "slow_down", %{retry_after_ms: ms}}, state}
      {:error, code, message} -> {:reply, {:error, code, %{message: message}}, state}
      {:error, state} -> {:reply, {:error, "unavailable"}, state}
    end
  rescue
    error in [DBConnection.ConnectionError, Postgrex.Error] ->
      {:reply, {:error, "unavailable"}, db_failed(state, error)}
  end

  def handle_call({:report, pid, command_id, agent_id, new, reason}, _from, state) do
    with {_, connector} <- find_connector(state, pid),
         {:ok, state} <- refresh(state),
         %{} = agent <- state.agents[agent_id],
         true <- agent.connector_id == connector.id,
         %{} = delivery <- find_delivery(state, command_id, agent_id) do
      expired? = delivery.state == "sent" and expired?(state.commands[command_id])

      case CommandRules.report(delivery, new, reason, expired?) do
        {:ok, changed} -> reply_changed(state, changed, connector.by, {:ok, %{state: new}})
        {:refuse, changed, code} -> reply_changed(state, changed, %{kind: "server"}, {:error, code})
        {:quiet, changed} -> reply_changed(state, changed, nil, {:ok, %{state: new}})
        :same -> {:reply, {:ok, %{state: new}}, state}
        {:error, code} -> {:reply, {:error, code}, state}
      end
    else
      {:error, state} -> {:reply, {:error, "unavailable"}, state}
      _ -> {:reply, {:error, "not_found"}, state}
    end
  rescue
    error in [DBConnection.ConnectionError, Postgrex.Error] ->
      {:reply, {:error, "unavailable"}, db_failed(state, error)}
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
      broadcast(state, "people", watching(state))
      {:noreply, state}
    else
      {:noreply, check(%{state | connectors: Map.delete(state.connectors, ref)})}
    end
  end

  def handle_info(:check, state) do
    schedule_check()
    {:noreply, check(state)}
  end

  def handle_info(:check_deliveries, state), do: {:noreply, check_deliveries(state)}

  # Planning: works out what a batch changes, without changing anything yet

  defp plan_event(raw, plan, ref, connector) do
    with {:ok, event} <- Event.parse(raw),
         {:new, true} <- {:new, not MapSet.member?(plan.known, event.id)},
         agent = plan.state.agents[event.agent],
         :ok <- owned(agent, connector),
         :ok <- room(agent, plan.state),
         {:ok, changed} <- Event.apply_to(agent, event),
         {:ok, state} <- ask(plan.state, event),
         {:ok, buckets} <- take(state.buckets, event.agent, @event_rate) do
      changed = %{changed | session_id: plan.state.id, connector_id: connector.id}
      agents = Map.put(state.agents, event.agent, changed)
      state = seen(%{state | agents: agents, buckets: buckets}, event.agent, ref)
      entry = Map.merge(event, %{by: connector.by})

      back =
        if agent && not agent.online, do: [server_entry("agent_online", event.agent)], else: []

      # Commands the connector never took can't run any more
      lost =
        for {{_, id}, %{state: "sent"} = d} <- state.deliveries, changed.ended, id == event.agent,
            do: CommandRules.settle(d, "refused", "agent_ended")

      state = Enum.reduce(lost, state, &put_delivery(&2, &1))
      lost = Enum.map(lost, &delivery_entry(&1, %{kind: "server"}))

      %{
        plan
        | state: state,
          entries: lost ++ [entry | back] ++ plan.entries,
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

  defp ask(state, %{type: "needs_input", agent: agent, data: data}) do
    key = {agent, data["request_id"]}

    if is_map_key(state.questions, key),
      do: {:error, "id_reused", "this request_id was used before"},
      else: {:ok, put_in(state.questions[key], question(data))}
  end

  defp ask(state, %{type: "input_closed", agent: agent, data: data}) do
    key = {agent, data["request_id"]}

    if is_map_key(state.questions, key),
      do: {:ok, put_in(state.questions[key].state, :closed)},
      else: {:error, "not_found", "no such question"}
  end

  defp ask(state, _), do: {:ok, state}

  defp question(%{"kind" => "permission"}), do: %{state: :open, choices: ~w(allow deny)}
  defp question(data), do: %{state: :open, choices: data["choices"] || []}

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

  defp take(buckets, who, {per_second, burst}) do
    now = System.monotonic_time(:millisecond)
    {tokens, at} = Map.get(buckets, who, {burst, now})
    tokens = min(burst, tokens + (now - at) * per_second / 1000)

    if tokens >= 1,
      do: {:ok, Map.put(buckets, who, {tokens - 1, now})},
      else: {:slow_down, ceil((1 - tokens) * 1000 / per_second)}
  end

  # Commands

  # Every refusal the server can already see is logged right after the command itself
  defp accept(state, command, chosen) do
    now = DateTime.utc_now()

    command = %{
      command
      | seq: state.head + 1,
        expires_at: DateTime.add(now, command.expires_in, :second)
    }

    deliveries =
      for id <- chosen do
        delivery = %Delivery{session_id: state.id, command_id: command.id, agent: id}

        case refusal(state, command, state.agents[id]) do
          nil -> delivery
          code -> CommandRules.settle(delivery, "refused", code)
        end
      end

    first =
      entry(
        "command",
        nil,
        %{
          command: command.id,
          type: command.type,
          target: command.target,
          data: command.data,
          agents: chosen,
          state: "sent",
          expires_at: command.expires_at
        },
        command.by
      )

    refused = for %{settled: true} = d <- deliveries, do: delivery_entry(d, %{kind: "server"})
    next = put_in(state.commands[command.id], command)
    next = Enum.reduce(deliveries, next, &put_delivery(&2, &1))

    with {:ok, state} <- commit(state, next, Enum.reverse([first | refused])) do
      for %{settled: false} = d <- deliveries, do: deliver(state, command, d)
      Process.send_after(self(), :check_deliveries, command.expires_in * 1000 + 1)
      {:ok, state, deliveries}
    end
  end

  defp refusal(_, _, %{ended: true}), do: "agent_ended"

  defp refusal(state, %{type: "answer", data: data} = command, agent) do
    question = state.questions[{agent.id, data["request_id"]}]

    cond do
      command.type not in agent.can -> "unsupported"
      is_nil(question) or question.state == :closed -> "not_found"
      question.state != :open -> "already_answered"
      data["choice"] && question.choices != [] && data["choice"] not in question.choices -> "invalid"
      true -> nil
    end
  end

  defp refusal(_, command, agent), do: if(command.type not in agent.can, do: "unsupported")

  defp repeated(state, stored, user_id, raw) do
    {:ok, command} = CommandRules.parse(raw)

    if CommandRules.same?(stored, %{command | by: person(user_id)}) do
      query = from d in Delivery, where: d.session_id == ^state.id and d.command_id == ^stored.id
      {:ok, receipt(stored, Repo.all(query))}
    else
      {:error, "id_reused"}
    end
  end

  defp receipt(command, deliveries) do
    states = for d <- deliveries, do: Map.take(d, [:agent, :state, :reason])
    %{id: command.id, deliveries: Enum.sort_by(states, & &1.agent)}
  end

  defp reply_changed(state, delivery, by, reply) do
    entries = if by, do: [delivery_entry(delivery, by)], else: []

    case commit(state, put_delivery(state, delivery), entries) do
      {:ok, state} -> {:reply, reply, state}
      {:error, state} -> {:reply, {:error, "unavailable"}, state}
    end
  end

  # Keeps the question in step: a refused or expired answer opens it again
  defp put_delivery(state, delivery) do
    state = put_in(state.deliveries[{delivery.command_id, delivery.agent}], delivery)

    with %{type: "answer", data: %{"request_id" => request_id}} <- state.commands[delivery.command_id],
         key = {delivery.agent, request_id},
         %{state: current} = question when current != :closed <- state.questions[key],
         new when new != nil <- question_state(current, delivery) do
      put_in(state.questions[key], %{question | state: new})
    else
      _ -> state
    end
  end

  defp question_state(:open, %{state: s, command_id: id}) when s in ~w(sent received unknown),
    do: {:answering, id}

  defp question_state(current, %{state: "applied", command_id: id})
       when current in [:open, {:answering, id}],
       do: :answered

  defp question_state({:answering, id}, %{state: s, command_id: id}) when s in ~w(refused expired),
    do: :open

  defp question_state(_, _), do: nil

  # Expires what was never taken, and gives up on connectors that stay away
  defp check_deliveries(state) do
    with {:ok, state} <- refresh(state) do
      now = System.monotonic_time(:millisecond)
      connected = MapSet.new(state.connectors, fn {_, c} -> c.id end)
      owners = for {_, d} <- state.deliveries, uniq: true, do: state.agents[d.agent].connector_id

      away =
        for id <- owners, id not in connected, into: %{}, do: {id, Map.get(state.away, id, now)}

      changed =
        for {_, d} <- state.deliveries, new = overdue(state, d, away, now), do: new

      state = %{state | away: away}
      next = Enum.reduce(changed, state, &put_delivery(&2, &1))
      entries = Enum.map(changed, &delivery_entry(&1, %{kind: "server"}))
      {_, state} = commit(state, next, entries)
      state
    else
      {:error, state} -> state
    end
  end

  defp overdue(state, %{state: "sent"} = d, _, _) do
    if expired?(state.commands[d.command_id]), do: CommandRules.settle(d, "expired", nil)
  end

  defp overdue(state, %{state: "received"} = d, away, now) do
    since = away[state.agents[d.agent].connector_id]
    if since && now - since >= give_up_after(), do: %{d | state: "unknown", reason: "connector_away"}
  end

  defp overdue(_, _, _, _), do: nil

  defp expired?(command), do: DateTime.compare(DateTime.utc_now(), command.expires_at) != :lt

  defp find_delivery(state, command_id, agent_id) do
    state.deliveries[{command_id, agent_id}] ||
      Repo.get_by(Delivery, session_id: state.id, command_id: command_id, agent: agent_id)
  end

  defp open_deliveries(state, connector_id) do
    for {_, d} <- state.deliveries, state.agents[d.agent].connector_id == connector_id do
      delivery_payload(state.commands[d.command_id], d)
    end
    |> Enum.sort_by(& &1.seq)
  end

  # Sent to every connection of the owning connector. It can arrive twice; claiming it as
  # `received` is what makes it run once.
  defp deliver(state, command, delivery) do
    owner = state.agents[delivery.agent].connector_id

    for {_, %{id: ^owner, pid: pid}} <- state.connectors,
        do: send(pid, {:session, "delivery", delivery_payload(command, delivery)})
  end

  defp delivery_payload(command, delivery) do
    command
    |> Map.take([:seq, :type, :data, :by, :expires_at])
    |> Map.merge(%{command: command.id, agent: delivery.agent, state: delivery.state})
  end

  defp delivery_entry(d, by) do
    data = %{command: d.command_id, state: d.state}
    entry("command", d.agent, if(d.reason, do: Map.put(data, :reason, d.reason), else: data), by)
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
  defp check(state), do: state |> check_online() |> check_deliveries()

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
  defp commit(%{deliveries: same}, %{deliveries: same} = next, []), do: {:ok, next}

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
    commands = for {id, command} <- next.commands, not is_map_key(old.commands, id), do: command
    deliveries = for {key, d} <- next.deliveries, d != old.deliveries[key], do: d

    {:ok, _} =
      Repo.transaction(fn ->
        Repo.insert_all(Entry, Enum.map(entries, &row/1))

        Repo.insert_all(Agent, Enum.map(agents, &row/1),
          on_conflict: {:replace_all_except, [:session_id, :id]},
          conflict_target: [:session_id, :id]
        )

        Repo.insert_all(Command, Enum.map(commands, &row/1))

        Repo.insert_all(Delivery, Enum.map(deliveries, &row/1),
          on_conflict: {:replace, [:state, :reason, :settled]},
          conflict_target: [:session_id, :command_id, :agent]
        )
      end)

    Enum.each(entries, &broadcast(next, "entry", &1))
    {:ok, forget_settled(%{next | head: old.head + length(entries)})}
  rescue
    error in [DBConnection.ConnectionError, Postgrex.Error] -> {:error, db_failed(old, error)}
  end

  defp forget_settled(state) do
    deliveries = Map.reject(state.deliveries, fn {_, d} -> d.settled end)
    open = for {{id, _}, _} <- deliveries, uniq: true, do: id
    %{state | deliveries: deliveries, commands: Map.take(state.commands, open)}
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

    agents = Map.new(agents, &{&1.id, clean(&1)})
    state = load_deliveries(%{state | agents: agents, head: head, stale: false})
    # The write that failed may have stored commands nobody was told about
    for {_, %{state: "sent"} = d} <- state.deliveries, do: deliver(state, state.commands[d.command_id], d)
    {:ok, state}
  rescue
    error in [DBConnection.ConnectionError, Postgrex.Error] -> {:error, db_failed(state, error)}
  end

  defp load_deliveries(state) do
    open = Repo.all(from d in Delivery, where: d.session_id == ^state.id and not d.settled)
    ids = Enum.map(open, & &1.command_id)
    commands = Repo.all(from c in Command, where: c.session_id == ^state.id and c.id in ^ids)

    %{
      state
      | deliveries: Map.new(open, &{{&1.command_id, &1.agent}, clean(&1)}),
        commands: Map.new(commands, &{&1.id, clean(&1)}),
        questions: load_questions(state.id)
    }
  end

  defp load_questions(session_id) do
    asked =
      Repo.all(
        from e in Entry,
          where: e.session_id == ^session_id and e.type in ["needs_input", "input_closed"],
          order_by: e.seq,
          select: {e.type, e.agent, e.data}
      )

    questions =
      Enum.reduce(asked, %{}, fn
        {"needs_input", agent, data}, all -> Map.put(all, {agent, data["request_id"]}, question(data))
        {_, agent, data}, all -> put_in(all[{agent, data["request_id"]}].state, :closed)
      end)

    answers =
      Repo.all(
        from d in Delivery,
          join: c in Command,
          on: c.session_id == d.session_id and c.id == d.command_id,
          where: d.session_id == ^session_id and c.type == "answer",
          where: d.state in ["sent", "received", "unknown", "applied"],
          select: {d.agent, c.data["request_id"], d.state, c.id}
      )

    Enum.reduce(answers, questions, fn {agent, request_id, state, id}, all ->
      case all[{agent, request_id}] do
        %{state: :open} = question ->
          new = if state == "applied", do: :answered, else: {:answering, id}
          Map.put(all, {agent, request_id}, %{question | state: new})

        _ ->
          all
      end
    end)
  end

  defp db_failed(state, error) do
    Logger.error("Session #{state.id} could not reach Postgres: #{Exception.message(error)}")
    %{state | stale: true}
  end

  defp row(struct), do: struct |> Map.from_struct() |> Map.delete(:__meta__)
  defp clean(%module{} = record), do: struct!(module, row(record))

  # Output

  defp server_entry(type, agent_id), do: entry(type, agent_id, %{}, %{kind: "server"})

  defp entry(type, agent_id, data, by),
    do: %{id: Ecto.UUID.generate(), agent: agent_id, type: type, data: data, by: by}

  defp person(user_id), do: %{kind: "person", id: user_id}

  defp snapshot(state),
    do: Map.merge(watching(state), %{head: state.head, agents: Map.values(state.agents)})

  # Guests have no name, so they are only counted
  defp watching(state) do
    people = for {_, who} <- Map.values(state.watchers), who != :guest, uniq: true, do: who
    %{people: Enum.sort(people), guests: guests(state)}
  end

  defp guests(state), do: Enum.count(state.watchers, fn {_, {_, who}} -> who == :guest end)

  # Sent straight to the clients that joined, so nothing published elsewhere can pose as an entry
  defp broadcast(state, name, payload) do
    for {_, {pid, _}} <- state.watchers, do: send(pid, {:session, name, payload})
    :ok
  end

  defp find_connector(state, pid), do: Enum.find(state.connectors, fn {_, c} -> c.pid == pid end)

  defp schedule_check, do: Process.send_after(self(), :check, div(heartbeat_timeout(), 6))

  defp heartbeat_timeout,
    do: Application.get_env(:polyglot, :sessions, [])[:heartbeat_timeout_ms] || 30_000

  # How long a connector can be away before what it was doing counts as unknown
  defp give_up_after,
    do: Application.get_env(:polyglot, :sessions, [])[:give_up_after_ms] || 600_000
end
