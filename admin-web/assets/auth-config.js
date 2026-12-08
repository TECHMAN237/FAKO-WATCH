/* Supabase project used for admin sign-in.
   The publishable key is designed to be public: it can only do what Supabase Auth
   settings and Row Level Security allow.
   NEVER put the secret key (sb_secret_...) in this folder: every file here is sent to the browser. */
window.FAKO_AUTH_CONFIG = {
  url: 'https://zxcqrrzeygbhdfaqflrj.supabase.co',
  publishableKey: 'sb_publishable_I8ATTe7QCoQm-c7t4Uv3MA_s82pKDUI',
  // Edge Functions run next to the database (measured from Cameroon: default routing ran them in sa-east-1, about
  // 0.5 s per database call; pinned to the database's region a whole call takes about 0.5 s).
  functionsRegion: 'eu-west-1'
};
