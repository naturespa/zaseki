CREATE TABLE IF NOT EXISTS seating_confirmed (class_key TEXT PRIMARY KEY, snapshot TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS absence_log (school_date TEXT NOT NULL, grade INTEGER NOT NULL, class_group INTEGER NOT NULL, period INTEGER NOT NULL, student_code TEXT NOT NULL, name TEXT NOT NULL, changed_at TEXT NOT NULL, PRIMARY KEY (school_date, grade, class_group, period, student_code));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS role_sessions (token_hash TEXT PRIMARY KEY, subject TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('teacher', 'admin')), until_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS login_limits (actor TEXT NOT NULL, bucket INTEGER NOT NULL, tries INTEGER NOT NULL, PRIMARY KEY (actor, bucket));
