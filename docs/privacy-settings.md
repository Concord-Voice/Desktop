# Privacy Settings

Settings ▸ Privacy ▸ Privacy Controls manages who can reach you, search
visibility, Embedded Links, and GIF privacy. This page explains the
friend-request controls, including the parts that are not obvious from the
interface.

## Settings navigation

Privacy, account protection, and device permissions have separate homes:

| Main section | Subsections |
|---|---|
| **Privacy** | Privacy Controls, Rich Presence, Activity History |
| **Account** | Profile Information, Subscription, NSFW Content Access, Danger Zone |
| **Security** | Change Password, Multi-Factor Authentication, SSO Security, Active Sessions, Past Sessions |
| **About & Updates** | Client Info, Update Settings, System Permissions, Developer |

Subsections appear beneath their main section in Settings navigation. Select a
subsection to open it and move to its controls. Sections start collapsed on a
fresh renderer session. The app remembers main and nested expansion choices
while you use Settings and for 30 minutes after you leave; reopening Settings
within that window restores them. After that window, or after reloading the
interface, sections start collapsed again. **Expand all** and **Collapse all**
apply to the current pane.

**Account ▸ Danger Zone** erases your account. An account-erasure confirmation
link from email opens Settings ▸ Account at the Danger Zone and resumes the
pending erasure after fresh proof. The app keeps the confirmation only in memory
for 15 minutes and discards it when you switch accounts or servers. If the app
restarts or the link expires, open the email link again.

