#!/usr/bin/env python3
"""Research listener: runs on the Oracle server, logged in as the OWNER's Telegram account, READ-ONLY.

It watches ONE channel (Angel One research), forwards index-option messages (new / edited / deleted) to the
`trader` function, which paper-tracks them. It never sends, replies, reacts, forwards or marks anything as read.

  One-time login (as the service user; Telegram sends the code to your phone):
    sudo -u nifty-guard /opt/nifty-research/venv/bin/python /opt/nifty-signals/oracle/research_listener.py --login
  If the login code never arrives, log in by QR instead (scan it in the Telegram app: Settings → Devices →
  Link Desktop Device):  ... research_listener.py --login --qr
  Normal run: systemd service `nifty-research` (see install_research.sh).

Secrets stay on this server: the Telegram session file and API hash live in /var/lib/nifty-guard/research (mode 600).
The trader function is authenticated with the executor's own id + secret (identity.json, already on this server).
"""
import asyncio, getpass, json, os, sys, time, urllib.request
from telethon import TelegramClient, events

VERSION = "1.0.0"
FN = "https://ukqwwlxerebcnhpqhmkm.supabase.co/functions/v1/trader"
STATE = os.environ.get("NG_STATE", "/var/lib/nifty-guard")
DIR = os.path.join(STATE, "research")
CONF = os.path.join(DIR, "config.json")
SESSION = os.path.join(DIR, "listener")          # Telethon adds .session
SPOOL = os.path.join(DIR, "spool.jsonl")         # messages not yet delivered (retried every minute)
KEEP = "Index Option"                            # only index-option messages are forwarded
CATCH_UP = 40                                    # recent messages re-sent on every start (the server ignores duplicates)

def log(*a): print(time.strftime("%Y-%m-%dT%H:%M:%S"), *a, flush=True)

def write_private(path, text):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f: f.write(text)

def identity():
    with open(os.path.join(STATE, "identity.json")) as f: j = json.load(f)
    return j["id"], j["secret"]

def post(body):
    me, secret = identity()
    data = json.dumps({"action": "research_in", "id": me, "secret": secret, **body}).encode()
    req = urllib.request.Request(FN, data=data, headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=20) as r: return json.loads(r.read() or b"{}")

async def send(body):
    try:
        await asyncio.to_thread(post, body)
    except Exception as e:  # keep it for later; never lose a call
        log("deliver failed, spooled:", body.get("event"), body.get("msg_id"), str(e)[:160])
        with open(SPOOL, "a") as f: f.write(json.dumps(body) + "\n")

async def flush_spool():
    if not os.path.exists(SPOOL): return
    with open(SPOOL) as f: items = [json.loads(x) for x in f if x.strip()]
    os.remove(SPOOL)
    for b in items: await send(b)

def msg_body(event, m):
    return {"event": event, "msg_id": m.id, "date": m.date.isoformat(), "text": m.message or ""}

async def qr_login(client):
    """Log in by scanning a QR code with the Telegram app (no SMS / in-app code needed)."""
    from telethon.errors import SessionPasswordNeededError
    await client.connect()
    if await client.is_user_authorized(): return
    qr = await client.qr_login()
    while True:
        print("\nOn your phone: Telegram → Settings → Devices → Link Desktop Device, then scan this:\n")
        try:
            import qrcode
            q = qrcode.QRCode(border=2); q.add_data(qr.url); q.print_ascii(invert=True)
        except ImportError:
            print(qr.url, "\n(install 'qrcode' in the venv to see a scannable picture)")
        try:
            await qr.wait(timeout=60); return
        except asyncio.TimeoutError:
            print("QR expired — here is a fresh one."); await qr.recreate()
        except SessionPasswordNeededError:
            await client.sign_in(password=getpass.getpass("2-step verification password (hidden): ")); return

async def login():
    os.makedirs(DIR, mode=0o700, exist_ok=True)
    print("Create an app at https://my.telegram.org → API development tools (any name). Then:")
    api_id = int(input("api_id: ").strip())
    api_hash = getpass.getpass("api_hash (hidden): ").strip()
    client = TelegramClient(SESSION, api_id, api_hash)
    if "--qr" in sys.argv: await qr_login(client)
    else: await client.start()  # asks for your phone number, the login code and your 2-step password if set
    chans = [d for d in await client.get_dialogs() if d.is_channel]
    for i, d in enumerate(chans): print(f"{i:3}  {d.name}")
    pick = chans[int(input("Number of the Angel One research channel: ").strip())]
    write_private(CONF, json.dumps({"api_id": api_id, "api_hash": api_hash, "channel_id": pick.id, "channel": pick.name}))
    os.chmod(SESSION + ".session", 0o600)
    print(f"Saved. Listening to: {pick.name}. Now start the service: sudo systemctl enable --now nifty-research")
    await client.disconnect()

async def run():
    with open(CONF) as f: c = json.load(f)
    client = TelegramClient(SESSION, c["api_id"], c["api_hash"])
    await client.connect()
    if not await client.is_user_authorized():
        log("not logged in — run with --login first"); sys.exit(2)
    chan = await client.get_entity(c["channel_id"])

    @client.on(events.NewMessage(chats=chan))
    async def on_new(ev):
        if KEEP in (ev.message.message or ""): await send(msg_body("new", ev.message))

    @client.on(events.MessageEdited(chats=chan))
    async def on_edit(ev):
        if KEEP in (ev.message.message or ""): await send(msg_body("edit", ev.message))

    @client.on(events.MessageDeleted(chats=chan))
    async def on_delete(ev):
        for i in ev.deleted_ids: await send({"event": "delete", "msg_id": i})

    # catch up on anything missed while stopped (oldest first; the server keeps only new or changed text)
    recent = [m async for m in client.iter_messages(chan, limit=CATCH_UP)]
    for m in reversed(recent):
        if KEEP in (m.message or ""): await send(msg_body("new", m))
    log(f"listening to {c['channel']} (read-only), caught up {len(recent)} messages")

    async def heartbeat():
        n = 0
        while True:
            await flush_spool()
            if n % 5 == 0:
                try: await asyncio.to_thread(post, {"event": "ping", "version": VERSION, "channel": c["channel"]})
                except Exception as e: log("ping failed:", str(e)[:160])
            n += 1
            await asyncio.sleep(60)
    asyncio.create_task(heartbeat())
    await client.run_until_disconnected()

if __name__ == "__main__":
    asyncio.run(login() if "--login" in sys.argv else run())
