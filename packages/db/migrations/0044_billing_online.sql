ALTER TABLE "billing_payment" ADD COLUMN "gateway_order_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_payment_gateway_order_key" ON "billing_payment" USING btree ("gateway_order_id");