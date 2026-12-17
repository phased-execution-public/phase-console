## What this gets you, and what it costs

An unattended run exists so you can stop watching it. That only pays off if it can still reach you —
a run that halts on an approval waits until somebody answers, and if the console is only reachable
from the chair in front of it, every pause lasts until you sit back down.

About ten minutes, mostly clicking switches. **Nothing here puts anything on the public internet.**

```
  your phone, anywhere                       your machine
  ────────────────────                       ────────────
  https://your-machine.your-tailnet.ts.net
        │
        │  encrypted, private network, no open ports
        ▼
  tailscaled ──────────── sets Tailscale-User-Login: you@example.com
        │
        │  http://127.0.0.1:4123
        ▼
  Phase Console ───────── still bound to loopback. It always was.
```

> **⚠️ Never use `--host 0.0.0.0`.** The identity header is the whole authentication story, and it is
> only worth anything *because* the console stays on loopback. If it listened on a network interface,
> anyone who could reach it could simply send the header themselves. `--remote` deliberately does not
> widen the bind, and Tailscale's own guidance says the same: have the service listen on localhost
> only.

You need a [Tailscale](https://tailscale.com) account. The free tier covers this comfortably.

## Turn on three things for your tailnet

All three are off by default and all three are needed. The first two are on the DNS page of the
Tailscale admin console.

1. **Enable MagicDNS** — what makes `your-machine.your-tailnet.ts.net` resolve for your own devices.
   Without it you would be typing an IP address, and an IP address cannot have a certificate.
2. **Enable HTTPS Certificates** — Tailscale then provisions a real, publicly-trusted certificate for
   that name. HTTPS *requires* MagicDNS, so do them in this order.
3. **Enable Serve** — no switch to find in advance. The first time you run `tailscale serve` on a
   tailnet that has never used it, the command prints an approval link and then **waits** rather than
   exiting. Open the link, approve it, and it continues on its own.

Enabling certificates publishes your machine's *name* to the public Certificate Transparency log. The
machine itself does not become reachable — nothing here opens a port.

While you are in the admin console, on the Machines page, **disable key expiry** for this machine.
Node keys expire by default, and when one does, remote access stops with no warning and no obvious
cause.

## Put your phone on the same tailnet

Install the Tailscale app, sign in with the same account, and — easy to miss — make sure **"Use
Tailscale DNS" is ON** in the app's settings. It is what lets the phone resolve the `.ts.net` name;
without it the name simply will not load.

Check `tailscale status` on your machine; the phone should be listed.

## Tell the console who may arrive

```bash
./start --root ~/code/your-repo --allow-writes --allow-run --allow-agent \
        --remote your-machine.your-tailnet.ts.net \
        --remote-user you@example.com
```

| Flag | Meaning |
|---|---|
| `--remote <host>` | The console also answers to this hostname, fronted by an authenticating proxy. Repeatable. A request to it needs an allowlisted login. |
| `--remote-user <login>` | A login allowed to arrive that way. Repeatable, or `PHASE_CONSOLE_REMOTE_USERS` as a comma-separated list. **Required** by `--remote`. |

Use your real MagicDNS name — `tailscale status --json` prints it as `Self.DNSName` — and the login
you signed in with. `--allow-agent` is optional; it is what makes interactive sessions on the **Sessions**
page and the *New plan with AI* wizard work from the phone.

`--remote` without `--remote-user` **refuses to start**. Starting with no allowlist would look
completely correct and quietly admit everyone on your network, so it is an error rather than a
warning.


## Put the proxy in front of it

```bash
tailscale serve --bg --https=443 http://127.0.0.1:4123
tailscale serve status
```

**`--bg` is not optional if you want this to last.** With it, Serve is persistent across a reboot and
across `tailscale down` / `tailscale up`; without it, Serve lives only as long as that foreground
command. To undo it: `tailscale serve --https=443 http://127.0.0.1:4123 off`.


Now open `https://your-machine.your-tailnet.ts.net/` on the phone. Padlock, no warning, no port
number.

## Install it on the Home Screen

In Safari: **Share ▸ Add to Home Screen**.

This is not decoration. On iOS, **web notifications only exist for a site installed to the Home
Screen** — in an ordinary Safari tab the permission cannot even be requested. Since the notification
is the entire point of being reachable, the install is part of the setup rather than a nicety.

Android needs none of this — notifications work in a normal HTTPS tab — but installing it still gives
you a cleaner window.

## Turn on push, and choose what it sends

**Settings ▸ Notifications ▸ This browser** has two switches, and the difference between them is the
whole point:

| | What it is | When it fires |
|---|---|---|
| **In this tab** | The Notification API, raised by the page. **Allow**, then it reads **On**. | Only while a tab is open somewhere. |
| **On this device** | A push subscription, delivered by Apple, Google or Mozilla to a service worker. **Turn on**, then **Send a test** and **Turn off**. | With the console closed, the phone locked, the laptop asleep. |

Press **Turn on** under *On this device*, then **Send a test** — it goes out through the real push
service and back, so a notification appearing proves the whole chain rather than the last hop. On an
iPhone that has not installed it to the Home Screen, *On this device* reads **Not available here**, and
the page says how to install it. **Devices**, the next group, lists every device subscribed so far, each
with its own **Send a test** and what it hears, and when it is quiet.

Do it on the laptop too: `http://127.0.0.1` counts as a secure context, so the same button works
there with no HTTPS involved, and every browser gets its own subscription and its own choices.

Permission is never demanded on load: a page that asks the moment it opens gets refused by reflex,
and that refusal is permanent. Payloads are encrypted to a key only your browser holds (RFC 8291), so
the push service relays a notification about your plans without being able to read one.


## Answer it without opening anything

Some notifications carry buttons. Pressing one answers it and shows a receipt; nothing opens. Android
and desktop render them, and iOS shows the notification without them. Tapping a push about an item, or
its **Open** button, opens the item on **Your turn**, at `#/turn/<id>`. The bell's **Announcements**
rows carry the same buttons, and answer in place: *Allow — answered.*

A turn's buttons depend on what it asks, and a button is offered only if a paired device may press it:

| It asks for | Its buttons |
|---|---|
| An act: a sign-in, a code, a token, somebody else's approval | **Open** · **I did it** |
| A permission of low or medium risk | **Allow** · **Deny** |
| A permission of high risk, or one the console never grants | **Open** · **Deny** |
| A decision between options | **Open** |

**I did it** runs the item's proof on the console: a proof that holds resumes the phase, and one that
does not is said, and the item waits. **Allow** grants the permission at the narrowest scope the item
offers; **Deny** tells the session to find another way. A permission card from the approval hook also
carries **Allow** and **Deny**, and a gate a person may clear carries **Approve**.

A lock-screen **Allow** is a paired device's press, which the console calls the `device` door, and it
never grants a high-risk ask. A high-risk grant needs the rule typed back on the page and, on a console
with an owner key, a touch of the key, so there the first button is **Open**. The console judges a grant
three times — when it signs the button, when you press it, and in the grant engine — so a high grant
forced through anyway is refused and the item opens instead. The Permissions guide covers grants and
owner keys.

A button may **answer** a question and may never **start or kill work**: Recover, Nudge, Freeze and
Stop are deliberately not offered from a notification, because a mis-tap on a lock screen should not
be able to set a session running. The payload carries no address either — only a signed token naming
one item and the verbs offered for it, good for twelve hours and spendable once. Anything expired,
already answered, or since cleared opens the console instead.

## `#/turn` — Your turn on a phone

`#/turn` is the phone's queue now: **Your turn**, one page for every act only you can do. It replaced
`#/approve`, and that address, with or without `?step=<id>`, still lands on the page in one hop, so an
old bookmark or an old notification keeps working. A push about an item opens that item, at
`#/turn/<id>`, already open. Bookmark `#/turn`.

On a phone the items stack in one column, under a bar of two things: the search, and one **View**
button. Its sheet holds **Filter** — plan, run, kind, reason and risk — **More actions** (**Export as
Markdown** and **Print**) and **Everything**, so the items rather than the controls are the first
screen. From the **Runs** tab, the **Your turn** group's **Open Your turn** link leads there. Everything on
an item works from the phone: its guide, a device code, a link, the check and **Snooze**. A command is shown with its copy buttons, and the page never runs it. Only an item
marked *At the machine* needs you at the computer.

A permission of low or medium risk is granted with one press on its card, from the phone as from the
lock screen. A high-risk grant is typed back on the page, and on a console with an owner key it also needs
a touch of the key within the last five minutes. A press that a paired phone may not make is not lost:
on a console with an owner key it waits as a request for the owner to confirm, and the card says it is
asked of the owner, never done.

An item of the kind **Do something by hand** that carries a link shows it whole, to copy or to type on
the device in your hand.

Where your words can go somewhere — evidence on an item, a reason on a permission card — the card has
a field for them, with a **microphone** beside it on browsers that have one. Dictation fills the
field; it never presses the button.

## Alerts with no browser involved

Push still needs a browser somewhere, even a closed one. For a machine where that is not true — a
headless box, a pager, a chat channel — point `PHASE_CONSOLE_NOTIFY` at a script. It is run as
`your-script "<title>" "<body>"` whenever a run needs a person:

```bash
#!/bin/sh
# ~/.local/bin/phase-notify
curl -s -H "Title: $1" -d "$2" https://ntfy.sh/your-private-topic-name >/dev/null
```

```bash
chmod +x ~/.local/bin/phase-notify
export PHASE_CONSOLE_NOTIFY=~/.local/bin/phase-notify
```


> **This sends plan names and approval details to whatever service you choose.** Pick a topic name
> nobody will guess, and if the work is sensitive, self-host or point the script somewhere you
> control. The variable is environment-only on purpose — nothing reachable from a web page gets to
> choose which command runs.

## What is actually enforced

The console always checks the `Host`: with no hostname named it answers to its loopback names alone.
Once you name one, exactly two kinds of request are served.

| Request | Verdict |
|---|---|
| Loopback `Host`, no identity header | **Served.** You, at this machine — unchanged from before. |
| Your `--remote` hostname + an allowlisted login | **Served.** You, through the proxy. |
| Your `--remote` hostname, no identity header | **403.** Something reached the console without going through the proxy. |
| Your `--remote` hostname, a login not on the list | **403.** Someone else on your network. |
| Any other `Host` | **421.** This is what a DNS-rebinding page arrives with. |

## Driving a session from the phone

Once the console is on your phone, the **Sessions** page — which is where both an interactive `claude`
and a plain shell live — is built for a thumb:

- **The key bar** under the terminal is a fixed two-row grid — `Esc` `Tab` `⇧Tab` `^C` `Ctrl` over
  `↑` `↓` `←` `→` `Paste` — and never scrolls: every key is on the screen, a swipe across it types
  nothing, a tap sends exactly one key, and the terminal keeps focus without moving. `Ctrl` is
  sticky: tap it, then a letter on the keyboard. The `⋯` key flips to a second page — `Home` `End`
  `PgUp` `PgDn` `Del`, then `A−` / `A+` (the terminal's font size; the page still pinch-zooms, but a
  bigger font is usually what you meant) and `^L` `^D` `^R`.
- **The composer** above the key bar, on agent sessions, is where a message to Claude is typed:
  one line, autocorrect and capitalisation off, and **Send** writes it with its Enter. Typing
  straight into the terminal still works; the composer is for sentences.
- **Size and reconnects take care of themselves.** The pty is created at the size your screen
  actually has and is told once, not fifteen times, when the keyboard opens or the phone rotates. A
  connection that drops — the phone locking, the app in the background — comes back on its own,
  with *Reconnecting… (n)* while it does; the console keeps the session and its scrollback, so
  nothing is lost while the socket is away.
- **The line above the terminal** is the way back and the way across: **‹ Sessions** returns to the
  list, then come the session's state and name, **Switch** (**Open another**, **New session**, **New
  shell**, **Every session**) and **Details**, which raises the panel from the bottom with the session's
  vitals and **Freeze**, **Continue** and **Stop**. *New plan with AI* is on the Sessions list, under
  **More actions** in its **View** sheet.
