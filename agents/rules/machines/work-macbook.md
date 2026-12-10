# Work MacBook rules

This machine is `work-macbook`.

## Local signing

Sign with the YubiKey when it is plugged into this machine. The signing key
handle is `~/.ssh/yubikey-primary` and the PIN is in the login keychain, so a
signature is one Sign click and one touch. Cached-PIN lookup over SSH (such as
remote signing forwarded through `signing-tunnel`) requires
`yubikey-keychain-agent` running in the logged-in GUI session; without it,
`ssh-askpass` falls back to typed PIN entry (or fails if GUI dialogs are
unavailable). Never read or ask for the PIN.
