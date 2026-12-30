#!/usr/bin/env bash
# Repeat the locked install from the runner image's own Docker state.
set -uo pipefail
systemctl --version | head -1
uptime -s; date
journalctl -b -u docker.service -u docker.socket -u containerd.service -o short-precise --no-pager | tail -40
fails=0
for i in $(seq 1 45); do
  (( SECONDS > 1500 )) && break
  if (( i > 1 )); then
    sudo apt-get remove -y -qq docker-buildx-plugin docker-ce-rootless-extras docker-compose-plugin >/dev/null 2>&1
    sudo apt-get install -y -qq --allow-downgrades docker-ce=5:28.0.4-1~ubuntu.24.04~noble docker-ce-cli=5:28.0.4-1~ubuntu.24.04~noble containerd.io=2.4.2-4~ubuntu.24.04~noble >/dev/null 2>&1 || { echo "reset failed"; exit 1; }
    sudo systemctl stop docker.service docker.socket
    sudo systemctl reset-failed docker.service docker.socket
    sudo systemctl start docker.socket docker.service   # stands in for the boot start
    sleep 2
  fi
  since=$(date '+%F %T')
  out=$(bash scripts/ci/install-docker-engine.sh 2>&1); rc=$?
  n=$(sudo journalctl --since "$since" -u docker.service -o cat --no-pager | grep -c '^Starting docker.service')
  echo "iter=$i rc=$rc starts=$n $(systemctl show docker -p Result -p ActiveState -p SubState -p NRestarts | tr '\n' ' ')"
  if (( rc )) || (( i == 1 )); then
    (( rc )) && fails=$((fails + 1))
    echo "::group::iter $i detail"
    echo "$out" | tail -4
    systemctl status docker.service docker.socket --no-pager -l | head -40
    sudo journalctl --since "$since" -u docker.service -u docker.socket -u containerd.service -o short-precise --no-pager | cut -c1-260
    echo '--- pid 1'
    sudo journalctl --since "$since" _PID=1 -o short-precise --no-pager | grep -iE 'docker|containerd|reload' | cut -c1-220
    echo "::endgroup::"
  fi
done
echo "iterations done, fails=$fails"
