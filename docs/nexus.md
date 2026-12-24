# Nexus Mods and its API policy

Himo uses the Nexus Mods API under its [API Acceptable Use Policy](https://help.nexusmods.com/article/114-api-acceptable-use-policy) (an extension of the site's [Terms and Fair Use Policy](https://help.nexusmods.com/article/18-terms-of-service)). This is how Himo keeps to it, and what has to happen before Himo is released to everyone.

## What Himo does

| The policy | Himo |
|---|---|
| Requests say which app sent them: `Application-Name` (constant) and `Application-Version` (the release). | Every request, to every version of the API, sends `Application-Name: Himo` and the app's version (`src/main/sources/nexus.ts`, `appHeaders`). |
| Personal API keys are for testing and personal use only; a public app registers with Nexus Mods and uses its own key, through SSO. | Builds made with `MAIN_VITE_NEXUS_SLUG` sign users in through Nexus's SSO; Settings offers a personal key only as a testing option. Builds without a slug (now, before registration) say plainly that personal keys are for testing. |
| Don't store users' keys on your own server, or use them without the user doing something. | The key stays on the PC, encrypted with the system keychain, and is never synced with Himo accounts. It's only sent to Nexus Mods: when the user downloads a mod, and to show the connected account in Settings. |
| Don't fetch data in bulk to rehost it. | Nothing is rehosted or crawled. Browsing asks for one page at a time as the user scrolls; a game's Nexus id is cached on the PC for a month. Himo accounts keep only the user's own list of installed mods (ids, names, versions). |
| Don't send so many requests that users hit their rate limits. | Browsing, search and mod pages use the documented v3 API; file lists, requirements and version checks use the public v2 GraphQL API. Neither is sent the user's key. The key is used once per download (and once when Settings opens). |
| Don't send blank metadata or impersonate another app. | Himo always identifies as Himo. |
| Open source is encouraged; sending the source helps registration. | Himo is MPL-2.0 at github.com/OWCramer/himo. |

## Before Himo goes public: registration

The policy tolerates personal keys "for apps in the testing stage", meaning a select group of testers. Before Himo is offered to end users, register it:

1. Email **support@nexusmods.com** with a testing build that works with a personal key (a GitHub release) and a link to the source.
2. Make any changes they ask for, then send Himo's name, a short description and a logo. Nexus shows the logo on the API Access page, on a dark background: `resources/icon.png` (1024×1024, transparent) works.
3. Nexus issues an application **slug**. Add it as a GitHub Actions variable named `NEXUS_SLUG`. The next build signs users in through Nexus Mods (SSO), and Himo appears on each user's API Access page, where they can revoke it.

Until the slug exists, the Nexus sign-in button is hidden and Settings asks for a personal key, labelled as being for testing.

### A starting point for the email

> **Subject:** Registering Himo, an open-source mod manager, for the Nexus Mods API
>
> Hi,
>
> I'd like to register Himo, a free, open-source (MPL-2.0) mod manager for Steam games on Windows, macOS and Linux. It brings together Nexus Mods, GameBanana, Thunderstore and a visual-novel patch list. Source: https://github.com/OWCramer/himo. Testing build: https://github.com/OWCramer/himo/releases/latest (works with a personal API key today).
>
> How it uses the API:
> - Browsing, search and mod pages use the documented v3 API, a page at a time as the user scrolls. File lists, requirements and version checks use the v2 GraphQL API. Neither uses the user's key.
> - Downloads use v1 `download_link` with the user's key. Premium users download directly. Free users click "Slow download" on the site, and the `nxm://` link brings the download into Himo.
> - Every request sends `Application-Name: Himo` and `Application-Version`.
> - The key is stored only on the user's PC, encrypted with the OS keychain. It's never sent to any server but Nexus Mods and is never synced.
>
> Once registered, Himo would use SSO in place of personal keys. Name: Himo. Description: "One mod manager for your Steam games." Logo attached.
>
> Thanks!
