import {
  boolean,
  date,
  foreignKey,
  integer,
  pgEnum,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { auditColumns, id, tenantPolicies } from './common.js';
import { school } from './platform.js';
import { student } from './students.js';

/*
 * Stored files and admission documents (data model §11 and §4, FR-STU-10 / CHG-17).
 * File bytes live in object storage (S3 Mumbai in production), encrypted by the API before
 * upload; this table only says where they are.
 */

const schoolRef = () =>
  uuid('school_id')
    .notNull()
    .references(() => school.id);

export const fileKind = pgEnum('file_kind', [
  'logo',
  'photo',
  'receipt',
  'import',
  'export',
  'attachment',
  'leave_document',
  'student_document',
  'invoice',
  'backup',
]);

export const storedFile = pgTable(
  'file',
  {
    id: id(),
    schoolId: schoolRef(),
    kind: fileKind('kind').notNull(),
    storageKey: text('storage_key').notNull(),
    name: text('name'),
    mime: text('mime').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    checksum: text('checksum').notNull(),
    ...auditColumns(),
  },
  (t) => [
    unique('file_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('file_storage_key').on(t.storageKey),
    ...tenantPolicies(),
  ],
);

export const documentTypeStatus = pgEnum('document_type_status', ['active', 'off']);

/** The school's own list of admission papers. A used type is switched off, never deleted. */
export const admissionDocumentType = pgTable(
  'admission_document_type',
  {
    id: id(),
    schoolId: schoolRef(),
    name: text('name').notNull(),
    isSensitive: boolean('is_sensitive').notNull().default(false),
    isRequired: boolean('is_required').notNull().default(false),
    sortOrder: integer('sort_order').notNull(),
    status: documentTypeStatus('status').notNull().default('active'),
    ...auditColumns(),
  },
  (t) => [
    unique('admission_document_type_school_id_key').on(t.schoolId, t.id),
    uniqueIndex('admission_document_type_name_key').on(t.schoolId, t.name),
    ...tenantPolicies(),
  ],
);

/** One row per student per document type: received or not, and an optional scan. */
export const studentDocument = pgTable(
  'student_document',
  {
    id: id(),
    schoolId: schoolRef(),
    studentId: uuid('student_id').notNull(),
    documentTypeId: uuid('document_type_id').notNull(),
    received: boolean('received').notNull().default(false),
    receivedOn: date('received_on'),
    fileId: uuid('file_id'),
    ...auditColumns(),
  },
  (t) => [
    uniqueIndex('student_document_key').on(t.studentId, t.documentTypeId),
    foreignKey({
      name: 'student_document_student_fk',
      columns: [t.schoolId, t.studentId],
      foreignColumns: [student.schoolId, student.id],
    }),
    foreignKey({
      name: 'student_document_type_fk',
      columns: [t.schoolId, t.documentTypeId],
      foreignColumns: [admissionDocumentType.schoolId, admissionDocumentType.id],
    }),
    foreignKey({
      name: 'student_document_file_fk',
      columns: [t.schoolId, t.fileId],
      foreignColumns: [storedFile.schoolId, storedFile.id],
    }),
    ...tenantPolicies(),
  ],
);
