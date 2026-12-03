# Connect your Business Context to Hermes

Your brain lives in a private GitHub repository. Tonight you put a small server in front of it, on your own free Cloudflare account. Your Hermes agent asks that server for your files. The server can only read. It never changes a file, and it never opens your `confidential/` folder.

About 20 minutes. No terminal.

## Before you start

- Your brain is backed up to a **private** GitHub repository. If not, follow `GITHUB-BACKUP.md` in your Kit first.
- You know your repository's name. On github.com it shows as `your-name/repo-name` at the top of the page.
- A free Cloudflare account. If you do not have one, you make it in step 2.
- A note open somewhere safe, like your password manager. You will copy two secrets into it.

## Step 1. Make a GitHub token

The token lets your server read your brain, and nothing else.

1. Go to **github.com/settings/personal-access-tokens/new**. Sign in if GitHub asks.
2. **Token name:** type `Business Context`.
3. **Expiration:** pick the longest choice you are happy with. When it runs out, the server stops reading. You then make a new token and paste it in (step 3).
4. **Repository access:** click **Only select repositories**. Pick your brain repository. Only that one.
5. **Permissions:** find **Contents** and set it to **Read-only**. If you see an **Add permissions** button, click it first, then tick **Contents**. Leave everything else alone. GitHub adds **Metadata: Read-only** by itself. That is fine.
6. Click **Generate token** at the bottom. Confirm if it asks.
7. You see a long code that starts with `github_pat_`. Click the copy icon. Paste it into your safe note now. **GitHub shows it only once.**

## Step 2. Deploy the server

1. Click this link: **[Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/next-badge/business-context-server)**
2. Sign in to Cloudflare, or click **Sign up** and make a free account.
3. Cloudflare asks to connect to GitHub. Click **Connect**, then allow it. It makes a copy of the server code in your GitHub account. That copy holds no secrets.
4. You see one setup page. Leave the names as they are. Fill in three boxes:
   - **GITHUB_TOKEN:** paste the token from step 1.
   - **GITHUB_REPO:** type `your-name/repo-name`, exactly as GitHub shows it.
   - **ACCESS_KEY:** leave the example text. You set it in step 3.
5. Click the button at the bottom to create and deploy. Wait one or two minutes until it says it is deployed.
6. You get an address that ends in `.workers.dev`. Click it, or copy it into your note. This is your server.

## Step 3. Set the four settings

The server has four settings. You already set two.

| Setting | What it is | Where it comes from |
|---|---|---|
| `GITHUB_TOKEN` | Lets the server read your brain | Step 1 |
| `GITHUB_REPO` | Which repository to read | Your repository's name |
| `ACCESS_KEY` | The password Hermes uses to get in | The check page (below) |
| `GITHUB_BRANCH` | Which branch to read | Leave it out. It uses `main`, which is right for GitHub Desktop |

Now set `ACCESS_KEY`:

1. Open your server's address (the `.workers.dev` link). You see a page called **Business Context** with a red **Not ready yet** bar. `ACCESS_KEY` says **Fix**. That is expected.
2. Lower down, under **A fresh key for ACCESS_KEY**, you see a long key of letters and numbers. Copy it into your safe note. **This is your ACCESS_KEY.** The page does not keep it; if you reload, it makes a different one, so copy it first.
3. Go to **dash.cloudflare.com**. Click **Workers & Pages**. Click **business-context**.
4. Click **Settings**. Find **Variables and Secrets**.
5. Next to `ACCESS_KEY`, click the delete icon (or **Edit**, then the **X** next to it).
6. Click **Add**. Type: **Secret**. Name: `ACCESS_KEY`. Value: paste the key from your note.
7. Click **Deploy**.

To change any other setting later, do the same: delete the old one, add it again with the new value, click **Deploy**.

## Step 4. Check it works

Open your server's address again and reload.

- **Green bar, "Ready. Your Hermes agent can connect."** You are done here.
- Under **GitHub** it says how many Markdown files it can read. That number should be close to the number of files in your brain.
- Every setting says **OK**. The page never shows what is inside a setting, only whether it is there.

If anything is red, the page tells you what to fix. See "If it does not work" below.

## Step 5. Connect Hermes

1. In Hermes, open **MCP** and click **Add server**.
2. **Name:** `business_context`
3. **URL:** your server's address with `/mcp` on the end. For example: `https://business-context.your-name.workers.dev/mcp`
4. **Authentication:** **Bearer**. Paste your ACCESS_KEY as the token.
5. Save, then click **Restart Gateway**.
6. Go to **Chat** and type: `Use the business context tools to list every file you can see.`

You should see a list of your brain's files. Then try: `Search my business context for my offer and read the best file.`

**If your Hermes has no Bearer choice,** open **Config**, switch to the raw YAML, and add this under `mcp_servers:` (two spaces before `business_context`, four before the next lines, six before `Authorization`):

```yaml
mcp_servers:
  business_context:
    url: https://business-context.your-name.workers.dev/mcp
    enabled: true
    headers:
      Authorization: "Bearer ${BUSINESS_CONTEXT_KEY}"
```

Then open **Keys**, add `BUSINESS_CONTEXT_KEY`, paste your ACCESS_KEY as its value, and restart the gateway.

## If it does not work

**The page says "GitHub says the token is wrong or has expired."**
The token was cut short when you pasted it, or it expired. Make a new one (step 1). In Cloudflare, delete `GITHUB_TOKEN`, add it again with the new token, click **Deploy**.

**The page says "GitHub cannot find that repository with this token."**
Two causes. Either `GITHUB_REPO` has a typo (it must be `your-name/repo-name`, no `https://`, no spaces), or in step 1 you did not pick this repository under **Only select repositories**. Fix the one that is wrong.

**Hermes says 401 or "Unauthorized".**
The key in Hermes is not the same as `ACCESS_KEY` in Cloudflare. Copy it again from your note into both places, with no space before or after it. Restart the gateway.

**Hermes says 503.**
`ACCESS_KEY` in Cloudflare is still the example text, or too short. Go back to step 3.

**Cloudflare asks you to choose a workers.dev name before it deploys.**
Pick any short name, like your company name. It becomes part of your address.

## What your server will and will not do

- It reads `.md` files from your brain repository. Nothing else.
- It never serves the `confidential/` folder, hidden folders, or any file that is not `.md`. Your `confidential/` folder does not even reach GitHub, because the Kit keeps it out of every backup.
- It cannot change, add, or delete anything.
- When you back up a change in GitHub Desktop, Hermes sees it within about a minute.
- Only someone with your ACCESS_KEY can ask it for files. Keep the key in your password manager.
- If you think someone saw your key, change it. In Cloudflare, delete `ACCESS_KEY` and click **Deploy**. Open your server's address: it offers a fresh key. Add that as `ACCESS_KEY`, click **Deploy**, then put the same key in Hermes.
