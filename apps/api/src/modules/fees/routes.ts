import type { FastifyInstance } from 'fastify';
import { registerOnlinePayments } from './online.js';
import { registerUpiPayments } from './upi.js';
import { registerPayments } from './payments.js';
import { registerReports } from './reports.js';
import { registerStructures } from './structures.js';

/** Fees (WBS 1.4.4): heads, structures, dues, payments, receipts, concessions. */
export async function feeRoutes(app: FastifyInstance): Promise<void> {
  registerStructures(app);
  registerPayments(app);
  registerReports(app);
  registerOnlinePayments(app);
  registerUpiPayments(app);
}
