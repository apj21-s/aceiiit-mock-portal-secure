# class-video

A Cloudflare Worker at https://class.aceiiit.in that plays the class recordings from the private R2
bucket `class-recordings`. The portal decides: before each piece of a video (up to 8 MB, and 24 MB or
more from the fifth piece of one long iPhone, iPad or Mac answer on) the Worker asks it, and without a
yes nothing is sent. If the browser leaves early, the Worker reports what wasn't sent. The portal
also tells it to copy videos from Google Drive (`/copy/*`), so big files never pass through Render.

The code is one file, `src/index.js`, without dependencies. Logs hold event names and status
numbers only.

## Test

Local only: no Cloudflare account needed. Uses ports 5400 to 5402 and about 300 MB of temporary disk.

    npm ci
    npm test          # the real Worker on a local R2, with a fake portal and Drive
    npm run check     # checks wrangler.jsonc and builds, uploads nothing

## Staying free

- Storage: the Worker refuses anything that would take the bucket past 9.5 GB (`MAX_STORED`),
  whatever the portal's `VIDEO_STORAGE_GB` says. R2 bills above 10 GB.
- Reads: R2 bills above 10 million a month. A piece takes at most 2 reads, a request at most 2 more,
  the portal allows 50,000 pieces a day, and the Workers Free plan stops at 100,000 requests a day.
  Together that is at most 9.3 million in a month of 31 days.
- Writes: R2 bills above 1 million a month. Copying one class takes about 21. Even if 20 classes
  failed and were tried again every hour, a month would stay below 0.4 million.
- So keep the account on **Workers Free**: the paid plan has no daily stop. Keep the bucket on
  Standard storage, and put nothing else on R2 in this account.

## Deploy

First time (needs the Cloudflare account that has R2 turned on and the zone aceiiit.in):

    npx wrangler login
    npx wrangler r2 bucket create class-recordings --location apac   # answer no to changing the config
    npx wrangler r2 bucket lifecycle add class-recordings drop-unfinished-uploads --abort-multipart-days 1
    npx wrangler deploy
    npx wrangler secret put VIDEO_WORKER_SECRET                      # same value as on the portal

Then set VIDEO_WORKER_URL and VIDEO_WORKER_SECRET on the portal. Until the secret is set, the
Worker refuses everything.

Later: `npx wrangler deploy`. To look at it: `npx wrangler tail`. To go back: `npx wrangler rollback`.
Keep the bucket private: no r2.dev address and no custom domain on the bucket itself.
