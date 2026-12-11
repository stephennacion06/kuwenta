// Public settings only. Nothing in this repository should ever describe your money:
// your spreadsheet ID is kept in each browser (Settings page), and all data lives in
// your Google Sheet behind your Google sign-in.
export const CONFIG = {
  appName: 'Kuwenta',
  // Your Google OAuth *client ID* (public by design, not a secret). You can paste it here
  // after creating it, or set it on the Settings page instead.
  googleClientId: '',
  // PDF reading happens in the browser with Mozilla's pdf.js.
  pdfjsVersion: '4.10.38',
  scopes: {
    full: 'https://www.googleapis.com/auth/spreadsheets',
    readonly: 'https://www.googleapis.com/auth/spreadsheets.readonly',
  },
};
