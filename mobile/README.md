# GoRide Android app

A Capacitor shell (`com.goride.app`) that opens https://the-masterminds.vercel.app/.
The earlier `public/downloads/goride.apk` was a debug build of the same shell; its source was
never committed, so this folder rebuilds it. The Android project is generated in CI
(`npx cap add android`), so only the config, icons and a fallback page live here.

## Signing key (one time)

Make the key on your own computer. Keep the `.jks` file and its password somewhere safe:
every future update must be signed with the same key, and a lost key means users must
uninstall before they can install a new one. Never commit it.

```sh
keytool -genkeypair -v -keystore goride-release.jks -alias goride \
  -keyalg RSA -keysize 2048 -validity 10000
```

`keytool` comes with Java or Android Studio (`<Android Studio>/jbr/bin/keytool`).
Use the same password for the keystore and the key when it asks.

Add four repository secrets (Settings > Secrets and variables > Actions), or with the GitHub CLI:

```sh
base64 -w0 goride-release.jks | gh secret set GORIDE_KEYSTORE_BASE64 -R Kamran-012/the-masterminds
gh secret set GORIDE_KEYSTORE_PASSWORD -R Kamran-012/the-masterminds   # paste the password
gh secret set GORIDE_KEY_PASSWORD -R Kamran-012/the-masterminds        # same password
gh secret set GORIDE_KEY_ALIAS -R Kamran-012/the-masterminds --body goride
```

On macOS use `base64 -i goride-release.jks | tr -d '\n'`; on Windows PowerShell
`[Convert]::ToBase64String([IO.File]::ReadAllBytes("goride-release.jks"))`.

## Building

The "GoRide app (release-signed APK)" workflow builds a release APK and signs it with those
secrets. On a branch other than `main` it also commits the signed file to
`public/downloads/goride.apk`. Without the secrets it only checks that the app builds.
