import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { DELIVERY_COLUMNS, parseDeliveryCSV } from '../lib/car-import.js';
import { executeWrite, readState, setup } from '../lib/db.js';
import { initialState, previewDeliveryCsv } from '../lib/domain.js';

const header = DELIVERY_COLUMNS.join(',');
const csv = (...rows) => [header,...rows].join('\r\n');
const body = (text, expectedCarIds) => ({action:'deliverCarsCsv',role:'keeper',payload:{csv:text,expectedCarIds}});

test('delivery CSV reads repeated claim column pairs and rejects legacy formats', async () => {
  const template = await readFile(new URL('../public/stock-delivery-template.csv',import.meta.url),'utf8');
  assert.equal(template.trim(),header);
  assert.throws(() => parseDeliveryCSV('vin,salesCode\nA,01'), /customerName/);
  assert.throws(() => parseDeliveryCSV('vin,salesCode,customerName,releaseDate,sellPrice\nA,01,A,9/12/2026,500000'), /claimDetail/);
  assert.throws(() => parseDeliveryCSV(`${header.replace(/claimAmount$/,'claimDetail')}\nA,01,A,9/12/2026,500000,เคลม,1`), /เรียงเป็นคู่/);
  const state = initialState();
  state.cars = [{id:1,vin:'VIN-1',status:'Reserved'},{id:2,vin:'FLOOR-2',status:'FloorPlan'},{id:3,vin:'VIN-3',status:'Available'}];
  const result = previewDeliveryCsv(state,body('\uFEFF' + csv(
    'vin-1,001,"คุณเอ, สาขา A",9/12/2026,"1,000,000.50",ส่วนลด,"1,500.25",เงินสนับสนุน,2000,,',
    'VIN-3,001,คุณบี,2026-12-09,1000000.50,,,ค่าจัดกิจกรรม,2500,,',
    'VIN-1,001,"คุณเอ, สาขา A",2026-12-09,1000000.50,ส่วนต่าง,100',
    'VIN-1,002,คุณบี,31/2/2026,"1,2",ส่วนลด,100',
    'FLOOR-2,003,คุณซี,2026-12-09,500000,ส่วนลด,100',
    'MISSING,004,คุณดี,2026-12-09,500000,ส่วนลด,100',
    'VIN-1,001,"คุณเอ, สาขา A",2026-12-09,1000000.50,,',
    'VIN-1,001,"คุณเอ, สาขา A",2026-12-09,1000000.50,ส่วนลด,0',
    'VIN-1,001,"คุณเอ, สาขา A",2026-12-09,1000000.50,ส่วนลด|เงินสนับสนุน,500|2500',
    'VIN-1,001,"คุณเอ, สาขา A",2026-12-09,1000000.50,ส่วนลด,500,,2500,ค่าจัดกิจกรรม,'
  )));
  assert.equal(result.valid,2);
  assert.deepEqual(result.rows[0].fields,{salesCode:'001',customerName:'คุณเอ, สาขา A',releaseDate:'2026-12-09',sellPrice:1000000.50});
  assert.deepEqual(result.rows[0].claims,[{detail:'ส่วนลด',amount:1500.25},{detail:'เงินสนับสนุน',amount:2000}]);
  assert.deepEqual(result.rows[1].claims,[{detail:'ค่าจัดกิจกรรม',amount:2500}]);
  assert.equal(result.rows[2].line,4);
  assert.match(result.rows[2].errors.join(' '),/VIN ซ้ำกับแถว 2/);
  assert.match(result.rows[3].errors.join(' '),/วันที่ส่งมอบ.*ราคาขาย/);
  assert.match(result.rows[4].errors.join(' '),/ไม่ได้อยู่ในสต๊อก/);
  assert.match(result.rows[5].errors.join(' '),/ไม่พบ VIN/);
  assert.match(result.rows[6].errors.join(' '),/กรุณาระบุรายการเคลมอย่างน้อย 1 รายการ/);
  assert.match(result.rows[7].errors.join(' '),/ยอดเคลมต้องมากกว่า 0/);
  assert.match(result.rows[8].errors.join(' '),/กรุณาแยกเคลมเป็นคู่คอลัมน์/);
  assert.match(result.rows[9].errors.join(' '),/เคลมรายการที่ 2 กรุณาระบุรายละเอียดเคลม/);
  assert.match(result.rows[9].errors.join(' '),/เคลมรายการที่ 3 กรุณาระบุยอดเคลม/);
  assert.equal(state.cars[0].status,'Reserved');
});

