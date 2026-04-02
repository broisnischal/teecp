import {
  appendFileSync,
  openSync,
  readSync,
  closeSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type { LogEntry } from "../types.ts";

/** Max bytes read from the end of the journal file (large logs / long sessions). */
export const JOURNAL_TAIL_MAX_BYTES = 64 * 1024 * 1024;

/** Upper bound for MCP tools when reading from journal (entries). */
export const JOURNAL_TOOL_READ_CAP = 50_000;

/** Path from `TAPD_JOURNAL` (absolute or relative to MCP server cwd). */
export function resolveTapdJournalPath(): string | null {
  const p = process.env.TAPD_JOURNAL?.trim();
  if (!p) return null;
  return isAbsolute(p) ? p : resolve(process.cwd(), p);
}

function isValidLogEntry(o: unknown): o is LogEntry {
  if (!o || typeof o !== "object") return false;
  const e = o as Record<string, unknown>;
  return (
    typeof e.ts === "number" &&
    typeof e.text === "string" &&
    (e.source === "stdout" || e.source === "stderr") &&
    (e.level === "info" || e.level === "warn" || e.level === "error")
  );
}

export function appendJournalEntry(path: string, entry: LogEntry): void {
  appendFileSync(path, `${JSON.stringify(entry)}\n`, "utf8");
}

/** Raw lines from the last up-to-JOURNAL_TAIL_MAX_BYTES window (newest at end of array). */
function readJournalTailWindowLines(path: string): string[] | null {
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(path);
  } catch {
    return null;
  }
  if (!st.isFile() || st.size === 0) return [];

  const fd = openSync(path, "r");
  try {
    const readSize = Math.min(st.size, JOURNAL_TAIL_MAX_BYTES);
    const buf = Buffer.alloc(readSize);
    readSync(fd, buf, 0, readSize, st.size - readSize);
    let text = buf.toString("utf8");
    if (st.size > readSize) {
      const nl = text.indexOf("\n");
      if (nl === -1) return [];
      text = text.slice(nl + 1);
    }
    return text.split(/\r?\n/);
  } finally {
    closeSync(fd);
  }
}

export function readJournalTail(
  path: string,
  maxEntries: number,
): LogEntry[] {
  const rawLines = readJournalTailWindowLines(path);
  if (rawLines === null) return [];
  const out: LogEntry[] = [];
  for (let i = rawLines.length - 1; i >= 0 && out.length < maxEntries; i--) {
    const line = rawLines[i]?.trim();
    if (!line) continue;
    try {
      const o = JSON.parse(line) as unknown;
      if (isValidLogEntry(o)) out.push(o);
    } catch {
      // skip bad lines
    }
  }
  return out.reverse();
}

/** Last `limit` entries with level `error` within the tail byte window (not “last N lines then filter”). */
export function readJournalTailErrors(path: string, limit: number): LogEntry[] {
  const rawLines = readJournalTailWindowLines(path);
  if (rawLines === null) return [];
  const out: LogEntry[] = [];
  for (let i = rawLines.length - 1; i >= 0 && out.length < limit; i--) {
    const line = rawLines[i]?.trim();
    if (!line) continue;
    try {
      const o = JSON.parse(line) as unknown;
      if (isValidLogEntry(o) && o.level === "error") out.push(o);
    } catch {
      // skip bad lines
    }
  }
  return out.reverse();
}

/**
 * Truncate the journal to empty. Creates parent dirs only if you use append after; this overwrites/creates the file.
 */
export function clearJournalFile(path: string): { ok: true } | { ok: false; error: string } {
  try {
    writeFileSync(path, "", "utf8");
    return { ok: true };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { ok: false, error: message };
  }
}

export function searchLogEntries(
  logs: LogEntry[],
  query: string,
  limit: number,
): LogEntry[] {
  let matcher: (text: string) => boolean;
  try {
    const re = new RegExp(query, "i");
    matcher = (text) => re.test(text);
  } catch {
    const q = query.toLowerCase();
    matcher = (text) => text.toLowerCase().includes(q);
  }
  return logs.filter((l) => matcher(l.text)).slice(-limit);
}

/** Rough line count estimate from file size and a tail sample (for get_status). */
export function journalEntryCountHint(path: string): number {
  try {
    const st = statSync(path);
    if (!st.isFile() || st.size === 0) return 0;
    const maxSample = 512 * 1024;
    const readLen = Math.min(st.size, maxSample);
    const offset = st.size > maxSample ? st.size - maxSample : 0;
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(readLen);
      readSync(fd, buf, 0, readLen, offset);
      let text = buf.toString("utf8");
      if (offset > 0) {
        const nl = text.indexOf("\n");
        if (nl === -1) return 0;
        text = text.slice(nl + 1);
      }
      const linesInSample = text.split("\n").filter((l) => l.trim()).length;
      if (st.size <= maxSample || linesInSample === 0) {
        return Math.max(0, linesInSample);
      }
      return Math.max(1, Math.floor((linesInSample / readLen) * st.size));
    } finally {
      closeSync(fd);
    }
  } catch {
    return 0;
  }
}
