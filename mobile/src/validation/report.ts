import { z } from 'zod';

export const ZONE_IDS = ['buea', 'molyko', 'muea', 'bokwango', 'limbe', 'tiko', 'mutengene', 'ekona', 'other'] as const;
export const SHAKING_LEVELS = ['none', 'light', 'moderate', 'strong', 'severe'] as const;
export const SOUND_TYPES = ['rumble', 'boom'] as const;
export const VISIBLE_SIGNS = ['gas_smoke', 'ash_dust', 'rockfall'] as const;

export const DESCRIPTION_MAX = 500;
export const MAX_MEDIA_ITEMS = 4;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 60 * 1024 * 1024;
export const MAX_VIDEO_DURATION_MS = 60 * 1000;

export const mediaSchema = z.object({
  id: z.string(),
  uri: z.string().min(1),
  type: z.enum(['image', 'video']),
  fileName: z.string().optional(),
  mimeType: z.string().optional(),
  fileSize: z.number().optional(),
  durationMs: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
});

export const locationStepSchema = z.object({
  zoneId: z.enum(ZONE_IDS, { message: 'Select the area where you felt it.' }),
  gps: z
    .object({ latitude: z.number(), longitude: z.number(), accuracy: z.number().optional() })
    .optional(),
});

export const detailsStepSchema = z
  .object({
    shaking: z.enum(SHAKING_LEVELS, { message: 'Tell us how strong the shaking was.' }),
    sounds: z.array(z.enum(SOUND_TYPES)),
    visibleSigns: z.array(z.enum(VISIBLE_SIGNS)),
    description: z
      .string()
      .trim()
      .max(DESCRIPTION_MAX, `Keep your description under ${DESCRIPTION_MAX} characters.`),
    media: z.array(mediaSchema).max(MAX_MEDIA_ITEMS, `You can add up to ${MAX_MEDIA_ITEMS} files.`),
    feltAt: z.date({ message: 'Choose the date and time you felt it.' }),
  })
  .refine((v) => v.feltAt.getTime() <= Date.now() + 5 * 60 * 1000, {
    message: 'The date and time cannot be in the future.',
    path: ['feltAt'],
  });

export type LocationStepValues = z.infer<typeof locationStepSchema>;
export type DetailsStepValues = z.infer<typeof detailsStepSchema>;
