import { connect } from 'node:net';

function answers(host: string, port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect({ host, port });
    const done = (value: boolean) => { clearTimeout(timer); socket.destroy(); resolve(value); };
    const timer = setTimeout(() => done(false), 1000);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** Bun shares a taken port without an error, and then either server may answer. So ask first whether somebody is there. */
export async function refuseTakenPort(hostname: string, port: number): Promise<void> {
  if (!port) return;
  const hosts = hostname === 'localhost' ? ['127.0.0.1', '::1'] : [hostname];
  if ((await Promise.all(hosts.map(host => answers(host, port)))).includes(true)) {
    throw new Error(`port ${port} on ${hostname} is taken: another server answers there, so this one did not start. See which one:\n  lsof -nP -iTCP:${port} -sTCP:LISTEN`);
  }
}
