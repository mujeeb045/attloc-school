import { z } from 'zod';

export const idParam = z.object({ id: z.uuid() });

/** A calendar date, "2027-04-01". */
export const isoDate = z.iso.date();

/** A time of day, "08:30". */
export const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM, e.g. 08:30');

export const name = (max = 60) => z.string().trim().min(1).max(max);
