import { randomInt } from 'node:crypto';

export async function listenLoopback(server, { choosePort = () => randomInt(49152, 65536), attempts = 32 } = {}) {
  let failure;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const port = choosePort();
    if (!Number.isInteger(port) || port < 49152 || port > 65535) throw new Error('Expected a safe high loopback port.');
    try {
      await new Promise((resolve, reject) => {
        const cleanup = () => { server.off('error', failed); server.off('listening', ready); };
        const failed = error => { cleanup(); reject(error); };
        const ready = () => { cleanup(); resolve(); };
        server.once('error', failed); server.once('listening', ready);
        try { server.listen(port, '127.0.0.1'); } catch (error) { failed(error); }
      });
      return;
    } catch (error) {
      if (!['EADDRINUSE', 'EACCES'].includes(error.code)) throw error;
      failure = error;
    }
  }
  throw new Error('Unable to bind a safe local daemon port after ' + attempts + ' attempts.', { cause: failure });
}
