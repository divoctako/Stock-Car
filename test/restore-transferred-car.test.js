import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { executeWrite, readState, setup } from '../lib/db.js';

test('Admin can return a transferred car to stock once and retain its claims and transfer audit', async () => {
  const pg = new PGlite();
  const db = { query: (...args) => pg.query(...args), connect: async () => ({ query: (...args) => pg.query(...args), release() {} }) };
  const write = (action, fields = {}) => executeWrite({ carId: 1, role: 'admin', action, requestId: `restore-test-${action}`, ...fields }, action, db);
  try {
    await setup(db);
    await write('addCar', { payload: { vin: 'RESTORE', model: 'Stock Atto 3', submodel: 'A', buyPrice: 100 } });
    await write('addVehicleClaim', { payload: { detail: 'Claim', amount: 10 } });
    await write('transferCar', { payload: { transferDate: '2026-10-01', transferTo: 'สาขาอื่น' } });
    const [transferred] = (await readState(db)).cars;

    await assert.rejects(write('restoreTransferredCar', { payload: { status: 'Delivered' } }), error => error.status === 400);
    await write('restoreTransferredCar', { payload: { status: 'Reserved' } });
    await write('restoreTransferredCar', { payload: { status: 'Reserved' } });
    await assert.rejects(write('restoreTransferredCar', { requestId: 'restore-test-duplicate-request', payload: { status: 'Reserved' } }), error => error.status === 409);

    const [restored] = (await readState(db)).cars;
    assert.deepEqual(restored, { ...transferred, status: 'Reserved', transferDate: '', transferTo: '' });
    const { rows } = await pg.query("SELECT car_id FROM audit_log WHERE action = 'restoreTransferredCar'");
    assert.deepEqual(rows, [{ car_id: 1 }]);
  } finally {
    await pg.close();
  }
});
