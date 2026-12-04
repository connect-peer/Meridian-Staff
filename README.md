# Meridian Staff

A separate GitHub Pages staff app using the existing Meridian Supabase project. Learner and mentor sign-in remains separate. The browser contains only the existing Supabase publishable key; privileged reads and all staff actions go through the `meridian-staff` Edge Function.

## Included areas

- **Safety:** pending mentor school-document applications (short-lived private file links), mentor clearance after guardian consent and school-document verification, guardian consent status, safety reports, and achievement reviews.
- **Finance:** payment, refund, and settlement ledger visibility. Actual refunds still use Meridian's existing booking/payment flow; this workspace does not send payouts or issue refunds.
- **Metrics:** aggregate session, account, mentor availability, and report counts.
- **Admin:** single-use role invitations, staff role grants/removals, suspension/reactivation, and admin-assisted passkey recovery.

Staff records have no profile linkage to a learner or mentor. Each protected Edge Function action verifies the Supabase Auth user, checks an active staff account and its database role, and writes to the staff audit log for sensitive views/actions. Private mentor verification files are issued as 3-minute links only to Safety staff. Guardian email and phone values are never returned to the staff app.

## Supabase setup (manual; not run by this project)

1. Review and run `supabase/migrations/20261202130000_meridian_staff_portal.sql` **after** the existing Meridian migrations have created `reports`, `tutor_verification_requests`, `tutor_verification_documents`, `mentor_achievements`, `meridian_user_restrictions`, and `meridian_account_safety`. It adds staff-only tables/columns and does not grant browser roles direct access to them.
2. In Supabase Auth, enable **Passkeys**. Passkeys are experimental in Supabase Auth, and this app opts in to that API. Set its WebAuthn relying-party ID to `connect-peer.github.io` and allowed origin to `https://connect-peer.github.io`. A GitHub Pages project URL includes a path, but WebAuthn origin and relying-party ID do not.
3. Set these Edge Function secrets in the **same Supabase project**:
   - `MERIDIAN_STAFF_ALLOWED_ORIGIN=https://connect-peer.github.io`
   - `MERIDIAN_STAFF_BOOTSTRAP_SECRET=<a new random value with at least 32 random bytes>`
   - `BREVO_API_KEY=<the Brevo API key>`
   - `MERIDIAN_BREVO_SENDER_EMAIL=<verified Meridian sender address>`
   The existing Supabase URL/keys and service role are injected by Supabase. Never put any of these secrets in `config.js`.
4. Deploy the `meridian-staff` Edge Function with this repo's `supabase/config.toml` so that the pre-auth bootstrap/setup actions reach the function. Its public actions are limited to one-time bootstrap, invitation-code plus recovery-email setup, and Admin-started recovery. All staff data/actions require a verified staff session and server-checked role.
5. Open `https://connect-peer.github.io/Meridian-Staff/`, choose **Initial Meridian Admin setup**, enter the bootstrap secret, and copy the generated code. Complete first setup with the code and email OTP; then register a passkey. Remove `MERIDIAN_STAFF_BOOTSTRAP_SECRET` from Edge Function secrets after the first Admin account is active. The database prevents a second initial bootstrap invitation.
6. Create a separate GitHub repository named `Meridian-Staff`, put these files at its root, and enable GitHub Pages for its default branch. This build does not publish or change the existing Meridian site.

The first Admin's staff identity is created from an invitation and has no learner/mentor profile. Do not manually insert a profile role to grant staff access. Admin can later invite one person to several roles and can revoke roles or suspend accounts. The only active Admin cannot remove their own last Admin grant or be suspended.

## Automated releases

GitHub Actions runs semantic-release on pushes to `main`. It creates a `vMAJOR.MINOR.PATCH` Git tag and a GitHub Release with generated notes when commits follow Conventional Commit style. It does not publish an npm package or deploy the GitHub Pages site. `feat:` creates a minor release, `fix:` or `perf:` creates a patch release, and a `BREAKING CHANGE:` footer creates a major release. Other commit types, such as `docs:` and `chore:`, do not release by themselves.

Examples: `feat: add safety member profiles`, `fix: prevent duplicate invitations`, and `feat!: change staff sign-in` (include a `BREAKING CHANGE:` footer for major changes).

## Recovery

An Admin starts passkey recovery for an active staff account. That suspends the staff session and emails a 10-minute, one-use code to its saved recovery email. The staff member enters their username, recovery email, and code on this site, then registers a new passkey. Lost access to that email requires a separately verified, owner-assisted process; do not bypass the passkey check or change the staff row by hand.

## Notes

- Deployment and SQL execution are intentionally left for the owner.
- No production data was queried or changed by this source build.
- Supabase's passkey support is experimental and its API can change; check the official [Supabase passkey guide](https://supabase.com/docs/guides/auth/passkeys) before enabling it.
- The staff portal currently records settlement status only. Payments/refunds and any payout transfer require explicit finance workflows/provider setup before being enabled.
