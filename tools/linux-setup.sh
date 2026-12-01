#!/bin/sh
# Sticker Studio: one-time Linux setup so Chrome/Edge can use a Silhouette cutter over WebUSB.
#  - gives the logged-in user access to Silhouette cutters (USB vendor 0b4d, plus 3844 for the Cameo 5 Alpha)
#  - detaches the kernel printer driver (usblp) from those cutters only; other printers are untouched
# Undo: sudo rm /etc/udev/rules.d/70-silhouette-cutter.rules && sudo udevadm control --reload-rules
set -eu

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run with sudo:  curl -fsSL <site>/tools/linux-setup.sh | sudo sh" >&2
  exit 1
fi

RULES=/etc/udev/rules.d/70-silhouette-cutter.rules
cat > "$RULES" <<'RULES'
# Silhouette cutters for WebUSB (installed by Sticker Studio)
SUBSYSTEM=="usb", ATTR{idVendor}=="0b4d", TAG+="uaccess", MODE="0660"
SUBSYSTEM=="usb", ATTR{idVendor}=="3844", TAG+="uaccess", MODE="0660"
# keep usblp from claiming the cutter's printer interface
ACTION=="add|bind", SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_interface", DRIVER=="usblp", ATTRS{idVendor}=="0b4d", RUN+="/bin/sh -c 'echo -n %k > /sys/bus/usb/drivers/usblp/unbind'"
ACTION=="add|bind", SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_interface", DRIVER=="usblp", ATTRS{idVendor}=="3844", RUN+="/bin/sh -c 'echo -n %k > /sys/bus/usb/drivers/usblp/unbind'"
RULES

udevadm control --reload-rules
udevadm trigger --subsystem-match=usb --attr-match=idVendor=0b4d 2>/dev/null || true
udevadm trigger --subsystem-match=usb --attr-match=idVendor=3844 2>/dev/null || true

# release any cutter that usblp already holds
for d in /sys/bus/usb/drivers/usblp/*:*; do
  [ -e "$d" ] || continue
  v=$(cat "$(dirname "$(readlink -f "$d")")/idVendor" 2>/dev/null || true)
  if [ "$v" = "0b4d" ] || [ "$v" = "3844" ]; then
    echo -n "$(basename "$d")" > /sys/bus/usb/drivers/usblp/unbind && echo "Released $(basename "$d") from usblp"
  fi
done

echo "Done. Unplug and replug the cutter, then click 'Connect USB' in Sticker Studio."
