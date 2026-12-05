import tls from 'node:tls';

export function tlsDaysLeft(host, port = 443, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, servername: host });
    const fail = (e) => { socket.destroy(); reject(e); };
    socket.setTimeout(timeoutMs, () => fail(new Error('tls_timeout')));
    socket.once('error', fail);
    socket.once('secureConnect', () => {
      const cert = socket.getPeerCertificate();
      socket.end();
      const t = Date.parse(cert && cert.valid_to);
      if (Number.isNaN(t)) return reject(new Error('tls_no_certificate'));
      resolve((t - Date.now()) / 86400000);
    });
  });
}
