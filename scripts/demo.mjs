// Local mockup only. Never imported by production API routes.
import http from 'node:http';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError, snapshot, mutate, readActions, writeActions, previewCarImport, previewDeliveryCsv, authorizeRole } from '../lib/domain.js';
import {verifyPassword,revealRolePassword} from '../lib/passwords.js';
import {createDemoState} from '../lib/demo-state.js';
import { sameOrigin, bodyJson } from '../lib/http.js';
const port = Number(process.env.PORT || 3000);
const stateFile = process.env.DEMO_STATE_FILE ? resolve(process.env.DEMO_STATE_FILE) : fileURLToPath(new URL(`../.demo-runtime/state-${port}.json`, import.meta.url));
const saved = await readFile(stateFile, 'utf8').then(JSON.parse).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return null;
});
const localRolePasswordKey = saved?.localRolePasswordKey || randomBytes(32).toString('hex');
process.env.ROLE_PASSWORD_KEY ||= localRolePasswordKey;
let state = saved?.state || createDemoState();
// A developer can seed a new Demo with an earlier data snapshot.
const savedDemo = !saved && process.env.DEMO_SNAPSHOT ? JSON.parse(await readFile(process.env.DEMO_SNAPSHOT, 'utf8')) : null;
if (savedDemo) {
  const saved = savedDemo;
  state.config = { ...state.config, ...saved.config }; state.cars = saved.cars; state.otherClaims = saved.otherClaims || [];
  state.configRevision = saved.configRevision || 0;
  state.roleCredentials = saved.roleCredentials || state.roleCredentials;
  state.nextCarId = Math.max(0, ...state.cars.map(car => car.id)) + 1;
  state.nextClaimId = Math.max(0, ...state.otherClaims.map(claim => claim.id), ...state.cars.flatMap(car => (car.claims || []).map(claim => claim.id))) + 1;
}
function saveDemoState(draft) {
  const temporaryFile = `${stateFile}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(stateFile), {recursive:true});
    writeFileSync(temporaryFile, JSON.stringify({state:draft,localRolePasswordKey}), {mode:0o600});
    renameSync(temporaryFile,stateFile);
  } catch (error) {
    try { rmSync(temporaryFile, {force:true}); } catch {}
    console.error('Demo save failed:',error.code || error.name);
    throw new AppError('บันทึกข้อมูล Demo ลงไฟล์ในเครื่องไม่สำเร็จ',500,'DEMO_SAVE_FAILED');
  }
}
const sessions = new Map();
const receipts = new Map();
const assets = { '/stock-delivery-template.csv': ['stock-delivery-template.csv','text/csv'], '/stock-import-template.csv': ['stock-import-template.csv','text/csv'], '/premium.css': ['premium.css', 'text/css'], '/pijithet-logo.png': ['pijithet-logo.png', 'image/png'], '/': ['index.html','text/html'], '/index.html': ['index.html','text/html'], '/app.js': ['app.js','text/javascript'], '/theme.js': ['theme.js','text/javascript'], '/styles.css': ['styles.css','text/css'] };
http.createServer(async (req, res) => {
  const send = (status, data) => { res.statusCode = status; res.setHeader('Content-Type','application/json; charset=utf-8'); res.end(JSON.stringify(data)); };
  res.setHeader('Cache-Control', 'no-store');
  try {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/api/login' || pathname === '/api/stock') {
      sameOrigin(req);
      if (pathname === '/api/login' && req.method === 'DELETE') {
        res.setHeader('Set-Cookie', 'csm_demo=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'); return send(200, {ok:true});
      }
      if (req.method !== 'POST') return send(405, {ok:false,message:'ใช้ POST เท่านั้น'});
      const chunks=[]; let size=0;
      for await (const chunk of req) { size += chunk.length; if (size > 512 * 1024) return send(413, {ok:false,message:'ข้อมูลยาวเกินไป'}); chunks.push(chunk); }
      req.body = Buffer.concat(chunks).toString();
      const body = bodyJson(req);
      if (pathname === '/api/login') {
        const role=body.role || 'admin',credential=state.roleCredentials?.[role];
        if(!['admin','keeper','sales','claim'].includes(role) || !(credential ? verifyPassword(body.pin,credential) : role==='admin' && body.pin==='demo1234'))return send(401,{ok:false,message:'ตำแหน่งหรือรหัสผ่านไม่ถูกต้อง (Admin เริ่มต้น: demo1234)'});
        const token=randomBytes(24).toString('hex');
        sessions.set(token,{role,version:credential?.version || 0,expires:Date.now()+12*60*60*1000});
        res.setHeader('Set-Cookie', 'csm_demo=' + token + '; Path=/; HttpOnly; SameSite=Lax'); return send(200, {ok:true,role});
      }
      const token=String(req.headers.cookie || '').split(';').map(c=>c.trim()).find(c=>c.startsWith('csm_demo='))?.slice(9);
      const identity=sessions.get(token);
      if(!identity || identity.expires<Date.now())return send(401,{ok:false,error:'NEED_CODE',message:'กรุณาเข้าสู่ระบบ'});
      delete body._session;
      authorizeRole(state,identity,body);
      body._session=identity;
      if(identity.role!=='admin')body.role=identity.role;
      if(body.action==='revealRolePassword')return send(200,revealRolePassword(state,identity,body.payload?.targetRole,'demo1234'));
      if (body.action === 'previewImportCars') return send(200, previewCarImport(state,body));
      if (body.action === 'previewDeliveryCsv') return send(200, previewDeliveryCsv(state,body));
      if (readActions.has(body.action)) return send(200, {...snapshot(state,'',identity.role),sessionRole:identity.role});
      if (!writeActions.has(body.action)) return send(400, {ok:false,message:'ไม่รู้จักคำสั่ง'});
      if (receipts.has(body.requestId)) return send(200, snapshot(state, receipts.get(body.requestId),identity.role));
      const draft = structuredClone(state);
      const result = mutate(draft, body);
      saveDemoState(draft);
      state = draft;
      if (body.requestId) receipts.set(body.requestId, result.message);
      return send(200, snapshot(state, result.message,identity.role));
    }
    const asset = assets[pathname];
    if (!asset) { res.statusCode=404;res.end('Not found');return; }
    res.setHeader('Content-Type', asset[1] + (asset[1].startsWith('text/') ? '; charset=utf-8' : ''));
    if (asset[1] === 'text/csv') res.setHeader('Content-Disposition', `attachment; filename="${asset[0]}"`);
    let content = await readFile(new URL('../public/' + asset[0], import.meta.url));
    if (asset[0] === 'index.html') content = content.toString().replace('<title>', '<title>Mockup · ').replace('</body>', '<div class="demo-notice" style="position:fixed;bottom:8px;right:12px;z-index:90;padding:6px 12px;border-radius:9px;background:#ffffffed;border:1px solid #dce4ed;color:#526174;font:11px Kanit,sans-serif;pointer-events:none">DEMO · ข้อมูลจำลองทุกแท็บ · ทุกรหัส demo1234</div></body>');
    res.end(content);
  } catch (error) { send(error.status || 400, {ok:false,error:error.code || 'VALIDATION',message:error.message}); }
}).listen(port, '127.0.0.1', () => console.log('Mockup: http://localhost:' + port + ' | Initial PIN: demo1234 | Demo saves locally'));
