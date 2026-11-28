import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('./public/', import.meta.url)));
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png' };
const lan = process.argv.includes('--lan');
const open = process.argv.includes('--open');
const portArg = process.argv.find((argument) => argument.startsWith('--port='));
const port = portArg ? Number(portArg.slice(7)) : 8127;

const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const file = resolve(root, pathname === '/' ? 'index.html' : `.${pathname}`);
    const type = mime[extname(file)];
    if (!file.startsWith(root + sep) || !type) throw new Error('Not a public file');
    const body = await readFile(file);
    response.writeHead(200, { 'Content-Type': `${type}${type.startsWith('text/') ? '; charset=utf-8' : ''}`, 'Cache-Control': 'no-store' });
    response.end(request.method === 'HEAD' ? undefined : body);
  } catch {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Not found');
  }
});

server.listen(port, lan ? '0.0.0.0' : '127.0.0.1', () => {
  const actualPort = server.address().port;
  const localUrl = `http://127.0.0.1:${actualPort}/`;
  console.log(`Local  ${localUrl}`);
  if (open && process.platform === 'win32') {
    const browser = spawn('cmd.exe', ['/d', '/c', 'start', '', localUrl], { stdio: 'ignore', windowsHide: true });
    browser.on('error', (error) => console.error(error.message));
    browser.unref();
  }
  if (lan) {
    for (const address of Object.values(networkInterfaces()).flat()) {
      if (address.family === 'IPv4' && !address.internal) console.log(`LAN    http://${address.address}:${actualPort}/`);
    }
  }
});
