(() => {
  "use strict";

  const CLASS_STRUCTURE = { 1: 7, 2: 7, 3: 8 };

  // ===== Storage Adapter（Teams埋め込みでlocalStorageが死んでも落ちない）=====
  function createStorageAdapter() {
    const mem = new Map();

    const candidates = [];
    try { if (window.localStorage) candidates.push({ name: "localStorage", api: window.localStorage }); } catch {}
    try { if (window.sessionStorage) candidates.push({ name: "sessionStorage", api: window.sessionStorage }); } catch {}

    for (const c of candidates) {
      try {
        const k = "__test__" + Math.random();
        c.api.setItem(k, "1");
        c.api.getItem(k);
        c.api.removeItem(k);
        return {
          type: c.name,
          persistent: c.name === "localStorage",
          getItem: (key) => { try { return c.api.getItem(key); } catch { return mem.get(key) ?? null; } },
          setItem: (key, val) => { try { c.api.setItem(key, val); } catch { mem.set(key, val); } },
          removeItem: (key) => { try { c.api.removeItem(key); } catch { mem.delete(key); } },
        };
      } catch {
        // try next
      }
    }

    return {
      type: "memory",
      persistent: false,
      getItem: (key) => mem.get(key) ?? null,
      setItem: (key, val) => mem.set(key, val),
      removeItem: (key) => mem.delete(key),
    };
  }

  const rawStorage = createStorageAdapter();
  const STORAGE_PREFIX = "zaseki-attendance-preview:v1:";
  const storage = {
    type: rawStorage.type,
    getItem: (key) => rawStorage.getItem(STORAGE_PREFIX + key),
    setItem: (key, value) => rawStorage.setItem(STORAGE_PREFIX + key, value),
    removeItem: (key) => rawStorage.removeItem(STORAGE_PREFIX + key),
  };
  // The preview's switch is not an authentication mechanism. A school-server
  // deployment must enforce access to the roster/seat write endpoints on the server.
  const sharedOnly = new URLSearchParams(location.search).get("view") === "shared";
  const schoolCalendar = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short",
  });

  // ===== State =====
  const state = {
    selectedGrade: 1,
    selectedClass: 1,
    layout: { rows: 6, cols: 6 },
    students: [],
    seats: [],
    history: [],
    view: "seating",
    published: null,
    schoolDay: "",
    schoolDateText: "",
    period: 1,
    showHistory: false,
    rotate180: true,
    csvEncoding: "UTF-8",

    // クリック配置/交換用の選択状態
    selection: null, // { kind:"student", studentId } | { kind:"seat", from:{row,col}, studentId } | null

    // Drag&Drop（効く環境では使える）
    draggedStudentId: null,
    draggedFromSeat: null,
  };

  // ===== DOM =====
  const el = {
    envBanner: document.getElementById("envBanner"),
    viewSwitch: document.getElementById("viewSwitch"),
    publishedNote: document.getElementById("publishedNote"),
    lessonDate: document.getElementById("lessonDate"),
    lessonPeriod: document.getElementById("lessonPeriod"),
    editorStatus: document.getElementById("editorStatus"),
    confirmStatus: document.getElementById("confirmStatus"),
    btnConfirmSeats: document.getElementById("btnConfirmSeats"),
    unassignedPanel: document.getElementById("unassignedPanel"),
    unassignedTitle: document.getElementById("unassignedTitle"),
    absencePanel: document.getElementById("absencePanel"),
    absenceContext: document.getElementById("absenceContext"),
    absenceCount: document.getElementById("absenceCount"),
    absenceEmpty: document.getElementById("absenceEmpty"),
    absenceList: document.getElementById("absenceList"),
    absenceCopyText: document.getElementById("absenceCopyText"),
    absenceNotice: document.getElementById("absenceNotice"),
    btnCopyAbsences: document.getElementById("btnCopyAbsences"),

    classButtons: document.getElementById("classButtons"),
    classTitle: document.getElementById("classTitle"),

    btnViewSeating: document.getElementById("btnViewSeating"),
    btnViewStudents: document.getElementById("btnViewStudents"),

    controlsSeating: document.getElementById("controlsSeating"),
    controlsStudents: document.getElementById("controlsStudents"),

    btnAutoArrange: document.getElementById("btnAutoArrange"),
    btnClearAll: document.getElementById("btnClearAll"),
    btnSaveHistory: document.getElementById("btnSaveHistory"),
    btnToggleHistory: document.getElementById("btnToggleHistory"),
    historyCount: document.getElementById("historyCount"),

    btnToggleRotate: document.getElementById("btnToggleRotate"),
    rotateState: document.getElementById("rotateState"),

    btnExportCsvSeating: document.getElementById("btnExportCsvSeating"),

    inputRows: document.getElementById("inputRows"),
    inputCols: document.getElementById("inputCols"),

    btnAddStudent: document.getElementById("btnAddStudent"),
    inputStudentsCsv: document.getElementById("inputStudentsCsv"),
    selectEncoding: document.getElementById("selectEncoding"),
    btnExportCsvStudents: document.getElementById("btnExportCsvStudents"),

    viewSeating: document.getElementById("viewSeating"),
    viewStudents: document.getElementById("viewStudents"),

    seatingCard: document.getElementById("seatingCard"),
    seatingGrid: document.getElementById("seatingGrid"),
    unassignedList: document.getElementById("unassignedList"),

    selectionInfo: document.getElementById("selectionInfo"),
    selectionText: document.getElementById("selectionText"),
    btnClearSelection: document.getElementById("btnClearSelection"),

    studentsCount: document.getElementById("studentsCount"),
    studentsTbody: document.getElementById("studentsTbody"),

    historyModal: document.getElementById("historyModal"),
    btnCloseHistory: document.getElementById("btnCloseHistory"),
    historyBody: document.getElementById("historyBody"),
    historyFoot: document.getElementById("historyFoot"),

    csvModal: document.getElementById("csvModal"),
    btnCloseCsv: document.getElementById("btnCloseCsv"),
    btnCopyCsv: document.getElementById("btnCopyCsv"),
    csvText: document.getElementById("csvText"),
  };

  // ===== Utils =====
  const deepClone = (obj) => JSON.parse(JSON.stringify(obj));

  function clampInt(v, min, max, def) {
    const n = parseInt(v, 10);
    if (Number.isNaN(n)) return def;
    return Math.min(max, Math.max(min, n));
  }

  function classKey() {
    return `${state.selectedGrade}-${state.selectedClass}`;
  }

  function isEditor() {
    return state.view === "students" && !sharedOnly;
  }

  function setView(view) {
    if (sharedOnly && view !== "seating") return;
    if (state.view === view) return;
    state.view = view;
    state.selection = null;
    state.showHistory = false;
    cleanupDrag();
    el.absenceNotice.textContent = "";
    if (!isEditor()) loadPublished();
    render();
  }

  function schoolDate(now = new Date()) {
    const parts = Object.fromEntries(schoolCalendar.formatToParts(now).map(({ type, value }) => [type, value]));
    return {
      key: parts.year + "-" + parts.month + "-" + parts.day,
      label: Number(parts.month) + "/" + Number(parts.day) + "（" + parts.weekday + "）",
    };
  }

  function refreshSchoolDay(now = new Date()) {
    const today = schoolDate(now);
    if (today.key === state.schoolDay) return false;
    state.schoolDay = today.key;
    state.schoolDateText = today.label;
    state.period = clampInt(storage.getItem("period-" + today.key), 1, 7, 1);
    el.absenceNotice.textContent = "";
    return true;
  }

  function checkDateRollover() {
    if (!refreshSchoolDay()) return;
    renderTop();
    if (!isEditor()) renderSeating();
  }

  function validAttendanceNumber(n) {
    return Number.isInteger(n) && (n >= 1 && n <= 99 ||
      n >= 1000 && n <= 9999 && n % 100 > 0 &&
      Math.floor(n / 100) === state.selectedGrade * 10 + state.selectedClass);
  }

  function studentCode(st) {
    const n = Number(st.attendanceNumber);
    if (!validAttendanceNumber(n)) return "番号未設定";
    if (n >= 1000) return String(n);
    return String(state.selectedGrade) + String(state.selectedClass) + String(n).padStart(2, "0");
  }

  function classLabel() {
    return state.selectedGrade + "年" + state.selectedClass + "組";
  }

  function makeDemoSnapshot() {
    const layout = { rows: 6, cols: 6 };
    const students = makeSampleStudents(classKey(), state.selectedGrade, state.selectedClass);
    const seats = makeSeats(layout.rows, layout.cols);
    seats.forEach((seat, i) => {
      if (i < 32) seat.studentId = students[i].id;
    });
    return { layout, students, seats, sample: true };
  }

  function draftSnapshot() {
    return { layout: state.layout, students: state.students, seats: state.seats };
  }

  function loadPublished() {
    const saved = safeParse(storage.getItem("published-" + classKey()), null);
    state.published = saved?.layout && Array.isArray(saved.students) && Array.isArray(saved.seats)
      ? saved
      : makeDemoSnapshot();
  }

  function draftChanged() {
    const { layout, students, seats } = state.published;
    return JSON.stringify(draftSnapshot()) !== JSON.stringify({ layout, students, seats });
  }

  function confirmSeats() {
    if (!isEditor()) return;
    const numbers = new Set();
    const studentsById = new Map(state.students.map((st) => [st.id, st]));
    for (const seat of state.seats) {
      if (!seat.studentId) continue;
      const st = studentsById.get(seat.studentId);
      const code = st ? studentCode(st) : "番号未設定";
      if (!st || code === "番号未設定" || !String(st.name || "").trim() || numbers.has(code)) {
        el.confirmStatus.textContent = "確定できません。配置済みの生徒の出席番号・氏名と、番号の重複を確認してください。";
        return;
      }
      numbers.add(code);
    }
    state.published = { ...deepClone(draftSnapshot()), confirmedAt: new Date().toISOString() };
    storage.setItem("published-" + classKey(), JSON.stringify(state.published));
    // Drafts, CSV, and history are separate from shared data. Only this action publishes.
    saveToHistory("座席を確定");
    el.confirmStatus.textContent = classLabel() + "の座席を確定しました。共用画面に反映済みです。";
  }

  function attendancePrefix() {
    return "absence-" + state.schoolDay + "-" + classKey() + "-" + state.period + ":";
  }

  function attendanceKey(st) {
    return attendancePrefix() + studentCode(st);
  }

  function isAbsent(st) {
    return studentCode(st) !== "番号未設定" && storage.getItem(attendanceKey(st)) === "1";
  }

  function listedAbsences() {
    const visible = new Set(state.published.seats.map((seat) => seat.studentId).filter(Boolean));
    return state.published.students.filter((st) => visible.has(st.id) && isAbsent(st))
      .sort((a, b) => studentCode(a).localeCompare(studentCode(b)));
  }

  function absenceContext() {
    return state.schoolDateText + " " + state.period + "時間目　" + classLabel();
  }

  function buildAbsenceText(absences) {
    const singleLine = (s) => String(s || "").replace(/[\r\n\t]+/g, " ").trim();
    return [absenceContext() + "　欠席 " + absences.length + "名",
      ...absences.map((st) => studentCode(st) + "　" + singleLine(st.name))].join("\n");
  }

  function toggleAbsence(st) {
    if (isEditor() || studentCode(st) === "番号未設定") return;
    // If the date changed while the tab was idle, refresh first and do not
    // accidentally carry a click on yesterday's period over to today's first period.
    if (refreshSchoolDay()) {
      renderTop();
      renderSeating();
      el.absenceNotice.textContent = "日付が切り替わりました。校時を確認してから登録してください。";
      return;
    }
    const wasAbsent = isAbsent(st);
    if (wasAbsent) storage.removeItem(attendanceKey(st));
    else storage.setItem(attendanceKey(st), "1");
    renderSeating();
    const nextButton = [...el.seatingGrid.querySelectorAll(".absence-toggle")]
      .find((button) => button.dataset.studentId === st.id);
    nextButton?.focus({ preventScroll: true });
    el.absenceNotice.textContent = st.name + (wasAbsent ? " の欠席を取り消しました。" : " を欠席にしました。");
  }

  function renderAbsencePanel() {
    const absences = listedAbsences();
    el.absenceContext.textContent = absenceContext();
    el.absenceCount.textContent = absences.length + "名";
    el.absenceEmpty.classList.toggle("hidden", absences.length > 0);
    el.btnCopyAbsences.disabled = absences.length === 0;
    el.absenceList.replaceChildren();
    for (const st of absences) {
      const row = document.createElement("li");
      const code = document.createElement("span");
      code.className = "absence-id";
      code.textContent = studentCode(st);
      row.append(code, document.createTextNode(st.name));
      el.absenceList.appendChild(row);
    }
    el.absenceCopyText.value = absences.length ? buildAbsenceText(absences) : "";
    el.absenceCopyText.classList.add("hidden");
  }

  async function copyAbsences() {
    if (isEditor()) return;
    if (refreshSchoolDay()) { renderTop(); renderSeating(); return; }
    const absences = listedAbsences();
    if (!absences.length) return;
    const value = buildAbsenceText(absences);
    try {
      await navigator.clipboard.writeText(value);
      el.absenceNotice.textContent = "コピーしました。Teamsにそのまま貼り付けられます。";
    } catch {
      el.absenceCopyText.value = value;
      el.absenceCopyText.classList.remove("hidden");
      el.absenceCopyText.focus();
      el.absenceCopyText.select();
      try {
        if (document.execCommand("copy")) {
          el.absenceCopyText.classList.add("hidden");
          el.btnCopyAbsences.focus();
          el.absenceNotice.textContent = "コピーしました。Teamsにそのまま貼り付けられます。";
          return;
        }
      } catch {}
      el.absenceNotice.textContent = "直接コピーできなかったので、選択された文章を Ctrl+C または長押しでコピーしてください。";
    }
  }

  function makeSampleStudents(key, grade, classNum) {
    return Array.from({ length: 36 }, (_, i) => ({
      id: `${key}-${i + 1}`,
      name: `生徒${i + 1}`,
      attendanceNumber: i + 1,
      grade,
      classNumber: classNum,
    }));
  }

  function makeSeats(rows, cols) {
    const seats = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        seats.push({ row: r, col: c, studentId: null });
      }
    }
    return seats;
  }

  function seatIndex(row, col) {
    return row * state.layout.cols + col;
  }

  function normalizeLayout(layout) {
    const rows = clampInt(layout?.rows, 1, 10, 6);
    const cols = clampInt(layout?.cols, 1, 10, 6);
    return { rows, cols };
  }

  function parseBool(v, fallback) {
    if (v === null || v === undefined) return fallback;
    if (typeof v === "boolean") return v;
    if (typeof v === "string") {
      if (v.toLowerCase() === "true") return true;
      if (v.toLowerCase() === "false") return false;
    }
    return fallback;
  }

  function safeParse(json, fallback) {
    try {
      const v = JSON.parse(json);
      return (v === null || v === undefined) ? fallback : v;
    } catch {
      return fallback;
    }
  }

  function assignedSeatOfStudent(studentId) {
    return state.seats.find((s) => s.studentId === studentId) || null;
  }

  function unassignedStudents() {
    const assigned = new Set(state.seats.filter((s) => s.studentId).map((s) => s.studentId));
    return state.students.filter((st) => !assigned.has(st.id));
  }

  function cleanupSeatInvalidStudentIds() {
    const ids = new Set(state.students.map((s) => s.id));
    state.seats = state.seats.map((seat) => {
      if (!seat.studentId) return seat;
      return ids.has(seat.studentId) ? seat : { ...seat, studentId: null };
    });
  }

  function ensureSeatsMatchLayout(savedSeatsMaybe) {
    const expected = state.layout.rows * state.layout.cols;
    if (Array.isArray(state.seats) && state.seats.length === expected) {
      cleanupSeatInvalidStudentIds();
      return;
    }

    const map = new Map();
    if (Array.isArray(savedSeatsMaybe)) {
      for (const s of savedSeatsMaybe) {
        if (typeof s?.row === "number" && typeof s?.col === "number") {
          map.set(`${s.row}-${s.col}`, s.studentId ?? null);
        }
      }
    }

    state.seats = makeSeats(state.layout.rows, state.layout.cols).map((seat) => ({
      ...seat,
      studentId: map.get(`${seat.row}-${seat.col}`) ?? null,
    }));
    cleanupSeatInvalidStudentIds();
  }

  function showEnvBannerIfNeeded() {
    // Teams埋め込みでは storage が memory になることが多い
    const msgs = [];
    if (storage.type === "memory") {
      msgs.push("この表示環境では保存領域(localStorage等)が利用できません。データは保持されない可能性があります。");
    }
    // iframe内はドラッグが効かないことがあるので案内
    let inIframe = false;
    try { inIframe = window.top !== window.self; } catch { inIframe = true; }
    if (inIframe) {
      if (isEditor()) msgs.push("埋め込み表示ではドラッグが効かない場合も、クリックで配置できます。");
    }
    if (msgs.length > 0) {
      el.envBanner.textContent = msgs.join(" ");
      el.envBanner.classList.remove("hidden");
    } else {
      el.envBanner.classList.add("hidden");
    }
  }

  // ===== Persistence =====
  function loadData() {
    const key = classKey();

    const savedLayoutJson = storage.getItem(`layout-${key}`);
    const savedStudentsJson = storage.getItem(`students-${key}`);
    const savedSeatsJson = storage.getItem(`seats-${key}`);
    const savedHistoryJson = storage.getItem(`history-${key}`);
    const savedRotate = storage.getItem(`rotate-${key}`);

    state.rotate180 = parseBool(savedRotate, true);

    state.layout = normalizeLayout(safeParse(savedLayoutJson, null));

    if (savedStudentsJson) {
      const roster = safeParse(savedStudentsJson, []);
      state.students = Array.isArray(roster) ? roster : [];
    } else {
      state.students = makeSampleStudents(key, state.selectedGrade, state.selectedClass);
    }

    let savedSeats = null;
    if (savedSeatsJson) {
      savedSeats = safeParse(savedSeatsJson, []);
      state.seats = Array.isArray(savedSeats) ? savedSeats : [];
    } else {
      state.seats = !savedStudentsJson ? makeDemoSnapshot().seats : [];
    }
    ensureSeatsMatchLayout(savedSeats);
    loadPublished();

    const history = safeParse(savedHistoryJson, []);
    state.history = Array.isArray(history) ? history : [];
    el.absenceNotice.textContent = "";
    el.confirmStatus.textContent = "";

    el.inputRows.value = String(state.layout.rows);
    el.inputCols.value = String(state.layout.cols);

    state.selection = null;
    state.draggedStudentId = null;
    state.draggedFromSeat = null;
  }

  function persistData() {
    if (!isEditor()) return;
    const key = classKey();
    storage.setItem(`students-${key}`, JSON.stringify(state.students));
    storage.setItem(`seats-${key}`, JSON.stringify(state.seats));
    storage.setItem(`layout-${key}`, JSON.stringify(state.layout));
    storage.setItem(`history-${key}`, JSON.stringify(state.history));
    storage.setItem(`rotate-${key}`, String(state.rotate180));
  }

  // ===== History =====
  function saveToHistory(description) {
    if (!isEditor()) return;
    const item = {
      id: Date.now(),
      date: new Date().toLocaleString("ja-JP"),
      description: String(description || ""),
      layout: deepClone(state.layout),
      seatArrangement: deepClone(state.seats),
      students: deepClone(state.students),
    };
    state.history = [item, ...state.history].slice(0, 20);
    persistData();
    render();
  }

  function restoreFromHistory(item) {
    if (!isEditor()) return;
    if (item.layout) state.layout = normalizeLayout(item.layout);
    el.inputRows.value = String(state.layout.rows);
    el.inputCols.value = String(state.layout.cols);
    state.seats = deepClone(item.seatArrangement || []);
    state.students = deepClone(item.students || []);
    ensureSeatsMatchLayout(state.seats);
    state.showHistory = false;
    state.selection = null;
    persistData();
    render();
  }

  function deleteHistory(id) {
    if (!isEditor()) return;
    state.history = state.history.filter((h) => h.id !== id);
    persistData();
    render();
  }

  // ===== Students CRUD =====
  function addStudent() {
    if (!isEditor()) return;
    const key = classKey();
    const maxAtt = state.students.reduce((m, s) => Math.max(m, Number(s.attendanceNumber) || 0), 0);
    state.students.push({
      id: `${key}-${Date.now()}`,
      name: "新しい生徒",
      attendanceNumber: maxAtt + 1,
      grade: state.selectedGrade,
      classNumber: state.selectedClass,
    });
    persistData();
    render();
  }

  function updateStudent(id, field, value) {
    if (!isEditor()) return;
    state.students = state.students.map((s) => (s.id === id ? { ...s, [field]: value } : s));
    persistData();
    render();
  }

  function deleteStudent(id) {
    if (!isEditor()) return;
    state.students = state.students.filter((s) => s.id !== id);
    state.seats = state.seats.map((seat) => (seat.studentId === id ? { ...seat, studentId: null } : seat));
    if (state.selection?.studentId === id) state.selection = null;
    persistData();
    render();
  }

  // ===== Seating operations =====
  function removeSeat(row, col) {
    if (!isEditor()) return;
    const idx = seatIndex(row, col);
    if (!state.seats[idx]) return;
    state.seats[idx] = { ...state.seats[idx], studentId: null };
    persistData();
    render();
  }

  function shuffleArray(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function autoArrange() {
    if (!isEditor()) return;
    const shuffled = shuffleArray(state.students);
    state.seats = state.seats.map((seat, i) => ({ ...seat, studentId: shuffled[i]?.id || null }));
    saveToHistory("自動配置を実行");
  }

  function clearAll() {
    if (!isEditor()) return;
    state.seats = state.seats.map((seat) => ({ ...seat, studentId: null }));
    saveToHistory("全座席をクリア");
  }

  // ===== Selection (click-based) =====
  function clearSelection() {
    state.selection = null;
    renderSelectionInfo();
    renderSeating(); // highlight 更新
  }

  function selectStudent(studentId) {
    if (!isEditor()) return;
    state.selection = { kind: "student", studentId };
    renderSelectionInfo();
    renderSeating();
  }

  function selectSeat(row, col, studentId) {
    if (!isEditor()) return;
    state.selection = { kind: "seat", from: { row, col }, studentId };
    renderSelectionInfo();
    renderSeating();
  }

  function onSeatClick(row, col) {
    if (!isEditor()) return;
    const idx = seatIndex(row, col);
    const targetSeat = state.seats[idx];
    if (!targetSeat) return;

    const occupantId = targetSeat.studentId;

    if (!state.selection) {
      if (occupantId) {
        selectSeat(row, col, occupantId);
      }
      return;
    }

    if (state.selection.kind === "student") {
      const studentId = state.selection.studentId;

      // 既存の配置を解除
      state.seats = state.seats.map((s) => (s.studentId === studentId ? { ...s, studentId: null } : s));

      // 目標座席に配置（そこに居た生徒は未配置へ＝上書き）
      state.seats[idx] = { ...state.seats[idx], studentId };

      state.selection = null;
      persistData();
      render();
      return;
    }

    if (state.selection.kind === "seat") {
      const from = state.selection.from;
      if (from.row === row && from.col === col) {
        clearSelection();
        return;
      }

      const fromIdx = seatIndex(from.row, from.col);
      const fromSeat = state.seats[fromIdx];
      if (!fromSeat) { clearSelection(); return; }

      const movingId = fromSeat.studentId;
      const targetId = state.seats[idx].studentId;

      // swap/move
      state.seats[fromIdx] = { ...state.seats[fromIdx], studentId: targetId || null };
      state.seats[idx] = { ...state.seats[idx], studentId: movingId || null };

      state.selection = null;
      persistData();
      render();
      return;
    }
  }

  // ===== Drag & Drop (optional) =====
  function onDragStartFromSeat(studentId, row, col) {
    if (!isEditor()) return;
    state.draggedStudentId = studentId;
    state.draggedFromSeat = { row, col };
  }

  function onDragStartFromList(studentId) {
    if (!isEditor()) return;
    state.draggedStudentId = studentId;
    state.draggedFromSeat = null;
  }

  function cleanupDrag() {
    state.draggedStudentId = null;
    state.draggedFromSeat = null;
  }

  function handleDrop(row, col) {
    if (!isEditor()) return;
    const draggedId = state.draggedStudentId;
    if (!draggedId) return;

    const targetIdx = seatIndex(row, col);
    const targetSeat = state.seats[targetIdx];
    if (!targetSeat) { cleanupDrag(); return; }

    const targetStudentId = targetSeat.studentId;
    const seats = state.seats.map((s) => ({ ...s }));

    if (state.draggedFromSeat) {
      const fromIdx = seatIndex(state.draggedFromSeat.row, state.draggedFromSeat.col);
      if (fromIdx === targetIdx) { cleanupDrag(); return; }

      if (targetStudentId) {
        seats[fromIdx].studentId = targetStudentId;
        seats[targetIdx].studentId = draggedId;
      } else {
        seats[fromIdx].studentId = null;
        seats[targetIdx].studentId = draggedId;
      }
    } else {
      for (const s of seats) {
        if (s.studentId === draggedId) s.studentId = null;
      }
      seats[targetIdx].studentId = draggedId;
    }

    state.seats = seats;
    cleanupDrag();
    persistData();
    render();
  }

  // ===== CSV =====
  function buildCSVText() {
    const headers = ["出席番号", "名前", "座席(行)", "座席(列)"];
    const rows = state.students.map((st) => {
      const seat = assignedSeatOfStudent(st.id);
      const name = String(st.name ?? "");
      const safeName = /^[\s\u0000-\u001f]*[=+\-@＝＋－＠]/.test(name) ? "'" + name : name;
      return [
        st.attendanceNumber ?? "",
        `"${safeName.replace(/"/g, '""')}"`,
        seat ? seat.row + 1 : "",
        seat ? seat.col + 1 : "",
      ];
    });
    return [headers, ...rows].map((r) => r.join(",")).join("\n");
  }

  function openCsvModal(csv) {
    el.csvText.value = csv;
    el.csvModal.classList.remove("hidden");
    setTimeout(() => el.csvText.focus(), 0);
  }

  function closeCsvModal() {
    el.csvModal.classList.add("hidden");
  }

  function exportCSV() {
    if (!isEditor()) return;
    const csv = buildCSVText();
    const filename = `座席表_${state.selectedGrade}年${state.selectedClass}組_${new Date().toISOString().slice(0, 10)}.csv`;

    try {
      const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });

      if (window.navigator && window.navigator.msSaveOrOpenBlob) {
        window.navigator.msSaveOrOpenBlob(blob, filename);
        alert("CSV出力が完了しました");
        return;
      }

      const link = document.createElement("a");
      const url = URL.createObjectURL(blob);
      link.href = url;
      link.download = filename;

      // Teams埋め込みで click が無効化される場合があるので try/catch
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 150);

      alert("CSV出力が完了しました");
    } catch (err) {
      console.warn("CSVダウンロードがブロックされた可能性:", err);
      openCsvModal(csv);
    }
  }

  function parseCSVLine(line) {
    const matches = line.match(/(".*?"|[^,]+)(?=\s*,|\s*$)/g);
    if (!matches) return [];
    return matches.map((s) => s.trim());
  }

  function importStudentsCSV(file) {
    if (!isEditor()) return;
    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
      alert("ファイルサイズが大きすぎます。5MB以下のファイルを選択してください。");
      el.inputStudentsCsv.value = "";
      return;
    }

    const importClassKey = classKey();
    const encoding = state.csvEncoding || "UTF-8";
    const reader = new FileReader();

    reader.onerror = () => {
      alert("ファイルの読み込みに失敗しました。");
      el.inputStudentsCsv.value = "";
    };

    reader.onload = (e) => {
      try {
        if (!isEditor() || classKey() !== importClassKey) return;
        const text = e.target?.result;
        if (typeof text !== "string") throw new Error("ファイル内容が不正です");

        const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        const lines = normalized.split("\n").filter((line) => line.trim().length > 0);
        if (lines.length === 0) {
          alert("CSVファイルが空です。");
          el.inputStudentsCsv.value = "";
          return;
        }

        const dataLines = lines.slice(1);
        if (dataLines.length === 0) {
          alert("データが含まれていません。ヘッダー行の下にデータを入力してください。");
          el.inputStudentsCsv.value = "";
          return;
        }

        const key = classKey();
        const imported = [];
        const errors = [];
        const usedNumbers = new Set();

        dataLines.forEach((line, idx) => {
          const lineNum = idx + 2;
          const cols = parseCSVLine(line);
          if (!cols || cols.length < 2) {
            errors.push(`${lineNum}行目: データ形式が不正です`);
            return;
          }

          const attendanceRaw = cols[0].replace(/^"|"$/g, "");
          const nameRaw = cols[1].replace(/^"|"$/g, "");

          if (!attendanceRaw || !nameRaw) {
            errors.push(`${lineNum}行目: 出席番号または名前が空です`);
            return;
          }

          const att = /^\d{1,4}$/.test(attendanceRaw) ? Number(attendanceRaw) : NaN;
          if (!validAttendanceNumber(att)) {
            errors.push(`${lineNum}行目: 出席番号が不正です（${attendanceRaw}）`);
            return;
          }

          const number = studentCode({ attendanceNumber: att });
          if (usedNumbers.has(number)) {
            errors.push(`${lineNum}行目: 出席番号が重複しています（${attendanceRaw}）`);
            return;
          }
          usedNumbers.add(number);

          imported.push({
            id: `${key}-${Date.now()}-${idx}`,
            name: nameRaw,
            attendanceNumber: att,
            grade: state.selectedGrade,
            classNumber: state.selectedClass,
          });
        });

        if (errors.length > 0) {
          const proceed = window.confirm(
            `以下のエラーがあります:\n${errors.slice(0, 5).join("\n")}` +
            `${errors.length > 5 ? `\n...他${errors.length - 5}件` : ""}` +
            `\n\n正常なデータ（${imported.length}件）のみインポートしますか？`
          );
          if (!proceed) {
            el.inputStudentsCsv.value = "";
            return;
          }
        }

        if (imported.length === 0) {
          alert("インポート可能なデータがありませんでした。");
          el.inputStudentsCsv.value = "";
          return;
        }

        const confirmMessage =
          `${imported.length}名の生徒をインポートします。\n` +
          `現在の生徒データ（${state.students.length}名）は削除され、座席配置もリセットされます。\n\nよろしいですか？`;

        if (!window.confirm(confirmMessage)) {
          el.inputStudentsCsv.value = "";
          return;
        }

        state.students = imported;
        state.seats = state.seats.map((seat) => ({ ...seat, studentId: null }));
        state.selection = null;
        saveToHistory(`CSV入力：${imported.length}名の生徒を登録`);

        alert(`${imported.length}名の生徒を正常にインポートしました。`);
      } catch (err) {
        console.error("CSV読み込みエラー:", err);
        alert("CSVファイルの処理中にエラーが発生しました。\nファイル形式を確認してください。");
      } finally {
        el.inputStudentsCsv.value = "";
      }
    };

    reader.readAsText(file, encoding);
  }

  // ===== Rendering =====
  function renderSidebar() {
    el.classButtons.innerHTML = "";

    [1, 2, 3].forEach((g) => {
      const block = document.createElement("div");
      block.className = "grade-block";

      const title = document.createElement("div");
      title.className = "grade-title";
      title.textContent = `${g}年生`;
      block.appendChild(title);

      const classCount = CLASS_STRUCTURE[g] || 0;
      for (let c = 1; c <= classCount; c++) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "class-btn" + ((state.selectedGrade === g && state.selectedClass === c) ? " active" : "");
        btn.textContent = `${c}組`;
        btn.addEventListener("click", () => {
          state.selectedGrade = g;
          state.selectedClass = c;
          loadData();
          render();
        });
        block.appendChild(btn);
      }

      el.classButtons.appendChild(block);
    });
  }

  function renderTop() {
    const editing = isEditor();
    document.body.dataset.mode = editing ? "editor" : "shared";
    el.classTitle.textContent = classLabel();
    el.viewSwitch.classList.toggle("hidden", sharedOnly);
    el.btnViewSeating.classList.toggle("blue", !editing);
    el.btnViewSeating.classList.toggle("gray", editing);
    el.btnViewSeating.setAttribute("aria-pressed", String(!editing));
    el.btnViewStudents.classList.toggle("blue", editing);
    el.btnViewStudents.classList.toggle("gray", !editing);
    el.btnViewStudents.setAttribute("aria-pressed", String(editing));
    el.controlsSeating.classList.toggle("hidden", !editing);
    el.controlsStudents.classList.toggle("hidden", !editing);
    el.viewStudents.classList.toggle("hidden", !editing);
    el.editorStatus.classList.toggle("hidden", !editing);
    el.unassignedPanel.classList.toggle("hidden", !editing);
    el.absencePanel.classList.toggle("hidden", editing);
    el.publishedNote.textContent = editing
      ? "学生管理：座席や名簿の編集は、確定後に共用画面へ反映されます"
      : "共用画面：席は確定済み。変更できるのは欠席だけです";
    if (editing) el.confirmStatus.textContent = draftChanged()
      ? "未確定の変更があります"
      : state.published.sample ? "仮の座席表で試せます" : "確定済み";
    el.lessonDate.dateTime = state.schoolDay;
    el.lessonDate.textContent = state.schoolDateText;
    el.lessonPeriod.value = String(state.period);
    el.historyCount.textContent = String(state.history.length);
    el.rotateState.textContent = state.rotate180 ? "ON" : "OFF";
    el.btnToggleRotate.setAttribute("aria-pressed", String(state.rotate180));
  }

  function renderSelectionInfo() {
    if (!state.selection) {
      el.selectionInfo.classList.add("hidden");
      return;
    }

    if (state.selection.kind === "student") {
      const st = state.students.find((s) => s.id === state.selection.studentId);
      el.selectionText.textContent = `選択中：${st?.attendanceNumber ?? ""} ${st?.name ?? ""}（座席をクリックして配置）`;
    } else if (state.selection.kind === "seat") {
      const st = state.students.find((s) => s.id === state.selection.studentId);
      el.selectionText.textContent = `移動/交換：${st?.attendanceNumber ?? ""} ${st?.name ?? ""}（別の座席をクリック）`;
    }
    el.selectionInfo.classList.remove("hidden");
  }

  function renderSeating() {
    const editing = isEditor();
    const { layout, students, seats } = editing ? draftSnapshot() : state.published;
    const studentMap = new Map(students.map((st) => [st.id, st]));
    el.seatingGrid.style.gridTemplateColumns = "repeat(" + layout.cols + ", minmax(var(--seat-min-width), 1fr))";
    el.seatingGrid.style.minWidth = "calc(" + layout.cols + " * var(--seat-min-width) + " + (layout.cols - 1) + " * 10px)";
    el.seatingGrid.classList.toggle("rot180", state.rotate180);
    el.seatingCard.classList.toggle("rot180", state.rotate180);
    el.seatingGrid.replaceChildren();

    for (const seat of seats) {
      const st = studentMap.get(seat.studentId);
      const cell = document.createElement("div");
      cell.className = "seat";
      cell.dataset.row = String(seat.row);
      cell.dataset.col = String(seat.col);
      const coordinate = (seat.row + 1) + "行" + (seat.col + 1) + "列";
      cell.setAttribute("aria-label", coordinate);
      if (editing) {
        cell.addEventListener("dragover", (event) => event.preventDefault());
        cell.addEventListener("drop", (event) => { event.preventDefault(); handleDrop(seat.row, seat.col); });
        if (state.selection?.kind === "seat" &&
            state.selection.from.row === seat.row && state.selection.from.col === seat.col) cell.classList.add("selected");
      }

      if (st) {
        const absent = !editing && isAbsent(st);
        cell.classList.toggle("is-absent", absent);
        const card = document.createElement("div");
        card.className = "seat-card";
        const gradeID = studentCode(st);
        const label = document.createElement(editing ? "button" : "div");
        label.className = "seat-text";
        const num = document.createElement("div");
        num.className = "num";
        num.textContent = gradeID;
        const name = document.createElement("div");
        name.className = "name";
        name.textContent = String(st.name ?? "");
        label.append(num, name);
        card.appendChild(label);
        if (editing) {
          label.type = "button";
          label.setAttribute("aria-label", coordinate + " " + st.name + "を選択");
          label.addEventListener("click", () => onSeatClick(seat.row, seat.col));
          card.draggable = true;
          card.addEventListener("dragstart", (event) => {
            if (event.dataTransfer) event.dataTransfer.setData("text/plain", st.id);
            onDragStartFromSeat(st.id, seat.row, seat.col);
          });
          card.addEventListener("dragend", cleanupDrag);
          const rm = document.createElement("button");
          rm.type = "button";
          rm.className = "seat-remove";
          rm.textContent = "×";
          rm.setAttribute("aria-label", st.name + "を未配置に戻す");
          rm.addEventListener("click", () => removeSeat(seat.row, seat.col));
          card.appendChild(rm);
        } else {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "absence-toggle";
          button.dataset.studentId = st.id;
          button.textContent = absent ? "取消" : "欠席";
          button.setAttribute("aria-pressed", String(absent));
          button.setAttribute("aria-label", st.name + (absent ? "の欠席を取り消す" : "を欠席にする"));
          button.disabled = gradeID === "番号未設定";
          button.addEventListener("click", () => toggleAbsence(st));
          card.appendChild(button);
        }
        cell.appendChild(card);
      } else {
        const coord = document.createElement(editing ? "button" : "div");
        coord.className = editing ? "coord seat-empty-target" : "coord";
        coord.textContent = (seat.row + 1) + "-" + (seat.col + 1);
        if (editing) {
          coord.type = "button";
          coord.setAttribute("aria-label", coordinate + " 空席");
          coord.addEventListener("click", () => onSeatClick(seat.row, seat.col));
        }
        cell.appendChild(coord);
      }
      el.seatingGrid.appendChild(cell);
    }
    if (editing) {
      const unassigned = unassignedStudents();
      el.unassignedTitle.textContent = "未配置の生徒（" + unassigned.length + "名）";
      el.unassignedList.replaceChildren();
      if (!unassigned.length) {
        const note = document.createElement("div");
        note.className = "empty-note";
        note.textContent = "全員配置済み";
        el.unassignedList.appendChild(note);
      }
      for (const st of unassigned) {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "student-pill";
        pill.draggable = true;
        pill.addEventListener("dragstart", (event) => {
          if (event.dataTransfer) event.dataTransfer.setData("text/plain", st.id);
          onDragStartFromList(st.id);
        });
        pill.addEventListener("dragend", cleanupDrag);
        pill.addEventListener("click", () => selectStudent(st.id));
        const selected = state.selection?.kind === "student" && state.selection.studentId === st.id;
        pill.classList.toggle("selected", selected);
        pill.setAttribute("aria-pressed", String(selected));
        const name = document.createElement("span");
        name.className = "pill-name";
        name.textContent = String(st.name ?? "");
        const number = document.createElement("span");
        number.className = "pill-sub";
        number.textContent = studentCode(st);
        pill.append(name, number);
        el.unassignedList.appendChild(pill);
      }
      renderSelectionInfo();
    } else {
      renderAbsencePanel();
    }
  }

  function renderStudents() {
    el.studentsCount.textContent = `学生一覧 (${state.students.length}名)`;
    el.studentsTbody.innerHTML = "";

    for (const st of state.students) {
      const tr = document.createElement("tr");
      const seat = assignedSeatOfStudent(st.id);

      const tdAtt = document.createElement("td");
      const inputAtt = document.createElement("input");
      inputAtt.className = "cell-input cell-num";
      inputAtt.type = "number";
      inputAtt.value = (st.attendanceNumber ?? "");
      inputAtt.addEventListener("change", () => {
        const n = parseInt(inputAtt.value, 10);
        updateStudent(st.id, "attendanceNumber", Number.isNaN(n) ? null : n);
      });
      tdAtt.appendChild(inputAtt);

      const tdName = document.createElement("td");
      const inputName = document.createElement("input");
      inputName.className = "cell-input";
      inputName.type = "text";
      inputName.value = (st.name ?? "");
      inputName.addEventListener("input", () => updateStudent(st.id, "name", inputName.value));
      tdName.appendChild(inputName);

      const tdSeat = document.createElement("td");
      tdSeat.textContent = seat ? `${seat.row + 1}行${seat.col + 1}列` : "未配置";

      const tdAct = document.createElement("td");
      const btnDel = document.createElement("button");
      btnDel.type = "button";
      btnDel.className = "danger-mini";
      btnDel.textContent = "削除";
      btnDel.addEventListener("click", () => {
        if (window.confirm(`「${st.name}」を削除しますか？\n（座席に配置されている場合は解除されます）`)) {
          deleteStudent(st.id);
        }
      });
      tdAct.appendChild(btnDel);

      tr.appendChild(tdAtt);
      tr.appendChild(tdName);
      tr.appendChild(tdSeat);
      tr.appendChild(tdAct);

      el.studentsTbody.appendChild(tr);
    }
  }

  function renderHistoryModal() {
    if (!state.showHistory) {
      el.historyModal.classList.add("hidden");
      return;
    }
    el.historyModal.classList.remove("hidden");
    el.historyBody.innerHTML = "";

    if (!state.history || state.history.length === 0) {
      const empty = document.createElement("div");
      empty.className = "history-empty";
      empty.innerHTML = `
        <div>
          <div style="font-size:44px; line-height:1; margin-bottom:10px;">🕘</div>
          <div style="font-size:16px; font-weight:950;">履歴がありません</div>
          <div style="margin-top:6px; font-size:12px; font-weight:850; opacity:.9;">
            座席配置を保存すると、ここに履歴が表示されます
          </div>
        </div>
      `;
      el.historyBody.appendChild(empty);
      el.historyFoot.classList.add("hidden");
      return;
    }

    const wrap = document.createElement("div");
    wrap.style.display = "flex";
    wrap.style.flexDirection = "column";
    wrap.style.gap = "10px";

    state.history.forEach((item, idx) => {
      const assignedCount = (item.seatArrangement || []).filter((s) => s.studentId).length;
      const studentCount = (item.students || []).length;

      const card = document.createElement("div");
      card.className = "history-item";

      const left = document.createElement("div");

      const title = document.createElement("h4");
      title.className = "history-title";
      title.textContent = item.description || "(無題)";
      left.appendChild(title);

      const meta = document.createElement("div");
      meta.className = "history-meta";
      meta.innerHTML = `
        <div>🕒 ${String(item.date || "").replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;", "'":"&#39;"})[ch])}</div>
        <div>🪑 配置数: <strong style="color:#0f172a;">${assignedCount}席</strong></div>
        <div>👥 生徒数: <strong style="color:#0f172a;">${studentCount}名</strong></div>
        <div>№ ${state.history.length - idx}</div>
      `;
      left.appendChild(meta);

      const actions = document.createElement("div");
      actions.className = "history-actions";

      const btnRestore = document.createElement("button");
      btnRestore.type = "button";
      btnRestore.className = "mini blue";
      btnRestore.textContent = "↩️ 復元";
      btnRestore.addEventListener("click", () => restoreFromHistory(item));

      const btnDelete = document.createElement("button");
      btnDelete.type = "button";
      btnDelete.className = "mini red";
      btnDelete.textContent = "🗑️ 削除";
      btnDelete.addEventListener("click", () => {
        if (window.confirm("この履歴を削除しますか？")) deleteHistory(item.id);
      });

      actions.appendChild(btnRestore);
      actions.appendChild(btnDelete);

      card.appendChild(left);
      card.appendChild(actions);
      wrap.appendChild(card);
    });

    el.historyBody.appendChild(wrap);

    el.historyFoot.classList.remove("hidden");
    el.historyFoot.textContent = `全 ${state.history.length} 件の履歴（最新20件まで保存）`;
  }

  function render() {
    showEnvBannerIfNeeded();
    renderSidebar();
    renderTop();
    renderSeating();
    if (isEditor()) renderStudents();
    renderHistoryModal();
  }

  // ===== Events =====
  el.btnViewSeating.addEventListener("click", () => setView("seating"));
  el.btnViewStudents.addEventListener("click", () => setView("students"));
  el.btnConfirmSeats.addEventListener("click", confirmSeats);
  el.btnCopyAbsences.addEventListener("click", copyAbsences);
  el.lessonPeriod.addEventListener("change", () => {
    const period = clampInt(el.lessonPeriod.value, 1, 7, 1);
    refreshSchoolDay();
    state.period = period;
    storage.setItem(`period-${state.schoolDay}`, String(state.period));
    el.absenceNotice.textContent = "";
    renderTop();
    if (!isEditor()) renderSeating();
  });

  el.btnAutoArrange.addEventListener("click", autoArrange);

  el.btnClearAll.addEventListener("click", () => {
    if (isEditor() && window.confirm("編集中の全座席をクリアしますか？ 確定するまで共用画面には反映されません。")) clearAll();
  });

  el.btnSaveHistory.addEventListener("click", () => saveToHistory("手動保存"));

  el.btnToggleHistory.addEventListener("click", () => {
    if (!isEditor()) return;
    state.showHistory = !state.showHistory;
    renderHistoryModal();
  });

  el.btnCloseHistory.addEventListener("click", () => {
    state.showHistory = false;
    renderHistoryModal();
  });

  el.historyModal.addEventListener("click", (e) => {
    if (e.target === el.historyModal) {
      state.showHistory = false;
      renderHistoryModal();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (state.showHistory) { state.showHistory = false; renderHistoryModal(); }
      if (!el.csvModal.classList.contains("hidden")) closeCsvModal();
      if (state.selection) clearSelection();
    }
  });

  el.btnToggleRotate.addEventListener("click", () => {
    if (!isEditor()) return;
    state.rotate180 = !state.rotate180;
    persistData();
    render();
  });

  el.btnExportCsvSeating.addEventListener("click", exportCSV);
  el.btnExportCsvStudents.addEventListener("click", exportCSV);

  el.btnAddStudent.addEventListener("click", addStudent);

  el.selectEncoding.addEventListener("change", () => {
    state.csvEncoding = el.selectEncoding.value || "UTF-8";
  });

  el.inputStudentsCsv.addEventListener("change", () => {
    const file = el.inputStudentsCsv.files && el.inputStudentsCsv.files[0];
    importStudentsCSV(file);
  });

  el.btnClearSelection.addEventListener("click", clearSelection);

  // Layout change
  function applyLayoutChange() {
    if (!isEditor()) return;
    const rows = clampInt(el.inputRows.value, 1, 10, state.layout.rows);
    const cols = clampInt(el.inputCols.value, 1, 10, state.layout.cols);
    const changed = rows !== state.layout.rows || cols !== state.layout.cols;
    if (!changed) return;

    if (!window.confirm("行・列を変更すると、座席配置はリセットされます。\nよろしいですか？")) {
      el.inputRows.value = String(state.layout.rows);
      el.inputCols.value = String(state.layout.cols);
      return;
    }

    state.layout = { rows, cols };
    state.seats = makeSeats(rows, cols);
    state.selection = null;
    persistData();
    render();
  }

  el.inputRows.addEventListener("change", applyLayoutChange);
  el.inputCols.addEventListener("change", applyLayoutChange);

  // CSV modal
  el.btnCloseCsv.addEventListener("click", closeCsvModal);
  el.csvModal.addEventListener("click", (e) => {
    if (e.target === el.csvModal) closeCsvModal();
  });
  el.btnCopyCsv.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(el.csvText.value);
      alert("コピーしました");
    } catch {
      // fallback
      el.csvText.focus();
      el.csvText.select();
      alert("クリップボードに直接書き込めませんでした。選択状態にしたので Ctrl+C でコピーしてください。");
    }
  });

  // ===== Init =====
  refreshSchoolDay();
  loadData();
  render();
  window.setInterval(checkDateRollover, 10000);
  window.addEventListener("focus", checkDateRollover);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkDateRollover();
  });
  window.addEventListener("storage", (event) => {
    if (isEditor()) return;
    if (event.key === STORAGE_PREFIX + `published-${classKey()}`) {
      loadPublished();
      renderTop();
      renderSeating();
    } else if (event.key?.startsWith(STORAGE_PREFIX + attendancePrefix())) {
      renderSeating();
    }
  });
})();
