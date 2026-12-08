export const STORAGE_KEYS = {
  onboardingDone: 'fako.onboarding.done',
  user: 'fako.user',
  reportDraft: 'fako.report.draft',
  reportQueue: 'fako.report.queue',
  reportHistory: 'fako.report.history',
  messages: 'fako.messages',
  activityStatus: 'fako.activity.status',
  /** Last raw public feed, for offline alert/weekly details. */
  publicFeed: 'fako.public.feed',
  /** Message ids the user has read. */
  messagesRead: 'fako.notifications.read',
  /** Message ids already seen by the poller (critical alerts open only for new ones). */
  feedSeen: 'fako.feed.seen',
  contentFetchedAt: 'fako.content.fetchedAt',
  /** Last `notifications-list` answer (signed-in inbox), for offline alert/weekly details. */
  inbox: 'fako.inbox',
  /** User id the local report history belongs to (history is reset when another account signs in). */
  reportOwner: 'fako.report.owner',
  /** Expo push token sent to `register-device`, so sign-out can unregister it. */
  pushToken: 'fako.push.token',
  settings: 'fako.settings',
  /** Danger alert ids already handled on this phone (dedupe across push, tap and the fallback poll). */
  dangerSeen: 'fako.danger.seen',
  /** Danger alert payloads received, by alert id, so the screen works offline and after a restart. */
  dangerAlerts: 'fako.danger.alerts',
  /** Danger alert ids cancelled ("all clear"). */
  dangerCancelled: 'fako.danger.cancelled',
  /** Acknowledgements waiting to reach `alert-ack` (offline queue). */
  dangerAckQueue: 'fako.danger.ackQueue',
} as const;

export const SECURE_KEYS = {
  session: 'fako.session',
} as const;
