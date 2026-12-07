import { z } from 'zod';
import { ZONE_IDS } from './report';

export const profileSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, 'Enter your name (at least 2 characters).')
    .max(60, 'Keep your name under 60 characters.'),
  zoneId: z.enum(ZONE_IDS, { message: 'Choose your area.' }),
  locationLabel: z.string().trim().max(80, 'Keep the location short.').optional().or(z.literal('')),
  language: z.enum(['en', 'pidgin']),
});

export type ProfileFormValues = z.infer<typeof profileSchema>;
