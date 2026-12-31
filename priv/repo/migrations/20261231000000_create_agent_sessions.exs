defmodule Polyglot.Repo.Migrations.CreateAgentSessions do
  use Ecto.Migration

  def change do
    create table(:connector_keys, primary_key: false) do
      add :id, :uuid, primary_key: true
      add :app_id, :string, null: false
      add :name, :string, null: false
      add :key_hash, :string, null: false
      add :revoked_at, :utc_datetime_usec
      timestamps(type: :utc_datetime_usec)
    end

    create unique_index(:connector_keys, [:key_hash])
    create index(:connector_keys, [:app_id])

    create table(:agent_sessions, primary_key: false) do
      add :id, :uuid, primary_key: true
      add :app_id, :string, null: false
      add :name, :string, null: false
      timestamps(type: :utc_datetime_usec)
    end

    create index(:agent_sessions, [:app_id])

    # Agent ids are chosen by connectors, so they are only unique within a session
    create table(:agents, primary_key: false) do
      add :session_id, references(:agent_sessions, type: :uuid, on_delete: :delete_all),
        primary_key: true

      add :id, :uuid, primary_key: true
      add :connector_id, :uuid, null: false
      add :name, :text, null: false
      add :role, :text
      add :instructions, :text
      add :task, :text
      add :status, :string, null: false
      add :ended, :boolean, null: false
      add :online, :boolean, null: false
      add :can, {:array, :text}, null: false
      add :last_seen, :utc_datetime_usec, null: false
    end

    create table(:agent_log, primary_key: false) do
      add :session_id, references(:agent_sessions, type: :uuid, on_delete: :delete_all),
        primary_key: true

      add :seq, :bigint, primary_key: true
      add :id, :uuid, null: false
      add :at, :utc_datetime_usec, null: false
      add :agent, :uuid
      add :by, :map, null: false
      add :type, :string, null: false
      add :data, :map, null: false
    end

    create unique_index(:agent_log, [:session_id, :id])
  end
end
