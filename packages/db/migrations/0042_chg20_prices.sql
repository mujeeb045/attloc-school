-- CHG-20 (16 Dec 2026): Pro prices up 50% and now INCLUDE GST. Nothing is live yet, so the
-- launch price list is corrected in place (same start date). Credits, packs and offers stay.
UPDATE plan_price SET yearly_price_paise = 1500000, reason = 'Launch price list, GST included (CHG-20)'
  WHERE plan_code = 'pro_300' AND valid_from = '2026-12-01';--> statement-breakpoint
UPDATE plan_price SET yearly_price_paise = 2400000, reason = 'Launch price list, GST included (CHG-20)'
  WHERE plan_code = 'pro_500' AND valid_from = '2026-12-01';--> statement-breakpoint
UPDATE plan_price SET yearly_price_paise = 4000000, reason = 'Launch price list, GST included (CHG-20)'
  WHERE plan_code = 'pro_1000' AND valid_from = '2026-12-01';--> statement-breakpoint
UPDATE plan_price SET yearly_price_paise = 5400000, reason = 'Launch price list, GST included (CHG-20)'
  WHERE plan_code = 'pro_1500' AND valid_from = '2026-12-01';
