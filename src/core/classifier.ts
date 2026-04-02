import type { LogLevel } from "../types.ts";

const ERROR_PATTERNS = [
  /\berror\b/i,
  /\bexception\b/i,
  /\bfailed\b/i,
  /\bfatal\b/i,
  /\buncaught\b/i,
  /\bcrash\b/i,
  /\bcannot\b/i,
  /\bunhandled\b/i,
  /EADDRINUSE/,
  /ECONNREFUSED/,
  /ETIMEDOUT/,
  /ENOTFOUND/,
  /EACCES/,
  /EPERM/,
  /ERR_/,
  /exit code [^0]/i,
  /panic:/i,
];

const WARN_PATTERNS = [
  /\bwarn(ing)?\b/i,
  /\bdeprecated\b/i,
  /\bslow\b/i,
  /\bretry\b/i,
  /\bfallback\b/i,
  /\btimeout\b/i,
];

export function classifyLevel(
  text: string,
  source: "stdout" | "stderr",
): LogLevel {
  if (source === "stderr") {
    for (const p of WARN_PATTERNS) if (p.test(text)) return "warn";
    return "error";
  }
  for (const p of ERROR_PATTERNS) if (p.test(text)) return "error";
  for (const p of WARN_PATTERNS) if (p.test(text)) return "warn";
  return "info";
}
