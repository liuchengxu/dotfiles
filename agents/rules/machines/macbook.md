# MacBook rules

This machine is `macbook`.

## Network

When a direct connection to GitHub or another external service fails, route it
through the Clash Verge proxy on `127.0.0.1:7890` (HTTP and SOCKS5).

## Signing

The YubiKey is not normally attached to this machine. Commit in
`~/src/github.com/babylonlabs-io/` only when the YubiKey is physically attached
and local signing is configured. When attached, signing opens a PIN dialog and
waits for a physical touch; run the commit through the shell and do not hand the
command to the user. Never read or ask for the PIN.
