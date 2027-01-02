defmodule Polyglot.Repo.Migrations.CreateWatchLinks do
  use Ecto.Migration

  def change do
    create table(:watch_links, primary_key: false) do
      add :id, :uuid, primary_key: true
      add :app_id, :string, null: false

      add :session_id, references(:agent_sessions, type: :uuid, on_delete: :delete_all),
        null: false

      add :expires_at, :utc_datetime, null: false
      add :revoked_at, :utc_datetime_usec
      timestamps(type: :utc_datetime_usec)
    end

    create index(:watch_links, [:session_id])
  end
end
