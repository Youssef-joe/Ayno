defmodule Polyglot.Gateway.ErrorJSON do
  @moduledoc "Renders errors raised before the router, such as malformed JSON bodies."

  def render(template, _assigns) do
    %{error: Phoenix.Controller.status_message_from_template(template)}
  end
end
