export type LogLevel = "info" | "warn" | "error";

export interface LogEntry {
  ts: number;
  level: LogLevel;
  source: "stdout" | "stderr";
  text: string;
}

export interface ProcessState {
  status: "stopped" | "running" | "crashed";
  pid: number | null;
  command: string | null;
  args: string[];
  cwd: string | null;
  startedAt: number | null;
  exitCode: number | null;
}
