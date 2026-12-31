defmodule Polyglot.Repo.Migrations.CreateAgentCommands do
  use Ecto.Migration

  def change do
    create table(:agent_commands, primary_key: false) do
      add :session_id, references(:agent_sessions, type: :uuid, on_delete: :delete_all),
        primary_key: true

      add :id, :uuid, primary_key: true
      # The number of its first log entry. Connectors handle commands in this order
      add :seq, :bigint, null: false
      add :by, :map, null: false
      add :type, :string, null: false
      add :target, :map, null: false
      add :data, :map, null: false
      add :expires_in, :integer, null: false
      add :expires_at, :utc_datetime_usec, null: false
    end

    create table(:agent_deliveries, primary_key: false) do
      add :session_id, references(:agent_sessions, type: :uuid, on_delete: :delete_all),
        primary_key: true

      add :command_id, :uuid, primary_key: true
      add :agent, :uuid, primary_key: true
      add :state, :string, null: false
      add :reason, :text
      add :settled, :boolean, null: false
    end

    create index(:agent_deliveries, [:session_id], where: "not settled", name: :open_deliveries)
  end
end
