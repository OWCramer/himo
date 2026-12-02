# Windows code signing

Himo's Windows builds are signed with **Azure Trusted Signing** (Microsoft's service, also named
Artifact Signing in the portal; about US$10 a month on the Basic plan). Signed builds run under Smart App
Control, and SmartScreen and Defender stop treating each new build as an unknown program.

What's signed: the `.exe` files (the installers and uninstallers, Himo.exe, `elevate.exe` and
7-Zip), about 10 signatures per build. Electron's DLLs aren't: they're the same files in every
Electron app of that version, which Smart App Control already knows. If it ever says "Part of this
app has been blocked", Windows Security → Protection history names the file; add `signExts:
['.dll']` under `win:` in `electron-builder.yml` to sign DLLs too.

The Basic plan includes 5,000 signatures a month (then half a cent each). Dev builds stay well
under that: pushes that only change text don't build, and a newer push to `main` cancels the dev
build of an older one.

How it fits together:

- The **build** (`.github/workflows/build.yml`) signs only on pushes to `main` and `v*` tags,
  inside the GitHub environment `signing`, which only those may use. Pull requests and forks build
  unsigned.
- GitHub signs in to Azure with its own short-lived token (OIDC). **No Azure password or secret is
  stored anywhere**; the environment's variables below are identifiers, not secrets.
- The publisher name is built into the app, so once installs are signed they only take updates
  signed by the same publisher.

## Setting it up (once)

All in [portal.azure.com](https://portal.azure.com).

1. **Subscription.** Have one (Pay-As-You-Go is fine).
2. **Resource provider.** Subscriptions → your subscription → Resource providers → find
   `Microsoft.CodeSigning` → Register.
3. **Signing account.** Search the portal for *Trusted Signing Accounts* (or *Artifact Signing*)
   → Create:
   - Resource group: new, `himo-signing`
   - Account name: e.g. `himo` (this is `AZURE_SIGNING_ACCOUNT`)
   - Region: one near you, e.g. East US
   - Pricing: Basic
   When it's made, its Overview shows the **Account URI**, e.g. `https://eus.codesigning.azure.net/`
   (this is `AZURE_SIGNING_ENDPOINT`).
4. **Permission to verify your identity.** On the signing account → Access control (IAM) → Add
   role assignment → *Trusted Signing Identity Verifier* → yourself.
5. **Identity validation.** Signing account → Identity validations → New → **Public** →
   *Individual*. Enter your legal name and address exactly as on your ID; Microsoft's partner
   checks it (usually a day or two). Wait until its status is **Completed**.
6. **Certificate profile.** Signing account → Certificate profiles → Create → **Public Trust** →
   name it e.g. `himo` (this is `AZURE_CERT_PROFILE`) → pick the identity validation from step 5.
   The name it shows as the subject (CN) is the publisher name (`AZURE_PUBLISHER`), usually your
   legal name exactly as validated.
7. **An app for GitHub.** Microsoft Entra ID → App registrations → New registration → name
   `himo-github-signing`, single tenant → Register. Its Overview shows the **Application (client)
   ID** (`AZURE_CLIENT_ID`) and **Directory (tenant) ID** (`AZURE_TENANT_ID`).
8. **Let GitHub sign in as it.** That app → Certificates & secrets → Federated credentials → Add
   credential → *GitHub Actions deploying Azure resources*:
   - Organization: `OWCramer`, Repository: `himo`
   - Entity type: **Environment**, name: `signing`
   - Name: `github-signing`
   (No client secret: leave that tab alone.)
9. **Let the app sign.** Signing account → Access control (IAM) → Add role assignment →
   *Trusted Signing Certificate Profile Signer* → Members: User, group or service principal →
   select `himo-github-signing`.
10. **Tell the build.** In GitHub: repository → Settings → Environments → `signing` → Environment
    variables, add:

    | Name | Value |
    |---|---|
    | `AZURE_CLIENT_ID` | from step 7 |
    | `AZURE_TENANT_ID` | from step 7 |
    | `AZURE_SIGNING_ENDPOINT` | from step 3 |
    | `AZURE_SIGNING_ACCOUNT` | from step 3 |
    | `AZURE_CERT_PROFILE` | from step 6 |
    | `AZURE_PUBLISHER` | from step 6 |

    Or from a terminal: `gh variable set AZURE_CLIENT_ID --env signing --body "<value>"`, and so on.

The next push to `main` signs the Windows build. The build's *Check the Windows signatures* step
fails if the installers or Himo.exe come out unsigned.

## If signing breaks

The build fails rather than publishing unsigned. Usual causes: the identity validation or
certificate profile expired or was renamed, the app lost its *Certificate Profile Signer* role,
or a variable doesn't match the portal exactly (the endpoint must be the account's own region).
