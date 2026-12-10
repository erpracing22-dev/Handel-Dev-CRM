# Deal Desk CRM

A private CRM for wholesaling houses and flipping land. It has a password login, and all leads, buyers, tasks and photos are stored in your own Render Postgres database.

## Deploy on Render
1. Put these files in a private GitHub repository.
2. In Render, go to New > Blueprint and pick that repository. Render reads `render.yaml`.
3. When asked, type a login password into APP_PASSWORD (at least 8 characters).
4. Click Apply. When it finishes, open the `deal-desk` web service URL and sign in.

## Costs (December 2026)
- Database `basic-256mb`: about $6/month, plus storage. Do not use the free database: Render deletes free databases 30 days after creation.
- Web service `free`: $0. It sleeps after 15 minutes idle and takes about a minute to wake. Switch to `starter` ($7/month) to keep it always on.

## Backups
Use "Download backup" in the sidebar now and then. "Restore a backup" loads the file back in. Photos stay in the database and aren't in the backup file.

## Change the password
In Render, open the deal-desk service, go to Environment, change APP_PASSWORD and save. Render restarts the site.
