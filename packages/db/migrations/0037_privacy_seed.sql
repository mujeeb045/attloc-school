-- Privacy notice text is published by Attloc only; schools read it.
REVOKE INSERT, UPDATE ON privacy_notice FROM attloc_app;--> statement-breakpoint
-- Consent rows are never removed; a parent withdraws by setting withdrawn_at.
REVOKE UPDATE ON consent_record FROM attloc_app;--> statement-breakpoint
GRANT UPDATE (withdrawn_at, updated_at, updated_by) ON consent_record TO attloc_app;--> statement-breakpoint
-- DRAFT notice for the pilots. To be checked by the lawyer (DEP-6) before go-live;
-- a reviewed text goes in as a new version, which asks every parent again.
INSERT INTO privacy_notice (version, title, body) VALUES (
  '2026-12-draft',
  'How your child''s school uses your family''s information',
  'Your child''s school uses Attloc to keep its records. The school decides what is kept and why; Attloc stores and processes it for the school, only on the school''s instructions.

What is kept: your child''s name, class, date of birth, attendance, leave, fees and payments, admission papers the school asks for, and any health note you give the school. For you: your name, mobile number and any details on the admission form.

Why: to run admissions, attendance, fees and receipts, and to send you notices, absence alerts and fee reminders.

Who sees it: the school''s office staff, your child''s teachers (only what they need), and you. Health notes are seen only by the class teacher and the office, and every view is logged. Attloc staff look only when the school asks for help, and the school is told.

Where it is kept: on servers in Mumbai, India.

How long: while your child studies at the school, and after that only as long as the school must keep records by law.

Your choices: WhatsApp and SMS messages are optional and you can turn them off in Privacy settings. You can ask the school to see, correct or delete your family''s information. If you are unhappy with an answer, you can complain to the school, and then to the Data Protection Board of India.

By tapping I agree, you confirm you are this child''s parent or guardian and agree to the school keeping and using this information as described.'
);
