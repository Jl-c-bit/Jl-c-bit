// Tally Pro settings. The price itself is charged by the server
// (connect-demo/netlify/functions/tally-checkout.mjs, TALLY_PRICE_CENTS);
// this label is only what the page shows. Keep the two in step.
export const PRO_PRICE_LABEL = "$29 one-off";
// Shown on the paywall for refund or help questions. Leave empty to hide.
export const SUPPORT_EMAIL = "";
// Preview builds only: unlock without paying. Never true on the live site.
export const DEMO_UNLOCK = false;
