import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

function feedbackUI(reduceMotion = false) {
  const classes = new Set();
  const row = {classList:classes,getAttribute:()=>'car-1',getClientRects:()=>[{}]};
  const result = {row,classes};
  row.classList.remove = classes.delete.bind(classes);
  const button = {textContent:'บันทึก',disabled:false,setAttribute(){},closest(){return this;}};
  const elements = {'busy-root':{},'toast-root':{},'overlay-root':{},'modal-feedback':{}};
  const context = vm.createContext({
    document:{readyState:'loading',addEventListener(){},activeElement:button,querySelector:()=>button,querySelectorAll:()=>[row],getElementById:id=>elements[id]},
    window:{matchMedia:()=>({matches:reduceMotion})},
    setTimeout(callback,delay) { if (delay === 190) result.finishAnimation = callback; },
    clearTimeout() {}
  });
  vm.runInContext(source.replace("if (document.readyState === 'loading')", "globalThis.ui={S,call,operationFeedback,bind(fn){api=fn;render=function(){};}};\nif (document.readyState === 'loading')"),context);
  return {...context.ui,result,button,elements};
}

test('a successful move animates the old row and offers the destination without opening it', async () => {
  const {S,call,result,button,elements,bind} = feedbackUI();
  S.tab = 'stock';
  S.cars = [{id:1,status:'Reserved'}];
  let finishRequest;
  let sent = 0;
  bind(() => { sent++; return new Promise(resolve => { finishRequest = resolve; }); });
  const saving = call('deliverCar',{carId:1});
  await call('deliverCar',{carId:1});
  assert.equal(sent,1);
  assert.equal(button.textContent,'กำลังบันทึก…');
  assert.equal(button.disabled,true);
  assert.equal(result.classes.has('operation-leave'),false);
  finishRequest({cars:[{id:1,status:'Delivered',claims:[]}],message:'ส่งมอบรถแล้ว'});
  await setImmediate();
  assert.equal(result.classes.has('operation-leave'),true);
  assert.equal(S.cars[0].status,'Reserved');
  result.finishAnimation();
  await saving;
  assert.equal(S.cars[0].status,'Delivered');
  assert.equal(S.tab,'stock');
  assert.match(elements['toast-root'].innerHTML,/ไปที่เคลมเงิน/);
});

test('an edit highlights the saved row and a rejected update keeps the form data', async () => {
  const {S,call,bind,elements,result} = feedbackUI(true);
  S.tab = 'stock';
  S.cars = [{id:1,status:'Available'}];
  S.modal = {type:'edit',carId:1};
  S.form = {vin:'TEST-VIN'};
  bind(async () => { throw new Error('บันทึกไม่สำเร็จ'); });
  await call('updateCar',{carId:1});
  assert.equal(S.form.vin,'TEST-VIN');
  assert.equal(elements['modal-feedback'].textContent,'บันทึกไม่สำเร็จ');
  assert.equal(result.classes.has('operation-highlight'),false);
  bind(async () => ({cars:[{id:1,status:'Reserved'}],message:'บันทึกแล้ว'}));
  await call('updateCar',{carId:1});
  assert.equal(result.classes.has('operation-highlight'),true);
  assert.match(elements['toast-root'].innerHTML,/บันทึกแล้ว/);
  assert.doesNotMatch(elements['toast-root'].innerHTML,/toast-destination/);
});

test('claim feedback follows the receipt and inspection status of the saved record', () => {
  const {S,operationFeedback} = feedbackUI();
  const paid = {id:2,amount:100,amountReceived:100,dateReceived:'2026-12-09'};
  S.tab = 'claims';
  assert.equal(operationFeedback('saveClaims',{carId:1},{cars:[{id:1,claims:[paid]}]}).destination.tab,'inspect');
  S.tab = 'inspect';
  const feedback = operationFeedback('markInspected',{carId:0,claimId:2},{otherClaims:[{...paid,inspected:true}]});
  assert.equal(feedback.destination.tab,'claimsdone');
  assert.equal(feedback.destination.scope,'other');
  assert.equal(feedback.leaving.join(','),'claim-2');
});
