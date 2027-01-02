defmodule Polyglot.Release do
  @moduledoc """
  Prepares the database where there is no Mix, such as in the Docker image:

      bin/polyglot eval "Polyglot.Release.setup()"

  Creates the tables. With `AYNO_APP` and `AYNO_API_KEY` set, it also creates that app, or gives it
  that key if it exists. Safe to run on every start.
  """
  alias Polyglot.Operational.{APIKey, TenantConfig}
  alias Polyglot.Repo

  def setup do
    Application.load(:polyglot)
    {:ok, _} = Application.ensure_all_started(:ssl)

    {:ok, _, _} =
      Ecto.Migrator.with_repo(Repo, fn repo ->
        Ecto.Migrator.run(repo, :up, all: true)
        put_app(System.get_env("AYNO_APP"), System.get_env("AYNO_API_KEY"))
      end)

    :ok
  end

  def put_app(app, key) when app in [nil, ""] or key in [nil, ""], do: :ok

  def put_app(app, key) do
    hash = APIKey.hash_raw_key(key)

    Repo.insert!(TenantConfig.changeset(%TenantConfig{}, %{app_id: app, name: app, status: "active"}),
      on_conflict: [set: [status: "active"]],
      conflict_target: [:app_id]
    )

    Repo.insert!(APIKey.changeset(%APIKey{}, %{app_id: app, key_hash: hash, status: "active"}),
      on_conflict: [set: [key_hash: hash, status: "active"]],
      conflict_target: [:app_id]
    )

    :ok
  end
end
