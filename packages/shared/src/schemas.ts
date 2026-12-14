import { z } from 'zod';

/** Indian mobile number, stored as 10 digits without +91. */
export const mobileSchema = z
  .string()
  .transform((s) => s.replace(/[\s-]/g, '').replace(/^(\+91|91|0)(?=\d{10}$)/, ''))
  .pipe(z.string().regex(/^[6-9]\d{9}$/, 'Enter a 10-digit Indian mobile number'));

/** Academic year label such as "2027-28". */
export const academicYearLabelSchema = z
  .string()
  .regex(/^\d{4}-\d{2}$/, 'Use the form 2027-28')
  .refine((s) => {
    const start = Number(s.slice(0, 4));
    const end = Number(s.slice(5));
    return (start + 1) % 100 === end;
  }, 'The second year must follow the first');

export const paiseSchema = z.number().int().safe();
