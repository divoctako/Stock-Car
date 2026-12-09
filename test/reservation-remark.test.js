import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { executeWrite, readState, setup } from '../lib/db.js';
import { snapshot } from '../lib/domain.js';

test('reservation remarks persist and are cleared when leaving the reserved status', async () => {
  const pg = new PGlite();
  const db = { query: (...args) => pg.query(...args), connect: async () => ({ query: (...args) => pg.query(...args), release() {} }) };
  let request = 0;
  const fields = { vin: 'RESERVED-VIN', model: 'Stock Atto 3', submodel: 'A' };
  const write = (action, payload) => executeWrite({ action, role: 'keeper', carId: 1, payload, requestId: `remark-test-${++request}` }, action, db);
  try {
    await setup(db);
    await write('addCar', { ...fields, status: 'Reserved', reservationRemark: '  คุณเอ\nรับรถวันศุกร์  ' });
    let state = await readState(db);
    assert.equal(state.cars[0].reservationRemark, 'คุณเอ\nรับรถวันศุกร์');
    assert.equal(snapshot(state, '', 'sales').cars[0].reservationRemark, 'คุณเอ\nรับรถวันศุกร์');
    assert.equal(snapshot(state, '', 'claim').cars[0].reservationRemark, undefined);
    await assert.rejects(executeWrite({ action: 'updateCar', carId: 1, role: 'sales', _session: { role: 'sales', version: 0 },
      payload: { ...fields, status: 'Reserved', reservationRemark: 'ห้ามแก้ไข' }, requestId: 'remark-test-sale-edit' }, 'sale-edit', db), error => error.status === 403);
    await write('updateCar', { ...fields, status: 'Reserved', reservationRemark: 'คุณบี' });
    await write('updateCar', { ...fields, status: 'Reserved' });
    assert.equal((await readState(db)).cars[0].reservationRemark, 'คุณบี');
    await write('updateCar', { ...fields, status: 'Available', reservationRemark: 'ต้องถูกล้าง' });
    assert.equal(snapshot(await readState(db), '', 'sales').cars[0].reservationRemark, undefined);
    await write('updateCar', { ...fields, status: 'Reserved' });
    assert.equal((await readState(db)).cars[0].reservationRemark, '');

    await write('updateCar', { ...fields, status: 'Reserved', reservationRemark: 'คุณซี' });
    await write('transferCar', { transferDate: '2026-12-08', transferTo: 'สาขาทดสอบ' });
    assert.equal((await readState(db)).cars[0].reservationRemark, undefined);
  } finally {
    await pg.close();
  }
});
