// Preload for running the browser suites against a password-protected preview:
//   PREVIEW_PASSWORD=... BASE=https://... node --import ./e2e/_remote-auth.mjs e2e/journey.mjs
import { chromium } from "playwright-core";
const pw = process.env.PREVIEW_PASSWORD;
if (pw) {
  const creds = { username: "owner", password: pw };
  const launch = chromium.launch.bind(chromium);
  chromium.launch = async (...args) => {
    const b = await launch(...args);
    const newContext = b.newContext.bind(b);
    const newPage = b.newPage.bind(b);
    b.newContext = (o = {}) => newContext({ ...o, httpCredentials: creds });
    b.newPage = (o = {}) => newPage({ ...o, httpCredentials: creds });
    return b;
  };
}
