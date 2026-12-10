CREATE TABLE IF NOT EXISTS attendance_checks (school_date TEXT NOT NULL, grade INTEGER NOT NULL, class_group INTEGER NOT NULL, period INTEGER NOT NULL CHECK(period BETWEEN 1 AND 7), confirmed_at TEXT NOT NULL, PRIMARY KEY (school_date, grade, class_group, period));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS preview_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL);
