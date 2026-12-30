#!/usr/bin/env bash
out=$(bash scripts/ci/install-docker-engine.sh 2>&1); rc=$?
echo "COLD rc=$rc $(systemctl show docker.service -p Result -p ActiveState -p NRestarts | tr '\n' ' ')starts: $(sudo journalctl -b -u docker.service _PID=1 -o short-precise --no-pager | awk '/Starting docker.service/{printf "%s ", $3}')"
(( rc == 0 )) && exit 0
echo "$out" | tail -4
systemctl status docker.service docker.socket containerd.service --no-pager -l | cut -c1-220
sudo journalctl -b -u docker.service -u docker.socket -u containerd.service -o short-precise --no-pager | grep -v 'loading plugin\|loaded extension' | cut -c1-260 | tail -120
exit 1
