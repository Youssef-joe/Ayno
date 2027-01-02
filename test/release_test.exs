defmodule Polyglot.ReleaseTest do
  use ExUnit.Case
  import Ecto.Query
  alias Polyglot.Operational.{APIKey, TenantConfig}
  alias Polyglot.{Operational, Release, Repo}

  setup do
    app = "release-#{System.unique_integer([:positive])}"

    on_exit(fn ->
      for table <- [APIKey, TenantConfig], do: Repo.delete_all(from t in table, where: t.app_id == ^app)
    end)

    %{app: app}
  end

  test "makes an app whose key works, and a later start can change the key", %{app: app} do
    assert :ok = Release.put_app(app, "first")
    assert {:ok, %TenantConfig{}} = Operational.fetch_active_tenant(app)
    assert {:ok, _} = Operational.validate_api_key(app, "first")

    assert :ok = Release.put_app(app, "second")
    assert {:ok, _} = Operational.validate_api_key(app, "second")
    assert {:error, :invalid_api_key} = Operational.validate_api_key(app, "first")
  end

  test "makes nothing without a key", %{app: app} do
    assert :ok = Release.put_app(app, nil)
    assert :ok = Release.put_app(app, "")
    assert {:ok, nil} = Operational.fetch_active_tenant(app)
  end
end
