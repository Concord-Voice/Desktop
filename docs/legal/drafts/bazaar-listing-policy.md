# The Bazaar Listing Policy

> **DRAFT. Not final.** This document has no effective date and is not in use.
> It does not apply to anyone. The final version will be published with an
> effective date before it takes effect.

**Effective Date:** None (draft)

**Version:** Draft

---

This Policy states what may be listed in The Bazaar and how a Listing must
be presented. It is part of
[The Bazaar Developer Agreement](https://concordvoice.com/developer-agreement) (the
"Developer Agreement"). Words that the Developer Agreement defines have
the same meaning here.

We do not pre-approve what an Add-on's users do with it. We review
submissions against this Policy, and we act on reports.

We operate The Bazaar from the United States and direct it to users in the
United States. The Bazaar is offered to people who have a Concord Voice account. This
Policy applies to Listings in The Bazaar. It does not apply to an Add-on
that a developer offers only somewhere else.

## 1. What can be listed

1. **Bots and integrations.** Software that you run, and that connects to
   a server through the Developer Interfaces.
2. **Themes.** Files that change how a Concord Voice client looks.
3. **Sound packs.** Sets of sounds for client events.
4. **Other types** that we announce.

An Add-on must work with a current release of Concord Voice, and must do
what its Listing says.

## 2. Before you submit

1. Accept the Developer Agreement.
2. Protect the account that you use to submit with two-factor
   authentication.
3. Give a contact address that you read, and a separate security contact
   if you have one.
4. Provide a complete manifest in the published format.

## 3. License declaration

Every Listing must declare the license of the Add-on. Choose one category.

| Category | What it means | What the manifest must contain |
|---|---|---|
| **Open source** | A license approved by the Open Source Initiative | The SPDX identifier and a public link to the complete source code |
| **Source available** | The source code is public, under a license that is not an open-source license | A link to the license text and to the source code |
| **Proprietary** | All other terms | A link to your license terms, or a statement that the default license in the Developer Agreement applies |

1. Open source is encouraged. An open-source Add-on gets an "Open source"
   label in its Listing.
2. The declaration must be true for the version that is listed.
3. An Add-on may contain third-party components only under licenses that
   permit it. List them in the Add-on or in its source repository.
4. An Add-on may contain parts of the Concord Voice software only as the
   Concord Voice Source License, the Add-on Permission, or the license of
   our developer materials allows.

## 4. Names and branding

1. Use your own name for the Add-on. It must be different enough from
   existing Listings that users can tell them apart.
2. Do not use "Concord Voice" or the word "Concord" in the name of an
   Add-on or in its brand, in any spelling or form. Do not use a name that
   could be mistaken for either. This includes the words "for Concord
   Voice" as part of the name. Example: "Lanternkeeper" is acceptable.
   "Concord Lantern", "Konkord Lantern", and "Lanternkeeper for Concord
   Voice" are not.
3. You may say in the description that the Add-on works with Concord
   Voice. The rule in item 2 exists so that nobody mistakes an Add-on for
   ours, or thinks that we support, authorize, or endorse it. It is not a
   claim by us to the word "Concord" on its own.
4. Do not use our logos, except an official badge that we publish for
   Add-ons.
5. Do not use the name, logo, or look of another product, company, or
   person without permission.
6. Do not present an Add-on as official, verified, or endorsed, unless we
   have given it that status. Add-ons that we publish ourselves are marked
   as ours, and they follow this Policy.

## 5. What a Listing must show

1. An accurate description of what the Add-on does.
2. Who provides it: the name of the developer and a support contact.
3. The license category from Section 3.
4. The permissions that it asks for, and why it needs each one.
5. The data label from Section 6.
6. Which functions are the free base, and whether any enhancement needs
   payment (Section 9).
7. Whether it uses artificial intelligence to create or change content
   (Section 12).
8. An English version of the Listing. You may add other languages below
   it.

Screenshots and descriptions must show the Add-on as it is. Do not use
reviews, ratings, or install figures that are not real.

## 6. Data label

Each Listing carries a data label. Answer every item. "None" is a valid
answer when it is true.

| Item | What to state |
|---|---|
| Data read | The kinds of data that the Add-on reads, such as messages, member lists, voice, or files |
| Encrypted content | Whether the Add-on is given the means to read end-to-end encrypted content |
| Leaves the server or device | Whether any data is sent elsewhere, and to which kinds of recipient |
| Stored | What is kept, where, and for how long |
| Shared | Whether data goes to another party, including a provider of artificial-intelligence services, which function needs it, and how people opt in |
| Your own measurements | What you measure about the use of the Add-on in order to run it and fix it |
| Deletion | How a server administrator or a user can have their data deleted |
| Privacy notice | A link, when any data leaves the server or device |

The data label must stay correct. Update it before you release a version
that changes the answers.

Three uses of data are not allowed at all, so the label has no item for
them: training machine-learning models, selling data, and selling
analytics or telemetry. Data may go to another party only where a function
needs it, with the disclosure above and an opt-in. The Developer Agreement
has the full rule.

## 7. Security rules

1. Ask only for the permissions that the Add-on needs.
2. An Add-on Package must contain everything that it runs. It must not
   download or load code from another location after it is installed.
3. Do not hide what the code does. Minified code is acceptable. Code that
   is disguised to prevent review is not.
4. Keep the third-party components in your Add-on up to date when they
   have known security problems.
5. Answer a security report within 7 days. Fix a confirmed serious problem
   promptly. We may suspend the Listing until it is fixed.
6. Deliver updates to the copy of an Add-on Package that The Bazaar lists
   only through The Bazaar.
