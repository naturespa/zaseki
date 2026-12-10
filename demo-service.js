/* GitHub Pages public demo. No external data services, credentials, or school records. */
(() => {
  "use strict";
  const CLASSES = { 1: 7, 2: 7, 3: 8 };
  const DATE = new Intl.DateTimeFormat("en-CA", {
    timeZone:"Asia/Tokyo", year:"numeric", month:"2-digit", day:"2-digit",
  });
  const prefix = "zaseki-public-demo:data:v1:";
  const memory = new Map();
  let browserStore;
  try { browserStore = window.localStorage; } catch {}

  function jst() {
    const parts=Object.fromEntries(DATE.formatToParts(new Date()).map(({type,value})=>[type,value]));
    return parts.year+"-"+parts.month+"-"+parts.day;
  }

  function read(key, fallback) {
    try {
      const data=browserStore?.getItem(prefix+key);
      if(data!==null&&data!==undefined) return JSON.parse(data);
    } catch {}
    return memory.has(key) ? structuredClone(memory.get(key)) : fallback;
  }

  function write(key, data) {
    memory.set(key,structuredClone(data));
    try { browserStore?.setItem(prefix+key,JSON.stringify(data)); } catch { browserStore=undefined; }
  }

  function error(status,message) {
    throw Object.assign(new Error(message),{status});
  }

  function classroom(grade, group) {
    if(!Number.isInteger(grade)||!Number.isInteger(group)||group<1||group>(CLASSES[grade]||0))
      error(400,"年次と組を確認してください。");
    return grade+"-"+group;
  }

  function period(p) {
    if(!Number.isInteger(p)||p<1||p>7) error(400,"校時は1〜7で選んでください。");
    return p;
  }

  function codeFor(student,grade,group) {
    const n=Number(student?.attendanceNumber);
    const classCode=grade*10+group;
    if(Number.isInteger(n)&&n>=1&&n<=99) return String(classCode)+String(n).padStart(2,"0");
    if(Number.isInteger(n)&&Math.floor(n/100)===classCode&&n%100>0) return String(n);
    return null;
  }

  function getSeats(grade, group) {
    const key=classroom(grade,group);
    const existing=read("confirmed-"+key,null);
    if(existing) return existing;
    const students=Array.from({length:36},(_,i)=>({
      id:key+"-"+(i+1),attendanceNumber:i+1,name:"生徒"+(i+1),grade,classNumber:group,
    }));
    const seats=Array.from({length:36},(_,i)=>({
      row:Math.floor(i/6),col:i%6,studentId:i<32?students[i].id:null,
    }));
    return {layout:{rows:6,cols:6},students,seats,sample:true};
  }

  function getDay(grade,group,date) {
    const key="attendance-"+classroom(grade,group)+"-"+date;
    const def=Array.from({length:7},()=>({absences:[],confirmedAt:null}));
    // Keep only the latest day's demo attendance for the selected class.
    const slot="day-"+classroom(grade,group);
    const previous=read(slot,null);
    if(previous!==date) {
      if(previous) {
        const old="attendance-"+classroom(grade,group)+"-"+previous;
        memory.delete(old);
        try { browserStore?.removeItem(prefix+old); } catch {}
      }
      write(slot,date);
    }
    return {key,rows:read(key,def)};
  }

  async function request(path,options={}) {
    const u=new URL(path,"https://demo.invalid/");
    const method=options.method||"GET";
    if(method==="GET"&&u.pathname==="/teams-target") return {url:null};
    if(method==="GET"&&u.pathname==="/seats") return {snapshot:getSeats(Number(u.searchParams.get("grade")),Number(u.searchParams.get("group")))};
    if(method==="PUT"&&u.pathname==="/seats") {
      const {grade,group,snapshot}=options.body||{};
      const key=classroom(grade,group);
      if(!snapshot?.layout||!Array.isArray(snapshot.students)||!Array.isArray(snapshot.seats))
        error(400,"座席データを確認してください。");
      const confirmed={...structuredClone(snapshot),confirmedAt:new Date().toISOString()};
      write("confirmed-"+key,confirmed);
      return {snapshot:confirmed};
    }
    if(method==="GET"&&u.pathname==="/absence") {
      const date=jst(), grade=Number(u.searchParams.get("grade")),group=Number(u.searchParams.get("group"));
      const n=period(Number(u.searchParams.get("period")));
      const {rows}=getDay(grade,group,date);
      return {date,absences:rows[n-1].absences.slice().sort((a,b)=>a.code.localeCompare(b.code)),summary:
        rows.map((r,i)=>({period:i+1,count:r.absences.length,confirmedAt:r.confirmedAt}))};
    }
    if(method==="PUT"&&(u.pathname==="/absence"||u.pathname==="/attendance-check")) {
      const {date,grade,group,period:n,code,absent,confirmed}=options.body||{};
      if(date!==jst()) error(409,"日付が切り替わりました。更新してから操作してください。");
      const j=period(n)-1;
      const {key,rows}=getDay(grade,group,date);
      const row=rows[j];
      if(u.pathname==="/attendance-check") {
        if(typeof confirmed!=="boolean") error(400,"確認状態を指定してください。");
        row.confirmedAt=confirmed?new Date().toISOString():null;
        write(key,rows);
        return {confirmedAt:row.confirmedAt};
      }
      if(typeof absent!=="boolean"||!/^\d{4}$/.test(code)) error(400,"生徒番号を確認してください。");
      const index=row.absences.findIndex(student=>student.code===code);
      if((index!==-1)!==absent) {
        if(absent) {
          const roster=getSeats(grade,group);
          const occupied=new Set(roster.seats.map(s=>s.studentId));
          const st=roster.students.find(s=>occupied.has(s.id)&&codeFor(s,grade,group)===code);
          if(!st) error(409,"その生徒は確定した席にいません。");
          row.absences.push({code,name:st.name});
        } else row.absences.splice(index,1);
        row.confirmedAt=null;
        write(key,rows);
      }
      return {absent,date};
    }
    error(404,"公開デモでは、この機能を利用できません。");
  }

  window.ZasekiPublicDemo=Object.freeze({request});
})();
