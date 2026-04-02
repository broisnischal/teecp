import { mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { classifyLevel } from "./classifier.ts";
import { appendJournalEntry, resolveTapdJournalPath, searchLogEntries } from "./journal.ts";
import type { LogEntry, ProcessState } from "../types.ts";

/** In-memory ring buffer size (lines) for the MCP-spawned child. */
export const IN_MEMORY_LOG_CAP = 50_000;
const BUFFER_SIZE = IN_MEMORY_LOG_CAP;

function assertDirectory(cwd: string): void {
  if (!cwd.trim()) {
    throw new Error("cwd must be a non-empty absolute path.");
  }
  try {
    const st = statSync(cwd);
    if (!st.isDirectory()) {
      throw new Error(`cwd is not a directory: ${cwd}`);
    }
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("cwd ")) throw e;
    throw new Error(`cwd does not exist or is not accessible: ${cwd}`);
  }
}

export class ProcessManager {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private logs: LogEntry[] = [];
  private spawnGeneration = 0;
  private userStopped = false;
  private state: ProcessState = {
    status: "stopped",
    pid: null,
    command: null,
    args: [],
    cwd: null,
    startedAt: null,
    exitCode: null,
  };

  async start(command: string, args: string[], cwd: string): Promise<void> {
    if (this.state.status === "running") {
      throw new Error("A process is already running. Stop it first.");
    }

    assertDirectory(cwd);

    this.logs = [];
    this.spawnGeneration++;
    const exitGen = this.spawnGeneration;

    this.state = {
      status: "running",
      pid: null,
      command,
      args,
      cwd,
      startedAt: Date.now(),
      exitCode: null,
    };

    this.proc = Bun.spawn([command, ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env },
    });

    this.state.pid = this.proc.pid;
    const stdout = this.proc.stdout as
      | ReadableStream<Uint8Array>
      | null
      | undefined;
    const stderr = this.proc.stderr as
      | ReadableStream<Uint8Array>
      | null
      | undefined;
    this.drainStream(stdout ?? null, "stdout");
    this.drainStream(stderr ?? null, "stderr");
    this.watchExit(exitGen);
  }

  private async drainStream(
    stream: ReadableStream<Uint8Array> | null,
    source: "stdout" | "stderr",
  ): Promise<void> {
    if (!stream) return;
    const decoder = new TextDecoder();
    const reader = stream.getReader();
    let lineBuf = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        lineBuf += decoder.decode(value, { stream: true });
        const parts = lineBuf.split(/\r?\n/);
        lineBuf = parts.pop() ?? "";
        for (const raw of parts) {
          const text = raw.replace(/\r$/, "").trimEnd();
          if (!text) continue;
          this.pushLog(text, source);
        }
      }
      const tail = lineBuf.replace(/\r$/, "").trimEnd();
      if (tail) this.pushLog(tail, source);
    } catch {
      // stream closed — process exited
    }
  }

  private pushLog(text: string, source: "stdout" | "stderr"): void {
    const level = classifyLevel(text, source);
    const entry: LogEntry = { ts: Date.now(), level, source, text };
    this.logs.push(entry);
    if (this.logs.length > BUFFER_SIZE) this.logs.shift();

    const journalPath = resolveTapdJournalPath();
    if (journalPath) {
      try {
        mkdirSync(dirname(journalPath), { recursive: true });
        appendJournalEntry(journalPath, entry);
      } catch {
        // keep in-memory buffer only if journal is not writable
      }
    }
  }

  private async watchExit(expectedGen: number): Promise<void> {
    const proc = this.proc;
    if (!proc) return;
    const code = await proc.exited;
    if (expectedGen !== this.spawnGeneration) {
      // Superseded by a newer spawn (e.g. restart); do not leave userStopped stuck true.
      this.userStopped = false;
      return;
    }

    this.state.exitCode = code;
    this.state.pid = null;

    if (this.userStopped) {
      this.userStopped = false;
      this.state.status = "stopped";
      this.pushLog(
        `process exited (stopped by user, code ${code})`,
        "stdout",
      );
      return;
    }

    this.state.status = code === 0 ? "stopped" : "crashed";
    this.pushLog(
      `process exited with code ${code}`,
      code === 0 ? "stdout" : "stderr",
    );
  }

  stop(): void {
    if (!this.proc || this.state.status !== "running") {
      throw new Error("No running process to stop.");
    }
    this.userStopped = true;
    this.proc.kill();
    this.proc = null;
    this.state.status = "stopped";
    this.state.pid = null;
    this.pushLog("process killed by user", "stdout");
  }

  async restart(): Promise<void> {
    const { command, args, cwd } = this.state;
    if (!command || !cwd)
      throw new Error("Nothing to restart — start a command first.");
    if (this.state.status === "running") this.stop();
    await this.start(command, args, cwd);
  }

  getState(): ProcessState {
    return { ...this.state };
  }

  getRecentLogs(limit = 100): LogEntry[] {
    return this.logs.slice(-limit);
  }

  getErrors(limit = 50): LogEntry[] {
    return this.logs.filter((l) => l.level === "error").slice(-limit);
  }

  searchLogs(query: string, limit = 100): LogEntry[] {
    return searchLogEntries(this.logs, query, limit);
  }

  get logCount(): number {
    return this.logs.length;
  }

  /** Drop in-memory lines; does not truncate TAPD_JOURNAL on disk. */
  clearMemoryLogs(): void {
    this.logs = [];
  }
}
