import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('a reservation saved in Demo is visible after a new login and a server restart', { timeout: 10000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stock-demo-test-'));
  const stateFile = join(directory, 'state.json');
  const script = fileURLToPath(new URL('../scripts/demo.mjs', import.meta.url));
  const port = 22000 + process.pid % 20000;
  const base = `http://127.0.0.1:${port}`;
  let server;

  async function start() {
    const env = { ...process.env, PORT: String(port), DEMO_STATE_FILE: stateFile };
    delete env.DEMO_SNAPSHOT;
    server = spawn(process.execPath, [script], { env });
    await Promise.race([
      once(server.stdout, 'data'),
      once(server, 'exit').then(([code]) => { throw new Error(`Demo exited with code ${code}`); })
    ]);
  }

  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const stopped = once(server, 'exit');
    server.kill();
    await stopped;
  }

  async function login(role) {
    const response = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role, pin: 'demo1234' }) });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie').split(';')[0];
    return async body => {
      const result = await fetch(`${base}/api/stock`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
      assert.equal(result.status, 200);
      return result.json();
    };
  }

  try {
    await start();
    const admin = await login('admin');
    const initial = await admin({ action: 'bootstrap' });
    const car = initial.cars.find(item => item.status === 'Reserved');
    const reservationRemark = 'ลูกค้าทดสอบบันทึกหลังเปิดใหม่';
    await admin({ action: 'updateCar', carId: car.id, role: 'admin', requestId: 'demo-reservation-test', payload: { ...car, reservationRemark } });
    const readRemark = async () => (await (await login('sales'))({ action: 'bootstrap' })).cars.find(item => item.id === car.id).reservationRemark;
    assert.equal(await readRemark(), reservationRemark);
    await stop();
    await start();
    assert.equal(await readRemark(), reservationRemark);
  } finally {
    await stop();
    await rm(stateFile, { force: true });
    await rmdir(directory);
  }
});
