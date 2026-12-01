#!/usr/bin/env bash
# Build the Sticker Studio desktop apps for every platform from one machine (Linux or macOS).
# Needs: go, python3 + Pillow, makensis (NSIS), dpkg-deb, zip. Optional: rcodesign (ad-hoc signs the macOS app).
#   VERSION=0.2.0 ./native/build.sh      → native/dist/
set -euo pipefail
cd "$(dirname "$0")"
VERSION="${VERSION:-0.1.0}"
LD="-s -w -X main.version=$VERSION"
export CGO_ENABLED=0

# fresh output folders (all inside native/, all git-ignored)
for d in web build dist; do rm -rf "./$d"; mkdir -p "./$d"; done
# bundle the web app (go:embed can't reach outside the module)
cp -r ../index.html ../css ../js ../assets ../manifest.webmanifest web/
python3 packaging/icons.py ../assets/icon-512.png build

# Windows: exe icon + version info
if go run github.com/tc-hib/go-winres@v0.3.3 simply --icon ../assets/icon-512.png --manifest gui \
     --product-name "Sticker Studio" --product-version "$VERSION" --file-version "$VERSION" \
     --file-description "Sticker Studio" --original-filename StickerStudio.exe >/dev/null 2>&1; then
  echo "• windows resources"
fi

echo "• building binaries ($VERSION)"
GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "$LD -H windowsgui" -o build/win-x64/StickerStudio.exe .
GOOS=windows GOARCH=arm64 go build -trimpath -ldflags "$LD -H windowsgui" -o build/win-arm64/StickerStudio.exe .
rm -f rsrc_windows_*.syso
GOOS=darwin  GOARCH=amd64 go build -trimpath -ldflags "$LD" -o build/mac-x64/sticker-studio .
GOOS=darwin  GOARCH=arm64 go build -trimpath -ldflags "$LD" -o build/mac-arm64/sticker-studio .
GOOS=linux   GOARCH=amd64 go build -trimpath -ldflags "$LD" -o build/linux-amd64/sticker-studio .
GOOS=linux   GOARCH=arm64 go build -trimpath -ldflags "$LD" -o build/linux-arm64/sticker-studio .

echo "• windows installer + portable"
makensis -V2 -DVERSION="$VERSION" -DEXE="$PWD/build/win-x64/StickerStudio.exe" -DICON="$PWD/build/icon.ico" \
  -DOUTFILE="$PWD/dist/StickerStudio-Setup-$VERSION.exe" packaging/installer.nsi
(cd build/win-x64 && zip -q -9 "../../dist/StickerStudio-$VERSION-windows-x64-portable.zip" StickerStudio.exe)
(cd build/win-arm64 && zip -q -9 "../../dist/StickerStudio-$VERSION-windows-arm64-portable.zip" StickerStudio.exe)

echo "• macOS app (universal)"
APP="build/mac/Sticker Studio.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
python3 packaging/lipo.py "$APP/Contents/MacOS/sticker-studio" build/mac-arm64/sticker-studio build/mac-x64/sticker-studio
chmod 755 "$APP/Contents/MacOS/sticker-studio"
sed "s/@VERSION@/$VERSION/g" packaging/Info.plist > "$APP/Contents/Info.plist"
cp build/icon.icns "$APP/Contents/Resources/icon.icns"
if command -v rcodesign >/dev/null; then rcodesign sign "$APP" >/dev/null && echo "  ad-hoc signed"; fi
(cd build/mac && zip -q -9 -r -y "../../dist/StickerStudio-$VERSION-macos.zip" "Sticker Studio.app")

echo "• linux .deb + portable"
for arch in amd64 arm64; do
  R="build/deb-$arch"
  mkdir -p "$R/DEBIAN" "$R/usr/bin" "$R/usr/share/applications" "$R/usr/share/icons/hicolor/512x512/apps" "$R/usr/lib/udev/rules.d"
  install -m 755 "build/linux-$arch/sticker-studio" "$R/usr/bin/sticker-studio"
  install -m 644 packaging/sticker-studio.desktop "$R/usr/share/applications/"
  install -m 644 ../assets/icon-512.png "$R/usr/share/icons/hicolor/512x512/apps/sticker-studio.png"
  build/linux-amd64/sticker-studio --udev-rule > "$R/usr/lib/udev/rules.d/70-sticker-studio.rules"
  cat > "$R/DEBIAN/control" <<CTRL
Package: sticker-studio
Version: $VERSION
Architecture: $arch
Maintainer: Sticker Studio <noreply@users.noreply.github.com>
Section: graphics
Priority: optional
Homepage: https://github.com/ben-hawks/sticker-studio
Description: Print-and-cut sticker sheets for Silhouette cutters
 Designs, prints and cuts sticker sheets on Silhouette Portrait / Cameo cutters,
 including the electrostatic mat and the Auto Sheet Feeder. Opens in Chrome or Edge.
CTRL
  printf '#!/bin/sh\nset -e\nudevadm control --reload-rules 2>/dev/null || true\nudevadm trigger --subsystem-match=usb --subsystem-match=usbmisc 2>/dev/null || true\n' > "$R/DEBIAN/postinst"
  printf '#!/bin/sh\nudevadm control --reload-rules 2>/dev/null || true\n' > "$R/DEBIAN/postrm"
  chmod 755 "$R/DEBIAN/postinst" "$R/DEBIAN/postrm"
  dpkg-deb --root-owner-group -Zxz --build "$R" "dist/sticker-studio_${VERSION}_${arch}.deb" >/dev/null
done
cp build/linux-amd64/sticker-studio "dist/sticker-studio-$VERSION-linux-x86_64"
cp build/linux-arm64/sticker-studio "dist/sticker-studio-$VERSION-linux-aarch64"
chmod 755 dist/sticker-studio-*-linux-*

(cd dist && sha256sum -- * > SHA256SUMS)
echo "• done"
ls -la dist
