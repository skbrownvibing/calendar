# When am I free?

A tiny single-page web tool that reads your Google Calendar and produces a paste-ready bulleted list of open times for emails:

```
* Friday, June 12th: 9:30-4pm ET
* Monday, June 15th: 9-11am, 12-6pm ET
* Tuesday, June 16th: 11-5pm ET
* Wednesday, June 17th: 2-6pm ET
```

Runs entirely in the browser. No server, no backend. Your OAuth token stays in `localStorage`.

## Behavior

- Looks at the **next 5 business days starting tomorrow** (extendable up to 10).
- Considers your day to be **10am–7pm** (slots shorter than 30 minutes are skipped, fully-booked days are omitted).
- Defaults to **ET** for both the working window and the output times.

## Getting it into an email

The blurb appears in an editable text box. You have two ways out:

- **Compose in Gmail** — opens a brand-new Gmail compose window with the blurb already in the body (subject prefilled to "My availability"). Add a recipient and send. No copy/paste, no extra Google permission — it's just a `mail.google.com` compose deep-link.
- **Copy** — copies the text to your clipboard to paste anywhere else.

Edit the text box first if you want to add a greeting or trim a line; both buttons use whatever's currently in the box.

## Options

- **Show times in** — write the blurb in ET or PT.
- **My 10am–7pm is in** — which zone the working window lives in (e.g. set to PT when you're in CA). Independent of the output zone.
- **Days** — how many days to offer, 1–10.
- **Include weekends** — count Saturday/Sunday as offerable days.

## Setup

1. Open `index.html` (either locally with a static server, or host it on Vercel/Netlify/GitHub Pages).
2. Create a Google OAuth client:
   - Go to <https://console.cloud.google.com/apis/credentials>
   - Create OAuth client ID → **Web application**
   - Add the page's origin (e.g. `http://localhost:8000`, `https://your-site.vercel.app`) under **Authorized JavaScript origins**
   - Enable the **Google Calendar API** for the project
3. Paste the client ID into the **Setup** section of the page → Save.
4. Click **Sign in with Google** and grant read-only calendar access.

## Local dev

```
python3 -m http.server 8000
# then open http://localhost:8000
```

Any static server works.

## Hosting

It's a static site (`index.html` + `app.js`), so any static host works. Whichever URL you land on, add that exact origin to your OAuth client's **Authorized JavaScript origins** (the page shows the origin to add in the Setup section).

- **Vercel** — `vercel` from the repo root (or import the GitHub repo at vercel.com), no build step. You'll get a `https://<project>.vercel.app` URL to bookmark.
- **GitHub Pages** — enable Pages for the repo/branch in Settings → Pages; serves at `https://<user>.github.io/<repo>/`.

## Files

- `index.html` — markup + styles
- `app.js` — all the logic (auth, fetch, slot math, render, copy)
