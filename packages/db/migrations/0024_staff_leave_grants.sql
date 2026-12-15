-- A cover is removed when the leave it was made for is cancelled, or the Admin takes it off.
GRANT DELETE ON section_cover TO attloc_app, attloc_platform;
-- Balance adjustments are a permanent record.
REVOKE UPDATE ON leave_balance_adjustment FROM attloc_app, attloc_platform;
