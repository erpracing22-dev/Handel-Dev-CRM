# Handel Development CRM on Render

Your CRM with its own database, a password login, and live updates: change a lead on your phone and it shows on your laptop within a second, without refreshing.

## What's in this folder

| File | What it does |
|---|---|
| `index.html` | The CRM page, unchanged from the claude.ai version |
| `claude-shim.js` | Connects the page to this server's database instead of Claude's |
| `server.js` | The server: login, database, photos, live updates |
| `package.json` | Tells Render what to install |
| `render.yaml` | Tells Render to create the website and the database together |

## Set it up (about 15 minutes)

### 1. Put the files on GitHub
1. Sign in at github.com and click **New repository**. Name it `handel-crm` and choose **Private**. Click **Create repository**.
2. On the next page click **uploading an existing file**.
3. Drag in every file in this folder, this README included. (The hidden `.gitignore` file is optional.) Click **Commit changes**.

### 2. Create it on Render
1. At dashboard.render.com click **New**, then **Blueprint**.
2. Connect GitHub if asked, then pick the `handel-crm` repository.
3. Render reads `render.yaml` and lists a web service (`handel-crm`) and a database (`handel-crm-db`).
4. It asks for **APP_PASSWORD**. Type the password you'll log in with. Use a long one: this protects every seller's name and phone number.
5. Click **Apply**. The first build takes a few minutes.

### 3. Open it
Click the `handel-crm` service, then the `.onrender.com` link at the top. Log in with your password. Do this on each device; each stays logged in for 30 days.

## Cost
- **Database:** `basic-256mb`, about $6 a month. Render deletes free databases 30 days after they're created, so the free one isn't safe for your leads.
- **Website:** free plan. It goes to sleep after 15 minutes with no visits, so the first visit after that takes about a minute to load. To stop that, change the service to **Starter** (about $7 a month) in its **Settings**.

Check current prices at render.com/pricing.

## Good to know
- **Your claude.ai copy and this copy keep separate data.** Leads you add on claude.ai don't appear here, and leads you add here don't appear there. Pick one to use day to day.
- **Old leads saved in one browser:** if this browser has leads from before you had a login, a bar at the bottom offers **Move them online**. It only finds them if this browser opened the CRM at this same web address before.
- **Photos** are stored in the database. Each photo can be up to 12 MB.
- **Changing your password:** in Render, open the service, go to **Environment**, edit `APP_PASSWORD`, then **Save changes**. This doesn't log out devices that are already logged in. To log out every device, also replace `SESSION_SECRET` with any new long string of random letters and numbers, then save.
- **Log out** is at the end of the sidebar.
