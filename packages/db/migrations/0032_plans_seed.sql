-- Plan tiers, prices and credit packs agreed in CHG-04/CHG-05 (prices before GST).
-- These are platform price lists: schools read them but only the Super Admin (platform role) changes them.
INSERT INTO plan (code, name, student_limit, is_pro, sort_order) VALUES
  ('free', 'Free', 100, false, 0),
  ('pro_300', 'Pro 300', 300, true, 1),
  ('pro_500', 'Pro 500', 500, true, 2),
  ('pro_1000', 'Pro 1000', 1000, true, 3),
  ('pro_1500', 'Pro 1500', 1500, true, 4);--> statement-breakpoint
INSERT INTO plan_price (id, plan_code, valid_from, yearly_price_paise, monthly_credits, reason) VALUES
  (gen_random_uuid(), 'free', '2026-12-01', 0, 0, 'Launch price list (CHG-04)'),
  (gen_random_uuid(), 'pro_300', '2026-12-01', 1000000, 150, 'Launch price list (CHG-04)'),
  (gen_random_uuid(), 'pro_500', '2026-12-01', 1600000, 250, 'Launch price list (CHG-04)'),
  (gen_random_uuid(), 'pro_1000', '2026-12-01', 2700000, 500, 'Launch price list (CHG-04)'),
  (gen_random_uuid(), 'pro_1500', '2026-12-01', 3600000, 750, 'Launch price list (CHG-04)');--> statement-breakpoint
INSERT INTO credit_pack (id, credits, price_paise, validity_months, valid_from) VALUES
  (gen_random_uuid(), 500, 25000, 12, '2026-12-01'),
  (gen_random_uuid(), 2000, 80000, 12, '2026-12-01');--> statement-breakpoint
INSERT INTO offer (id, code, name, kind, value, first_year_only, applies_to_plans, new_schools_only, valid_from, valid_to, status) VALUES
  (gen_random_uuid(), 'launch_25', 'Launch offer: 25% off the first year', 'percent', 25, true,
   '{pro_300,pro_500,pro_1000,pro_1500}', true, '2026-12-01', '2027-09-30', 'active');--> statement-breakpoint
REVOKE INSERT, UPDATE ON plan, plan_price, credit_pack, offer FROM attloc_app;--> statement-breakpoint
-- Schools read their plan; only sign-up, billing and the Super Admin (platform role) change it.
REVOKE INSERT, UPDATE ON school_subscription FROM attloc_app;
