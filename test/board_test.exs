defmodule Polyglot.BoardTest do
  use ExUnit.Case, async: true
  import Plug.Test
  import Plug.Conn

  defp get(path), do: Polyglot.Gateway.Endpoint.call(conn(:get, path), [])

  test "the board only loads its own files" do
    page = get("/board")
    assert page.status == 200
    [policy] = get_resp_header(page, "content-security-policy")
    assert policy =~ "default-src 'none'"
    refute policy =~ "unsafe"
    assert get_resp_header(page, "referrer-policy") == ["no-referrer"]

    for [_, file] <- Regex.scan(~r{(?:src|href)="(/board/[^"]+)"}, File.read!("priv/static/board/index.html")) do
      assert get(file).status == 200
    end

    files = File.ls!("priv/static/board") -- ~w(index.html package.json)
    for file <- files, do: assert(get("/board/#{file}").status == 200, file)
    assert get("/board/package.json").status == 404
  end
end
