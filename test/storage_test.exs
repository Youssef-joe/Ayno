defmodule Polyglot.StorageTest do
  use ExUnit.Case

  setup do
    # Clear ETS table before each test
    :ets.delete_all_objects(:event_history)
    :ok
  end

  test "stores and retrieves events" do
    event = %{id: "test-1", type: "message", data: %{text: "hello"}}
    channel = "room:test-#{:rand.uniform(1_000_000_000_000)}"
    Polyglot.Storage.store_event(channel, event)

    history = Polyglot.Storage.get_history(channel)
    assert length(history) == 1
    # History comes back from Redis as JSON, so keys are strings
    assert hd(history) == %{"id" => "test-1", "type" => "message", "data" => %{"text" => "hello"}}
  end

  test "returns empty list for unknown channel" do
    history = Polyglot.Storage.get_history("room:unknown")
    assert history == []
  end
end
