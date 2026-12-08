import {
  ACTIVITY_CLASSIFICATION,
  ActivityStatus,
  Alert,
  AppNotification,
  EyewitnessReport,
  SeismicStation,
  User,
  WeeklyReport,
} from '@/types/models';

/**
 * Realistic mock data for the frontend. Replace with backend data in the integration phase.
 * Dates are fixed so the demo stays deterministic.
 */

export const MOCK_USER: User = {
  id: 'user_demo_001',
  phoneNumber: '+237680123456',
  phoneVerified: true,
  fullName: 'Zali Steeve',
  zoneId: 'buea',
  locationLabel: 'Buea, Cameroon',
  language: 'en',
  role: 'observer',
  trustedObserver: true,
  alertSubscriptions: ['buea', 'molyko', 'muea'],
  createdAt: '2026-10-02T09:12:00+01:00',
};

export const MOCK_ACTIVITY_STATUS: ActivityStatus = {
  level: 2,
  classification: ACTIVITY_CLASSIFICATION[2],
  confidence: 90,
  summary: 'Small tremors detected around Buea. No immediate danger. Stay calm and stay informed.',
  updatedAt: '2026-12-07T14:30:00+01:00',
  zoneIds: ['buea'],
};

export const MOCK_STATIONS: SeismicStation[] = [
  { id: 'st_buea', name: 'Buea Station', location: { latitude: 4.159, longitude: 9.241 }, status: 'online', lastSeenAt: '2026-12-07T14:29:40+01:00' },
  { id: 'st_bokwango', name: 'Bokwango Ridge', location: { latitude: 4.18, longitude: 9.2 }, status: 'online', lastSeenAt: '2026-12-07T14:29:45+01:00' },
  { id: 'st_limbe', name: 'Limbe Coast', location: { latitude: 4.02, longitude: 9.2 }, status: 'online', lastSeenAt: '2026-12-07T14:29:30+01:00' },
  { id: 'st_tiko', name: 'Tiko Plain', location: { latitude: 4.075, longitude: 9.36 }, status: 'offline', lastSeenAt: '2026-12-06T22:11:00+01:00' },
];

export const MOCK_ALERTS: Alert[] = [
  {
    id: 'alert_l4_buea_muea',
    eventId: 'evt_2026_12_07_1814',
    activityLevel: 4,
    confidence: 85,
    zoneIds: ['buea', 'muea'],
    issuedAt: '2026-12-07T18:14:00+01:00',
    status: 'approved',
    whatIsHappening:
      'A strong tremor was felt in Buea and Muea. It is confirmed by our instruments and reports from several people.',
    whatToDo: ['Stay calm and be alert.', 'Keep away from old or weak buildings.', 'Follow updates from Fako Watch.'],
    messageEn:
      'FAKO ALERT Level 4 of 5. Strong shaking now near Buea and Muea. 85% sure. Go outside to an open place, away from walls and trees. Wait for the next message.',
    messageFr:
      'ALERTE FAKO Niveau 4 sur 5. Fortes secousses en ce moment près de Buea et Muea. Fiable à 85 %. Sortez vers un espace dégagé, loin des murs et des arbres. Attendez le prochain message.',
  },
  {
    id: 'alert_l3_molyko',
    eventId: 'evt_2026_12_05_1402',
    activityLevel: 3,
    confidence: 72,
    zoneIds: ['molyko'],
    issuedAt: '2026-12-05T14:02:00+01:00',
    status: 'approved',
    whatIsHappening:
      'A noticeable tremor was felt around Molyko. Our instruments recorded it and a few residents reported light shaking.',
    whatToDo: ['No need to leave your home.', 'Check for cracks in walls before going back inside.', 'Follow updates from Fako Watch.'],
    messageEn:
      'Fako Watch, 5 Dec: Noticeable shaking felt in Molyko. Level 3 of 5. 72% sure. No need to leave your house. We are watching the mountain.',
    messageFr:
      'Fako Watch, 5 déc. : secousses perceptibles ressenties à Molyko. Niveau 3 sur 5. Fiable à 72 %. Inutile de quitter votre maison. Nous surveillons la montagne.',
  },
  {
    id: 'alert_all_clear_dec3',
    eventId: 'evt_2026_12_03_0930',
    activityLevel: 1,
    confidence: 92,
    zoneIds: ['buea', 'molyko', 'muea', 'bokwango'],
    issuedAt: '2026-12-03T09:30:00+01:00',
    status: 'all_clear',
    whatIsHappening: 'The mountain is calm again. Instruments show normal background activity in all zones.',
    whatToDo: ['Go back to your normal activities.', 'Keep your phone charged in case of a new alert.'],
    messageEn: 'Fako Watch, 3 Dec: All clear. The mountain is calm. Level 1 of 5. 92% sure. No action needed.',
    messageFr: 'Fako Watch, 3 déc. : fin d’alerte. La montagne est calme. Niveau 1 sur 5. Fiable à 92 %. Aucune action nécessaire.',
  },
];

