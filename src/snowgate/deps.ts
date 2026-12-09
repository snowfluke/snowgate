// What every Snowgate tool may use. The CLI creates these once, so state such
// as background processes and pending confirmations outlives each MCP request
// (Gemini opens a new session for every chat turn).
export type SnowgateDeps = {
  folder: string;
  log: (line: string) => void;
  now: () => number;
};
