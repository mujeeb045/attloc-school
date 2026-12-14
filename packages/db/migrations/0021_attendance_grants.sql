-- Marking a student present again removes their mark (present is the default).
GRANT DELETE ON attendance_mark TO attloc_app, attloc_platform;
-- Corrections are a permanent record.
REVOKE UPDATE ON attendance_change FROM attloc_app, attloc_platform;
