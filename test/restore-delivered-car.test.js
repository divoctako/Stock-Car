import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { executeWrite, readState, setup } from '../lib/db.js';

test('returning a delivered car to stock deletes only its confirmed claims', async () => {
  const pg = new PGlite();
  const db = { query: (...args) => pg.query(...args), connect: async () => ({ query: (...args) => pg.query(...args), release() {} }) };
  const write = (action, payload, carId = 1) => executeWrite({ action, carId, role: 'admin', payload, requestId: `delivery-report-${action}-${carId}` }, action, db);
  try {
    await setup(db);
    await write('addCar', { vin: 'DELIVERY', model: 'Stock Atto 3', submodel: 'A', buyPrice: 100 });
    await write('addCar', { vin: 'KEEP', model: 'Stock Atto 3', submodel: 'A', buyPrice: 100 }, 2);
    await write('addVehicleClaim', { detail: 'เคลมรถอีกคัน', amount: 30 }, 2);
    await write('deliverCar', { salesCode: 'S001', customerName: 'ลูกค้าทดสอบ', releaseDate: '2026-10-01', sellPrice: 500, claims: [{ detail: 'เดิม', amount: 10 }] });
    const [before, otherCar] = (await readState(db)).cars;
    await assert.rejects(write('restoreTransferredCar', { status: 'Available' }), error => error.status === 409);
    await assert.rejects(write('restoreDeliveredCar', { status: 'Available', claimIds: [] }), error => error.status === 409);
    assert.deepEqual((await readState(db)).cars[0], before);
    const payload = { status: 'Available', claimIds: before.claims.map(claim => claim.id) };
    await write('restoreDeliveredCar', payload);
    await write('restoreDeliveredCar', payload);
    const [after, untouched] = (await readState(db)).cars;
    assert.deepEqual(after, { ...before, status: 'Available', salesCode: '', customerName: '', releaseDate: '', sellPrice: 0, claims: [], inspected: false });
    assert.deepEqual(untouched, otherCar);
    assert.deepEqual((await pg.query('SELECT car_id FROM claims ORDER BY id')).rows, [{ car_id: 2 }]);
    const { rows } = await pg.query("SELECT car_id FROM audit_log WHERE action = 'restoreDeliveredCar'");
    assert.deepEqual(rows, [{ car_id: 1 }]);
  } finally {
    await pg.close();
  }
});

test('claim tab offers stock restoration for delivered cars only, including cars outside the pending queue', async () => {
  const context = vm.createContext({ document: { readyState: 'loading', addEventListener() {}, getElementById() { return null; } } });
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  vm.runInContext(source.replace("if (document.readyState === 'loading')", "globalThis.ui={S,derive,viewSidebar,viewTab,viewModal,doConfirm,setCall(fn){call=fn;}};\nif (document.readyState === 'loading')"), context);
  const { S, derive, viewSidebar, viewTab, viewModal, doConfirm, setCall } = context.ui;
  S.cars = [
    { id: 1, status: 'Delivered', vin: 'PENDING-VIN', claims: [{ id: 21, amount: 100 }] },
    { id: 2, status: 'Transferred', vin: 'TRANSFER-VIN' },
    { id: 3, status: 'Delivered', vin: 'NO-CLAIM-VIN', customerName: 'ลูกค้าทดสอบ', claimsNotProvided: true },
    { id: 4, status: 'Delivered', vin: 'PAID-VIN', inspected: true, claims: [{ amount: 500, amountReceived: 500, dateReceived: '2026-10-02' }] },
    { id: 5, status: 'Available', vin: 'STOCK-VIN', claims: [{ amount: 100 }] },
  ];
  S.tab = 'claims';
  S.role = S.sessionRole = 'admin';
  assert.doesNotMatch(viewSidebar(derive()), /รายงานส่งมอบ|data-v="deliveries"/);
  assert.match(viewTab(derive()), /open-restore-delivery" data-id="1"/);
  assert.match(viewTab(derive()), /open-restore-delivery" data-id="3"/);
  assert.match(viewTab(derive()), /open-restore-delivery" data-id="4"/);
  assert.doesNotMatch(viewTab(derive()), /open-restore-delivery" data-id="5"/);
  assert.doesNotMatch(viewTab(derive()), /TRANSFER-VIN/);
  S.claimQuery = 'ลูกค้าทดสอบ';
  assert.match(viewTab(derive()), /<details class="stock-reports" open>.*NO-CLAIM-VIN/);
  assert.doesNotMatch(viewTab(derive()), /PENDING-VIN/);
  S.claimQuery = '';
  S.claimScopes.claims = 'other';
  assert.doesNotMatch(viewTab(derive()), /open-restore-delivery/);
  S.claimScopes.claims = 'vehicle';
  S.role = S.sessionRole = 'keeper';
  assert.match(viewTab(derive()), /PENDING-VIN/);
  assert.doesNotMatch(viewTab(derive()), /open-restore-delivery/);

  S.role = S.sessionRole = 'admin';
  S.modal = { type: 'restore-delivery', carId: 1 };
  S.form = { status: 'Reserved', claimIds: [21] };
  assert.match(viewModal(), /value="Reserved" selected/);
  assert.match(viewModal(), /รายการเคลมของรถคันนี้จะถูกลบถาวร 1 รายการ/);
  let sent;
  setCall((action, body) => { sent = [action, body.carId, body.payload.status, ...body.payload.claimIds]; });
  doConfirm();
  assert.deepEqual(sent, ['restoreDeliveredCar', 1, 'Reserved', 21]);
});
