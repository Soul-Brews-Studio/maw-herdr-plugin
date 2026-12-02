/** Requests the MCP route built itself (their URL has no listen port and no caller headers but X-Maw-From). */
export const viaMcp = new WeakSet<Request>();
