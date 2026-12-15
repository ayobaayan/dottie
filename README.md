# Dottie's Learning Worlds

Calm, ad-free learning games for curious children, with family accounts and a parent dashboard.

- **Family home** (`/`): parents sign in, add a profile for each child, and children tap their name to play.
- **Dottie's Little Universe** (`/little/`): ages 4 to 6, read-aloud, picture answers, 21 worlds.
- **Dottie's Discovery Station** (`/discovery/`): ages 6 to 9, 22 worlds, beginner to master levels.
- **Grown-ups dashboard**: PIN-protected. Shows each child's stars, accuracy, last 14 days, and progress in every world, from any device.

Everything runs on **GitHub** (where the code lives) and **Cloudflare** (hosting, sign-in and saved progress). There are no other services, and no build step:

- The website is plain HTML, CSS and JavaScript in `public/`.
- A small **Cloudflare Pages Function** (`functions/api/[[path]].js`) handles family accounts.
- A **Cloudflare D1** database (Cloudflare's built-in SQL database) stores accounts and progress.

All of this fits in Cloudflare's free plan.

---

## Setup (about 15 minutes, one time)

### 1. Put the files on GitHub

Create a new repository (it can be private), then upload every file and folder in this package, keeping the folder structure:

```
README.md
schema.sql
functions/api/[[path]].js
public/_headers
public/index.html
public/js/config.js
public/js/family.js
public/js/worlds.js
public/little/index.html
public/discovery/index.html
```

On github.com you can use **Add file → Upload files** and drag the folders in. Or with git:

```bash
git init
git add .
git commit -m "Dottie's Learning Worlds"
git branch -M main
git remote add origin https://github.com/YOUR-NAME/dottie-learning-worlds.git
git push -u origin main
```

### 2. Create the database (Cloudflare D1)

In the Cloudflare dashboard, open **Storage & Databases** → **D1 SQL Database** → **Create database**. Name it `dottie` and create it. That's all: the site creates its tables by itself the first time a family signs up.

(The tables are `users` for parents, `sessions` for signed-in devices, and `children` for each child's name and progress. `schema.sql` lists them, in case you ever want to create them by hand in the database's **Console** tab.)

### 3. Deploy on Cloudflare Pages

1. Go to **Workers & Pages** → **Create application** → **Pages** → **Connect to Git**.
2. Authorize GitHub and choose your repository.
3. Build settings:
   - **Framework preset:** None
   - **Build command:** *(leave empty)*
   - **Build output directory:** `public`
4. Click **Save and Deploy**.
5. Connect the database. In your Pages project open **Settings** → **Bindings** → **Add** → **D1 database**. Set **Variable name** to `DB` (exactly, in capitals) and pick the `dottie` database. Save.
6. Bindings take effect on the next deployment. Open **Deployments**, click **⋯** on the latest one, and choose **Retry deployment**.

Your site is live at `https://YOUR-PROJECT.pages.dev`. Every time you push a change to GitHub, Cloudflare redeploys automatically.

> If the home page says the database is not connected, check step 5 (the variable name must be `DB`) and that you redeployed afterwards.

### 4. Use your own domain (optional)

In your Pages project, open **Custom domains** → **Set up a custom domain** and type your domain or subdomain (e.g. `learn.yourdomain.com`). If the domain's DNS is on Cloudflare, it's configured for you. Otherwise Cloudflare shows a CNAME record to add at your domain registrar. HTTPS is automatic.

### 5. Try it

1. Open your site and choose **Create family account**.
2. **Save the recovery code** the site shows you. It is the only way back in if you forget your password.
3. Press **Grown-ups**, choose a 4-digit PIN, and add a player for each child (first names or nicknames only).
4. Go back to players, tap a child's name and play a few questions.
5. Open **Grown-ups** again: the dashboard shows their progress. Sign in on another device and it's there too.

---

## How it works

| Piece | What it does |
|---|---|
| `public/` | The website Cloudflare serves. Nothing outside this folder is public. |
| `public/js/family.js` | Sign-in, player profiles and saving progress (talks to `/api/`). |
| `public/js/config.js` | The site name. No keys or secrets are needed anywhere. |
| `public/js/worlds.js` | World names for the dashboard. |
| `public/little/`, `public/discovery/` | The two games. Opened as `little/?child=ID`, they load and save that child's progress. Opened without `?child=`, they still work and save on the device only. |
| `public/_headers` | Security headers for Cloudflare Pages. |
| `functions/api/[[path]].js` | The family-accounts API, run by Cloudflare at `/api/...`. |
| `schema.sql` | The database tables, for reference. The API creates them automatically. |

**Saving**: each game saves to the device immediately and to the family account about two seconds after each answer. If the internet drops, play continues and syncs next time.

**Sign-in**: parents sign in with email and password. The device stays signed in for 60 days (renewed while it's used), so children don't need the password. After 10 wrong passwords, that account pauses sign-in for 15 minutes.

**Forgot password**: on the sign-in screen, choose **Forgot password?** and enter your email, your recovery code and a new password. You then get a new recovery code, and other devices are signed out. A signed-in parent can also make a new recovery code from the dashboard (**Account → Get a new recovery code**).

**The grown-ups PIN** is a child gate, not account security. If you forget the PIN, choose *Forgot PIN?* and enter your account password.

## Running the site (for the site owner)

**Lost recovery code.** If a parent has lost both their password and their recovery code, you can remove their account in the D1 console, after checking it's really them. This also deletes their players and progress:

```sql
DELETE FROM users WHERE email = 'parent@example.com';
```

They can then create a new account with the same email.

**Turn off new sign-ups.** To keep the site to families who already have accounts, open the Pages project's **Settings** → **Variables and Secrets**, add `ALLOW_SIGNUPS` with the value `false`, and redeploy.

**Back up.** D1 keeps 30 days of point-in-time history (**Time Travel**). You can also export the database from its page in the dashboard.

## Privacy

- Only a parent's email, a salted hash of their password and recovery code, and each child's chosen name and game progress are stored, in your own Cloudflare account.
- There are no ads, trackers or analytics, and no third-party services. Only the fonts load from Google Fonts.
- Each family can only read and change its own players; the API checks this on every request.
- Deleting a player profile in the dashboard erases that child's progress.
- To delete a whole family account, use the `DELETE FROM users …` command above. Their players and sign-ins are deleted with it.

## Updating the games

The games are single HTML files. Replace `public/little/index.html` or `public/discovery/index.html` with a new version and push to GitHub. Cloudflare redeploys automatically.

## Testing on your computer (optional)

With [Node.js](https://nodejs.org) installed:

```bash
npx wrangler pages dev public --d1 DB=dottie-local
```

Run it from this folder, then open the address it prints (usually `http://localhost:8788`). It uses a separate test database on your computer, never your real one. Test data is kept in a `.wrangler/` folder, which is not uploaded to GitHub.
