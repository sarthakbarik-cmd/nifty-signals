#!/usr/bin/env bash
# Installs / updates the read-only research listener on the Oracle server (needs install.sh done first). Safe to run again.
# After the first install, log in once:
#   sudo -u nifty-guard /opt/nifty-research/venv/bin/python /opt/nifty-signals/oracle/research_listener.py --login
#   sudo systemctl enable --now nifty-research
set -euo pipefail
APP=/opt/nifty-signals
VENV=/opt/nifty-research/venv
STATE=/var/lib/nifty-guard

sudo apt-get update -y
sudo apt-get install -y python3 python3-venv
sudo git -C "$APP" pull --ff-only
sudo mkdir -p /opt/nifty-research
[ -x "$VENV/bin/python" ] || sudo python3 -m venv "$VENV"
sudo "$VENV/bin/pip" install -q --upgrade pip "telethon==1.42.0" "qrcode==8.0"
sudo -u nifty-guard mkdir -p "$STATE/research" && sudo chmod 700 "$STATE/research"

sudo tee /etc/systemd/system/nifty-research.service >/dev/null <<EOF
[Unit]
Description=nifty research listener (Angel One index-option calls, read-only, paper tracking)
After=network-online.target
Wants=network-online.target

[Service]
User=nifty-guard
Environment=NG_STATE=$STATE
ExecStart=$VENV/bin/python $APP/oracle/research_listener.py
Restart=always
RestartSec=30
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$STATE/research
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF

# the hourly self-update also restarts the listener when the code changed
sudo tee /usr/local/bin/nifty-guard-update >/dev/null <<'EOF'
#!/usr/bin/env bash
set -e
cd /opt/nifty-signals
before=$(git rev-parse HEAD); git pull --ff-only -q; after=$(git rev-parse HEAD)
if [ "$before" != "$after" ]; then systemctl restart nifty-guard; systemctl try-restart nifty-research; fi
EOF
sudo chmod 755 /usr/local/bin/nifty-guard-update
sudo systemctl daemon-reload
if [ -f "$STATE/research/config.json" ]; then sudo systemctl enable --now nifty-research && sudo systemctl restart nifty-research; fi
echo "------------------------------------------------------------"
if [ -f "$STATE/research/config.json" ]; then sudo journalctl -u nifty-research -n 10 --no-pager
else echo "Next: sudo -u nifty-guard $VENV/bin/python $APP/oracle/research_listener.py --login"; echo "Then: sudo systemctl enable --now nifty-research"; fi
