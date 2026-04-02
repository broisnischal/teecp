#!/usr/bin/env bun
import { mkdirSync } from "node:fs";
import { dirname, resolve, isAbsolute } from "node:path";
import { classifyLevel } from "./core/classifier.ts";
import { appendJournalEntry, clearJournalFile } from "./core/journal.ts";

function usage(): string {
  return `teecp-pipe — pass-through stdin to stdout and append classified NDJSON to a journal file.

Usage:
  npm run dev 2>&1 | bun /path/to/teecp/src/pipe.ts [options]
  npm run dev 2>&1 | teecp-pipe [options]

Options:
  -o, --output <file>   Journal file (NDJSON LogEntry per line). Default: .tapd/journal.ndjson
  --clear               Truncate the journal file before streaming (fresh start)
  --no-stdout           Do not echo lines to stdout (journal only)
  -h, --help            Show this help

Set TAPD_JOURNAL to the same absolute path in your MCP host env so get_recent_logs / get_recent_errors read this file.

Example:
  export TAPD_JOURNAL=$PWD/.tapd/journal.ndjson
  npm run dev 2>&1 | teecp-pipe -o .tapd/journal.ndjson
  # other terminal: tail -f .tapd/journal.ndjson
`;
}

type Cli = { output: string; passStdout: boolean; clear: boolean; help: boolean };

function parseArgs(argv: string[]): Cli {
  let output: string | null = null;
  let passStdout = true;
  let clear = false;
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") {
      help = true;
      break;
    }
    if (a === "--clear") {
      clear = true;
      continue;
    }
    if (a === "--no-stdout") {
      passStdout = false;
      continue;
    }
    if (a === "-o" || a === "--output") {
      output = argv[++i] ?? "";
      continue;
    }
    if (a.startsWith("--output=")) {
      output = a.slice("--output=".length);
      continue;
    }
  }
  const fallback =
    process.env.TAPD_JOURNAL?.trim() || ".tapd/journal.ndjson";
  return {
    output: output && output.length > 0 ? output : fallback,
    passStdout,
    clear,
    help,
  };
}

function resolveJournalPath(file: string): string {
  return isAbsolute(file) ? file : resolve(process.cwd(), file);
}

async function drainStdin(
  journalAbs: string,
  passStdout: boolean,
): Promise<void> {
  const decoder = new TextDecoder();
  const stream = Bun.stdin.stream();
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
        const level = classifyLevel(text, "stdout");
        const entry = {
          ts: Date.now(),
          level,
          source: "stdout" as const,
          text,
        };
        appendJournalEntry(journalAbs, entry);
        if (passStdout) process.stdout.write(`${text}\n`);
      }
    }
    const tail = lineBuf.replace(/\r$/, "").trimEnd();
    if (tail) {
      const level = classifyLevel(tail, "stdout");
      appendJournalEntry(journalAbs, {
        ts: Date.now(),
        level,
        source: "stdout",
        text: tail,
      });
      if (passStdout) process.stdout.write(`${tail}\n`);
    }
  } finally {
    reader.releaseLock();
  }
}

const cli = parseArgs(process.argv.slice(2));
if (cli.help) {
  await Bun.write(Bun.stderr, usage());
  process.exit(0);
}

const journalAbs = resolveJournalPath(cli.output);
mkdirSync(dirname(journalAbs), { recursive: true });

if (cli.clear) {
  const r = clearJournalFile(journalAbs);
  if (!r.ok) {
    await Bun.write(Bun.stderr, `teecp-pipe: --clear failed: ${r.error}\n`);
    process.exit(1);
  }
}

await Bun.write(
  Bun.stderr,
  `teecp-pipe: journal ${journalAbs}\n  (set MCP env TAPD_JOURNAL=${journalAbs} to attach teecp MCP tools)\n`,
);

await drainStdin(journalAbs, cli.passStdout);
