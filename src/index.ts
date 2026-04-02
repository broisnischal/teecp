#!/usr/bin/env bun
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { IN_MEMORY_LOG_CAP, ProcessManager } from "./core/process-manager.ts";
import {
  clearJournalFile,
  journalEntryCountHint,
  JOURNAL_TOOL_READ_CAP,
  readJournalTail,
  readJournalTailErrors,
  resolveTapdJournalPath,
  searchLogEntries,
} from "./core/journal.ts";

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
    const jp = resolveTapdJournalPath();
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
            logCount: jp ? journalEntryCountHint(jp) : manager.logCount,
            logSource: jp ? "journal" : "child",
            tapdJournal: jp,
            childMemoryLogCap: IN_MEMORY_LOG_CAP,
            journalToolReadCap: JOURNAL_TOOL_READ_CAP,
          }),
        },
      ],
    };
  },
);

// ── clear_journal ─────────────────────────────────────────────────────────────
server.tool(
  "clear_journal",
  "Truncate the TAPD journal file (empty file). Requires TAPD_JOURNAL to point at the file; restart the pipe/dev process after clearing if it keeps writing.",
  {},
  () => {
    const jp = resolveTapdJournalPath();
    if (!jp) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              ok: false,
              error:
                "TAPD_JOURNAL is not set — set it to your journal path in MCP env, then restart.",
            }),
          },
        ],
      };
    }
    const r = clearJournalFile(jp);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            r.ok ? { ok: true, path: jp } : { ok: false, error: r.error },
          ),
        },
      ],
    };
  },
);

// ── clear_memory_logs ───────────────────────────────────────────────────────────
server.tool(
  "clear_memory_logs",
  "Clear the in-memory log ring buffer for the MCP-managed child process only. Does not delete the journal file.",
  {},
  () => {
    manager.clearMemoryLogs();
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ ok: true, cleared: "memory" }),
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
      .max(JOURNAL_TOOL_READ_CAP)
      .default(50)
      .describe("Number of lines to return"),
  },
  ({ limit }) => {
    const jp = resolveTapdJournalPath();
    const cap = Math.min(limit, JOURNAL_TOOL_READ_CAP);
    const logs = jp
      ? readJournalTail(jp, cap)
      : manager.getRecentLogs(limit);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            count: logs.length,
            logs,
            source: jp ? "journal" : "child",
          }),
        },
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
      .max(JOURNAL_TOOL_READ_CAP)
      .default(20)
      .describe("Max errors to return"),
  },
  ({ limit }) => {
    const jp = resolveTapdJournalPath();
    const errors = jp
      ? readJournalTailErrors(jp, limit)
      : manager.getErrors(limit);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            count: errors.length,
            errors,
            source: jp ? "journal" : "child",
          }),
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
      .max(JOURNAL_TOOL_READ_CAP)
      .default(50)
      .describe("Max results to return"),
  },
  ({ query, limit }) => {
    const jp = resolveTapdJournalPath();
    const pool = jp
      ? readJournalTail(jp, JOURNAL_TOOL_READ_CAP)
      : manager.getRecentLogs(JOURNAL_TOOL_READ_CAP);
    const results = searchLogEntries(pool, query, limit);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            query,
            count: results.length,
            results,
            source: jp ? "journal" : "child",
          }),
        },
      ],
    };
  },
);

// ── boot ──────────────────────────────────────────────────────────────────────
const transport = new StdioServerTransport();
await server.connect(transport);
