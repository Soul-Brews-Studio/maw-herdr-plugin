import { readMawConfig } from './mod.readMawConfig.ts';

/** The shared fleet secret: MAW_FEDERATION_TOKEN, else `federationToken` in the maw config. Empty when none or unreadable. */
export function readFleetToken(): string {
  const fromEnv = (process.env.MAW_FEDERATION_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const value = readMawConfig().federationToken;
    return typeof value === 'string' ? value.trim() : '';
  } catch { return ''; }
}
