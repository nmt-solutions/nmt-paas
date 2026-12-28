#!/bin/sh
set -eu
umask 077
scripts=$(cd "$(dirname "$0")" && pwd)
base="$HOME/.local/share/nmt-preview"
cd "$base/replica"
echo '3432f6a4fe359ce7984181ef95b74afbce5fd69d9c5db2ac526a81d5ed3dc387  /opt/kata/share/kata-containers/vmlinuz.container' | sha256sum -c -

# Never reformat an installed disk. Build the complete replacement in a
# separate directory so an interrupted first install is safe to retry.
if test -e vm; then
  test -s vm/vm.img
  test -s vm/controller
  test -s vm/known_hosts
  if ! cmp -s "$scripts/guest.sh" vm/guest; then
    install -m700 "$scripts/guest.sh" vm/guest.new
    mv vm/guest.new vm/guest
  fi
  exit 0
fi

build=$(mktemp -d "$PWD/bootstrap.XXXXXXXX")
cd "$build"
curl --fail --silent --show-error --retry 2 \
  https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/x86_64/alpine-minirootfs-3.25.1-x86_64.tar.gz \
  -o alpine.tar.gz
echo 'b1382140c8e6c1b83d2aa7a1e2f1ea96d049110e9e75f79ea64af63ec0fa5a53  alpine.tar.gz' | sha256sum -c -
mkdir root
(
  umask 022
  tar -xzf alpine.tar.gz --no-same-owner -C root
  cp -L /etc/resolv.conf root/etc/resolv.conf
  bwrap --unshare-user --uid 0 --gid 0 --bind "$PWD/root" / --dev /dev --proc /proc \
    --tmpfs /tmp --clearenv --setenv PATH /usr/sbin:/usr/bin:/sbin:/bin -- \
    /sbin/apk --no-cache --no-scripts add docker-engine=29.10.2-r0 docker-cli=29.10.2-r0 \
      openssh-server openssh-keygen iptables ca-certificates
)
mkdir -p root/root/.ssh root/run/sshd root/var/empty root/etc/docker
ssh-keygen -q -t ed25519 -N '' -f controller
ssh-keygen -q -t ed25519 -N '' -f root/etc/ssh/ssh_host_ed25519_key
printf '[127.0.0.1]:18222 ' > known_hosts
cat root/etc/ssh/ssh_host_ed25519_key.pub >> known_hosts
install -m600 controller.pub root/root/.ssh/authorized_keys
printf 'docker:x:988:\n' >> root/etc/group
sed -i 's/^root:[^:]*:/root:*:/' root/etc/shadow
printf 'nameserver 10.0.2.3\n' > root/etc/resolv.conf
chmod 644 root/etc/resolv.conf
cat > root/etc/inittab <<'INIT'
::respawn:/boot-preview
::ctrlaltdel:/sbin/reboot
::shutdown:/bin/umount -a -r
INIT
cat > root/etc/docker/daemon.json <<'DOCKER'
{"features":{"containerd-snapshotter":false},"storage-driver":"overlay2","log-driver":"local","log-opts":{"max-size":"10m","max-file":"2"}}
DOCKER
cat > root/etc/ssh/sshd_config <<'SSHD'
Port 22
ListenAddress 10.0.2.15
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
AllowUsers root
AllowTcpForwarding local
AllowStreamLocalForwarding yes
X11Forwarding no
AllowAgentForwarding no
HostKey /etc/ssh/ssh_host_ed25519_key
SSHD
install -m755 "$scripts/boot-preview.sh" root/boot-preview
install -m700 "$scripts/guest.sh" guest
truncate -s 22G vm.img
/usr/sbin/mkfs.ext4 -q -d root -E lazy_itable_init=1,lazy_journal_init=1 vm.img
cd ..
mv -T "$build" vm
