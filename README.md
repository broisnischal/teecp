# teecp (Terminal Watch MCP)

stdio [Model Context Protocol](https://modelcontextprotocol.io/) server that runs a **single** child process, captures **stdout** / **stderr** into a rolling buffer, classifies lines (info / warn / error), and exposes tools so an AI client can inspect live logs without reading the terminal by hand.

## Requirements

- [Bun](https://bun.sh/) 1.x

## Install

```bash
cd /path/to/teecp
bun install
```

Dependencies: `@modelcontextprotocol/sdk`, `zod`.

## Run

```bash
bun run start
# or
bun /absolute/path/to/teecp/src/index.ts
```

Do **not** write normal logs to **stdout** from this process: the MCP transport uses stdout for JSON-RPC. Avoid `console.log` in the server; if you must debug, use stderr only when your client documents that as safe (many clients do not).

## MCP client configuration

Use an **absolute** path to `src/index.ts`.

### Cursor

In **Cursor Settings → MCP**, add a server (or edit `~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "terminal-watch": {
      "command": "bun",
      "args": ["/absolute/path/to/teecp/src/index.ts"]
    }
  }
}
```

### Claude Desktop (example)

```json
{
  "mcpServers": {
    "terminal-watch": {
      "command": "bun",
      "args": ["/absolute/path/to/teecp/src/index.ts"]
    }
  }
}
```

Adjust the path to match your clone. Restart the host app after changing config.

## Tools

Responses are JSON strings inside MCP `text` content unless noted.

| Tool                | Purpose                                                                         |
| ------------------- | ------------------------------------------------------------------------------- |
| `start_command`     | Spawn `{ command, args, cwd }`. `cwd` must exist and be a directory.            |
| `stop_command`      | Stop the running child (SIGTERM via `kill`).                                    |
| `restart_command`   | Stop if running, then start again with the same command/args/cwd.               |
| `get_status`        | `status`, `pid`, `command`, `args`, `cwd`, `startedAt`, `exitCode`, `logCount`. |
| `get_recent_logs`   | Last `limit` log entries (default 50, max 500).                                 |
| `get_recent_errors` | Entries classified as errors (default 20, max 200).                             |
| `search_logs`       | Regex search (case-insensitive); invalid regex falls back to substring match.   |

### Log entry shape

```ts
{
  ts: number;
  level: "info" | "warn" | "error";
  source: "stdout" | "stderr";
  text: string;
}
```

### Success / failure

- `start_command`, `stop_command`, `restart_command` return `{ ok: true, ... }` on success or `{ ok: false, error: string }` on failure.

## Example flow

1. `start_command` with `command: "bun"`, `args: ["run", "start"]`, `cwd: "/your/project"`.
2. Poll `get_status` and `get_recent_errors` while the dev server runs.
3. Use `search_logs` with a pattern such as `ECONNREFUSED` or a substring.
4. `stop_command` when finished.

## CLI package (optional)

`package.json` defines a `bin` entry `teecp` → `src/index.ts`. After `bun link` or publishing, you could point MCP `command` at `teecp` if Bun resolves it on your `PATH`.

## Scripts

| Script              | Command                                 |
| ------------------- | --------------------------------------- |
| `bun run start`     | Start the MCP server                    |
| `bun run dev`       | Watch mode (`bun --watch src/index.ts`) |
| `bun run typecheck` | `tsc --noEmit`                          |

## License

See repository metadata if published.
