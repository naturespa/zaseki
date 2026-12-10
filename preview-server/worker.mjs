
const enc = new TextEncoder();
const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" });
const CLASSES = { 1: 7, 2: 7, 3: 8 };
const SESSION = "zaseki_preview_role";
const SESSION_AGE = 8 * 3600;
const ROUND_COUNT = 100000; // Hosted Web Crypto limit; secret pepper is separate from the salt.
const reDay = /^\d{4}-\d{2}-\d{2}$/;
const PUBLIC_HEADERS = {
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const json = (body,status=200,headers={}) => new Response(JSON.stringify(body), {status,headers:{
  ...PUBLIC_HEADERS, "Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store",...headers,
}});
const fail = (code,msg) => { throw new RequestError(code,msg); };
const hex = (b) => [...new Uint8Array(b)].map((n)=>n.toString(16).padStart(2,"0")).join("");
const bytes = (s) => new Uint8Array(s.match(/.{2}/g).map(x=>Number.parseInt(x,16)));
const digest = async (s) => hex(await crypto.subtle.digest("SHA-256",enc.encode(s)));
const nowS = () => Math.floor(Date.now()/1000);

function jst(date=new Date()) {
  const p=Object.fromEntries(DAY.formatToParts(date).map(({type,value})=>[type,value]));
  return p.year+"-"+p.month+"-"+p.day;
}
function checkDay(s) {
  if(typeof s!=="string" || !reDay.test(s)) return false;
  const time = Date.parse(s+"T00:00:00Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0,10)===s;
}
function classKey(grade,group) {
  if(!Number.isInteger(grade)||!Number.isInteger(group)||group<1||group>(CLASSES[grade]||0)) fail(400,"年次と組を確認してください。");
  return grade+"-"+group;
}
function nField(v,label) {
  if(typeof v!=="string"||!/^[0-9]{1,2}$/.test(v)) fail(400,label+"を確認してください。");
  return Number(v);
}
function periodField(p) {
  if(!Number.isInteger(p)||p<1||p>7) fail(400,"校時は1〜7で選んでください。");
  return p;
}
function codeOf(n, grade, group) {
  if(!Number.isInteger(n)) return null;
  if(n>=1&&n<=99) return String(grade)+String(group)+String(n).padStart(2,"0");
  if(n>=1000&&n<=9999&&n%100>0&&Math.floor(n/100)===grade*10+group) return String(n);
  return null;
}
function mockSnapshot(grade, group) {
  const key=classKey(grade,group);
  const students=Array.from({length:36},(_,i)=>({id:key+"-"+(i+1),attendanceNumber:i+1,name:"生徒"+(i+1),grade,classNumber:group}));
  const seats=Array.from({length:36},(_,i)=>({row:Math.floor(i/6),col:i%6,studentId:i<32?students[i].id:null}));
  return {layout:{rows:6,cols:6},students,seats,sample:true};
}
function boundedInt(n,min,max) { return Number.isInteger(n)&&n>=min&&n<=max; }
function validateSnapshot(raw, grade, group) {
  if(!raw || typeof raw!=="object") fail(400,"座席データの形式が不正です。");
  const rows=raw.layout?.rows, cols=raw.layout?.cols;
  if(!boundedInt(rows,1,10)||!boundedInt(cols,1,10)||!Array.isArray(raw.students)||raw.students.length>100||
    !Array.isArray(raw.seats)||raw.seats.length!==rows*cols) fail(400,"座席表の行・列や名簿の人数を確認してください。");
  const ids=new Set(), names=new Map();
  const students=raw.students.map(s=>{
    if(typeof s?.id!=="string"||!/^[A-Za-z0-9_-]{1,90}$/.test(s.id)||ids.has(s.id)||typeof s.name!=="string"||s.name.length>100) fail(400,"名簿の内容を確認してください。");
    const code=codeOf(s.attendanceNumber,grade,group);
    const name=s.name.replace(/[\r\n\t\0]/g," ").trim();
    ids.add(s.id); names.set(s.id,{code,name});
    return {id:s.id,attendanceNumber:code?s.attendanceNumber:null,name,grade,classNumber:group};
  });
  const seen = new Set(), studentIds = new Set(), codes = new Set();
  const seats=raw.seats.map(s=>{
    const row=s?.row,col=s?.col,studentId=s?.studentId??null;
    const loc=row+":"+col;
    if(!boundedInt(row,0,rows-1)||!boundedInt(col,0,cols-1)||seen.has(loc)) fail(400,"座席の位置が重複しています。");
    seen.add(loc);
    if(studentId!==null) {
      const student=names.get(studentId);
      if(!student||!student.code||!student.name||studentIds.has(studentId)||codes.has(student.code)) fail(400,"配置済みの生徒の番号・名前、番号の重複を確認してください。");
      studentIds.add(studentId);codes.add(student.code);
    }
    return {row,col,studentId};
  }).sort((a,b)=>a.row-b.row||a.col-b.col);
  return {layout:{rows,cols},students,seats,confirmedAt:new Date().toISOString()};
}
async function readSnapshot(db, grade, group) {
  const key=classKey(grade,group);
  const row=await db.prepare("SELECT snapshot FROM seating_confirmed WHERE class_key = ?").bind(key).first();
  return row ? JSON.parse(row.snapshot) : mockSnapshot(grade,group);
}
function sameOrigin(req, env) {
  const origin=req.headers.get("Origin");
  if(!origin || (origin!==new URL(req.url).origin && origin!==env.SEAT_PUBLIC_ORIGIN)) fail(403,"この画面から操作をやり直してください。");
}
async function readJSON(req,limit=2048) {
  if(!(req.headers.get("Content-Type")||"").toLowerCase().startsWith("application/json")) fail(415,"JSONで送信してください。");
  if(Number(req.headers.get("Content-Length"))>limit) fail(413,"送信データが大きすぎます。");
  if(!req.body) fail(400,"内容が空です。");
  const reader=req.body.getReader();
  let count=0, raw="";
  const streamDecoder=new TextDecoder();
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done) break;
      count+=value.byteLength;
      if(count>limit) { await reader.cancel(); fail(413,"送信データが大きすぎます。"); }
      raw+=streamDecoder.decode(value,{stream:true});
    }
    raw+=streamDecoder.decode();
  } finally { reader.releaseLock(); }
  let value;
  try { value=JSON.parse(raw); } catch { fail(400,"送信内容を確認してください。"); }
  if(!value||Array.isArray(value)||typeof value!=="object") fail(400,"送信内容を確認してください。");
  return value;
}
function cookieToken(req) {
  const token=(req.headers.get("Cookie")||"").split(";").map(s=>s.trim()).find(s=>s.startsWith(SESSION+"="))?.slice(SESSION.length+1);
  if(typeof token!=="string"||!/^[0-9a-f]{64}$/.test(token)) return null;
  return token;
}
function roleCookie(token,max) {
  return SESSION+"="+token+"; Path=/api; Max-Age="+max+"; HttpOnly; Secure; SameSite=Strict";
}
function subject(req) {
  // A private Sites gate already authenticates visitors. Bind the inner role
  // to its identity when present; the loopback fixture also sets this header.
  return req.headers.get("oai-authenticated-user-id")||"owner-preview";
}
async function getRole(req,db) {
  const token=cookieToken(req);
  if(!token) return null;
  const row=await db.prepare("SELECT role FROM role_sessions WHERE token_hash=? AND subject=? AND until_at>?")
    .bind(await digest(token),subject(req),nowS()).first();
  return row?.role||null;
}
async function requireRole(req,db,adminOnly) {
  const role=await getRole(req,db);
  if(!role) fail(401,"学生管理にログインしてください。");
  if(adminOnly&&role!=="admin") fail(403,"欠席履歴のダウンロードは管理者のみ利用できます。");
  return role;
}
function compareHex(a,b) {
  if(typeof b!=="string"||a.length!==b.length) return false;
  let delta=0;
  for(let i=0;i<a.length;i++) delta|=a.charCodeAt(i)^b.charCodeAt(i);
  return delta===0;
}
async function verifier(pw,salt,pepper) {
  const hmac=await crypto.subtle.importKey("raw",bytes(pepper),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const prepared=await crypto.subtle.sign("HMAC",hmac,enc.encode(pw));
  const key=await crypto.subtle.importKey("raw",prepared,"PBKDF2",false,["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({name:"PBKDF2",salt:bytes(salt),iterations:ROUND_COUNT,hash:"SHA-256"},key,256));
}
async function login(req, env) {
  const {password}=await readJSON(req,1024);
  if(typeof password!=="string"||password.length===0||password.length>120) fail(400,"パスワードを入力してください。");
  if(!/^[0-9a-f]{32}$/.test(env.SEAT_PASSWORD_SALT||"")||!/^[0-9a-f]{64}$/.test(env.SEAT_PASSWORD_PEPPER||"")||!env.SEAT_TEACHER_VERIFIER||!env.SEAT_ADMIN_VERIFIER) fail(503,"ログイン設定が未完了です。");
  const db=env.DB;
  const actor=await digest(subject(req)), bucket=Math.floor(nowS()/300);
  const count=await db.prepare("INSERT INTO login_limits(actor, bucket, tries) VALUES(?, ?, 1) ON CONFLICT(actor, bucket) DO UPDATE SET tries=tries+1 RETURNING tries").bind(actor,bucket).first();
  if(count.tries>10) fail(429,"試行回数が上限に達しました。少し時間を置いて再度お試しください。");
  const actual=await verifier(password,env.SEAT_PASSWORD_SALT,env.SEAT_PASSWORD_PEPPER);
  const admin=compareHex(actual,env.SEAT_ADMIN_VERIFIER);
  const teacher=compareHex(actual,env.SEAT_TEACHER_VERIFIER);
  if(!admin&&!teacher) fail(401,"パスワードが一致しません。");
  const role=admin?"admin":"teacher", token=hex(crypto.getRandomValues(new Uint8Array(32))), until=nowS()+SESSION_AGE;
  const handle=db.prepare("INSERT INTO role_sessions(token_hash, subject, role, until_at) VALUES(?, ?, ?, ?)").bind(await digest(token),subject(req),role,until);
  const previous=cookieToken(req);
  const cleanup=[
    db.prepare("DELETE FROM role_sessions WHERE until_at<=?").bind(nowS()),
    db.prepare("DELETE FROM login_limits WHERE bucket<?").bind(bucket-2),
  ];
  if(previous) cleanup.push(db.prepare("DELETE FROM role_sessions WHERE token_hash=? AND subject=?").bind(await digest(previous),subject(req)));
  await db.batch([...cleanup,handle]);
  return json({role},200,{"Set-Cookie":roleCookie(token,SESSION_AGE)});
}
function field(s,neutralize=false) {
  let value=String(s??"").replace(/[\x00-\x1f\x7f]/g," ");
  if(neutralize && /^\s*[=+\-@＝＋－＠]/u.test(value)) value="'"+value;
  return '"'+value.replaceAll('"','""')+'"';
}
function todayFrom(p) {
  const today=jst();
  if(p!==today) fail(409,"日付が切り替わりました。表示を更新してから操作してください。");
  return today;
}
function attendanceScope(values) {
  const {grade,group,period}=values;
  classKey(grade,group);
  periodField(period);
  return [todayFrom(values.date),grade,group,period];
}
async function readAbsence(db, u) {
  const grade=nField(u.searchParams.get("grade"),"年次"), group=nField(u.searchParams.get("group"),"組");
  classKey(grade,group);
  const period=periodField(nField(u.searchParams.get("period"),"校時"));
  const date=jst();
  const [current,counts,confirmed]=await db.batch([
    db.prepare("SELECT student_code AS code, name FROM absence_log WHERE school_date=? AND grade=? AND class_group=? AND period=? ORDER BY student_code").bind(date,grade,group,period),
    db.prepare("SELECT period, COUNT(*) AS count FROM absence_log WHERE school_date=? AND grade=? AND class_group=? GROUP BY period").bind(date,grade,group),
    db.prepare("SELECT period, confirmed_at AS confirmedAt FROM attendance_checks WHERE school_date=? AND grade=? AND class_group=?").bind(date,grade,group),
  ]);
  const c=new Map((counts.results||[]).map(r=>[r.period,r.count]));
  const t=new Map((confirmed.results||[]).map(r=>[r.period,r.confirmedAt]));
  const summary=Array.from({length:7},(_,i)=>({period:i+1,count:c.get(i+1)||0,confirmedAt:t.get(i+1)||null}));
  return json({date,absences:current.results||[],summary});
}
async function setAbsence(db,req) {
  const body=await readJSON(req,2048);
  const {grade,group,absent,code}=body;
  const scope=attendanceScope(body);
  if(typeof absent!=="boolean"||typeof code!=="string"||!/^\d{4}$/.test(code)||codeOf(Number(code),grade,group)!==code) fail(400,"生徒番号を確認してください。");
  const presence=absent?"NOT EXISTS":"EXISTS";
  const invalidate=db.prepare("DELETE FROM attendance_checks WHERE school_date=? AND grade=? AND class_group=? AND period=? AND "+presence+" (SELECT 1 FROM absence_log WHERE school_date=? AND grade=? AND class_group=? AND period=? AND student_code=?)").bind(...scope,...scope,code);
  if(!absent) {
    await db.batch([invalidate,db.prepare("DELETE FROM absence_log WHERE school_date=? AND grade=? AND class_group=? AND period=? AND student_code=?").bind(...scope,code)]);
    return json({absent:false,date:scope[0]});
  }
  const published=await readSnapshot(db,grade,group);
  const placed=new Set(published.seats.map(s=>s.studentId));
  const student=published.students.find(s=>placed.has(s.id)&&codeOf(s.attendanceNumber,grade,group)===code);
  if(!student) fail(409,"その生徒は現在の確定座席にいません。画面を更新してください。");
  await db.batch([invalidate,db.prepare("INSERT INTO absence_log(school_date, grade, class_group, period, student_code, name, changed_at) VALUES(?, ?, ?, ?, ?, ?, ?) ON CONFLICT(school_date, grade, class_group, period, student_code) DO UPDATE SET name=excluded.name, changed_at=excluded.changed_at").bind(...scope,code,student.name,new Date().toISOString())]);
  return json({absent:true,date:scope[0]});
}
async function setReview(db,req) {
  const body=await readJSON(req,2048);
  const scope=attendanceScope(body);
  if(typeof body.confirmed!=="boolean") fail(400,"確認状態を指定してください。");
  if(!body.confirmed) {
    await db.prepare("DELETE FROM attendance_checks WHERE school_date=? AND grade=? AND class_group=? AND period=?").bind(...scope).run();
    return json({confirmedAt:null});
  }
  const time=new Date().toISOString();
  await db.prepare("INSERT INTO attendance_checks (school_date,grade,class_group,period,confirmed_at) VALUES(?,?,?,?,?) ON CONFLICT(school_date,grade,class_group,period) DO UPDATE SET confirmed_at=excluded.confirmed_at").bind(...scope,time).run();
  return json({confirmedAt:time});
}
function validChannelUrl(raw) {
  if(typeof raw!=="string"||raw.length>1900) return null;
  let url;
  try { url=new URL(raw.trim()); } catch { return null; }
  if(url.protocol!=="https:" || !["teams.microsoft.com","teams.cloud.microsoft"].includes(url.hostname) || url.username || url.password || url.port) return null;
  const bits=url.pathname.split("/");
  let id;
  try { id=decodeURIComponent(bits[3]||""); } catch { return null; }
  if(bits[1]!=="l"||bits[2]!=="channel"||!/^19:[^/?#\s]+@thread\.(tacv2|skype)$/i.test(id)) return null;
  url.hash="";
  // Keep the tenant and team routing values, not arbitrary outbound URL parameters.
  for(const key of [...url.searchParams.keys()]) {
    if(!["groupId","tenantId","ngc","allowXTenantAccess"].includes(key)) url.searchParams.delete(key);
  }
  return url.href;
}
async function getTeamsTarget(db) {
  const row=await db.prepare("SELECT setting_value FROM preview_settings WHERE setting_key='teams_channel'").first();
  return json({url:validChannelUrl(row?.setting_value)});
}
async function setTeamsTarget(req,db) {
  await requireRole(req,db,true);
  const data=await readJSON(req,6144);
  const channel=validChannelUrl(data.url);
  if(!channel) fail(400,"Teamsのチャネルの「リンクをコピー」で取得したリンクを入力してください。");
  await db.prepare("INSERT INTO preview_settings(setting_key,setting_value) VALUES('teams_channel',?) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value").bind(channel).run();
  return json({url:channel});
}
async function exportCsv(req,db,u) {
  await requireRole(req,db,true);
  const from=u.searchParams.get("from"), to=u.searchParams.get("to")||from;
  if(!checkDay(from)||!checkDay(to)||from>to||to>jst()) fail(400,"開始日・終了日を確認してください。");
  if(Date.parse(to)-Date.parse(from)>365*86400000) fail(400,"ダウンロード期間は1年以内にしてください。");
  const query=db.prepare("SELECT school_date, grade, class_group, period, student_code, name FROM absence_log WHERE school_date BETWEEN ? AND ? ORDER BY school_date, grade, class_group, period, student_code LIMIT 20001");
  const {results=[]}=await query.bind(from,to).all();
  if(results.length>20000) fail(422,"件数が多いので、日付の範囲を短くしてください。");
  const lines=["日付,年次,組,校時,4桁番号,氏名"];
  for(const r of results) lines.push([r.school_date,r.grade,r.class_group,r.period,r.student_code,r.name].map((s,i)=>field(s,i===5)).join(","));
  return new Response("\uFEFF"+lines.join("\r\n")+"\r\n",{headers:{...PUBLIC_HEADERS,"Cache-Control":"no-store","Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="absence_'+from+"_"+to+'.csv"'}});
}
async function api(req,env,u) {
  const method=req.method, path=u.pathname, db=env.DB;
  if(!db) fail(503,"欠席の保存領域を準備中です。");
  if(method==="POST"||method==="PUT"||method==="DELETE") sameOrigin(req,env);
  if(method==="GET"&&path==="/api/session") return json({role:await getRole(req,db),date:jst()});
  if(method==="POST"&&path==="/api/login") return login(req,env);
  if(method==="POST"&&path==="/api/logout") {
    const token=cookieToken(req);
    if(token) await db.prepare("DELETE FROM role_sessions WHERE token_hash=? AND subject=?").bind(await digest(token),subject(req)).run();
    return json({role:null},200,{"Set-Cookie":roleCookie("",0)});
  }
  if(method==="GET"&&path==="/api/seats") {
    const grade=nField(u.searchParams.get("grade"),"年次"), group=nField(u.searchParams.get("group"),"組");
    return json({snapshot:await readSnapshot(db,grade,group)});
  }
  if(method==="PUT"&&path==="/api/seats") {
    await requireRole(req,db,false);
    const {grade,group,snapshot}=await readJSON(req,65536);
    const key=classKey(grade,group), cleaned=validateSnapshot(snapshot,grade,group);
    await db.prepare("INSERT INTO seating_confirmed(class_key, snapshot) VALUES(?,?) ON CONFLICT(class_key) DO UPDATE SET snapshot=excluded.snapshot").bind(key,JSON.stringify(cleaned)).run();
    return json({snapshot:cleaned});
  }
  if(method==="GET"&&path==="/api/absence") return readAbsence(db,u);
  if(method==="PUT"&&path==="/api/absence") return setAbsence(db,req);
  if(method==="PUT"&&path==="/api/attendance-check") return setReview(db,req);
  if(method==="GET"&&path==="/api/teams-target") return getTeamsTarget(db);
  if(method==="PUT"&&path==="/api/teams-target") return setTeamsTarget(req,db);
  if(method==="GET"&&path==="/api/absence.csv") return exportCsv(req,db,u);
  return json({error:"この操作は利用できません。"},404);
}
export default { async fetch(req,env) {
  const u=new URL(req.url);
  if(u.pathname.startsWith("/api/")) {
    try { return await api(req,env,u); }
    catch(e) {
      if(e instanceof RequestError) return json({error:e.message},e.status);
      console.error("zaseki API request failed",req.method,u.pathname,e?.name||"Error");
      return json({error:"保存・読み込みに失敗しました。時間を置いてやり直してください。"},503);
    }
  }
  const asset=ASSETS[u.pathname];
  if((req.method==="GET"||req.method==="HEAD")&&Object.hasOwn(ASSETS,u.pathname)&&asset) {
    return new Response(req.method==="HEAD"?null:asset.body,{headers:{...PUBLIC_HEADERS,"Cache-Control":"no-store","Content-Type":asset.type}});
  }
  return new Response("Not found",{status:404,headers:PUBLIC_HEADERS});
}};
