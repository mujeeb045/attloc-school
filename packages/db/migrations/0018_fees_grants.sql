-- The ledger is append-only (FR-FEE-06, NFR-12): a mistake is fixed by a reversing entry.
REVOKE UPDATE, DELETE ON ledger_entry FROM attloc_app, attloc_platform;

-- Draft fee structures are edited by replacing their instalments and options.
GRANT DELETE ON fee_structure_item, student_fee_option, late_fee_rule TO attloc_app, attloc_platform;
