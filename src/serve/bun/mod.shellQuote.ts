/** POSIX single quotes, always: for fix commands built from caller-controlled values. */
export const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;
