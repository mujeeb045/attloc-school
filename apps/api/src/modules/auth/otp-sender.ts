/**
 * Sends sign-in codes by SMS. The real sender (MSG91-type gateway on Attloc's own DLT
 * registration, CHG-05) arrives with WBS 1.5.4; until then codes are only logged in
 * development and kept in memory in tests. Production refuses to start without a real one.
 */
export interface OtpSender {
  send(mobile: string, code: string): Promise<void>;
}

/** Development only: writes the code to the server console so you can sign in locally. */
export class ConsoleOtpSender implements OtpSender {
  async send(mobile: string, code: string): Promise<void> {
    process.stdout.write(`[dev] OTP for ******${mobile.slice(-4)}: ${code}\n`);
  }
}

/** Tests: remembers the last code sent to each number. */
export class MemoryOtpSender implements OtpSender {
  readonly sent = new Map<string, string>();
  async send(mobile: string, code: string): Promise<void> {
    this.sent.set(mobile, code);
  }
}