- In portrait the terminal keeps 80 columns and pans sideways under a finger; landscape gives the
  columns outright.

## Let Claude Code do all of it

If you would rather not run the steps above by hand, paste this in and answer its questions:

```
Make my Phase Console reachable from my phone over Tailscale.

1. Check the ground first and stop if any of it is missing:
     tailscale status            is it installed, and signed in?
     tailscale status --json     read MagicDNSSuffix, CurrentTailnet.MagicDNSEnabled,
                                 Self.DNSName and User for my login
   If MagicDNS is off, or HTTPS certificates are not enabled for the tailnet,
   tell me to turn both on in the Tailscale admin console (DNS → MagicDNS, and
   DNS → HTTPS Certificates) — they are tailnet-wide settings you cannot set
   from here — then wait for me.
2. Publish the console on the tailnet, on 443, still bound to loopback:
     tailscale serve --bg --https=443 http://127.0.0.1:4123
   Use my real port if it is not 4123. Confirm with: tailscale serve status
3. Restart the console so it answers to that hostname, keeping every flag it
   already has — read them from how it is running right now, never guess:
     bash <skill>/start --root <repo> [existing flags] \
       --remote <Self.DNSName without the trailing dot> \
       --remote-user <my login>
   Without --remote the console refuses proxied requests with a 421, so the URL
   would resolve and then fail. With it, the console still listens only on
   loopback: Tailscale terminates TLS, proves who is calling, and forwards.
4. Print the https URL and confirm it answers from this machine.
5. Then tell me what to do on each device I want to use:
     - install Tailscale and sign into the SAME tailnet
     - turn on MagicDNS / "Use Tailscale DNS"
     - open the URL
     - on iOS, add it to the Home Screen — notifications only work from there
   Only devices on my tailnet, signed in as an allowed user, can reach it.

Never widen --host to expose the console on a network interface. The identity
header is trustworthy only because nothing but the proxy can reach the port.
```