export const MOCK_WEEKLY_REPORTS: WeeklyReport[] = [
  {
    id: 'weekly_2026_w49',
    weekStart: '2026-12-01',
    weekEnd: '2026-12-07',
    activityLevel: 2,
    confidence: 90,
    tremorCount: 3,
    feltInTown: false,
    whatToDo: ['No action needed.', 'Keep following weekly updates.'],
    summaryEn:
      'Fako Watch, week of 1 Dec: The mountain was mostly calm. 3 small tremors, none felt in town. Activity Level 2 of 5. 90% sure. No action needed.',
    summaryFr:
      'Fako Watch, semaine du 1er déc. : la montagne est restée plutôt calme. 3 petites secousses, aucune ressentie en ville. Niveau d’activité 2 sur 5. Fiable à 90 %. Aucune action nécessaire.',
  },
];

export const MOCK_NOTIFICATIONS: AppNotification[] = [
  {
    id: 'ntf_001',
    kind: 'activity',
    title: 'Activity Update',
    headline: 'Level 4 – Strong',
    activityLevel: 4,
    confidence: 85,
    zoneIds: ['buea', 'muea'],
    sentAt: '2026-12-07T18:14:00+01:00',
    read: false,
    alertId: 'alert_l4_buea_muea',
  },
  {
    id: 'ntf_002',
    kind: 'activity',
    title: 'Activity Update',
    headline: 'Level 3 – Noticeable',
    activityLevel: 3,
    confidence: 72,
    zoneIds: ['molyko'],
    sentAt: '2026-12-05T14:02:00+01:00',
    read: false,
    alertId: 'alert_l3_molyko',
  },
  {
    id: 'ntf_003',
    kind: 'weekly',
    title: 'Weekly Report',
    headline: '1 – 7 Dec',
    activityLevel: 2,
    confidence: 90,
    zoneIds: ['buea', 'molyko', 'muea', 'bokwango', 'limbe', 'tiko', 'mutengene'],
    periodLabel: '1 – 7 Dec',
    sentAt: '2026-12-07T08:00:00+01:00',
    read: true,
    weeklyReportId: 'weekly_2026_w49',
  },
  {
    id: 'ntf_004',
    kind: 'all_clear',
    title: 'Back to Normal',
    headline: 'Level 1 – Calm',
    activityLevel: 1,
    confidence: 92,
    zoneIds: ['buea', 'molyko', 'muea', 'bokwango'],
    sentAt: '2026-12-03T09:30:00+01:00',
    read: true,
    alertId: 'alert_all_clear_dec3',
  },
];

export const MOCK_REPORTS: EyewitnessReport[] = [
  {
    id: 'rpt_demo_001',
    userId: MOCK_USER.id,
    zoneId: 'molyko',
    feltAt: '2026-12-05T13:58:00+01:00',
    shaking: 'moderate',
    sounds: ['rumble'],
    visibleSigns: [],
    description: 'Felt a shaking of about 10 seconds in Molyko. I also heard a loud rumble.',
    media: [],
    createdAt: '2026-12-05T14:05:00+01:00',
    submittedAt: '2026-12-05T14:05:30+01:00',
    syncStatus: 'synced',
    outcome: 'counts_toward_event',
    linkedEventId: 'evt_2026_12_05_1402',
  },
  {
    id: 'rpt_demo_002',
    userId: MOCK_USER.id,
    zoneId: 'buea',
    feltAt: '2026-11-28T21:40:00+01:00',
    shaking: 'light',
    sounds: [],
    visibleSigns: [],
    description: 'Light vibration of the windows for a few seconds.',
    media: [],
    createdAt: '2026-11-28T21:50:00+01:00',
    submittedAt: '2026-11-28T21:50:10+01:00',
    syncStatus: 'synced',
    outcome: 'needs_review',
  },
  {
    id: 'rpt_demo_003',
    userId: MOCK_USER.id,
    zoneId: 'buea',
    feltAt: '2026-11-20T06:15:00+01:00',
    shaking: 'none',
    sounds: [],
    visibleSigns: [],
    description: 'Did not feel anything this morning, even though neighbours said they did.',
    media: [],
    createdAt: '2026-11-20T06:30:00+01:00',
    submittedAt: '2026-11-20T06:30:20+01:00',
    syncStatus: 'synced',
    outcome: 'logged_only',
  },
];
