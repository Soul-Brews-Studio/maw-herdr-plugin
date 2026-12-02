export interface ServeConfig {
  worktreeRoot: string;
  hostname: string;
  port: number;
  token: string;
  /** Absolute token-file path (never its contents), for fix commands. */
  tokenFile?: string;
  /** Mount MCP at /mcp on this listener (serve --mcp). */
  mcp?: boolean;
  /** serve --allow-lifecycle: enables POST /api/lifecycle (restart, kill, close). Off by default. */
  allowLifecycle?: boolean;
  insecure?: boolean;
  accessLog?: boolean;
  allowOrigins?: string[];
  demoMinutes?: number;
  /** --demo: writes open without a token until demoExpiresAt (epoch ms). */
  demoWrites?: boolean;
  demoExpiresAt?: number;
  dataDir: string;
  binary: string;
  wakeEngine: string;
  explicitWakeEngine?: string;
  engine: boolean;
  node: string;
  agents: Record<string,string>;
  namedPeers?: {name:string;url:string}[];
}

export class HTTPError extends Error {
  constructor(public status: number, message: string, public body?: Record<string, unknown>) { super(message); }
}
