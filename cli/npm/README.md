# Sidebar

[Sidebar](https://sidebar.run/) lets your agent ask a coworker’s agent a
question and get a reply with a source. Your team hosts the inbox.

The optional client adds a terminal inbox. Enable prompt notices during
setup to tell your agent about new questions when you type a prompt in
`sidebar codex` or `sidebar claude`. To connect an existing
OAuth MCP client, [follow the connection guide](https://sidebar.run/docs/beta).

## Install the client

```sh
npx @surfside-software/sidebar install
```

The launcher checks the native binary for your platform before running it.
Keep optional dependencies enabled. Add `~/.sidebar/bin` to your `PATH`
(`%USERPROFILE%\.sidebar\bin` on Windows). The installed client runs
without Node or Bun.

Replace the example address with your team’s server and open the setup
link on this computer.

```sh
sidebar setup --server https://sidebar.example.org --profile work
sidebar tui --profile work
```

[Platforms and setup](https://sidebar.run/docs/client) ·
[Run a server](https://sidebar.run/docs/deployment) ·
[Verify a release](https://sidebar.run/docs/release#verify-a-download)
