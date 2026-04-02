#!/usr/bin/env bun
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { ProcessManager } from "./core/process-manager.ts";

const manager = new ProcessManager();

const server = new McpServer({
  name: "terminal-watch-mcp",
  version: "1.0.0",
});

// ── start_command ──────────────────────────────────────────────────────────────
server.tool(
  "start_command",
  "Spawn a terminal command as a child process and begin capturing its stdout/stderr",
  {
    command: z
      .string()
      .describe("The executable to run (e.g. npm, bun, python)"),
    args: z
      .array(z.string())
      .default([])
      .describe("Arguments to pass to the command"),
    cwd: z.string().describe("Absolute working directory path for the process"),
  },
  async ({ command, args, cwd }) => {
    try {
      await manager.start(command, args, cwd);
      const state = manager.getState();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              ok: true,
              pid: state.pid,
              command: `${command} ${args.join(" ")}`.trim(),
              cwd,
              startedAt: state.startedAt,
            }),
          },
        ],
      };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return {
        content: [
          { type: "text", text: JSON.stringify({ ok: false, error: message }) },
        ],
      };
    }
  },
);

// ── stop_command ───────────────────────────────────────────────────────────────
server.tool("stop_command", "Stop the currently running process", {}, () => {
  try {
    manager.stop();
    return {
      content: [
        { type: "text", text: JSON.stringify({ ok: true, status: "stopped" }) },
      ],
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return {
      content: [
        { type: "text", text: JSON.stringify({ ok: false, error: message }) },
      ],
    };
  }
});

// ── restart_command ────────────────────────────────────────────────────────────
server.tool(
  "restart_command",
  "Stop and re-spawn the process using the same command and args as before",
  {},
  async () => {
    try {
      await manager.restart();
      const state = manager.getState();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              ok: true,
              pid: state.pid,
              status: state.status,
            }),
          },
        ],
      };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return {
        content: [
          { type: "text", text: JSON.stringify({ ok: false, error: message }) },
        ],
      };
    }
  },
);

// ── get_status ─────────────────────────────────────────────────────────────────
server.tool(
  "get_status",
  "Get the current state of the monitored process: status, PID, command, log count",
  {},
  () => {
    const state = manager.getState();
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            status: state.status,
            pid: state.pid,
            command: state.command,
            args: state.args,
            cwd: state.cwd,
            startedAt: state.startedAt,
            exitCode: state.exitCode,
            logCount: manager.logCount,
          }),
        },
      ],
    };
  },
);

// ── get_recent_logs ────────────────────────────────────────────────────────────
server.tool(
  "get_recent_logs",
  "Fetch the most recent log lines from the rolling buffer",
  {
    limit: z
      .number()
      .int()
      .min(1)
      .max(500)
      .default(50)
      .describe("Number of lines to return"),
  },
  ({ limit }) => {
    const logs = manager.getRecentLogs(limit);
    return {
      content: [
        { type: "text", text: JSON.stringify({ count: logs.length, logs }) },
      ],
    };
  },
);

// ── get_recent_errors ──────────────────────────────────────────────────────────
server.tool(
  "get_recent_errors",
  "Return only log lines classified as errors (stderr lines or lines matching error patterns)",
  {
    limit: z
      .number()
      .int()
      .min(1)
      .max(200)
      .default(20)
      .describe("Max errors to return"),
  },
  ({ limit }) => {
    const errors = manager.getErrors(limit);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ count: errors.length, errors }),
        },
      ],
    };
  },
);

// ── search_logs ────────────────────────────────────────────────────────────────
server.tool(
  "search_logs",
  "Search the log buffer by regex (case-insensitive); invalid patterns fall back to substring match",
  {
    query: z
      .string()
      .describe(
        "Regex (case-insensitive) or plain text; invalid regex uses substring match",
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(200)
      .default(50)
      .describe("Max results to return"),
  },
  ({ query, limit }) => {
    const results = manager.searchLogs(query, limit);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ query, count: results.length, results }),
        },
      ],
    };
  },
);

// ── boot ──────────────────────────────────────────────────────────────────────
const transport = new StdioServerTransport();
await server.connect(transport);
