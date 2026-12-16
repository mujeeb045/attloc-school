import type { FastifyError, FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { BillingError } from '@attloc/db';

/** A mistake the person can fix; shown to them as is. */
export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const notFound = (what: string) => new AppError(404, 'not_found', `${what} not found.`);
export const badRequest = (message: string) => new AppError(400, 'invalid', message);

interface PgError {
  code?: string;
  constraint?: string;
}

function pgErrorOf(err: unknown): PgError | undefined {
  for (let e: unknown = err; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    if (typeof (e as PgError).code === 'string' && /^[0-9A-Z]{5}$/.test((e as PgError).code!)) {
      return e as PgError;
    }
  }
  return undefined;
}

/**
 * Constraint names mapped to plain messages. Database rules are the last line of defence;
 * most are also checked in the routes so people get a clear message first.
 */
const CONSTRAINT_MESSAGES: Record<string, string> = {
  academic_year_school_label_key: 'That academic year already exists.',
  academic_year_one_current_per_school: 'Only one academic year can be current.',
  academic_year_dates: 'The year must end after it starts.',
  class_school_name_key: 'A class with that name already exists.',
  section_year_class_name_key: 'That section already exists for this class and year.',
  subject_school_name_key: 'A subject with that name already exists.',
  section_subject_key: 'That subject is already on this section.',
  holiday_dates: 'The holiday must end on or after its first day.',
  student_school_admission_no_key: 'Another student already has that admission number.',
  enrolment_one_open_per_year: 'This student is already in a class for that year.',
  student_guardian_key: 'That parent is already linked to this student.',
  student_guardian_one_primary: 'Only one parent can be the main contact.',
  guardian_school_mobile_key: 'A parent with that mobile number already exists.',
};

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | Error, req, reply) => {
    if (err instanceof AppError || err instanceof BillingError) {
      return reply.code(err.statusCode).send({ error: err.code, message: err.message });
    }
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: 'invalid',
        message: 'Some details are missing or wrong.',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const pgErr = pgErrorOf(err);
    if (pgErr?.code === '23505' || pgErr?.code === '23514' || pgErr?.code === '23503') {
      const message =
        (pgErr.constraint && CONSTRAINT_MESSAGES[pgErr.constraint]) ??
        (pgErr.code === '23503'
          ? 'A linked record was not found in this school.'
          : 'That conflicts with an existing record.');
      return reply.code(pgErr.code === '23505' ? 409 : 400).send({ error: 'conflict', message });
    }
    if ((err as FastifyError).statusCode && (err as FastifyError).statusCode! < 500) {
      return reply.code((err as FastifyError).statusCode!).send({
        error: 'bad_request',
        message: err.message,
      });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({ error: 'server_error', message: 'Something went wrong.' });
  });
}
