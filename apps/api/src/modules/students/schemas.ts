import { z } from 'zod';
import { mobileSchema } from '@attloc/shared';
import { isoDate, name } from '../setup/common.js';

/* Request shapes for students and parents (FR-STU-01, FR-STU-02 / CHG-17, FR-STU-09). */

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => text(max).nullable().optional();

/** 12 digits, never starting with 0 or 1 (UIDAI format). Spaces are allowed when typed. */
export const aadhaarSchema = z
  .string()
  .transform((v) => v.replace(/\s+/g, ''))
  .pipe(z.string().regex(/^[2-9]\d{11}$/, 'An Aadhaar number has 12 digits'));

export const studentFields = z.object({
  admissionNo: text(30),
  formNo: optionalText(30),
  firstName: name(60),
  lastName: optionalText(60),
  dob: isoDate.nullable().optional(),
  gender: z.enum(['male', 'female', 'other']).nullable().optional(),
  address: optionalText(300),
  placeOfBirth: optionalText(80),
  birthState: optionalText(60),
  nationality: optionalText(40),
  motherTongue: optionalText(40),
  idMark1: optionalText(120),
  idMark2: optionalText(120),
  studentMobile: mobileSchema.nullable().optional(),
  admittedOn: isoDate.nullable().optional(),
});

export const sensitiveFields = z.object({
  aadhaar: aadhaarSchema.nullable().optional(),
  apaarId: optionalText(20),
  pen: optionalText(20),
  bloodGroup: z.enum(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']).nullable().optional(),
  religion: optionalText(40),
  category: z.enum(['general', 'obc', 'sc', 'st', 'ews', 'other']).nullable().optional(),
  previousSchool: optionalText(120),
  previousSchoolLocation: optionalText(120),
  previousClass: optionalText(30),
  previousYear: optionalText(20),
  previousResult: optionalText(60),
});

export const guardianInput = z.object({
  relation: z.enum(['father', 'mother', 'guardian']),
  name: name(100),
  mobile: mobileSchema,
  email: z.email().nullable().optional(),
  qualification: optionalText(60),
  occupation: optionalText(60),
  aadhaar: aadhaarSchema.nullable().optional(),
  isPrimary: z.boolean().default(false),
  receivesMessages: z.boolean().default(true),
});

export const enrolmentInput = z.object({
  /** Leave out for the current year. A future year makes the student "joining" (H2). */
  academicYearId: z.uuid().optional(),
  classId: z.uuid(),
  sectionId: z.uuid().nullable().optional(),
  rollNo: z.number().int().positive().max(999).nullable().optional(),
});

export const createStudent = studentFields
  .extend({ admissionNo: text(30).optional() })
  .extend({
    enrolment: enrolmentInput,
    guardians: z.array(guardianInput).min(1, 'Add at least one parent or guardian').max(4),
    sensitive: sensitiveFields.optional(),
    health: z.string().trim().max(2000).optional(),
    /** Admitting a child from an approved enquiry (CHG-18). */
    enquiryChildId: z.uuid().optional(),
  })
  .refine((v) => new Set(v.guardians.map((g) => g.mobile)).size === v.guardians.length, {
    message: 'Two parents have the same mobile number',
    path: ['guardians'],
  })
  .refine((v) => v.guardians.filter((g) => g.isPrimary).length <= 1, {
    message: 'Only one parent can be the main contact',
    path: ['guardians'],
  });

export const updateStudent = studentFields.partial().extend({
  sensitive: sensitiveFields.optional(),
});

export const listQuery = z.object({
  q: z.string().trim().max(60).optional(),
  academicYearId: z.uuid().optional(),
  classId: z.uuid().optional(),
  sectionId: z.uuid().optional(),
  status: z.enum(['active', 'joining', 'transferred', 'left', 'all']).default('active'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const statusChange = z.object({
  status: z.enum(['transferred', 'left']),
  leftOn: isoDate,
  leftReason: optionalText(200),
});

export const moveSection = z.object({
  classId: z.uuid(),
  sectionId: z.uuid().nullable(),
  rollNo: z.number().int().positive().max(999).nullable().optional(),
  fromDate: isoDate,
});

export const guardianLink = z.object({
  relation: z.enum(['father', 'mother', 'guardian']).optional(),
  isPrimary: z.boolean().optional(),
  receivesMessages: z.boolean().optional(),
});

export const guardianUpdate = z
  .object({
    name: name(100),
    email: z.email().nullable(),
    qualification: text(60).nullable(),
    occupation: text(60).nullable(),
    aadhaar: aadhaarSchema.nullable(),
  })
  .partial();

export const healthInput = z.object({ notes: z.string().trim().max(2000) });
