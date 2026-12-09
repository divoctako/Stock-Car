import { parseCarCSV, parseDeliveryCSV } from './car-import.js';
import { hashPassword,encryptPassword } from './passwords.js';
export class AppError extends Error {
  constructor(message, status = 400, code = 'VALIDATION') {
    super(message); this.status = status; this.code = code;
  }
}
const str = value => String(value ?? '').trim();
export const systemStatuses=['Delivered','Transferred','FloorPlan'];
export function isStockStatus(status) {return typeof status==='string' && !!status.trim() && !systemStatuses.includes(status);}
export function stockStatusValues(config={}) {return [...new Set(['Available','Reserved',...(Array.isArray(config.stockStatuses)?config.stockStatuses:[])])];}
export function resolveStockStatus(value,config={}) {
  const raw=str(value),key=raw.normalize('NFKC').toLocaleLowerCase();
  if(!raw)return 'Available';
  const values=stockStatusValues(config),direct=values.find(item=>item.normalize('NFKC').toLocaleLowerCase()===key);
  if(direct)return direct;
  if(raw==='พร้อมขาย')return 'Available';if(raw==='จอง')return 'Reserved';
  return values.find(item=>config.statusLabels?.[item]?.normalize('NFKC').toLocaleLowerCase()===key);
}
const requireValue = (value, message) => { if (!str(value)) throw new AppError(message); return str(value); };
function money(value, label = 'จำนวนเงิน') {
  if (value === '' || value == null) return 0;
  const n = Number(String(value).replace(/,/g, ''));
  if (!Number.isFinite(n) || n < 0) throw new AppError(label + 'ต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป');
  return n;
}
function date(value, required = false) {
  const s = str(value);
  if (!s && !required) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !Number.isFinite(Date.parse(s)) || new Date(s).toISOString().slice(0, 10) !== s)
    throw new AppError('กรุณาระบุวันที่ที่ถูกต้อง (YYYY-MM-DD)');
  return s;
}
function spreadsheetDate(value) {
  const match=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  return date(match ? `${match[3]}-${match[2].padStart(2,'0')}-${match[1].padStart(2,'0')}` : value, true);
}
export function today() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const get = type => parts.find(p => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
export function initialState() {
  return {
    config: {
      models: ['Stock Atto 3', 'Stock Dolphin', 'Stock Seal', 'Stock Sealion 6', 'Stock Sealion 7', 'Stock M6', 'Stock Han', 'Stock Tang'],
      colors: ['ขาว', 'ดำ', 'เทา', 'เงิน', 'ฟ้า', 'น้ำเงิน', 'แดง', 'เขียว'],
      colorHex: { 'ขาว': '#eef0f2', 'ดำ': '#22262b', 'เทา': '#8b9099', 'เงิน': '#c3c8ce', 'ฟ้า': '#6db3e8', 'น้ำเงิน': '#213a8f', 'แดง': '#c0392b', 'เขียว': '#2e7d32' },
      locations: ['ไม่ระบุ Location'], banks: [], settings: { brandName: 'Stock' }
    },
    cars: [], otherClaims: [], nextCarId: 1, nextClaimId: 1
  };
}
export const readActions = new Set(['bootstrap', 'refresh']);
export const writeActions = new Set(['deleteCar','saveRolePassword','addFloorCar','updateFloorCar','promoteFloorCar','importCars', 'addCar', 'updateCar', 'transferCar', 'restoreTransferredCar', 'deliverCar', 'deliverCarsCsv', 'restoreDeliveredCar', 'addVehicleClaim', 'saveClaims', 'markInspected', 'saveConfig']);
export function snapshot(state, message = '', role = 'admin') {
  let cars=state.cars,otherClaims=state.otherClaims,config=state.config;
  if(role==='sales') {
    cars=cars.filter(car=>isStockStatus(car.status)).map(({claims,salesCode,customerName,releaseDate,sellPrice,transferDate,transferTo,reservationRemark,...car})=>({
      ...car,claims:[],...(car.status==='Reserved' && reservationRemark ? {reservationRemark} : {})
    }));
    otherClaims=[];config={...config,banks:[]};
  }
  if(role==='claim') {
    const keys=['id','vin','model','submodel','color','location','status','claims','salesCode','customerName','releaseDate','sellPrice','inspected','claimsNotProvided'];
    cars=cars.filter(car=>car.status!=='FloorPlan').map(car=>Object.fromEntries(keys.filter(key=>car[key]!==undefined).map(key=>[key,car[key]])));
  }
  return { ok: true, version: '4.0-vercel-native', today: today(), accessCodeRequired: true,
    config, configRevision: state.configRevision || 0, cars, otherClaims,
    rolePasswordStatus:role==='admin'?Object.fromEntries(['admin','keeper','sales','claim'].map(role=>[role,!!state.roleCredentials?.[role]])):{}, message };
}
export function validateConfig(input, previous = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('ข้อมูลตั้งค่าไม่ถูกต้อง');
  const output = { ...previous };
  const stockStatuses=input.stockStatuses===undefined?previous.stockStatuses:input.stockStatuses;
  if(stockStatuses!==undefined) {
    if(!Array.isArray(stockStatuses)||stockStatuses.length<2||stockStatuses.length>200||stockStatuses[0]!=='Available'||stockStatuses[1]!=='Reserved')throw new AppError('สถานะต้องมี Available และ Reserved เป็นสองรายการแรก');
    const seen=new Set();
    output.stockStatuses=stockStatuses.map(value=>{
      if(typeof value!=='string'||!value.trim()||value.trim().length>80)throw new AppError('ชื่อสถานะต้องไม่ว่างและยาวไม่เกิน 80 ตัวอักษร');
      const label=value.trim(),key=label.normalize('NFKC').toLocaleLowerCase();
      if(seen.has(key)||[...systemStatuses,'พร้อมขาย','จอง','ส่งมอบแล้ว','ตัดขายแล้ว','__proto__','constructor','prototype'].some(item=>item.toLocaleLowerCase()===key))throw new AppError('ชื่อสถานะซ้ำหรือเป็นสถานะสงวนของระบบ');
      seen.add(key);return label;
    });
  }
  const titles = { models: 'รุ่นรถ', colors: 'สี', locations: 'สถานที่', banks: 'บัญชีธนาคาร' };
  if(input.claimTypes!==undefined || previous.claimTypes!==undefined)titles.claimTypes='รายการเคลม';
  for (const key of Object.keys(titles)) {
    const values = key==='claimTypes' && input[key]===undefined ? previous[key]??[] : input[key];
    const optional=['banks','claimTypes'].includes(key);
    if (!Array.isArray(values) || values.length > 200 || (!optional && !values.length))
      throw new AppError(`${titles[key]}ต้องมี ${optional ? '0' : '1'}–200 รายการ`);
    const seen = new Set();
    output[key] = values.map(value => {
      if (typeof value !== 'string' || !value.trim() || value.trim().length > 240) throw new AppError(`${titles[key]}ต้องไม่ว่างและยาวไม่เกิน 240 ตัวอักษร`);
      const label = value.trim();
      const normalized = label.normalize('NFKC').toLocaleLowerCase();
      if (seen.has(normalized)) throw new AppError(`${titles[key]}มีรายการซ้ำ: ${label}`);
      seen.add(normalized); return label;
    });
  }
  output.colorHex = { ...(previous.colorHex || {}) };
  output.colors.forEach((name, index) => {
    const hex = input.colorHex?.[input.colors[index]];
    if (!/^#[0-9a-f]{6}$/i.test(hex || '')) throw new AppError('กรุณาเลือกค่าสีให้ครบทุกรายการ');
    Object.defineProperty(output.colorHex, name, { value: hex.toLowerCase(), enumerable: true, writable: true, configurable: true });
  });
  for (const [key, keys] of [['statusLabels', ['Available', 'Reserved', 'Delivered', 'Transferred']], ['claimPayLabels', ['some', 'none']]]) {
    if (input[key] !== undefined) {
      const entries = keys.map(name => [name, requireValue(input[key]?.[name], 'กรุณากรอกชื่อสถานะให้ครบ')]);
      if (entries.some(([, label]) => label.length > 80) || new Set(entries.map(([, label]) => label)).size !== keys.length) throw new AppError('ชื่อสถานะต้องไม่ซ้ำและยาวไม่เกิน 80 ตัวอักษร');
      output[key] = Object.fromEntries(entries);
    }
  }
  if (input.monthNames !== undefined) {
    if (!Array.isArray(input.monthNames) || input.monthNames.length !== 12 || input.monthNames.some(v => typeof v !== 'string' || !v.trim() || v.trim().length > 80)) throw new AppError('ชื่อเดือนต้องมีครบ 12 เดือน');
    output.monthNames = input.monthNames.map(v => v.trim());
    if (new Set(output.monthNames).size !== 12) throw new AppError('ชื่อเดือนต้องไม่ซ้ำ');
  }
  const submodels=input.submodels===undefined?previous.submodels:input.submodels;
  if(submodels!==undefined) {
    if(!submodels || typeof submodels!=='object' || Array.isArray(submodels) || Object.keys(submodels).length>400)throw new AppError('รายการรุ่นย่อยไม่ถูกต้อง');
    output.submodels={};
    for(const [model,values] of Object.entries(submodels)) {
      if(!model.trim() || model!==model.trim() || model.length>240 || ['__proto__','constructor','prototype'].includes(model) || !Array.isArray(values) || values.length>200)throw new AppError('รุ่นรถและรายการรุ่นย่อยไม่ถูกต้อง');
      const seen=new Set();
      output.submodels[model]=values.map(value=>{
        if(typeof value!=='string' || !value.trim() || value.trim().length>240)throw new AppError('ชื่อรุ่นย่อยต้องไม่ว่างและยาวไม่เกิน 240 ตัวอักษร');
        const label=value.trim(),key=label.normalize('NFKC').toLocaleLowerCase();
        if(seen.has(key))throw new AppError('รุ่นย่อยของ '+model+' มีรายการซ้ำ');
        seen.add(key);return label;
      });
    }
  }
  return output;
}
// Same-position replacement of removed values represents a rename. Reordering
// existing values or removing a choice does not rewrite historical records.
export function applyOptionRenames(state, previous, next) {
  for(const [group,field] of [['models','model'],['colors','color'],['locations','location'],['banks','bank'],['stockStatuses','status']]) {
    const old=previous[group]||[], values=next[group]||[];
    if(old.length!==values.length)continue;
    old.forEach((value,index)=>{
      const renamed=values[index];
      if(value===renamed||values.includes(value)||old.includes(renamed))return;
      if(group==='models' && next.submodels && Object.hasOwn(next.submodels,value)) {
        const seen=new Set();
        next.submodels[renamed]=[...(next.submodels[renamed]||[]),...next.submodels[value]].filter(item=>{const key=item.normalize('NFKC').toLocaleLowerCase();if(seen.has(key))return false;seen.add(key);return true;});
        delete next.submodels[value];
      }
      if(group==='banks') {
        for(const claim of state.otherClaims)if(claim.bank===value){claim.bank=renamed;claim.inspected=false;}
        for(const car of state.cars)for(const claim of car.claims||[])if(claim.bank===value){claim.bank=renamed;car.inspected=false;}
      } else for(const car of state.cars){if(car[field]===value)car[field]=renamed;if(group==='stockStatuses'&&car.stockStatus===value)car.stockStatus=renamed;}
    });
  }
}
function stockCar(car) {
  if (!isStockStatus(car.status)) throw new AppError('รถคันนี้ส่งมอบหรือตัดขายแล้ว กรุณารีเฟรชข้อมูล', 409, 'CONFLICT');
}
function reservationRemark(status, value) {
  if (status !== 'Reserved' || value == null) return '';
  if (typeof value !== 'string' || str(value).length > 240) throw new AppError('หมายเหตุการจองต้องเป็นข้อความไม่เกิน 240 ตัวอักษร');
  return str(value);
}
function carFields(p, state, id, partial = false) {
  const vin = partial ? str(p.vin) : requireValue(p.vin, 'กรุณากรอก VIN no.');
  if (vin && state.cars.some(c => c.id !== id && c.vin.toUpperCase() === vin.toUpperCase())) throw new AppError('VIN นี้มีอยู่ในระบบแล้ว', 409, 'CONFLICT');
  const previous = state.cars.find(car => car.id === id) || {};
  const value = key => p[key] === undefined ? previous[key] : p[key];
  const identifier = (key, label) => {
    const text = str(value(key));
    if (text.length > 120) throw new AppError(`${label}ต้องยาวไม่เกิน 120 ตัวอักษร`);
    return text;
  };
  const manufactureYear = str(value('manufactureYear'));
  if (manufactureYear && (!/^\d{4}$/.test(manufactureYear) || !((Number(manufactureYear) >= 1900 && Number(manufactureYear) <= 2199) || (Number(manufactureYear) >= 2443 && Number(manufactureYear) <= 2742))))
    throw new AppError('กรุณากรอกปีผลิต 4 หลัก เป็น ค.ศ. หรือ พ.ศ.');
  const submodel=partial?str(p.submodel):requireValue(p.submodel,'กรุณากรอกรุ่นย่อย'),model=str(p.model);
  const choices=state.config.submodels?.[model];
  const legacy=previous.model===model && previous.submodel===submodel;
  if(submodel && Array.isArray(choices) && !choices.includes(submodel) && !legacy)throw new AppError('รุ่นย่อยต้องตรงกับรุ่นรถที่เลือกและรายการในหน้าตั้งค่า');
  const statusInput=p.status===undefined?(previous.stockStatus||previous.status||'Available'):p.status;
  let selectedStatus=resolveStockStatus(statusInput,state.config);
  if(!selectedStatus && isStockStatus(str(statusInput)) && (previous.status===str(statusInput)||previous.stockStatus===str(statusInput)))selectedStatus=str(statusInput);
  if(!selectedStatus)throw new AppError('สถานะต้องตรงกับตัวเลือกในหน้าตั้งค่า');
  const previousRemark=(previous.stockStatus||previous.status)==='Reserved' ? previous.reservationRemark : '';
  return { vin, submodel, model, color: str(p.color),
    location: str(p.location), buyPrice: partial && (p.buyPrice == null || p.buyPrice === '') ? null : money(p.buyPrice, 'ราคาซื้อ'), receiveDate: date(p.receiveDate) || (partial ? '' : today()),
    paymentDueDate: date(value('paymentDueDate')), batteryNumber: identifier('batteryNumber', 'Battery number/code'),
    frontMotorNumber: identifier('frontMotorNumber', 'เลขมอเตอร์/เลขเครื่อง'), manufactureYear,
    reservationRemark: reservationRemark(selectedStatus,p.reservationRemark===undefined?previousRemark:p.reservationRemark),
    ...(partial ? {status:'FloorPlan',stockStatus:selectedStatus} : {status:selectedStatus}) };
}
export function previewCarImport(state, body) {
  if (!['admin','keeper'].includes(body.role)) throw new AppError('สิทธิ์นี้ไม่สามารถนำเข้ารถได้',403,'FORBIDDEN');
  let records;
  try { records=parseCarCSV(body.payload?.csv); } catch(error) { throw new AppError(error.message); }
  const seen=new Set();
  const floor=body.payload?.target === 'floor';
  const rows=records.map(({line,payload:p})=>{
    const errors=[];
    const vin=str(p.vin).toUpperCase();
    if(seen.has(vin))errors.push('VIN ซ้ำในไฟล์');
    if(vin)seen.add(vin);
    for(const [key,label] of [['model','รุ่นรถ'],['color','สี'],['location','สถานที่']]) {
      const choices=state.config[{model:'models',color:'colors',location:'locations'}[key]] || [];
      if((!floor || p[key]) && (!p[key] || !choices.includes(p[key])))errors.push(`${label}ต้องตรงกับตัวเลือกในหน้าตั้งค่า`);
    }
    if(!floor && !p.receiveDate)errors.push('กรุณาระบุวันที่รับเข้า');
    const selectedStatus=resolveStockStatus(p.status||'',state.config);
    if(!selectedStatus)errors.push('สถานะต้องตรงกับตัวเลือกในหน้าตั้งค่า');
    if(Object.values(p).some(value=>value.length>240))errors.push('ข้อมูลแต่ละช่องต้องไม่เกิน 240 ตัวอักษร');
    let payload={...p,vin,status:selectedStatus};
    const invalidDates={};
    for(const key of ['receiveDate','paymentDueDate']) {
      const value=str(p[key]);
      if(!value)continue;
      try { payload[key]=spreadsheetDate(value); }
      catch {
        const label=key==='receiveDate'?'วันที่รับเข้า':'วันครบจ่ายเงิน';
        errors.push(`${label}: "${value}" ไม่ถูกต้อง กรุณาระบุวันที่ที่ถูกต้อง (DD/MM/YYYY)`);
        invalidDates[key]=value;payload[key]='';
      }
    }
    try {
      payload=carFields(payload,state,undefined,floor);
      if(!p.buyPrice)payload.buyPrice=null;
    } catch(error) { errors.push(error.message); }
    Object.assign(payload,invalidDates);
    return {line,payload,errors};
  });
  return {ok:true,rows,total:rows.length,valid:rows.filter(row=>!row.errors.length).length,invalid:rows.filter(row=>row.errors.length).length};
}
function deliveryFields(payload) {
  const fields = {
    salesCode: requireValue(payload.salesCode, 'กรุณากรอกรหัสขาย'),
    customerName: requireValue(payload.customerName, 'กรุณากรอกชื่อลูกค้า'),
    releaseDate: date(payload.releaseDate, true),
    sellPrice: money(payload.sellPrice, 'ราคาขาย')
  };
  if (!fields.sellPrice) throw new AppError('กรุณากรอกราคาขาย');
  return fields;
}

function applyDelivery(car, fields, claims = car.claims || []) {
  Object.assign(car, fields, { status: 'Delivered', inspected: false, claims });
  delete car.reservationRemark;
}

export function previewDeliveryCsv(state, body) {
  if (!['admin','keeper'].includes(body._session?.role || body.role)) throw new AppError('ไม่มีสิทธิ์ส่งมอบรถ',403,'FORBIDDEN');
  let records;
  try { records = parseDeliveryCSV(body.payload?.csv); } catch (error) { throw new AppError(error.message); }
  const byVin = new Map(state.cars.filter(car => car.vin).map(car => [car.vin.toUpperCase(),car]));
  const firstLineByVin = new Map();
  const csvMoney = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/;
  let claimCount = 0;
  const rows = records.map(({line,payload,claimPairs}) => {
    const errors = [];
    const vin = payload.vin.toUpperCase();
    const car = byVin.get(vin);
    if (!vin) errors.push('กรุณาระบุ VIN');
    else if (!car) errors.push('ไม่พบ VIN นี้ในระบบ');
    else if (!isStockStatus(car.status)) errors.push('รถคันนี้ไม่ได้อยู่ในสต๊อก');
    if (firstLineByVin.has(vin)) errors.push(`VIN ซ้ำกับแถว ${firstLineByVin.get(vin)} กรุณารวมเคลมไว้ในแถวเดียวกัน`);
    else if (vin) firstLineByVin.set(vin,line);
    if ([payload.salesCode,payload.customerName].some(value => value.length > 240)) errors.push('รหัสขายและชื่อลูกค้าต้องไม่เกิน 240 ตัวอักษร');

    let releaseDate;
    try { releaseDate = spreadsheetDate(payload.releaseDate); }
    catch { errors.push('วันที่ส่งมอบไม่ถูกต้อง กรุณาใช้ DD/MM/YYYY หรือ YYYY-MM-DD'); }
    if (!csvMoney.test(payload.sellPrice)) errors.push('ราคาขายต้องเป็นตัวเลขและมีทศนิยมไม่เกิน 2 ตำแหน่ง');

    let fields = payload;
    if (!errors.length) {
      try { fields = deliveryFields({...payload,releaseDate}); }
      catch (error) { errors.push(error.message); }
    }
    const claims = claimPairs.flatMap(({detail,amount},index) => {
      if (!detail && !amount) return [];
      const label = `เคลมรายการที่ ${index + 1} `;
      if (detail.includes('|') || amount.includes('|')) {
        errors.push(label + 'กรุณาแยกเคลมเป็นคู่คอลัมน์ claimDetail และ claimAmount');
        return [{detail,amount}];
      }
      if (!detail) errors.push(label + 'กรุณาระบุรายละเอียดเคลม');
      else if (detail.length > 240) errors.push(label + 'รายละเอียดเคลมต้องไม่เกิน 240 ตัวอักษร');
      if (!amount) errors.push(label + 'กรุณาระบุยอดเคลม');
      else if (!csvMoney.test(amount)) errors.push(label + 'ยอดเคลมต้องเป็นตัวเลขและมีทศนิยมไม่เกิน 2 ตำแหน่ง');
      else if (detail) {
        try { return [claimFields({detail,amount})]; }
        catch (error) { errors.push(label + error.message); }
      }
      return [{detail,amount}];
    });
    if (!claims.length) errors.push('กรุณาระบุรายการเคลมอย่างน้อย 1 รายการ');
    claimCount += claims.length;
    if (claimCount > 500) throw new AppError(`แถว ${line}: ไฟล์ส่งมอบมีรายการเคลมเกิน 500 รายการ`);
    return {line,vin,carId:car?.id,model:car?.model,fields,claims,errors};
  });
  const invalid = rows.filter(row => row.errors.length).length;
  const vehicleCount = firstLineByVin.size;
  return {ok:true,rows,total:rows.length,vehicleCount,claimCount,valid:rows.length-invalid,invalid};
}
function claimsArray(value) {
  if (!Array.isArray(value) || value.length > 500) throw new AppError('รายการเคลมไม่ถูกต้องหรือเกิน 500 รายการ');
  if (value.some(c => !c || typeof c !== 'object' || Array.isArray(c))) throw new AppError('ข้อมูลรายการเคลมไม่ถูกต้อง');
  return value;
}
function claimFields(input) {
  const detail = requireValue(input.detail, 'กรุณากรอกรายละเอียดเคลม');
  const amount = money(input.amount);
  if (amount <= 0) throw new AppError('ยอดเคลมต้องมากกว่า 0');
  return {detail,amount};
}
function newClaim(input, state) {
  const fields = claimFields(input);
  return { id: state.nextClaimId++, ...fields, dateReceived: '', amountReceived: '', bank: '' };
}
// The caller runs this operation inside a PostgreSQL transaction holding the state row lock.
export function mutate(state, body) {
  if(body._session)authorizeRole(state,body._session,body);
  const { action } = body;
  const p = body.payload || {};
  if (typeof p !== 'object' || Array.isArray(p)) throw new AppError('ข้อมูลแบบฟอร์มไม่ถูกต้อง');
  if(action==='deleteCar') {
    if((body._session?.role||body.role)!=='admin')throw new AppError('เฉพาะ Admin สามารถลบรถได้',403,'FORBIDDEN');
    if(!Number.isSafeInteger(body.carId)||body.carId<=0)throw new AppError('รหัสรถไม่ถูกต้อง');
    const index=state.cars.findIndex(car=>car.id===body.carId);
    if(index<0)throw new AppError('ไม่พบข้อมูลรถคันนี้ กรุณาโหลดข้อมูลล่าสุด',404,'NOT_FOUND');
    const [car]=state.cars.splice(index,1);
    return {message:'ลบรถและรายการเคลมที่เกี่ยวข้องแล้ว',carId:car.id,audit:{vin:car.vin||'',model:car.model||'',status:car.status,deletedClaims:(car.claims||[]).length}};
  }
  if(action==='restoreTransferredCar' || action==='restoreDeliveredCar') {
    const delivery=action==='restoreDeliveredCar';
    const workflow=delivery?'ส่งมอบ':'ตัดขาย';
    if((body._session?.role||body.role)!=='admin')throw new AppError(`เฉพาะ Admin สามารถย้อนการ${workflow}ได้`,403,'FORBIDDEN');
    if(!Number.isSafeInteger(body.carId)||body.carId<=0)throw new AppError('รหัสรถไม่ถูกต้อง');
    const car=state.cars.find(item=>item.id===body.carId);
    if(!car)throw new AppError('ไม่พบข้อมูลรถคันนี้ กรุณาโหลดข้อมูลล่าสุด',404,'NOT_FOUND');
    if(car.status!==(delivery?'Delivered':'Transferred'))throw new AppError(`รถคันนี้ไม่ได้อยู่ในสถานะ${workflow}แล้ว กรุณารีเฟรชข้อมูล`,409,'CONFLICT');
    if(!stockStatusValues(state.config).includes(p.status))throw new AppError('กรุณาเลือกสถานะรถในสต๊อก');
    const remark=reservationRemark(p.status,p.reservationRemark);
    const clearedFields=delivery?{salesCode:'',customerName:'',releaseDate:'',sellPrice:0}:{transferDate:'',transferTo:''};
    const previousFields=Object.fromEntries(Object.entries(clearedFields).map(([key,fallback])=>[key,car[key]??fallback]));
    const audit={vin:car.vin||'',...previousFields,restoredStatus:p.status};
    if(delivery) {
      const claims=car.claims||[];
      const confirmedIds=new Set(Array.isArray(p.claimIds)?p.claimIds:[]);
      if(!Array.isArray(p.claimIds) || confirmedIds.size!==claims.length || claims.some(claim=>!confirmedIds.has(claim.id))) {
        throw new AppError('รายการเคลมไม่ตรงกับที่ยืนยัน กรุณาปิดหน้าต่างและรีเฟรชข้อมูล',409,'CONFLICT');
      }
      audit.deletedClaims=claims.length;
      car.claims=[];
      car.inspected=false;
      delete car.claimsNotProvided;
    }
    Object.assign(car,clearedFields,{status:p.status});
    if(remark)car.reservationRemark=remark;
    else delete car.reservationRemark;
    const message=audit.deletedClaims ? `คืนรถเข้าสต๊อกและลบรายการเคลม ${audit.deletedClaims} รายการแล้ว` : `ยกเลิกการ${workflow}และนำรถกลับเข้าสต๊อกแล้ว`;
    return {message,carId:car.id,audit};
  }
  if(action === 'saveRolePassword') {
    if(body.role !== 'admin')throw new AppError('เฉพาะ Admin สามารถตั้งรหัสผ่านได้',403,'FORBIDDEN');
    if(!['admin','keeper','sales','claim'].includes(p.targetRole))throw new AppError('ตำแหน่งไม่ถูกต้อง');
    if(typeof p.password !== 'string' || p.password.length<8 || p.password.length>128)throw new AppError('รหัสผ่านต้องยาว 8–128 ตัวอักษร');
    state.roleCredentials ||= {};
    state.roleCredentials[p.targetRole]={...hashPassword(p.password),encryptedPassword:encryptPassword(p.password,p.targetRole),version:(state.roleCredentials[p.targetRole]?.version || 0)+1};
    return {message:'บันทึกรหัสผ่านแล้ว ผู้ใช้ตำแหน่งนี้ต้องเข้าสู่ระบบใหม่',carId:0};
  }
  if(['addFloorCar','updateFloorCar','promoteFloorCar'].includes(action)) {
    if(!['admin','keeper'].includes(body.role))throw new AppError('ไม่มีสิทธิ์จัดการ Floor Plan',403,'FORBIDDEN');
    const existing=action==='addFloorCar' ? null : state.cars.find(c=>c.id===Number(body.carId) && c.status==='FloorPlan');
    if(action!=='addFloorCar' && !existing)throw new AppError('ไม่พบรถใน Floor Plan',409,'CONFLICT');
    if(action==='promoteFloorCar') {
      const labels={vin:'VIN',model:'รุ่นรถ',submodel:'รุ่นย่อย',color:'สี',location:'สถานที่',buyPrice:'ราคาซื้อ',receiveDate:'วันที่รับเข้า',paymentDueDate:'วันครบจ่ายเงิน',batteryNumber:'Battery number/code',frontMotorNumber:'เลขมอเตอร์/เลขเครื่อง',manufactureYear:'ปีผลิต'};
      const missing=Object.keys(labels).filter(key=>existing[key] == null || str(existing[key])==='');
      if(missing.length)throw new AppError('กรุณากรอกข้อมูลให้ครบก่อนเข้าสต๊อก: '+missing.map(key=>labels[key]).join(', '));
      for(const [key,list] of [['model','models'],['color','colors'],['location','locations']])if(!state.config[list].includes(existing[key]))throw new AppError('รุ่น สี และสถานที่ต้องตรงกับหน้าตั้งค่า');
      Object.assign(existing,carFields({...existing,status:existing.stockStatus},state,existing.id));
      delete existing.stockStatus;
      return {message:'ย้ายรถจาก Floor Plan เข้าสต๊อกแล้ว',carId:existing.id};
    }
    const fields=carFields(p,state,existing?.id,true);
    if(Object.values(fields).some(value=>typeof value==='string' && value.length>240))throw new AppError('ข้อมูลแต่ละช่องต้องไม่เกิน 240 ตัวอักษร');
    if(existing)Object.assign(existing,fields);
    else state.cars.push({id:state.nextCarId++,...fields,claims:[],inspected:false,salesCode:'',customerName:'',releaseDate:'',sellPrice:0,transferDate:'',transferTo:''});
    return {message:existing?'บันทึกรถใน Floor Plan แล้ว':'เพิ่มรถใน Floor Plan แล้ว',carId:existing?.id || state.nextCarId-1};
  }
  if (action === 'importCars') {
    const preview=previewCarImport(state,body);
    if(preview.invalid) {
      const row=preview.rows.find(item=>item.errors.length);
      throw new AppError(`ยังไม่นำเข้าข้อมูล: แถว ${row.line} ${row.errors.join(' · ')} (พบ ${preview.invalid} แถวที่ต้องแก้ไข)`,409,'IMPORT_INVALID');
    }
    const cars=preview.rows.map((row,index)=>({id:state.nextCarId+index,...row.payload,salesCode:'',customerName:'',releaseDate:'',sellPrice:0,inspected:false,transferDate:'',transferTo:'',claims:[]}));
    state.cars.push(...cars);state.nextCarId+=cars.length;
    return {message:`นำเข้ารถ ${cars.length} คันเรียบร้อยแล้ว`,carId:0};
  }
  if (action === 'deliverCarsCsv') {
    const preview = previewDeliveryCsv(state, body);
    if (preview.invalid) {
      const row = preview.rows.find(item => item.errors.length);
      throw new AppError(`ยังไม่ส่งมอบรถ แถว ${row.line} ${row.errors.join(' · ')} (พบ ${preview.invalid} แถวที่ต้องแก้ไข)`,409,'DELIVERY_CSV_INVALID');
    }
    if (!Array.isArray(p.expectedCarIds) || p.expectedCarIds.length !== preview.total ||
        preview.rows.some((row,index) => row.carId !== p.expectedCarIds[index])) {
      throw new AppError('รายการรถเปลี่ยนไป กรุณาเลือกไฟล์และตรวจข้อมูลอีกครั้ง',409,'CONFLICT');
    }
    const cars = new Map(state.cars.map(car => [car.id,car]));
    for (const row of preview.rows) {
      const car = cars.get(row.carId);
      const claims = [...(car.claims || []),...row.claims.map(claim => newClaim(claim,state))];
      applyDelivery(car,row.fields,claims);
    }
    const carIds = preview.rows.map(row => row.carId);
    return {message:`ส่งมอบรถ ${carIds.length} คันและเพิ่มเคลม ${preview.claimCount} รายการแล้ว`,carId:carIds.length===1?carIds[0]:0,audit:{carIds,addedClaims:preview.claimCount}};
  }
  if (action === 'saveConfig') {
    if (!['admin','keeper','claim'].includes(body.role)) throw new AppError('ไม่มีสิทธิ์แก้ไขการตั้งค่า', 403, 'FORBIDDEN');
    if (!Number.isSafeInteger(p.expectedRevision) || p.expectedRevision !== (state.configRevision || 0))
      throw new AppError('ค่าตั้งถูกแก้ไขแล้ว กรุณาโหลดค่าล่าสุดก่อนบันทึกอีกครั้ง', 409, 'CONFIG_CONFLICT');
    const patch=p.config;
    if(!patch || typeof patch!=='object' || Array.isArray(patch))throw new AppError('ข้อมูลตั้งค่าไม่ถูกต้อง');
    if(body.role!=='admin') {
      const keys=body.role==='keeper'?['models','submodels','colors','colorHex','locations','stockStatuses','statusLabels']:['banks','claimTypes'];
      if(Object.keys(patch).some(key=>!keys.includes(key)))throw new AppError('ไม่สามารถแก้ไขค่าตั้งนอกสิทธิ์ของตำแหน่งนี้',403,'FORBIDDEN');
    }
    const config = validateConfig(body.role==='admin'?patch:{...state.config,...patch}, state.config);
    applyOptionRenames(state,state.config,config);
    state.config = config;
    state.configRevision = (state.configRevision || 0) + 1;
    return { message: 'บันทึกตัวเลือก Dropdown ทั้งหมดแล้ว', carId: 0 };
  }
  let car;
  if (action === 'addVehicleClaim') {
    const ids = body.carIds ?? [body.carId];
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some(id => !Number.isSafeInteger(id) || id <= 0) || new Set(ids).size !== ids.length)
      throw new AppError('กรุณาเลือกรถ 1–500 คัน โดยไม่ซ้ำกัน');
    const cars = ids.map(id => {
      const found = state.cars.find(item => item.id === id);
      if (!found) throw new AppError('ไม่พบข้อมูลรถที่เลือก กรุณาโหลดข้อมูลล่าสุด', 404, 'NOT_FOUND');
      if(found.status==='FloorPlan')throw new AppError('กรุณานำรถจาก Floor Plan เข้าสต๊อกก่อนเพิ่มงานเคลม');
      return found;
    });
    const template = newClaim(p, { nextClaimId:0 });
    for (const item of cars) {
      if (!item.claims) item.claims = [];
      item.claims.push({ ...template, id:state.nextClaimId++ });
      item.inspected = false;
    }
    return { message:`เพิ่มงานเคลมให้รถ ${cars.length} คันแล้ว`, carId:cars.length === 1 ? cars[0].id : 0 };
  }
  if (action !== 'addCar' && !(['saveClaims', 'markInspected'].includes(action) && body.carId === 0)) {
    car = state.cars.find(c => c.id === Number(body.carId));
    if (!car) throw new AppError('ไม่พบข้อมูลรถคันนี้', 404, 'NOT_FOUND');
  }
  let message;
  switch (action) {
    case 'addCar': {
      const fields = carFields(p, state);
      car = { id: state.nextCarId++, ...fields, salesCode: '', customerName: '', releaseDate: '', sellPrice: 0,
        inspected: false, transferDate: '', transferTo: '', claims: [] };
      state.cars.push(car); message = 'เพิ่มรถใหม่เข้าสต๊อกแล้ว'; break;
    }
    case 'updateCar':
      stockCar(car); Object.assign(car, carFields(p, state, car.id)); message = 'บันทึกการแก้ไขข้อมูลรถแล้ว'; break;
    case 'transferCar':
      stockCar(car); Object.assign(car, { status: 'Transferred', transferDate: date(p.transferDate, true), transferTo: str(p.transferTo) || 'ไม่ระบุ' });
      delete car.reservationRemark;
      message = 'ตัดขายรถและย้ายไปประวัติการตัดโอนแล้ว'; break;
    case 'deliverCar': {
      stockCar(car);
      const fields = deliveryFields(p);
      const claims = [...(car.claims || []), ...claimsArray(p.claims || []).filter(c => str(c.detail) || money(c.amount) > 0).map(c => newClaim(c, state))];
      applyDelivery(car, fields, claims);
      message = 'ส่งมอบรถและย้ายไปแท็บเคลมเงินแล้ว'; break;
    }
    case 'saveClaims': {
      const list = car ? car.claims : state.otherClaims;
      const seen = new Set();
      for (const input of claimsArray(body.claims)) {
        if (!input.id && !str(input.detail) && !money(input.amount)) continue;
        let claim;
        if (input.id) {
          const id = Number(input.id);
          claim = list.find(c => c.id === id);
          if (!claim || seen.has(id)) throw new AppError('รหัสเคลมไม่ถูกต้อง ซ้ำ หรือเป็นของรถคันอื่น');
          seen.add(id);
        } else { claim = newClaim(input, state); list.push(claim); }
        const updated = { detail: requireValue(input.detail, 'กรุณากรอกรายละเอียดเคลม'), dateReceived: date(input.dateReceived),
          amountReceived: input.amountReceived === '' || input.amountReceived == null ? '' : money(input.amountReceived), bank: str(input.bank) };
        if (!car && Object.keys(updated).some(key => updated[key] !== claim[key])) claim.inspected = false;
        Object.assign(claim, updated);
      }
      if (car) car.inspected = false;
      message = 'บันทึกยอดเงินเข้าแล้ว'; break;
    }
    case 'markInspected':
      if (!car) {
        const claim = state.otherClaims.find(c => c.id === Number(body.claimId));
        if (!claim) throw new AppError('ไม่พบรายการเคลมนี้', 404, 'NOT_FOUND');
        if (!claim.dateReceived || !(Number(claim.amountReceived) > 0)) throw new AppError('ต้องรับเงินเคลมก่อนตรวจงาน');
        claim.inspected = true;
        message = 'ตรวจแล้ว — ย้ายไปแท็บเคลมเงินแล้ว'; break;
      }
      if (!car.claims.length || !car.claims.every(c => c.dateReceived && Number(c.amountReceived) > 0))
        throw new AppError('ต้องรับเงินเคลมครบทุกรายการก่อนตรวจงาน');
      car.inspected = true; message = 'ตรวจแล้ว — ย้ายไปแท็บเคลมเงินแล้ว'; break;
    default: throw new AppError('ไม่รู้จักคำสั่ง', 400, 'UNKNOWN_ACTION');
  }
  return { message, carId: car?.id || 0 };
}

export function authorizeRole(state,session,body) {
  const role=session?.role;
  if(!['admin','keeper','sales','claim'].includes(role) || session.version !== (state.roleCredentials?.[role]?.version || 0))throw new AppError('รหัสผ่านถูกเปลี่ยน กรุณาเข้าสู่ระบบใหม่',401,'NEED_CODE');
  if(role!=='admin' && body.role && body.role!==role)throw new AppError('ไม่สามารถเปลี่ยนตำแหน่งผู้ใช้ได้',403,'FORBIDDEN');
  const action=body.action;
  if(readActions.has(action))return;
  if(action==='deleteCar' && role!=='admin')throw new AppError('เฉพาะ Admin สามารถลบรถได้',403,'FORBIDDEN');
  if(action==='restoreTransferredCar' && role!=='admin')throw new AppError('เฉพาะ Admin สามารถย้อนการตัดขายได้',403,'FORBIDDEN');
  if(action==='restoreDeliveredCar' && role!=='admin')throw new AppError('เฉพาะ Admin สามารถย้อนการส่งมอบได้',403,'FORBIDDEN');
  if(['revealRolePassword','saveRolePassword'].includes(action) && role!=='admin')throw new AppError('เฉพาะ Admin เท่านั้น',403,'FORBIDDEN');
  if(action==='saveConfig' && !['admin','keeper','claim'].includes(role))throw new AppError('ไม่มีสิทธิ์แก้ไขการตั้งค่า',403,'FORBIDDEN');
  const stock=['addFloorCar','updateFloorCar','promoteFloorCar','addCar','updateCar','importCars','previewImportCars','transferCar','deliverCar','previewDeliveryCsv','deliverCarsCsv'];
  if(stock.includes(action) && !['admin','keeper'].includes(role))throw new AppError('ไม่มีสิทธิ์จัดการรถ',403,'FORBIDDEN');
  if(['saveClaims','addVehicleClaim','markInspected'].includes(action) && !['admin','claim'].includes(role))throw new AppError('ไม่มีสิทธิ์จัดการเงินเคลม',403,'FORBIDDEN');
}
