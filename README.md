# When am I free?

A tiny single-page web tool that reads your Google Calendar and produces a paste-ready blurb of open times for emails:

```
Tuesday 3/3: 10am-12pm and 2-7pm ET
Wednesday 3/4: 9:30am-3pm ET
Thursday 3/5: 10am-12pm, 2pm-5pm ET
Friday 3/6: 10am-12pm ET
```

Runs entirely in the browser. No server, no backend. Your OAuth token stays in `localStorage`.

## Setup

1. Open `index.html` (either locally with a static server, or host it on Vercel/Netlify/GitHub Pages).
2. Create a Google OAuth client:
   - Go to <https://console.cloud.google.com/apis/credentials>
   - Create OAuth client ID → **Web application**
   - Add the page's origin (e.g. `http://localhost:8000`, `https://your-site.vercel.app`) under **Authorized JavaScript origins**
   - Enable the **Google Calendar API** for the project
3. Paste the client ID into the **Setup** section of the page → Save.
4. Click **Sign in with Google** and grant read-only calendar access.

## Use

- Toggle timezone (ET ⇄ PT, or pick any IANA zone via *Other…*).
- Adjust working hours, lookahead days, minimum slot length, and "ignore busy < N min" (treats tiny calendar blocks as ignorable when finding free time).
- Uncheck slots you don't want to offer; the blurb updates live.
- Click **Copy** and paste into any email.

## Local dev

```
python3 -m http.server 8000
# then open http://localhost:8000
```

Any static server works.

## Files

- `index.html` — markup + styles
- `app.js` — all the logic (auth, fetch, slot math, render, copy)
