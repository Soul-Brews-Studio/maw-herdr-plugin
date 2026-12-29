export interface ServeConfig {
  worktreeRoot: string;
  hostname: string;
  port: number;
  token: string;
  /** Absolute token-file path (never its contents), for fix commands. */
  tokenFile?: string;
  /** Mount MCP at /mcp on this listener (serve --mcp). */
  mcp?: boolean;
  insecure?: boolean;
  accessLog?: boolean;
  allowOrigins?: string[];
  /** --allow-host: names besides loopback this server answers to, as in the Host header (tailscale serve in front). */
  allowHosts?: string[];
  /** --allow-login: who may come in by such a name; tailscale serve itself puts the login in. */
  allowLogins?: string[];
  /** --more: the list command for the other computers, as argv. */
  more?: string[];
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