7. Protect the credentials of a bot or integration. If one leaks, replace
   it at once.

## 8. What is not allowed

An Add-on, a Listing, or a Paid Offering must not:

1. contain or deliver malware, or damage or take control of a device, a
   server, or an account;
2. break, bypass, or weaken encryption, client attestation, or other
   security features, or collect passwords, keys, or tokens;
3. watch, record, or track people without their clear knowledge, or record
   voice or video without a visible notice to everyone who is recorded;
4. send bulk or unsolicited messages, or message users who have not chosen
   to use the Add-on;
5. act through a regular user account, or automate one;
6. collect or copy data from servers or users beyond the functions in the
   Listing;
7. infringe copyrights, trademarks, or other rights, or exist mainly to
   obtain content without the permission of its owner;
8. deceive users about what it is, who provides it, or what it costs;
9. enable harassment, threats, or the sharing of private information
   about a person without their consent;
10. offer or promote anything that is illegal where it is offered, or
    anything that the Terms of Service forbid;
11. offer gambling for money or things of value, or the sale of regulated
    goods;
12. use the device or server of a user to mine cryptocurrency or to do
    other work for you that the user did not ask for;
13. offer the Concord Voice software itself, or a substitute for it, as a
    service;
14. use data that it obtains through Concord Voice to train
    machine-learning models, or let anyone else do so; or
15. sell or license that data, or analytics or telemetry made from it.

## 9. Paid features

1. Listing and installing are free. The base functions of an Add-on are
   free, and they stay free. An Add-on may have paid enhancements or a
   paid service level, which you sell yourself outside Concord Voice.
2. The Listing must say plainly which functions are the free base and
   which need payment. Do not require a payment, a paid account, or a
   donation to install an Add-on or to use its base functions. Do not move
   a base function behind payment.
3. The Listing may link to your own website for plans and prices. Concord
   Voice clients that are distributed through mobile app stores do not
   show prices or purchase links.
4. An Add-on may give purchase information inside Concord Voice only when
   a user asks for it, for example through a command. It must not send
   unrequested purchase prompts or advertisements.
5. Do not ask users to pay for something that Concord Voice provides, and
   do not offer Concord Voice subscriptions.
6. State the seller's name and contact address in the Listing.
7. The Listing may carry a link for voluntary donations.

## 10. Music, media, and other people's content

1. You are responsible for having the rights to everything in your Add-on,
   including sounds, images, fonts, and code.
2. A sound pack or theme must contain only material that you made or that
   you have a license to distribute. Sounds taken from games, films,
   television, or commercial recordings are not acceptable without a
   license.
3. A bot that plays, relays, or streams audio or video is responsible for
   the rights in that material. An Add-on must not take content from a
   service against that service's terms, or remove technical protection
   from content.
4. Copyright complaints follow Section 17 of the Terms of Service.

## 11. Bridges and automation

1. A bridge is an Add-on that passes messages or events between a server
   and another service. Bridges are allowed.
2. A bridge sends content outside Concord Voice, where our end-to-end
   encryption does not protect it. The Listing and the data label must say
   this plainly.
3. A bridge must follow the terms of the other service.
4. Automated messages must be identified as coming from the Add-on.

## 12. Artificial intelligence

1. The Listing must say when an Add-on uses artificial intelligence to
   create or change messages, voice, images, or video.
2. Content that an Add-on creates must not be presented as written or
   spoken by a real person without that person's consent.
3. The data label must name the kinds of providers that receive user
   content for this purpose. Neither you nor the provider may use that
   content to train models.

## 13. Content for adults

The Bazaar does not accept Add-ons whose main purpose is sexual content or
other content for adults only. This is a rule for this catalog. It does
not stop a developer from offering such an Add-on somewhere else, for
example in another catalog or as a direct download. The Terms of Service
still apply to what happens on the Concord Voice Service.

## 14. Review and updates

1. We review each submission against this Policy before it is listed.
   Review includes automated checks and a review by a maintainer.
2. A new version of an Add-on Package is reviewed before it is delivered
   to users.
3. Review is a limited check. It does not mean that we endorse an Add-on
   or guarantee that it is safe.
4. Keep the Add-on working. We may remove a Listing that no longer works
   with current releases.

## 15. Enforcement

1. When we find a problem, we normally tell you and give you time to fix
   it.
2. We may act at once, without waiting, when there is a security risk,
   illegal content, fraud, or a legal requirement.
3. The actions that we may take are: asking for a change, limiting
   visibility, suspending the Listing, removing the Listing, revoking the
   Add-on's signature, disabling its access to the Concord Voice Service,
   and ending the Developer Agreement.
4. We send a statement of reasons with each action, and you may appeal, as
   the Developer Agreement describes.

## 16. Reports

Anyone may report an Add-on.

- Security problems:
  [security@concordvoice.com](mailto:security@concordvoice.com)
- Copyright: our designated agent, Copyright Agent, Concord Voice LLC,
  215 N Payne St, STE 75589, Alexandria, VA 22314, United States.
  Telephone: +1 571-609-0614. Email:
  [copyright-claims@concordvoice.com](mailto:copyright-claims@concordvoice.com).
  U.S. Copyright Office registration number DMCA-1087844.
- Everything else:
  [contact-us@concordvoice.com](mailto:contact-us@concordvoice.com), with
  "Bazaar report" in the subject line

A report should name the Add-on, say what is wrong, and include any
evidence.

A developer who believes that another Add-on copies their work, uses their
name, or breaks the license of their code can use the process in Section
14 of the Developer Agreement.

## 17. Changes to this Policy

We may change this Policy. We give notice of changes in the same way as
for the Developer Agreement.
