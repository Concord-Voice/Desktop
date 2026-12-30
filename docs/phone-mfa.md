# Phone verification

Phone verification requires a compatible Desktop release and a server that has enabled it. Your server chooses which delivery options to offer. If you use email today, you can keep using it.

> **Before enrolling**, check that your server and all the Desktop versions you use support phone verification for sign-in, single sign-on and recovery. Keep your existing authenticator or security key available. On older servers or servers with phone verification disabled, use your existing methods.

## Add or replace a phone

1. Open **Settings → Security**. Set up a passkey, security key or authenticator app first if prompted.
2. Open phone verification and enter a number with its country code. Choose **WhatsApp** or **Text message (RCS when available)** from the available options.
3. Read the Terms of Service, Privacy Policy, and Mobile Verification Policy linked on the screen and check how long the server keeps your consent record. Then select the consent box for your chosen option to confirm policy acceptance. The box names who sends the codes: Concord Voice on the hosted service, or your server operator on a self-hosted server. If WhatsApp cannot deliver a code, it may arrive as a text message instead. Standard message and data rates may apply. Selecting a route alone sends nothing.
4. Follow the prompts to confirm your identity and request a code. Check the masked destination. If the app also asks for an email code, use the code sent to your primary email address. Enter both codes in their labeled fields.
5. Complete verification. When replacing a phone, your previous number remains active until the new one is verified.

## When setup is unavailable

Your server can make phone setup available to some accounts while keeping it unavailable to others. If **Set up phone verification** or **Change phone number** is not shown, the app has not received permission to start a new phone setup for your account. It does not send a code while it checks this status.

Select **Retry phone status** after a temporary connection problem. This checks status only. It does not start, repeat, or send a phone verification request. A compatible older server can continue using its existing phone setup behavior when it does not provide the newer account-level decision.

If you already have phone verification enabled, the app can still show your masked number and offer **Remove phone verification** when your server permits removal. Removing a phone remains separate from permission to add or replace one.

## Sign in or recover an account

1. After entering your password or using single sign-on, choose phone verification if offered. When both email and phone are available, choose which to use. Your authenticator or security key may be the first option.
2. Check the masked number. If you do not recognize it, use another method and contact your server operator. Only delivery options enabled for your account appear. If WhatsApp cannot deliver a code, you may get it by text message instead. Message and data rates may apply.
3. Select a delivery option and choose **Send code**. Enter the six-digit code when it arrives. If your server accepts the request, delivery can still take time.

For recovery, verify your email first. If the server requests more proof, complete each remaining check. A successful phone check alone may leave another step. If you cannot complete a required check, contact your server operator.

If you have no passkey or security key, a phone code and your password can also replace your authenticator app. In **Settings → Security**, choose **Rotate** on the **Authenticator App** card. This is not available while Hardened Mode is on.

## If a code does not arrive

Wait for **Didn’t receive a code?** to appear. You can enter a code during the wait. The app never requests another code automatically. During setup, confirm consent again if you change delivery options. If you reach the send limit, you can still enter a valid code until the request expires. The server limits retries across routes.

If the app says it could not confirm email delivery, stay in the same setup and retry there when permitted. Use the latest email code. If the request expires, start again.

## Stop or restart text messages

Reply **STOP** to a verification text to block further texts from that sender, and **HELP** for help. STOP does not remove your phone from your account. If you replied STOP and want codes again, reply **START** to the same sender, then request a new code.

## Withdraw consent

In **Settings → Security**, choose **Remove phone verification** and confirm your identity. This removes the phone factor and leaves your other methods in place. The server keeps a consent record for the period shown during enrollment.

**Disable email and phone** also withdraws phone consent. If you want to keep email verification, choose **Remove phone verification** instead.

If your server stops offering phone verification and the controls disappear, contact the server operator for help removing your phone. Keep another sign-in method available.
