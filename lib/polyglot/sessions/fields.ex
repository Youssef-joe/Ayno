defmodule Polyglot.Sessions.Fields do
  @moduledoc "Checks shared by events and commands."

  @max_bytes 16 * 1024

  def uuid(value, field) do
    with true <- is_binary(value) and byte_size(value) == 36, {:ok, uuid} <- Ecto.UUID.cast(value) do
      {:ok, uuid}
    else
      _ -> {:error, "invalid", "#{field} must be a UUID"}
    end
  end

  def size(data) do
    if byte_size(Jason.encode!(data)) <= @max_bytes,
      do: :ok,
      else: {:error, "too_large", "an event or command can hold up to 16 KB"}
  end

  def check(fields, data, required?) do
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
  def strip_nul(value) when is_binary(value), do: String.replace(value, <<0>>, "")
  def strip_nul(value) when is_list(value), do: Enum.map(value, &strip_nul/1)

  def strip_nul(value) when is_map(value),
    do: Map.new(value, fn {k, v} -> {strip_nul(k), strip_nul(v)} end)

  def strip_nul(value), do: value
end