test('delivery CSV rejects stale or invalid batches and saves accepted cars together', async () => {
  const pg = new PGlite();
  const db = {query:(...args)=>pg.query(...args),connect:async()=>({query:(...args)=>pg.query(...args),release(){}})};
  let index = 0;
  const write = (action, fields) => executeWrite({action,role:'admin',requestId:`delivery-csv-test-${++index}`,...fields},action,db);
  try {
    await setup(db);
    for (const vin of ['BATCH-1','BATCH-2','BATCH-3']) {
      await write('addCar',{payload:{vin,model:'Stock Atto 3',submodel:'A',status:'Reserved',reservationRemark:'จองไว้'}});
    }
    await write('addVehicleClaim',{carId:1,payload:{detail:'เคลมเดิม',amount:900}});
    const row1 = 'BATCH-1,001,คุณหนึ่ง,2026-12-09,500000,เคลมแรก,500,เคลมที่สอง,550,เคลมเพิ่ม,650';
    const row1Extra = 'BATCH-1,001,คุณหนึ่ง,9/12/2026,500000,เคลมเพิ่ม,650';
    const row2 = 'BATCH-2,002,คุณสอง,2026-12-09,600000,ส่วนลด,700';
    const row3 = 'BATCH-3,003,คุณสาม,2026-12-09,700000,ส่วนลด,900';
    const before = await readState(db);
    await assert.rejects(write('deliverCarsCsv',body(csv(row1,'BATCH-2,002,คุณสอง,2026-12-09,600000,,'),[1,2])),error => error.code==='DELIVERY_CSV_INVALID');
    await assert.rejects(write('deliverCarsCsv',body(csv(row1,row1Extra),[1,1])),error => error.code==='DELIVERY_CSV_INVALID');
    await assert.rejects(write('deliverCarsCsv',body(csv(row1,row2),[1,3])),error => error.code==='CONFLICT');
    assert.deepEqual(await readState(db),before);

    const staleCsv = csv(row1,row3);
    const stale = previewDeliveryCsv(before,body(staleCsv));
    await write('transferCar',{carId:3,payload:{transferDate:'2026-12-09',transferTo:'อีกสาขา'}});
    await assert.rejects(write('deliverCarsCsv',body(staleCsv,stale.rows.map(row=>row.carId))), error => error.code==='DELIVERY_CSV_INVALID');
    assert.equal((await readState(db)).cars[0].status,'Reserved');

    const request = {...body(csv(row1,row2),[1,2]),requestId:'delivery-csv-test-confirm'};
    const saved = await executeWrite(request,'batch',db);
    assert.match(saved.message,/ส่งมอบรถ 2 คันและเพิ่มเคลม 4 รายการ/);
    await executeWrite(request,'batch',db);
    const [first,second,third] = (await readState(db)).cars;
    assert.equal(first.status,'Delivered');
    assert.equal(first.salesCode,'001');
    assert.equal(first.reservationRemark,undefined);
    assert.deepEqual(first.claims[0],before.cars[0].claims[0]);
    assert.deepEqual(first.claims.slice(1).map(claim=>[claim.detail,claim.amount]),[['เคลมแรก',500],['เคลมที่สอง',550],['เคลมเพิ่ม',650]]);
    assert.equal(second.status,'Delivered');
    assert.equal(second.sellPrice,600000);
    assert.deepEqual(second.claims.map(claim=>[claim.detail,claim.amount]),[['ส่วนลด',700]]);
    assert.equal(third.status,'Transferred');
    assert.equal((await pg.query("SELECT count(*)::int AS count FROM audit_log WHERE action='deliverCarsCsv'")).rows[0].count,1);
  } finally {
    await pg.close();
  }
});

test('Stock uploads a delivery CSV for preview and enables confirmation only when every row passes', async () => {
  const context = vm.createContext({TextDecoder,document:{readyState:'loading',addEventListener(){}}});
  const source = await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  vm.runInContext(source.replace("if (document.readyState === 'loading')", "globalThis.ui={S,loadCarCSV,viewModal,doConfirm,setHandlers(preview,save){api=preview;call=save;render=function(){};}};\nif (document.readyState === 'loading')"),context);
  const {S,loadCarCSV,viewModal,doConfirm,setHandlers} = context.ui;
  S.role = 'keeper';
  S.modal = {type:'deliver-csv'};
  S.form = {};
  const state = initialState();
  state.cars = [{id:1,vin:'A',status:'Available'}];
  let calls = 0;
  setHandlers((action,request) => {
    assert.equal(action,'previewDeliveryCsv');
    return previewDeliveryCsv(state,request);
  },(action,request) => {
    calls++;
    assert.equal(action,'deliverCarsCsv');
    assert.equal(request.payload.expectedCarIds.join(','),'1');
  });
  const file = text => ({name:'delivery.csv',size:Buffer.byteLength(text),arrayBuffer:async()=>new TextEncoder().encode(text)});
  await loadCarCSV(file(csv('A,001,คุณหนึ่ง,2026-12-09,500000,,')));
  assert.match(viewModal(), /data-act="confirm" disabled/);
  doConfirm();
  assert.equal(calls,0);
  await loadCarCSV(file(csv('A,001,คุณหนึ่ง,2026-12-09,500000,ส่วนลด,500,ค่าจัดกิจกรรม,650')));
  assert.match(viewModal(), /<strong>1<\/strong> คัน \/ <strong>2<\/strong> เคลม \/ <strong>1<\/strong> แถว/);
  assert.match(viewModal(), /ส่วนลด · 500.*ค่าจัดกิจกรรม · 650/);
  assert.match(viewModal(), /data-act="confirm">ยืนยันส่งมอบทั้งหมด/);
  doConfirm();
  assert.equal(calls,1);
});
