#!/bin/bash
# One-time management VM bootstrap. Only an SSH public key enters the seed.
set -euo pipefail
umask 077
cd /var/lib/nmt/source-vm
test "$(stat -c '%u:%a' .)" = 0:700
test ! -e /var/lib/nmt-source-vm
test ! -e /etc/systemd/system/nmt-source-vm.service
test -c /dev/kvm
if getent passwd nmt-source-vm || ss -ltHn | grep -q ':18322 '; then
    echo 'Check existing VM account or SSH port' >&2
    exit 1
fi
read -r type key comment
test "$type" = ssh-ed25519
[[ "$key" =~ ^[A-Za-z0-9+/]{68}$ ]]
gpgv --keyring /usr/share/keyrings/ubuntu-cloudimage-keyring.gpg SHA256SUMS.gpg SHA256SUMS
grep -E '^[0-9a-f]{64} [ *]ubuntu-26\.04-server-cloudimg-amd64\.img$' SHA256SUMS | sha256sum --check
cat > user-data <<EOF
#cloud-config
disable_root: true
ssh_pwauth: false
ssh_authorized_keys:
  - ssh-ed25519 $key
runcmd:
  - [sh, -c, 'echo NMT_SOURCE_HOST_KEY \$(cut -d " " -f 2 /etc/ssh/ssh_host_ed25519_key.pub) > /dev/ttyS0']
EOF
printf 'instance-id: nmt-source-01\nlocal-hostname: nmt-source\n' > meta-data
genisoimage -quiet -output seed.iso -volid cidata -joliet -rock user-data meta-data
qemu-img convert -f qcow2 -O qcow2 ubuntu-26.04-server-cloudimg-amd64.img system.qcow2
qemu-img resize -f qcow2 system.qcow2 12G
useradd --system --user-group --no-create-home --home-dir /var/lib/nmt-source-vm --shell /usr/sbin/nologin nmt-source-vm
install -d -m 0700 -o nmt-source-vm -g nmt-source-vm /var/lib/nmt-source-vm
install -m 0600 -o nmt-source-vm -g nmt-source-vm system.qcow2 seed.iso /var/lib/nmt-source-vm/
install -m 0644 nmt-source-vm.service /etc/systemd/system/
systemd-analyze verify /etc/systemd/system/nmt-source-vm.service
systemctl daemon-reload
systemctl enable --now nmt-source-vm.service
