# Independent email and phone verification

An account can enroll either delivery method once the existing Standard factor requirement is met. An explicit Hardened Mode pairs them for sign-in and recovery. The legacy recovery setting alone never opts anyone into paired sign-in.

The user can choose an authenticator or security key instead. If they choose Email + phone, the server accepts email first and requires the phone code on the same challenge. The first step never issues a session. Only a completed sign-in changes the preferred method. The server offers that preference only while eligible.

Desktop reads the explicit status field before enabling targeted removal. Older servers retain their existing combined confirmation. A server without a phone capability shows why setup is unavailable. Protect changes with the existing verification dialog. Keep delivery choices explicit and disclose that text may use SMS immediately.
