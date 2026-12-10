# Studio rules

This machine is `studio`.

## Network

When a direct connection to GitHub or another external service fails, route it
through the Clash Verge proxy on `127.0.0.1:7890` (HTTP and SOCKS5).

## Signing

Sign with the YubiKey when it is plugged into this machine. The gate is
`~/.local/bin/yubikey-sign` and the PIN is in the login keychain, so a
signature is one Sign click and one tap. Cached-PIN lookup over SSH requires
`yubikey-keychain-agent` running in the logged-in GUI session; without it,
`ssh-askpass` falls back to typed PIN entry (or fails if GUI dialogs are
unavailable). When the YubiKey is on `work-macbook` instead, commit in
`~/src/github.com/babylonlabs-io/` only while `signing-tunnel` runs on that
laptop and `~/.gitconfig-babylonlabs` names `~/.local/bin/remote-yubikey-sign`
as the program. With neither in place, do not commit there: signing cannot
succeed. Never read or ask for the PIN.