**Account ▸ Subscription** shows your current Sonic or Supersonic access,
benefits, and code redemption in one place. **Compare planned options** opens
the [product comparison page](https://concordvoice.com/compare/). Paid
subscriptions are planned; options and prices may change.

**Privacy ▸ Rich Presence** controls live activity visibility. **Privacy ▸
Activity History** is a separate, optional, server-readable record of later
Custom Status changes. It is off by default and requires explicit consent;
availability depends on the instance. When available, you can choose 7, 30,
90, or 365 days of retention. Turning it off or choosing **Delete history and
turn off** deletes the stored history and stops recording. See the
[Privacy Policy](privacy-policy.md) for the data-handling details.

**About & Updates ▸ Client Info** includes **Legal & Attribution** with
**License**, **Privacy Policy**, **Terms of Service**, and **Third-Party
Attribution and Disclosure**; the latter displays the source `NOTICE.md`.
Document content follows the source files, with Markdown formatting where
applicable. Its **Third-Party Services** section covers **Powered by KLIPY**
attribution (with a link to the
[KLIPY Privacy Policy](https://klipy.com/support/privacy-policy)) and
**Trademarks and Video Codecs**, which credits the graphics-hardware and
video-format names shown under **Audio & Video ▸ Advanced ▸ Codec & Hardware**
and lists the software video codecs included with Electron. GIF privacy controls
remain together under **Privacy Controls**.

**About & Updates ▸ Developer** lists **Developer Agreements**: the
**Contributor License Agreement** (`docs/legal/contributor-license-agreement.md`)
and the **Add-on and Integration Permission** (`ADD-ON-PERMISSION.md`), shown in
full like the documents above.

## Embedded Links

Settings ▸ Privacy ▸ Privacy Controls ▸ **Embedded Links** controls automatic previews for external HTTPS links in messages with four modes:

- **Deny All (Default):** No external link previews load automatically.
- **Allow Exceptions:** Blocks previews by default, except for domains on your trusted allowlist (matching subdomains).
- **Deny Exceptions:** Auto-previews external links by default, except for domains on your denylist.
- **Allow All:** Auto-previews all public HTTPS links in messages.

For any link blocked by your current policy, the message shows a **Preview link** button to load a single preview on demand, plus **Trust all links from [domain]** (hidden in **Allow All**) — which switches **Deny All** to **Allow Exceptions** with that domain, adds it to your allowlist in **Allow Exceptions**, or removes matching rules from your denylist in **Deny Exceptions**.

**Direct-device fetching & privacy:** Link previews are fetched **directly from your device** — never through a Concord Voice proxy — so Concord servers never learn which URLs appear in your end-to-end encrypted messages. Because your device connects directly, any website you preview sees your IP address (unlike KLIPY GIFs, which are proxied through Concord servers). Your domain lists and **Strip tracking parameters** preference (enabled by default to remove sharer-identifying query parameters such as `si`, `igsh`, `utm_*`, and `fbclid` before fetching) are encrypted before they leave your device. On a server that advertises link-preview policy sync, the choice is stored as a separate encrypted record rather than inside general preferences, so an older app saving its settings cannot replace it. Concord servers store ciphertext, not your domains or the policy's plaintext. Rich media links (YouTube, Spotify, Apple Music, TikTok, Instagram) and direct HTTPS image, audio, and video URLs are fetched in the main process without third-party iframes, cookies, or third-party JavaScript execution, and any secondary API or CDN host is still checked against your domain policy for automatic previews. Server admins and moderators with Manage All Messages can still suppress embeds on individual messages regardless of your local setting.

**Saving and recovery:** New or uncertain settings start as **Deny All**. A choice made while the server cannot support sync stays on this device and is identified as local-only; it does not silently become a cross-device choice later. The app can offer a restricted previous setting for explicit recovery when the server confirms that its separate record is absent. It never turns an old unrestricted setting into consent for you. If every encrypted copy of an exception list has been lost, the app cannot reconstruct its domains: choose the policy again. After a server has a dedicated policy record, an older app must be updated before it can change the account password, because password changes must re-encrypt that record safely.

**Audio & Video ▸ Advanced ▸ Codec & Hardware** lists each graphics adapter by
vendor name and model, read from this device only. Concord does not send this
list to any server. A bug report you choose to send already includes the name of
the graphics renderer in use.

## Friend-request enforcement

Your choices are enforced by the server, not by the app. Hiding a button in the
client is a convenience; the server rejects a disallowed request regardless of
what any client shows.

Member profile cards in Server Settings offer a friend request only when the
request is eligible. See [Managing server members](member-management.md) for
the related profile and moderation controls.

## Who Can Send You Friend Requests

Three modes, from most to least restrictive:

| Mode | Who may send you a friend request |
|---|---|
| **No One** | Nobody — including anyone holding one of your friend codes. |
| **Mutual Servers** | People who share a server or an accepted friend with you, plus anyone who claims one of your valid friend codes. This is the default. |
| **Everyone** | Anyone. |

Your saved choice stays in place when the default changes.

Under **Mutual Servers**, a valid friend code lets its holder reach you even
without a shared server or friend. Choose **No One** and claiming that code is
refused. A code can travel further than you intended after you share it. The
setting gives you a way to close that door.

**Auto-Accept Friend Requests from Codes**, directly below this setting,
accepts a request automatically when someone uses your friend code.

### Choosing "No One" does not touch requests you already have

This is the part people expect to work the other way. Selecting **No One**
blocks *new* requests only. Any request already sitting in your inbox stays
there, and **you can still accept it.**

That is deliberate. The alternative — silently declining everything pending the
moment you change a preference — would turn a settings toggle into a bulk
destructive action, and it would tell whoever sent the request the exact moment
you changed your mind. Neither is what a privacy control should do.

If you want to clear existing requests, decline them from your friend requests
list.

### What other people see

The app can hide the Send Friend Request button when your settings disallow a
request. An account that appears in Add Friend search can still have an Add
Friend button, even if that account does not accept requests from the person
searching. Pressing it does not bypass your choice: the server refuses the
request. A privacy restriction and a block get the same refusal, so the person
is not told which one applies.

Someone who already knows your exact username or user ID can still tell whether
your account exists by trying a direct friend request. The server returns
"User not found" for an unknown account and a generic refusal for an existing
account that does not accept their request. This does not put you in general
username search. Search visibility has its own setting.

Your relationships can change, so who qualifies under **Mutual Servers** can
change too. **No One** stops new requests regardless of shared servers, mutual
friends, or friend codes.

### Searchable by Username

This setting is off by default. When it is off, you do not appear in Add Friend
search, even to someone who shares a server or an accepted friend with you.
People in your servers can still see you in those servers' member lists, and
your existing friends can still see you in their Friends lists. Those lists
show relationships that already exist; Add Friend search is a separate way to
discover an account.

### How Mutual Servers works

The name covers one of three ways someone can reach you. You can share a server
or an accepted friend, or someone can claim one of your valid friend codes. Any
one of those is enough while **Mutual Servers** is selected.

- Someone with permission to invite members who already knows your user ID can
  add you to their server without your consent. Server owners have that
  permission. The new membership can allow a request under **Mutual Servers**.
  Leaving the server removes that shared-server path, though a mutual friend or
  valid code can still qualify.
- Being **banned** from a server removes your membership, so a banned user no
  longer shares that server with you.
- Being **timed out** does not. A timed-out member is still a member, so they
  still count as sharing a server. Timeouts are temporary moderation state and
  do not change who can befriend you.

## Self-hosted servers

The **Who Can Send You Friend Requests** control needs a server version that
supports it. If you are connected to a self-hosted server that predates this
control:

- **The setting will not save.** You will see *"This version of the server
  doesn't support this setting yet."* beneath the control. Nothing was changed
  on the server; the message is not a transient error and retrying will not
  help.
- **The app cannot check request eligibility.** It may show the Send Friend
  Request button when a request will fail. The server still decides whether to
  accept the request.

Ask your server operator to update the control plane. Until then, treat the
friend-request control as unavailable rather than as set to "Everyone".

## NSFW content access

Settings ▸ Account ▸ NSFW Content Access controls `nsfw_access_enabled`, a server-synced preference (`PATCH /api/v1/users/me/privacy`) that defaults to **off** and fails closed until both your age-verification status and privacy settings finish loading.

- **Dual gate:** You can enter NSFW-marked channels (`is_nsfw`) or enable the **Show NSFW servers** filter in Airspace only when your account has a verified 18+ age claim (`valid_age` and `nsfw_auth`) **and** `nsfw_access_enabled` is turned on.
- **Unverified or under-18 accounts:** The toggle remains disabled (`aria-disabled="true"`), NSFW channels show an age-verification or age-restriction gate before loading content, and NSFW servers are excluded from Airspace results.
- **Opted-out 18+ accounts:** Turning the preference off hides the Airspace NSFW filter toggle, clears any remembered local Airspace NSFW filter state, and gates NSFW-marked channels behind an inline prompt to re-enable access in Account Settings.

## Content reporting and Community Policy

On servers that belong to the **Concord Voice Network** (`features.contentReportingSupported === true`), you can report Community Policy violations, unlabeled NSFW channels or servers, and prohibited content directly from a message, channel, server, member, or DM context menu.

- **Voluntary E2EE disclosure:** Only the messages and optional screenshots you explicitly select are decrypted locally and sent to Concord Voice solely for policy review. Channel and DM encryption keys are never shared, and your reporter identity is not shared with the reported user or server.
- **Standalone self-hosted servers:** Reporting controls are hidden and disabled on standalone self-hosted instances, which do not run Concord Voice Trust & Safety services.
- **Policy & appeals:** Review the [Community Policy](https://concordvoice.com/community-policy) for details on prohibited content, good-faith reporting, and abuse cooldowns.

## Related

- [Self-Hosted Desktop Client](self-hosted-client.md) — connecting to a
  self-hosted control plane
- [Privacy Policy](privacy-policy.md) — what data the service holds, which is
  a separate question from these per-account controls
