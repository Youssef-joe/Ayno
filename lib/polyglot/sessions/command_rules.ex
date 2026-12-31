defmodule Polyglot.Sessions.CommandRules do
  @moduledoc "Checks commands from people and reports about them from connectors. No side effects."

  import Polyglot.Sessions.Fields

  alias Polyglot.Sessions.Command

  @max_expiry 86_400
  @types %{
    "instruct" => {[text: :string], []},
    "assign_task" => {[task: :string], []},
    "set_role" => {[role: {:string, 64}], [instructions: :string]},
    "answer" => {[request_id: :string], [choice: :string, text: :string]},
    "pause" => {[], []},
    "resume" => {[], []},
    "stop" => {[], []}
  }

  @doc "Returns `{:ok, command}` or `{:error, code, message}`."
  def parse(%{"id" => id, "type" => type, "target" => target} = raw) do
    data = strip_nul(raw["data"] || %{})
    expires_in = raw["expires_in"] || 300

    with {:ok, id} <- uuid(id, "id"),
         {:ok, {required, optional}} <- known_type(type),
         {:ok, target} <- target(target),
         true <- is_map(data) or {:error, "invalid", "data must be an object"},
         :ok <- size(data),
         :ok <- check(required, data, true),
         :ok <- check(optional, data, false),
         :ok <- answer(type, target, data),
         true <- expires_in in 1..@max_expiry or {:error, "invalid", "expires_in must be 1 to #{@max_expiry}"} do
      {:ok, %Command{id: id, type: type, target: target, data: data, expires_in: expires_in}}
    end
  end

  def parse(_), do: {:error, "invalid", "a command needs id, type and target"}

  @doc "Whether a repeated id really is the same command from the same person."
  def same?(a, b), do: identity(a) == identity(b)

  defp identity(c), do: {c.type, c.target, c.data, c.expires_in, c.by["id"] || c.by[:id]}

  @doc "The live agents a target means right now, or `:error` if there are none."
  def choose(%{"agents" => ids}, agents),
    do: if(Enum.all?(ids, &is_map_key(agents, &1)), do: {:ok, ids}, else: :error)

  def choose(%{"role" => role}, agents) do
    wanted = String.downcase(role)

    ids =
      for {id, %{ended: false, role: own}} when is_binary(own) <- agents,
          String.downcase(own) == wanted,
          do: id

    if ids == [], do: :error, else: {:ok, Enum.sort(ids)}
  end

  @doc """
  What a connector's report does to a delivery.

  Returns `{:ok, delivery}`, `:same` when it only repeats what is known, `{:refuse, delivery, code}`
  when the command must not run and the delivery changes, or `{:error, code}`.
  """
  def report(delivery, state, reason, expired?)

  # Asking to run it. Only a plain `:ok` or `:same` lets the connector go ahead.
  def report(%{state: "sent"} = d, "received", _, false), do: {:ok, %{d | state: "received"}}
  def report(%{state: "sent"} = d, _, _, true), do: {:refuse, settle(d, "expired", nil), "expired"}
  def report(%{state: "received"}, "received", _, _), do: :same

  # We gave up on this connector and said so. It never started, so now we know it won't run.
  def report(%{state: "unknown", settled: false} = d, "received", _, _),
    do: {:refuse, settle(d, "refused", "expired"), "expired"}

  def report(%{state: state}, "received", _, _) when state in ~w(expired refused),
    do: {:error, "expired"}

  def report(%{state: "sent"} = d, "refused", reason, _), do: {:ok, settle(d, "refused", reason)}

  def report(%{state: "received"} = d, state, reason, _) when state in ~w(applied refused unknown),
    do: {:ok, settle(d, state, reason)}

  def report(%{state: "unknown", settled: false} = d, state, reason, _)
      when state in ~w(applied refused),
      do: {:ok, settle(d, state, reason)}

  # The connector doesn't know either. Nobody will, and people were already told
  def report(%{state: "unknown", settled: false} = d, "unknown", _, _),
    do: {:quiet, %{d | settled: true}}

  def report(%{state: state}, state, _, _), do: :same
  def report(_, _, _, _), do: {:error, "wrong_state"}

  def settle(delivery, state, reason),
    do: %{delivery | state: state, reason: reason, settled: true}

  defp known_type(type) do
    case @types do
      %{^type => fields} -> {:ok, fields}
      _ -> {:error, "unsupported", "unknown command type"}
    end
  end

  defp target(%{"agents" => [_ | _] = ids} = target) when map_size(target) == 1 and length(ids) <= 200 do
    ids = Enum.map(ids, &uuid(&1, "agents"))

    if Enum.all?(ids, &match?({:ok, _}, &1)),
      do: {:ok, %{"agents" => ids |> Enum.map(&elem(&1, 1)) |> Enum.uniq()}},
      else: {:error, "invalid", "agents must be UUIDs"}
  end

  defp target(%{"role" => role} = target) when map_size(target) == 1 do
    with :ok <- check([role: {:string, 64}], strip_nul(target), true), do: {:ok, %{"role" => role}}
  end

  defp target(_), do: {:error, "invalid", "target must be {agents: [...]} or {role: ...}"}

  defp answer("answer", target, data) do
    cond do
      length(target["agents"] || []) != 1 -> {:error, "invalid", "an answer is for one agent"}
      is_nil(data["choice"]) and is_nil(data["text"]) -> {:error, "invalid", "choice or text is missing"}
      true -> :ok
    end
  end

  defp answer(_, _, _), do: :ok
end
