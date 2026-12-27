#!/bin/sh
export PATH=/usr/bin:/usr/sbin:/bin:/sbin
mount -t proc proc /proc
mount -t sysfs sysfs /sys
mount -t tmpfs tmpfs /run
mount -t tmpfs -o size=256m,mode=1777 tmpfs /tmp
mkdir -p /sys/fs/cgroup /dev/pts /dev/shm /run/sshd
mount -t cgroup2 none /sys/fs/cgroup
mount -t devpts devpts /dev/pts
mount -t tmpfs tmpfs /dev/shm
mount --make-rshared /

# mkfs populated the disk as the host user. Finish privileged setup only inside the VM.
if ! test -e /.prepared; then
  chown -Rh 0:0 /bin /sbin /etc /usr /var /root /lib /boot-preview /home
  chown 0:0 /
  chmod 755 / /var/empty
  /bin/busybox --install -s
  update-ca-certificates
  touch /.prepared
fi

hostname nmt-preview-docker
ip link set lo up
ip addr add 10.0.2.15/24 dev eth0
ip link set eth0 up
ip route add default via 10.0.2.2
/usr/sbin/sshd -e
exec /usr/bin/dockerd
