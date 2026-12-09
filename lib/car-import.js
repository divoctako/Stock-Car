export const IMPORT_COLUMNS = ['vin','model','submodel','color','location','buyPrice','status','receiveDate','paymentDueDate','batteryNumber','frontMotorNumber','manufactureYear'];
const DELIVERY_FIELDS = ['vin','salesCode','customerName','releaseDate','sellPrice'];
const CLAIM_PAIR = ['claimDetail','claimAmount'];
export const DELIVERY_COLUMNS = [...DELIVERY_FIELDS,...CLAIM_PAIR,...CLAIM_PAIR,...CLAIM_PAIR];

export function parseCarCSV(text) {
  const {headers,records} = readVehicleCSV(text,'ข้อมูลรถ 1–500 คัน');
  const expected = IMPORT_COLUMNS.map(value => value.toLowerCase());
  if (new Set(headers).size !== headers.length || headers.some(key => !expected.includes(key))) throw new Error('หัวคอลัมน์ไม่ถูกต้องหรือซ้ำ กรุณาใช้ไฟล์แบบฟอร์ม CSV');
  for (const key of ['vin','model','submodel','color','location','receiveDate']) {
    if (!headers.includes(key.toLowerCase())) throw new Error(`ไม่พบคอลัมน์ ${key} กรุณาใช้ไฟล์แบบฟอร์ม CSV`);
  }
  return records.map(({line,cells}) => {
    if (cells.length !== headers.length) throw new Error(`แถว ${line}: จำนวนคอลัมน์ไม่ตรงกับหัวตาราง`);
    const payload = Object.fromEntries(headers.map((key,index) => [IMPORT_COLUMNS[expected.indexOf(key)],cells[index].trim()]));
    return {line,payload};
  });
}

export function parseDeliveryCSV(text) {
  const {headers,records} = readVehicleCSV(text,'ข้อมูลส่งมอบ 1–500 แถว');
  const fieldCount = DELIVERY_FIELDS.length;
  const fieldHeaders = headers.slice(0,fieldCount);
  for (const key of DELIVERY_FIELDS) {
    if (!fieldHeaders.includes(key.toLowerCase())) throw new Error(`ไม่พบคอลัมน์ ${key} ในส่วนข้อมูลรถ กรุณาใช้แบบฟอร์มส่งมอบ CSV`);
  }
  const claimHeaders = headers.slice(fieldCount);
  if (!claimHeaders.length || claimHeaders.length % 2 || claimHeaders.length > 1000 ||
      claimHeaders.some((key,index) => key !== CLAIM_PAIR[index % 2].toLowerCase())) {
    throw new Error('ถัดจากข้อมูลรถต้องมีคอลัมน์ claimDetail และ claimAmount เรียงเป็นคู่ กรุณาใช้แบบฟอร์มส่งมอบ CSV');
  }
  return records.map(({line,cells}) => {
    if (cells.length < fieldCount || cells.length > headers.length) throw new Error(`แถว ${line}: จำนวนคอลัมน์ไม่ตรงกับหัวตาราง`);
    const payload = Object.fromEntries(DELIVERY_FIELDS.map(key => [key,cells[fieldHeaders.indexOf(key.toLowerCase())].trim()]));
    const claimPairs = [];
    for (let index = fieldCount; index < cells.length; index += 2) {
      claimPairs.push({detail:cells[index].trim(),amount:(cells[index+1]||'').trim()});
    }
    return {line,payload,claimPairs};
  });
}

// CSV records retain physical line numbers, including quoted multiline cells.
function readVehicleCSV(text, rowLimitLabel) {
  if (typeof text !== 'string' || Buffer.byteLength(text,'utf8') > 200 * 1024) throw new Error('ไฟล์ CSV ต้องไม่เกิน 200 KB');
  text=text.replace(/^\uFEFF/,'');
  const records=[];let cells=[],cell='',quoted=false,closed=false,line=1,start=1;
  function pushCell(){cells.push(cell);cell='';closed=false;}
  function pushRow(){pushCell();if(cells.some(value=>value.trim()))records.push({line:start,cells});cells=[];start=line+1;}
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted){
      if(ch==='"'){if(text[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}
      else {cell+=ch;if(ch==='\n')line++;}
    } else if(ch===',')pushCell();
    else if(ch==='\n'||ch==='\r') {pushRow();if(ch==='\r'&&text[i+1]==='\n')i++;line++;}
    else if(ch==='"'){if(cell||closed)throw new Error(`แถว ${line}: เครื่องหมายคำพูดใน CSV ไม่ถูกต้อง`);quoted=true;}
    else {if(closed)throw new Error(`แถว ${line}: มีข้อความหลังปิดเครื่องหมายคำพูด`);cell+=ch;}
  }
  if(quoted)throw new Error(`แถว ${start}: ยังไม่ปิดเครื่องหมายคำพูด`);
  if(cell||cells.length||closed)pushRow();
  if(!records.length)throw new Error('ไฟล์ CSV ว่าง');
  const headers=records.shift().cells.map(value=>value.trim().toLowerCase());
  if(!records.length || records.length>500)throw new Error(`กรุณาระบุ${rowLimitLabel}ต่อไฟล์`);
  return {headers,records};
}
