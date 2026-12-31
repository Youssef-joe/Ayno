defmodule Polyglot.Sessions.Event do
  @moduledoc "Checks events from connectors and works out what they change. No side effects."

  alias Polyglot.Sessions.Agent

  @max_bytes 16 * 1024
  @label 64
  @statuses ~w(idle working waiting paused done failed stopped)
  @agent_fields [
    role: {:string, @label},
    instructions: :string,
    task: :string
  ]

  # type => {required fields, optional fields}. Other fields are kept as they are.
  @types %{
    "registered" =>
      {[name: {:string, @label}], [status: {:in, @statuses}, can: :strings] ++ @agent_fields},
    "status" => {[status: {:in, @statuses}], [ended: :boolean]},
    "step" => {[summary: :string], [tool: :string]},
    "message" => {[text: :string], []},
    "finding" => {[text: :string], [level: {:in, ~w(info warning problem)}]},
    "needs_input" =>
      {[request_id: :string, kind: {:in, ~w(permission question)}, prompt: :string],
       [choices: :strings]},
    "input_closed" => {[request_id: :string, reason: :string], []},
    "changed" => {[], @agent_fields},
    "finished" => {[], [summary: :string]},
    "failed" => {[reason: :string], []}
  }

  @doc "Returns `{:ok, event}` or `{:error, code, message}`."
  def parse(%{"id" => id, "agent" => agent, "type" => type, "data" => data}) when is_map(data) do
    data = strip_nul(data)

    with {:ok, id} <- uuid(id, "id"),
         {:ok, agent} <- uuid(agent, "agent"),
         {:ok, {required, optional}} <- known_type(type),
         :ok <- size(data),
         :ok <- check(required, data, true),
         :ok <- check(optional, data, false) do
      {:ok, %{id: id, agent: agent, type: type, data: data}}
    end
  end

  def parse(_), do: {:error, "invalid", "an event needs id, agent, type and data"}

  @doc "Applies an event to the agent it is about (`nil` if not registered yet)."
  def apply_to(nil, %{type: "registered", data: data} = event) do
    {:ok,
     %Agent{
       id: event.agent,
       name: data["name"],
       role: data["role"],
       instructions: data["instructions"],
       task: data["task"],
       status: data["status"] || "idle",
       ended: data["status"] == "stopped",
       can: data["can"] || []
     }}
  end

  def apply_to(nil, _), do: {:error, "not_found", "this agent is not registered"}
  def apply_to(%Agent{ended: true}, _), do: {:error, "agent_ended", "this agent has ended"}

  def apply_to(_, %{type: "registered"}),
    do: {:error, "invalid", "this agent is already registered"}

  def apply_to(agent, %{type: "status", data: %{"status" => status} = data}) do
    cond do
      status == "stopped" -> {:ok, %{agent | status: status, ended: true}}
      data["ended"] && status == "failed" -> {:ok, %{agent | status: status, ended: true}}
      data["ended"] -> {:error, "invalid", "only failed or stopped agents can end"}
      true -> {:ok, %{agent | status: status}}
    end
  end

  def apply_to(agent, %{type: "changed", data: data}) do
    changes = for {key, _} <- @agent_fields, value = data["#{key}"], into: %{}, do: {key, value}
    {:ok, Map.merge(agent, changes)}
  end

  def apply_to(agent, _), do: {:ok, agent}

  defp uuid(value, field) do
    with true <- is_binary(value) and byte_size(value) == 36, {:ok, uuid} <- Ecto.UUID.cast(value) do
      {:ok, uuid}
    else
      _ -> {:error, "invalid", "#{field} must be a UUID"}
    end
  end

  defp known_type(type) do
    case @types do
      %{^type => fields} -> {:ok, fields}
      _ -> {:error, "invalid", "unknown event type"}
    end
  end

  defp size(data) do
    if byte_size(Jason.encode!(data)) <= @max_bytes,
      do: :ok,
      else: {:error, "too_large", "an event can hold up to 16 KB"}
  end

  defp check(fields, data, required?) do
    Enum.find_value(fields, :ok, fn {key, rule} ->
      value = data["#{key}"]

      cond do
        is_nil(value) and not required? -> nil
        valid?(rule, value) -> nil
        true -> {:error, "invalid", "#{key} is missing or not valid"}
      end
    end)
  end

  defp valid?(:string, value), do: is_binary(value) and value != ""
  defp valid?({:string, max}, value), do: valid?(:string, value) and String.length(value) <= max
  defp valid?(:boolean, value), do: is_boolean(value)
  defp valid?({:in, values}, value), do: value in values
  defp valid?(:strings, value), do: is_list(value) and Enum.all?(value, &valid?(:string, &1))

  # Postgres can't store NUL characters, and command output sometimes has them
  defp strip_nul(value) when is_binary(value), do: String.replace(value, <<0>>, "")
  defp strip_nul(value) when is_list(value), do: Enum.map(value, &strip_nul/1)

  defp strip_nul(value) when is_map(value),
    do: Map.new(value, fn {k, v} -> {strip_nul(k), strip_nul(v)} end)

  defp strip_nul(value), do: value
end
