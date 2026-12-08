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
  settings: 'fako.settings',
} as const;

export const SECURE_KEYS = {
  session: 'fako.session',
} as const;
